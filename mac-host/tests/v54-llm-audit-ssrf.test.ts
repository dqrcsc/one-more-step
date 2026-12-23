import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MacLlmClient, estimateLlmCostUsd, type MacLlmUsageEvent } from "../src/llm/mac-llm-client.js";
import { ChiefAuditLedger } from "../src/chief/audit-ledger.js";
import {
  fetchSafeExternalUrlText,
  isPrivateOrLoopbackIp,
  isSafeExternalWatchUrl,
} from "../src/chief/personal-scheduler.js";
import { MailSecretaryService } from "../src/mail/mail-service.js";
import { ChiefAgentHub } from "../src/chief/chief-agent-hub.js";

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-v54-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe("v5.4 MacLlmClient (text vs json + embeddings + usage metering)", () => {
  test("generateText omits response_format json_object while generateJson sets it on OpenAI", async () => {
    const home = makeTmpDir();
    const capturedBodies: any[] = [];
    const usageEvents: MacLlmUsageEvent[] = [];

    const mockFetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}"));
      capturedBodies.push(body);
      const isJson = Boolean(body.response_format);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: isJson ? '{"ok":true}' : "## 今日总结\n- 一切正常",
              },
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 45 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const client = new MacLlmClient({
      homeDir: home,
      providersResolver: () => [
        {
          kind: "openai",
          name: "openai",
          baseUrl: "https://api.example.test/v1",
          apiKey: "sk-test",
          model: "gpt-4o-mini",
          embeddingModel: "text-embedding-3-small",
        },
      ],
      fetchImpl: mockFetch,
      onUsage: (e) => usageEvents.push(e),
    });

    const textOut = await client.generateText("帮我总结今日安排", { caller: "schedule_chief_prompt" });
    expect(textOut).toContain("今日总结");
    expect(capturedBodies[0].response_format).toBeUndefined();

    const jsonOut = await client.generateJson("返回 JSON", { caller: "mail_triage" });
    expect(jsonOut).toBe('{"ok":true}');
    expect(capturedBodies[1].response_format).toEqual({ type: "json_object" });

    expect(usageEvents.length).toBe(2);
    expect(usageEvents[0].mode).toBe("text");
    expect(usageEvents[1].mode).toBe("json");
    expect(usageEvents[0].inputTokens).toBe(120);
    expect(usageEvents[0].outputTokens).toBe(45);
    expect(usageEvents[0].estimatedCostUsd).toBeGreaterThan(0);
  });

  test("generateText omits responseMimeType on Gemini while embedTexts calls batchEmbedContents", async () => {
    const home = makeTmpDir();
    const capturedUrls: string[] = [];
    const capturedBodies: any[] = [];

    const mockFetch = (async (url: string, init?: RequestInit) => {
      capturedUrls.push(String(url));
      const body = JSON.parse(String(init?.body || "{}"));
      capturedBodies.push(body);
      if (String(url).includes(":batchEmbedContents")) {
        return new Response(
          JSON.stringify({
            embeddings: [{ values: [0.1, 0.2, 0.3] }, { values: [0.4, 0.5, 0.6] }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "简洁中文草稿回复" }] } }],
          usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 25 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const client = new MacLlmClient({
      homeDir: home,
      providersResolver: () => [
        {
          kind: "gemini",
          name: "gemini",
          baseUrl: "https://gemini.example.test/v1beta",
          apiKey: "gem-test",
          model: "gemini-2.5-flash",
          embeddingModel: "gemini-embedding-001",
        },
      ],
      fetchImpl: mockFetch,
    });

    const draft = await client.generateText("起草回复邮件", { caller: "mail_reply_draft" });
    expect(draft).toBe("简洁中文草稿回复");
    expect(capturedBodies[0].generationConfig.responseMimeType).toBeUndefined();

    const vectors = await client.embedTexts(["芯片架构合作伙伴", "端侧推理框架"]);
    expect(vectors.length).toBe(2);
    expect(vectors[0]).toEqual([0.1, 0.2, 0.3]);
    expect(capturedUrls[1]).toContain("models/gemini-embedding-001:batchEmbedContents");
  });

  test("estimateLlmCostUsd returns expected non-negative cost", () => {
    expect(estimateLlmCostUsd("gpt-4o-mini", 1_000_000, 1_000_000)).toBeCloseTo(0.75, 4);
    expect(estimateLlmCostUsd("text-embedding-3-small", 1_000_000, 0)).toBeCloseTo(0.02, 4);
  });
});

describe("v5.4 ChiefAuditLedger & chief_audit_summary", () => {
  test("records heterogeneous events and summarizes 24h metrics & cost accurately", async () => {
    const home = makeTmpDir();
    const ledger = new ChiefAuditLedger(home);
    const now = Date.now();

    ledger.record({
      category: "llm_call",
      action: "text",
      title: "workflow_synthesize (gpt-4o-mini)",
      status: "ok",
      caller: "workflow_synthesize",
      provider: "openai",
      model: "gpt-4o-mini",
      inputTokens: 500,
      outputTokens: 200,
      estimatedCostUsd: 0.0002,
      latencyMs: 650,
      createdAtMs: now - 10_000,
    });
    ledger.record({
      category: "proactive_card",
      action: "direct:commute_audio",
      title: "会前提醒",
      status: "ok",
      createdAtMs: now - 5_000,
    });
    ledger.record({
      category: "proactive_card",
      action: "folded",
      title: "低优通知",
      status: "folded",
      createdAtMs: now - 4_000,
    });
    ledger.record({
      category: "skill",
      action: "skill:demo",
      title: "技能调用",
      status: "ok",
      createdAtMs: now - 3_000,
    });

    const summary = ledger.getSummary({ windowHours: 24, nowMs: now });
    expect(summary.totalEvents).toBe(4);
    expect(summary.llmCalls).toBe(1);
    expect(summary.totalInputTokens).toBe(500);
    expect(summary.totalOutputTokens).toBe(200);
    expect(summary.estimatedCostUsd).toBeCloseTo(0.0002, 5);
    expect(summary.proactiveDelivered).toBe(1);
    expect(summary.proactiveFolded).toBe(1);
    expect(summary.skillInvocations).toBe(1);

    const mail = new MailSecretaryService({ homeDir: home });
    const hub = new ChiefAgentHub({ homeDir: home, mail, auditLedger: ledger });
    const toolRes = await hub.executeTool("chief_audit_summary", { windowHours: 24 });
    expect(toolRes.ok).toBe(true);
    expect(toolRes.spokenSummary).toContain("4 项动作");
    expect(toolRes.markdown).toContain("后台行动与成本审计");

    hub.dispose();
    mail.dispose();
  });
});

describe("v5.4 url_watch SSRF redirect & DNS hardening", () => {
  test("isPrivateOrLoopbackIp & isSafeExternalWatchUrl block local/private/metadata targets", () => {
    expect(isPrivateOrLoopbackIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrLoopbackIp("10.0.0.5")).toBe(true);
    expect(isPrivateOrLoopbackIp("172.16.4.1")).toBe(true);
    expect(isPrivateOrLoopbackIp("192.168.1.20")).toBe(true);
    expect(isPrivateOrLoopbackIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrLoopbackIp("::1")).toBe(true);
    expect(isPrivateOrLoopbackIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrLoopbackIp("fe80::1")).toBe(true);
    expect(isPrivateOrLoopbackIp("fc00::1")).toBe(true);
    expect(isPrivateOrLoopbackIp("93.184.216.34")).toBe(false);

    expect(isSafeExternalWatchUrl("http://127.0.0.1:4190/status").ok).toBe(false);
    expect(isSafeExternalWatchUrl("http://[::ffff:127.0.0.1]/").ok).toBe(false);
    expect(isSafeExternalWatchUrl("https://user:pass@example.com/").ok).toBe(false);
    expect(isSafeExternalWatchUrl("https://example.com/releases").ok).toBe(true);
  });

  test("fetchSafeExternalUrlText blocks 302 redirect to loopback/metadata IP", async () => {
    const publicDns = async () => [{ address: "93.184.216.34" }];
    const redirectFetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "http://127.0.0.1:4190/api/secrets" },
      })) as unknown as typeof fetch;

    await expect(
      fetchSafeExternalUrlText("https://example.com/start", {
        fetchImpl: redirectFetch,
        dnsLookup: publicDns,
      })
    ).rejects.toThrow(/内网|本机/);
  });

  test("fetchSafeExternalUrlText blocks DNS resolution pointing to private IP", async () => {
    const rebindDns = async () => [{ address: "10.0.0.8" }];
    const okFetch = (async () => new Response("secret", { status: 200 })) as unknown as typeof fetch;

    await expect(
      fetchSafeExternalUrlText("https://rebind.example.com/", {
        fetchImpl: okFetch,
        dnsLookup: rebindDns,
      })
    ).rejects.toThrow(/内网/);
  });

  test("fetchSafeExternalUrlText follows legitimate public redirect and strips HTML", async () => {
    const publicDns = async () => [{ address: "93.184.216.34" }];
    let calls = 0;
    const goodFetch = (async (url: string) => {
      calls += 1;
      if (calls === 1) {
        return new Response(null, { status: 302, headers: { Location: "/v2/notes" } });
      }
      expect(String(url)).toBe("https://example.com/v2/notes");
      return new Response("<html><script>alert(1)</script><body><h1>Release v5.4</h1></body></html>", {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const text = await fetchSafeExternalUrlText("https://example.com/v1", {
      fetchImpl: goodFetch,
      dnsLookup: publicDns,
    });
    expect(text).toBe("Release v5.4");
  });
});
