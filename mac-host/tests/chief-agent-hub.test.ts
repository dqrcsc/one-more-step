import { afterEach, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openMailboxEnvelope, sealMailboxEnvelope } from "@oms/shared-protocol";
import { startBunWanRelayServer } from "../../wan-relay/server.mjs";
import {
  ChiefAgentHub,
  DingTalkWorkspaceBridge,
  GoogleDriveRadarService,
  type DwsCommandRunner,
} from "../src/chief/index.js";
import {
  MailSecretaryService,
  type FetchNewMailsOptions,
  type FetchNewMailsResult,
  type MailAccountConfig,
  type MailConnectionTestResult,
  type MailTransportAdapter,
  type ParsedIncomingMail,
} from "../src/mail/index.js";
import { HuggingFaceRadarService, type HfRawModel } from "../src/radar/hf-radar.js";

const tempDirs: string[] = [];

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-chief-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {}
  }
});

class StubMailTransport implements MailTransportAdapter {
  public mails: ParsedIncomingMail[] = [];
  async testConnection(): Promise<MailConnectionTestResult> {
    return { ok: true, imapOk: true, smtpOk: true, inboxMessages: this.mails.length, inboxUnseen: 1 };
  }
  async fetchNewMails(_acc: MailAccountConfig, opts: FetchNewMailsOptions): Promise<FetchNewMailsResult> {
    return { mailbox: opts.mailbox || "INBOX", uidValidity: "1", lastUid: 10, messages: this.mails };
  }
  async markRead(): Promise<number> {
    return 1;
  }
  async archiveMessages(_acc: MailAccountConfig, uids: number[]): Promise<number> {
    return uids.length;
  }
  async sendMail(): Promise<{ messageId: string }> {
    return { messageId: "<sent-1@163.com>" };
  }
}

const SAMPLE_HF_MODELS: HfRawModel[] = [
  {
    id: "Qwen/Qwen4-35B-A3B",
    pipeline_tag: "image-text-to-text",
    tags: ["license:apache-2.0", "multimodal"],
    likes: 5491,
    downloads: 120000,
    trendingScore: 340,
  },
  {
    id: "unsloth/Qwen4-35B-A3B-GGUF",
    pipeline_tag: "image-text-to-text",
    tags: ["gguf"],
    likes: 1900,
    downloads: 900000,
    trendingScore: 310,
  },
  {
    id: "FunAudioLLM/CosyVoice3-0.5B",
    pipeline_tag: "text-to-speech",
    tags: ["license:apache-2.0", "voice"],
    likes: 1200,
    downloads: 80000,
    trendingScore: 220,
  },
  {
    id: "deepseek-ai/DeepSeek-Coder-V3",
    pipeline_tag: "text-generation",
    tags: ["license:mit", "coding", "agent"],
    likes: 3100,
    downloads: 250000,
    trendingScore: 280,
  },
];

describe("OMS Chief-of-Staff Hub (DingTalk + Mail + HF Radar + Meeting Prep)", () => {
  test("HuggingFaceRadarService deduplicates quant mirrors, classifies tracks, caches daily snapshot, and supports LLM curation", async () => {
    const home = makeTempHome();
    let fetchCount = 0;
    const radar = new HuggingFaceRadarService({
      homeDir: home,
      fetcher: async () => {
        fetchCount++;
        return SAMPLE_HF_MODELS;
      },
      llmInvoker: async () =>
        JSON.stringify({
          reviews: [
            {
              id: "Qwen/Qwen4-35B-A3B",
              whyWatch: "新一代 MoE 多模态模型，激活参数仅 3B，性价比极高",
              useCase: "图文理解、端云协同与多模态 Agent",
            },
          ],
        }),
    });

    const snap1 = await radar.fetchAndCurate({ topN: 3 });
    expect(fetchCount).toBe(1);
    expect(snap1.curatedBy).toBe("llm");
    expect(snap1.items.length).toBe(3);
    // Primary models prioritized over quant mirrors
    expect(snap1.items.map((m) => m.id)).toEqual([
      "Qwen/Qwen4-35B-A3B",
      "FunAudioLLM/CosyVoice3-0.5B",
      "deepseek-ai/DeepSeek-Coder-V3",
    ]);
    expect(snap1.items[0].whyWatch).toContain("MoE");
    expect(snap1.items[1].track).toBe("语音/音频");
    expect(snap1.items[2].track).toBe("Agent/编程");
    expect(snap1.markdown).toContain("Qwen/Qwen4-35B-A3B");
    expect(snap1.ttsScript).toContain("HuggingFace");

    // Second call uses today's cache without refetching
    const snap2 = await radar.fetchAndCurate({ topN: 3 });
    expect(fetchCount).toBe(1);
    expect(snap2.dateKey).toBe(snap1.dateKey);
  });

  test("ChiefAgentHub integrates DingTalk schedule, mail triage, meeting prep (with deepPrep dispatch), HF radar, and daily brief", async () => {
    const home = makeTempHome();
    const mailTransport = new StubMailTransport();
    mailTransport.mails = [
      {
        uid: 10,
        mailbox: "INBOX",
        messageId: "<m10@corp.com>",
        from: { name: "王总监", address: "wang@corp.com" },
        to: [{ address: "me@163.com" }],
        cc: [],
        subject: "下午架构评审会需要确认的三个问题",
        dateMs: Date.now() - 20 * 60_000,
        snippet: "请今天确认模型路由延迟方案与成本预算。",
        textBody: "请今天确认模型路由延迟方案与成本预算。",
        attachments: [],
        headers: {},
        isReadRemote: false,
      },
    ];

    const mail = new MailSecretaryService({
      homeDir: home,
      transport: mailTransport,
      llmInvoker: async () => null,
    });
    await mail.addAccount({ email: "me@163.com", authCode: "CODE_123456" });
    await mail.syncAllAccounts();

    const mockDwsRunner: DwsCommandRunner = async (args) => {
      const joined = args.join(" ");
      if (joined.includes("calendar +today")) {
        return {
          ok: true,
          exitCode: 0,
          stderr: "",
          stdout: JSON.stringify({
            ok: true,
            data: {
              events: [
                {
                  id: "evt_1",
                  calendarId: "primary",
                  summary: "架构评审会",
                  start: { dateTime: "2026-12-06T15:00:00+08:00" },
                  end: { dateTime: "2026-12-06T16:00:00+08:00" },
                  location: "3楼会议室A",
                  organizer: { displayName: "王总监" },
                  attendees: [{ displayName: "王总监" }, { displayName: "李工" }],
                  description: "评审模型路由与端云协同方案",
                },
              ],
            },
          }),
        };
      }
      if (joined.includes("todo +due-today")) {
        return {
          ok: true,
          exitCode: 0,
          stderr: "",
          stdout: JSON.stringify({
            ok: true,
            data: { tasks: [{ id: "t1", subject: "准备评审PPT", priority: 30, done: false }] },
          }),
        };
      }
      if (joined.includes("todo +overdue")) {
        return { ok: true, exitCode: 0, stderr: "", stdout: JSON.stringify({ ok: true, data: { tasks: [] } }) };
      }
      if (joined.includes("aisearch")) {
        return {
          ok: true,
          exitCode: 0,
          stderr: "",
          stdout: JSON.stringify({
            ok: true,
            data: { items: [{ title: "上周架构会议纪要", type: "minutes", snippet: "已确定端侧优先方案" }] },
          }),
        };
      }
      return { ok: true, exitCode: 0, stderr: "", stdout: JSON.stringify({ ok: true, data: {} }) };
    };

    const dingtalk = new DingTalkWorkspaceBridge(mockDwsRunner);
    const hfRadar = new HuggingFaceRadarService({
      homeDir: home,
      fetcher: async () => SAMPLE_HF_MODELS,
      llmInvoker: async () => null,
    });

    const driveDir = path.join(home, "mock-drive");
    fs.mkdirSync(driveDir, { recursive: true });
    fs.writeFileSync(
      path.join(driveDir, "RSI-Note.md"),
      "# RSI 递归自我改进核心脉络\n总结自主研究闭环与评估指标。\n",
      "utf8"
    );
    const driveRadar = new GoogleDriveRadarService({
      homeDir: home,
      watchPaths: [driveDir],
      llmInvoker: async () => null,
    });

    const pushedDocs: string[] = [];
    const dispatchedPrompts: string[] = [];
    const hub = new ChiefAgentHub({
      homeDir: home,
      mail,
      dingtalk,
      hfRadar,
      driveRadar,
      llmInvoker: async () => null,
      hooks: {
        getOpenCommitments: () => [{ title: "完成模型压测", dueHint: "今天" }],
        searchVaultNotes: () => [{ title: "模型路由架构笔记", relPath: "02_notes/router.md", snippet: "双源故障转移" }],
        dispatchMacAgent: async ({ prompt }) => {
          dispatchedPrompts.push(prompt);
          return { ok: true, backend: "agy", sessionId: "sess_prep_1" };
        },
        pushMarkdownToPhone: async ({ title }) => {
          pushedDocs.push(title);
          return { pushed: true, ttsPlayed: false };
        },
      },
    });

    try {
      // 1. Check DingTalk schedule + todos
      const schedRes = await hub.executeTool("chief_check_schedule", { range: "today" });
      expect(schedRes.ok).toBe(true);
      expect(schedRes.spokenSummary).toContain("架构评审会");
      expect(schedRes.spokenSummary).toContain("15:00-16:00");
      expect(schedRes.spokenSummary).toContain("今日到期");

      // 2. Prepare meeting brief cross-referencing mail + DingTalk + Vault + deepPrep background dispatch
      const prepRes = await hub.executeTool("chief_prepare_meeting", {
        meetingTitle: "架构评审",
        deepPrep: true,
        pushToPhone: true,
      });
      expect(prepRes.ok).toBe(true);
      expect(prepRes.markdown).toContain("架构评审会");
      expect(prepRes.markdown).toContain("上周架构会议纪要");
      expect(prepRes.markdown).toContain("模型路由架构笔记");
      expect(pushedDocs.some((t) => t.includes("架构评审会"))).toBe(true);
      expect(dispatchedPrompts.length).toBe(1);
      expect(fs.existsSync(String(prepRes.data?.prepPath))).toBe(true);

      // 3. Daily executive brief combines DingTalk + Mail + HF Radar
      const dailyRes = await hub.executeTool("chief_daily_brief", { pushToPhone: true });
      expect(dailyRes.ok).toBe(true);
      expect(dailyRes.markdown).toContain("首席参谋每日晨报");
      expect(dailyRes.markdown).toContain("Qwen/Qwen4-35B-A3B");
      expect(dailyRes.spokenSummary).toContain("架构评审会");

      // 4. Daily scheduler fires HF radar at 08:15 once
      const home2 = makeTempHome();
      const radar2 = new HuggingFaceRadarService({
        homeDir: home2,
        fetcher: async () => SAMPLE_HF_MODELS,
        llmInvoker: async () => null,
      });
      const driveRadar2 = new GoogleDriveRadarService({
        homeDir: home2,
        watchPaths: [driveDir],
        llmInvoker: async () => null,
      });
      const hub2 = new ChiefAgentHub({ homeDir: home2, mail, dingtalk, hfRadar: radar2, driveRadar: driveRadar2 });
      const morning0815 = new Date(2026, 11, 6, 8, 15, 0).getTime();
      expect((await hub2.runSchedulerTick(morning0815)).hfRefreshed).toBe(true);
      expect((await hub2.runSchedulerTick(morning0815 + 10_000)).hfRefreshed).toBe(false);

      // 5. E2E Encrypted Chief Snapshot round-trip through wan-relay (/oms-wan/v2/snapshot)
      const relayDir = makeTempHome();
      const authToken = "tok_chief_snap_test_secret";
      const roomId = "room_chief_snap_1234567890abcdef";
      const pairSecretHex = crypto.randomBytes(32).toString("hex");
      const relay = startBunWanRelayServer({
        host: "127.0.0.1",
        port: 0,
        authToken,
        storageDir: path.join(relayDir, "mailbox"),
      });
      try {
        const snapshotPayload = await hub.buildCloudSnapshotPayload();
        expect(snapshotPayload.v).toBe(1);
        const envelope = sealMailboxEnvelope({
          pairSecretHex,
          wanRoomId: roomId,
          senderRole: "host",
          clientMsgId: "chief_snap_test_1",
          category: "chief_snapshot",
          priority: "normal",
          payload: snapshotPayload,
        });

        const unauth = await fetch(`http://127.0.0.1:${relay.port}/oms-wan/v2/snapshot?room=${roomId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ envelope }),
        });
        expect(unauth.status).toBe(401);

        const putRes = await fetch(`http://127.0.0.1:${relay.port}/oms-wan/v2/snapshot?room=${roomId}`, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${authToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ envelope }),
        });
        expect(putRes.status).toBe(200);
        const putJson = (await putRes.json()) as any;
        expect(putJson.ok).toBe(true);
        expect(putJson.updatedAtMs).toBeGreaterThan(0);

        const getRes = await fetch(`http://127.0.0.1:${relay.port}/oms-wan/v2/snapshot?room=${roomId}`, {
          headers: { Authorization: `Bearer ${authToken}` },
        });
        expect(getRes.status).toBe(200);
        const getJson = (await getRes.json()) as any;
        expect(getJson.ok).toBe(true);
        expect(getJson.envelope.category).toBe("chief_snapshot");
        const opened = openMailboxEnvelope({
          pairSecretHex,
          wanRoomId: roomId,
          expectedSenderRole: "host",
          envelope: getJson.envelope,
        });
        expect((opened.schedule as any).today[0].title).toBe("架构评审会");
        expect((opened.radar as any).items[0].id).toBe("Qwen/Qwen4-35B-A3B");
        expect(opened.drive).toBeDefined();
      } finally {
        relay.stop(true);
      }

      // 6. Google Drive radar & search + proactive dismiss tools
      const driveDailyRes = await hub.executeTool("chief_drive_radar", { dryRun: true });
      expect(driveDailyRes.ok).toBe(true);
      expect(driveDailyRes.markdown).toContain("RSI");

      const driveSearchRes = await hub.executeTool("chief_drive_search", { query: "递归自我改进" });
      expect(driveSearchRes.ok).toBe(true);
      expect((driveSearchRes.data?.hits as any[])?.length).toBeGreaterThan(0);

      const dismissRes = await hub.executeTool("chief_proactive_dismiss", {
        cardId: "meeting:ev1:pre_90m",
        meetingEventKey: "ev1",
      });
      expect(dismissRes.ok).toBe(true);
    } finally {
      hub.dispose();
      mail.dispose();
    }
  });
});
