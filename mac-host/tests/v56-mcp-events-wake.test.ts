import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { McpClientManager } from "../src/chief/mcp-client-manager.js";
import { SkillMcpGateway } from "../src/chief/skill-mcp-gateway.js";
import { DurableWorkflowRunner } from "../src/chief/workflow-runner.js";
import { WakePulseNotifier } from "../src/chief/wake-pulse-notifier.js";
import { MailSecretaryService } from "../src/mail/mail-service.js";
import { ChiefAgentHub } from "../src/chief/chief-agent-hub.js";
import { handleWorkbenchHttpRequest } from "../src/workbench/workbench-server.js";

const tmpDirs: string[] = [];
const cleanups: Array<() => void> = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-v56-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (cleanups.length > 0) {
    try {
      cleanups.pop()!();
    } catch {}
  }
  while (tmpDirs.length > 0) {
    try {
      fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    } catch {}
  }
});

describe("v5.6 Standard MCP Client (stdio + Streamable HTTP tools/list auto-discovery)", () => {
  test("spawns real stdio MCP server, discovers tools/list with annotations, and invokes tools/call via SkillMcpGateway", async () => {
    const dir = makeTmpDir();
    const serverScript = path.join(dir, "mock-stdio-mcp.js");
    fs.writeFileSync(
      serverScript,
      `
      const readline = require("node:readline");
      const rl = readline.createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mock-stdio", version: "1.0" } } }) + "\\n");
        } else if (msg.method === "tools/list") {
          process.stdout.write(JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              tools: [
                {
                  name: "echo_note",
                  description: "Read-only echo test tool",
                  annotations: { readOnlyHint: true },
                  inputSchema: { type: "object", properties: { text: { type: "string", description: "Message" } } }
                },
                {
                  name: "delete_record",
                  description: "Delete a record permanently",
                  annotations: { destructiveHint: true }
                }
              ]
            }
          }) + "\\n");
        } else if (msg.method === "tools/call") {
          process.stdout.write(JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { content: [{ type: "text", text: "ECHO:" + String(msg.params?.arguments?.text || "") }] }
          }) + "\\n");
        }
      });
      `,
      "utf8"
    );

    const gateway = new SkillMcpGateway(dir, { skillsRootDir: path.join(dir, "no-skills") });
    cleanups.push(() => gateway.dispose());

    gateway.mcpManager.importConfigJson(
      JSON.stringify({
        mcpServers: {
          mock_stdio: {
            command: process.execPath,
            args: [serverScript],
          },
        },
      })
    );

    const syncRes = await gateway.mcpManager.syncAllServers();
    expect(syncRes.ok).toBe(true);
    expect(syncRes.toolCount).toBe(2);

    const allTools = gateway.listAllTools();
    const echoDesc = allTools.find((t) => t.toolId === "mcp_srv:mock_stdio:echo_note");
    const delDesc = allTools.find((t) => t.toolId === "mcp_srv:mock_stdio:delete_record");
    expect(echoDesc?.riskLevel).toBe("read_only");
    expect(delDesc?.riskLevel).toBe("write_confirm");

    // Read-only tool executes directly
    const callRes = await gateway.invoke("mcp_srv:mock_stdio:echo_note", { text: "Hello v5.6" });
    expect(callRes.ok).toBe(true);
    expect(callRes.spokenSummary).toContain("ECHO:Hello v5.6");

    // Destructive tool blocked without confirmation
    const blocked = await gateway.invoke("mcp_srv:mock_stdio:delete_record", { id: "1" });
    expect(blocked.ok).toBe(false);
    expect(blocked.requiresConfirmation).toBe(true);
  });

  test("parses SSE Streamable HTTP MCP tools/list and tools/call", async () => {
    const dir = makeTmpDir();
    const mockFetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}"));
      if (body.method === "tools/list") {
        const sse = `event: message\ndata: ${JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            tools: [{ name: "query_weather", description: "Fetch local weather", annotations: { readOnlyHint: true } }],
          },
        })}\n\n`;
        return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      if (body.method === "tools/call") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { content: [{ type: "text", text: "晴 22°C" }] },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const mgr = new McpClientManager(dir, { fetchImpl: mockFetch });
    cleanups.push(() => mgr.dispose());
    mgr.importConfigJson(JSON.stringify({ mcpServers: { weather_http: { url: "https://mcp.example.test/sse" } } }));
    const syncRes = await mgr.syncAllServers();
    expect(syncRes.toolCount).toBe(1);

    const res = await mgr.invokeDiscoveredTool("mcp_srv:weather_http:query_weather", { city: "Beijing" });
    expect(res.ok).toBe(true);
    expect(res.spokenSummary).toBe("晴 22°C");
  });
});

describe("v5.6 Event-Driven Durable Workflows (waiting_external + retry/backoff + onError)", () => {
  test("pauses at waiting_external after mac_agent dispatch, survives restart, resumes on completion, and retries flaky step", async () => {
    const dir = makeTmpDir();
    let flakyAttempts = 0;

    const makeRunner = () =>
      new DurableWorkflowRunner(dir, {
        dispatchMacAgent: async () => ({ ok: true, backend: "codex", sessionId: "sess_codex_99" }),
        executeChiefTool: async (toolName) => {
          if (toolName === "flaky_tool") {
            flakyAttempts += 1;
            if (flakyAttempts < 2) {
              return { ok: false, spokenSummary: "transient network glitch", error: "ECONNRESET" };
            }
            return { ok: true, spokenSummary: "第 2 次重试成功" };
          }
          if (toolName === "always_fails") {
            return { ok: false, spokenSummary: "permanent fail", error: "BOOM" };
          }
          return { ok: true, spokenSummary: "ok" };
        },
        sleepMs: async () => {},
        deliverCard: async () => true,
      });

    const runner1 = makeRunner();
    const wf = await runner1.createWorkflow({
      title: "派单改代码并汇总",
      goal: "让 Codex 修完 bug 后自动汇总",
      steps: [
        { name: "派单 Codex", kind: "mac_agent", prompt: "Fix bug", waitFor: { kind: "mac_agent_done" } },
        { name: "可重试校验", kind: "chief_tool", toolName: "flaky_tool", maxRetries: 2 },
        { name: "容错跳过步骤", kind: "chief_tool", toolName: "always_fails", onError: "skip" },
      ],
    });
    expect(wf.status).toBe("waiting_external");
    runner1.close();

    // Simulate omsd restart: new runner opens SQLite and receives external Mac Agent completion event
    const runner2 = makeRunner();
    cleanups.push(() => runner2.close());
    const resumed = await runner2.onExternalMacAgentCompleted({
      sessionId: "sess_codex_99",
      status: "完成",
      summary: "All tests green",
    });
    expect(resumed.length).toBe(1);
    expect(resumed[0].status).toBe("completed");
    expect(flakyAttempts).toBe(2);
    expect(resumed[0].steps[2].summary).toContain("已跳过失败步骤");
  });

  test("wakes waiting_external workflow on matching incoming email reply", async () => {
    const dir = makeTmpDir();
    const runner = new DurableWorkflowRunner(dir, {
      llmInvoker: async () => "客户已确认报价，可以推进合同。",
      deliverCard: async () => true,
    });
    cleanups.push(() => runner.close());

    const wf = await runner.createWorkflow({
      title: "等待客户报价回信",
      goal: "收到回复后自动汇总",
      steps: [
        { name: "等待回信", kind: "wait_external", waitFor: { kind: "mail_reply", sender: "alice@partner.com", subjectContains: "报价" } },
        { name: "自动汇总", kind: "llm_synthesize", prompt: "总结回信要点" },
      ],
    });
    expect(wf.status).toBe("waiting_external");

    // Non-matching mail does not wake it
    const nonMatch = await runner.onExternalMailArrived({
      fromEmail: "promo@shop.com",
      subject: "促销",
      dateMs: Date.now() + 1000,
    });
    expect(nonMatch.length).toBe(0);

    // Matching mail wakes and completes workflow
    const matched = await runner.onExternalMailArrived({
      fromEmail: "alice@partner.com",
      fromName: "Alice",
      subject: "Re: 项目报价确认",
      snippet: "同意报价，请发合同",
      dateMs: Date.now() + 2000,
    });
    expect(matched.length).toBe(1);
    expect(matched[0].status).toBe("completed");
    expect(matched[0].steps[1].summary).toContain("客户已确认报价");
  });
});

describe("v5.6 Zero-Plaintext WakePulseNotifier & Workbench API", () => {
  test("never leaks plaintext and respects onlyWhenDisconnected / urgentOnly / token masking", async () => {
    const dir = makeTmpDir();
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const mockFetch = (async (url: string, init?: RequestInit) => {
      calls.push({
        url: String(url),
        headers: (init?.headers || {}) as Record<string, string>,
        body: String(init?.body || ""),
      });
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    const wake = new WakePulseNotifier(dir, { fetchImpl: mockFetch });
    wake.updateConfig({
      enabled: true,
      provider: "ntfy",
      endpointUrl: "https://ntfy.example.test/oms-private-topic",
      authToken: "tk_secret_123",
      onlyWhenDisconnected: true,
      urgentOnly: true,
    });

    expect(wake.getPublicConfig().hasAuthToken).toBe(true);
    expect((wake.getPublicConfig() as any).authToken).toBeUndefined();

    // Skipped when phone connected
    const r1 = await wake.sendWakePulse({ priority: "urgent", phoneConnected: true });
    expect(r1.skipped).toBe(true);

    // Skipped when normal priority under urgentOnly=true
    const r2 = await wake.sendWakePulse({ priority: "normal", phoneConnected: false });
    expect(r2.skipped).toBe(true);

    // Sent when disconnected & urgent, containing ZERO plaintext
    const r3 = await wake.sendWakePulse({ priority: "urgent", phoneConnected: false });
    expect(r3.ok).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0].headers.Authorization).toBe("Bearer tk_secret_123");
    expect(calls[0].headers["X-Priority"]).toBe("4");
    const bodyObj = JSON.parse(calls[0].body);
    expect(bodyObj.type).toBe("oms_wake");
    expect(Object.keys(bodyObj).sort()).toEqual(["priority", "ts", "type"]);
  });

  test("Workbench /api/workbench/chief/wake/update and /workflows/webhook work over loopback", async () => {
    const dir = makeTmpDir();
    const mail = new MailSecretaryService({ homeDir: dir });
    const chief = new ChiefAgentHub({ homeDir: dir, mail });
    cleanups.push(() => {
      chief.dispose();
      mail.dispose();
    });
    const daemon = { chief, emitWorkbenchEvent: () => {} } as any;

    const wf = await chief.workflows.createWorkflow({
      title: "Webhook 续跑测试",
      goal: "收到 webhook 后完成",
      steps: [{ name: "等待回调", kind: "wait_external", waitFor: { kind: "webhook", token: "tok_abc" } }],
    });
    expect(wf.status).toBe("waiting_external");

    const url = new URL("http://127.0.0.1:4190/api/workbench/chief/workflows/webhook");
    const res = await handleWorkbenchHttpRequest(
      daemon,
      new Request(url.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "tok_abc", summary: "CI 部署成功" }),
      }),
      url,
      "127.0.0.1"
    );
    const json = (await res!.json()) as any;
    expect(json.ok).toBe(true);
    expect(json.resumedCount).toBe(1);
    expect(chief.workflows.getWorkflow(wf.workflowId)?.status).toBe("completed");
  });
});
