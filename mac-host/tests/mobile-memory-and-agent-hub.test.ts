import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { MobileMemoryMirror } from "../src/memory/mobile-memory-mirror.js";
import { AgentSessionHub, type SpawnedCliSpec } from "../src/agent/agent-session-hub.js";
import { OmsIpcClient } from "../src/daemon/ipc-client.js";

describe("Milestone 2 & 3: MobileMemoryMirror + AgentSessionHub", () => {
  test("3-tier memory mirror indexes non-incognito chats in FTS5, skips incognito, and promotes safely to Vault", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-mem-test-"));
    const vaultRoot = path.join(tmpDir, "vault");
    fs.mkdirSync(vaultRoot, { recursive: true });

    const mirror = new MobileMemoryMirror({
      omsHomeDir: path.join(tmpDir, "oms"),
      vaultRootOverride: vaultRoot,
    });

    try {
      const syncRes = mirror.syncBatch({
        threads: [
          {
            threadId: "t_public",
            title: "咫尺双擎路由架构讨论",
            pinned: true,
            incognito: false,
            createdAtMs: 1000,
            updatedAtMs: 2000,
          },
          {
            threadId: "t_secret",
            title: "无痕私密提问",
            pinned: false,
            incognito: true,
            createdAtMs: 1500,
            updatedAtMs: 2500,
          },
        ],
        messages: [
          {
            messageId: "m_1",
            threadId: "t_public",
            role: "assistant",
            content: "我们采用 Shadowsocks-2022 免 TUN 本地网关与 GPT-6.2 Responses API。",
            createdAtMs: 2000,
          },
          {
            messageId: "m_secret",
            threadId: "t_secret",
            role: "user",
            content: "这条无痕记录绝不能写入数据库",
            createdAtMs: 2500,
          },
        ],
        workingMemoryItems: ["正在推进咫尺 v2.0 双脑协同架构", "偏好按需工具化召回避免日常串戏"],
        syncedAtMs: 3000,
      });

      expect(syncRes.syncedThreads).toBe(1);
      expect(syncRes.syncedMessages).toBe(1);
      expect(mirror.loadWorkingMemory()).toHaveLength(2);

      // Promote a Botanical Specimen card twice to verify collision-free non-overwriting filenames
      const firstPromote = mirror.promoteToVault({
        itemId: "spec_1",
        kind: "botanical_specimen",
        title: "染井吉野樱",
        slugHint: "prunus_yedoensis",
        markdownContent: "# 🌿 染井吉野樱\n\n蔷薇科李属代表性春季花卉。",
        jpegBase64: Buffer.from("fake-jpeg-bytes").toString("base64"),
        createdAtMs: Date.parse("2026-11-20T10:00:00Z"),
      });
      expect(firstPromote.ok).toBe(true);
      expect(fs.existsSync(firstPromote.savedNotePath)).toBe(true);
      expect(firstPromote.savedImagePath && fs.existsSync(firstPromote.savedImagePath)).toBe(true);

      const secondPromote = mirror.promoteToVault({
        itemId: "spec_2",
        kind: "botanical_specimen",
        title: "染井吉野樱",
        slugHint: "prunus_yedoensis",
        markdownContent: "# 🌿 染井吉野樱（第二株标本）",
        createdAtMs: Date.parse("2026-11-20T10:00:00Z"),
      });
      expect(secondPromote.savedNotePath).not.toBe(firstPromote.savedNotePath);
      expect(fs.readFileSync(firstPromote.savedNotePath, "utf8")).toContain("代表性春季花卉");

      // Search both FTS5 mobile chat and promoted Vault note
      const chatSearch = mirror.searchContext("Shadowsocks", 5);
      expect(chatSearch.hits.some((h) => h.source === "mobile_chat" && h.pathOrRef === "thread:t_public")).toBe(true);

      const secretSearch = mirror.searchContext("无痕记录", 5);
      expect(secretSearch.hits).toHaveLength(0);

      const vaultSearch = mirror.searchContext("蔷薇科", 5);
      expect(vaultSearch.hits.some((h) => h.source === "vault")).toBe(true);
    } finally {
      mirror.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("AgentSessionHub discovers Codex & Antigravity desktop trajectories and resumes sessions via CLI stream-json", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-agent-hub-"));
    const codexDir = path.join(tmpDir, "codex_sessions", "2026", "11", "20");
    const agyConvDir = path.join(tmpDir, "agy_brain", "conv-uuid-1234", ".system_generated", "logs");
    const workspaceDir = path.join(tmpDir, "workspace");
    fs.mkdirSync(codexDir, { recursive: true });
    fs.mkdirSync(agyConvDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });

    // 1. Seed a real-format Codex rollout JSONL
    const codexRollout = path.join(codexDir, "rollout-2026-11-20T09-00-00-019aa111-2222-7333-8444-555566667777.jsonl");
    fs.writeFileSync(
      codexRollout,
      [
        JSON.stringify({
          timestamp: "2026-11-20T01:00:00Z",
          type: "session_meta",
          payload: { id: "019aa111-2222-7333-8444-555566667777", cwd: workspaceDir },
        }),
        JSON.stringify({
          timestamp: "2026-11-20T01:00:01Z",
          type: "event_msg",
          payload: { type: "user_message", message: "检查重构后的代理网关延迟选路逻辑" },
        }),
        JSON.stringify({
          timestamp: "2026-11-20T01:00:05Z",
          type: "event_msg",
          payload: { type: "agent_message", message: "已完成美国与新加坡节点并发 TCP 测速验证。" },
        }),
      ].join("\n") + "\n",
      "utf8"
    );

    // 2. Seed a real-format Antigravity transcript JSONL
    fs.writeFileSync(
      path.join(agyConvDir, "transcript.jsonl"),
      [
        JSON.stringify({
          step_index: 1,
          type: "USER_INPUT",
          created_at: "2026-11-20T01:10:00Z",
          content: `Command Working Directory: ${workspaceDir}\n<USER_REQUEST>设计咫尺 v2.0 工程方案</USER_REQUEST>`,
        }),
        JSON.stringify({
          step_index: 2,
          type: "PLANNER_RESPONSE",
          created_at: "2026-11-20T01:11:00Z",
          thinking: "梳理四阶段里程碑与双擎模型矩阵",
          tool_calls: [{ name: "write_file" }],
          content: "工程设计方案已生成完毕。",
        }),
      ].join("\n") + "\n",
      "utf8"
    );

    const spawnedSpecs: SpawnedCliSpec[] = [];
    const hub = new AgentSessionHub({
      omsHomeDir: path.join(tmpDir, "oms"),
      codexSessionsDir: path.join(tmpDir, "codex_sessions"),
      agyBrainDir: path.join(tmpDir, "agy_brain"),
      defaultWorkspacePath: workspaceDir,
      cliSpawner: (spec) => {
        spawnedSpecs.push(spec);
        const emitter = new EventEmitter() as ChildProcess;
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        (emitter as any).stdout = stdout;
        (emitter as any).stderr = stderr;
        (emitter as any).kill = () => true;

        queueMicrotask(() => {
          if (spec.command === "codex") {
            stdout.write(
              JSON.stringify({
                type: "item.completed",
                item: { type: "agent_message", text: "已按你的追问补充单元测试并通过。" },
              }) + "\n"
            );
          } else {
            stdout.write(
              JSON.stringify({
                type: "PLANNER_RESPONSE",
                conversation_id: "conv-uuid-1234",
                content: "Antigravity 已接续完成修改。",
              }) + "\n"
            );
          }
          stdout.end();
          emitter.emit("close", 0);
        });
        return emitter;
      },
    });

    try {
      const sessions = hub.listSessions();
      expect(sessions.some((s) => s.backend === "codex" && s.sessionId === "019aa111-2222-7333-8444-555566667777")).toBe(true);
      expect(sessions.some((s) => s.backend === "agy" && s.sessionId === "conv-uuid-1234")).toBe(true);

      const catalog = hub.getWorkspaceCatalog();
      expect(catalog.projects.some((p) => p.projectPath === workspaceDir && p.sessionCount >= 2)).toBe(true);

      const agyDetail = hub.getSessionDetail("agy", "conv-uuid-1234");
      expect(agyDetail.session.title).toContain("设计咫尺 v2.0 工程方案");
      expect(agyDetail.steps.some((st) => st.kind === "tool" && st.detail.includes("write_file"))).toBe(true);

      const events: any[] = [];
      hub.on("session_event", (e) => events.push(e));

      // Resume existing Codex session
      hub.continueSession({
        clientRequestId: "req_1",
        backend: "codex",
        sessionId: "019aa111-2222-7333-8444-555566667777",
        prompt: "再加一个超时边界用例",
      });

      // Age the target out of the rolling catalog and resume it via history.
      const transcript = path.join(agyConvDir, "transcript.jsonl");
      fs.writeFileSync(transcript, JSON.stringify({
        type: "USER_INPUT", content: `<user_information>Command Working Directory: ${workspaceDir}</user_information><USER_REQUEST>旧项目接续</USER_REQUEST>`,
      }));
      fs.utimesSync(transcript, 1, 1);
      fs.mkdirSync(path.join(tmpDir, "conversations"));
      fs.writeFileSync(path.join(tmpDir, "conversations", "conv-uuid-1234.db"), "");
      for (let i = 0; i < 41; i++) {
        const logs = path.join(tmpDir, "agy_brain", "recent-" + i, ".system_generated", "logs");
        fs.mkdirSync(logs, { recursive: true });
        fs.writeFileSync(path.join(logs, "transcript.jsonl"), JSON.stringify({ type: "USER_INPUT", content: "新会话" }));
      }
      expect(hub.listSessions(96).some(s => s.sessionId === "conv-uuid-1234")).toBe(false);
      const history = hub.listAgyHistory("旧项目接续");
      expect(history.total).toBe(1);
      const target = history.sessions[0]!;
      expect(target.canContinue).toBe(true);
      expect(target.workspacePath).toBe(workspaceDir);
      expect(hub.listAgyHistory("recent-0").sessions[0]?.canContinue).toBe(false);
      hub.continueSession({
        clientRequestId: "req_2",
        backend: target.backend,
        sessionId: target.sessionId,
        workspacePath: target.workspacePath,
        prompt: "同步检查一下类型定义",
      });

      await new Promise((r) => setTimeout(r, 40));

      expect(spawnedSpecs).toHaveLength(2);
      expect(spawnedSpecs[0].command).toBe("codex");
      expect(spawnedSpecs[0].args).toEqual([
        "exec",
        "resume",
        "019aa111-2222-7333-8444-555566667777",
        "--skip-git-repo-check",
        "--json",
        "再加一个超时边界用例",
      ]);
      expect(spawnedSpecs[1].command).toBe("agy");
      expect(spawnedSpecs[1].cwd).toBe(workspaceDir);
      expect(spawnedSpecs[1].args).toEqual([
        "--conversation",
        "conv-uuid-1234",
        "--print",
        "同步检查一下类型定义",
        "--output-format",
        "stream-json",
      ]);
      expect(events.some((e) => e.backend === "codex" && e.status === "completed")).toBe(true);
      expect(events.some((e) => e.backend === "agy" && e.status === "completed")).toBe(true);
    } finally {
      hub.stopAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("AgentSessionHub safely parses oversized multi-MB rollout JSONL via bounded head+tail slices and OmsIpcClient fails fast on socket EOF", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-large-jsonl-"));
    const codexDir = path.join(tmpDir, "codex_sessions", "2026", "05", "26");
    const workspaceDir = path.join(tmpDir, "workspace");
    const omsHome = path.join(tmpDir, "oms");
    fs.mkdirSync(codexDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(path.join(omsHome, "run"), { recursive: true });

    const rolloutPath = path.join(
      codexDir,
      "rollout-2026-05-26T13-07-07-019e62ad-f37c-72c1-8446-7aa6d9bd6508.jsonl"
    );
    const fd = fs.openSync(rolloutPath, "w");
    try {
      fs.writeSync(
        fd,
        JSON.stringify({
          timestamp: "2026-05-26T05:07:07Z",
          type: "session_meta",
          payload: { id: "019e62ad-f37c-72c1-8446-7aa6d9bd6508", cwd: workspaceDir },
        }) + "\n"
      );
      fs.writeSync(
        fd,
        JSON.stringify({
          timestamp: "2026-05-26T05:07:08Z",
          type: "event_msg",
          payload: { type: "user_message", message: "超长历史会话首条标题验证" },
        }) + "\n"
      );
      // Write ~3 MB of middle tool output lines so both summary (768 KB) and detail (2 MB) hit bounded head+tail path
      const fillerLine =
        JSON.stringify({
          timestamp: "2026-08-01T00:00:00Z",
          type: "response_item",
          payload: { type: "function_call", name: "shell", arguments: "x".repeat(4096) },
        }) + "\n";
      for (let i = 0; i < 750; i++) {
        fs.writeSync(fd, fillerLine);
      }
      fs.writeSync(
        fd,
        JSON.stringify({
          timestamp: "2026-11-20T11:48:00Z",
          type: "event_msg",
          payload: { type: "agent_message", message: "尾部最新回复摘要已成功提取" },
        }) + "\n"
      );
    } finally {
      fs.closeSync(fd);
    }

    const hub = new AgentSessionHub({
      omsHomeDir: omsHome,
      codexSessionsDir: path.join(tmpDir, "codex_sessions"),
      agyBrainDir: path.join(tmpDir, "agy_brain"),
      defaultWorkspacePath: workspaceDir,
    });

    const sockPath = path.join(omsHome, "run", "omsd.sock");
    let dropNextRequest = false;
    const dummyServer = net.createServer((sock) => {
      sock.on("data", () => {
        if (dropNextRequest) {
          sock.destroy();
        }
      });
    });
    await new Promise<void>((resolve) => dummyServer.listen(sockPath, resolve));

    try {
      const list = hub.listSessions();
      const found = list.find((s) => s.sessionId === "019e62ad-f37c-72c1-8446-7aa6d9bd6508");
      expect(found).toBeDefined();
      expect(found?.title).toContain("超长历史会话首条标题验证");
      expect(found?.lastSummary).toContain("尾部最新回复摘要已成功提取");

      const detail = hub.getSessionDetail("codex", "019e62ad-f37c-72c1-8446-7aa6d9bd6508");
      expect(detail.session.title).toContain("超长历史会话首条标题验证");
      expect(detail.steps.some((st) => st.detail.includes("尾部最新回复摘要已成功提取"))).toBe(true);

      // Verify OmsIpcClient rejects immediately on abrupt server EOF instead of waiting 30s
      dropNextRequest = true;
      const ipc = new OmsIpcClient(omsHome);
      const t0 = performance.now();
      await expect(ipc.call("phone_presence_status", {}, 15_000)).rejects.toThrow(
        /closed unexpectedly|ECONNRESET/i
      );
      expect(performance.now() - t0).toBeLessThan(1500);
    } finally {
      hub.stopAll();
      await new Promise<void>((resolve) => dummyServer.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("AgentSessionHub enriches titles/projects from Codex & Antigravity SQLite DBs, blocks regex path pollution, and extracts quotas", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-sqlite-meta-"));
    const codexRoot = path.join(tmpDir, "codex");
    const codexSessions = path.join(codexRoot, "sessions", "2026", "11", "20");
    const agyRoot = path.join(tmpDir, "antigravity");
    const agyBrain = path.join(agyRoot, "brain");
    const projDir = path.join(tmpDir, "ai_research");
    const omsHome = path.join(tmpDir, "oms");
    fs.mkdirSync(codexSessions, { recursive: true });
    fs.mkdirSync(path.join(agyBrain, "conv-agy-001", ".system_generated", "logs"), { recursive: true });
    fs.mkdirSync(projDir, { recursive: true });
    fs.mkdirSync(omsHome, { recursive: true });

    // 1. Seed Codex `state_5.sqlite` + rollout with `token_count.rate_limits`
    const { Database } = require("bun:sqlite");
    const cdb = new Database(path.join(codexRoot, "state_5.sqlite"));
    cdb.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE project_roots (project_id TEXT NOT NULL, path TEXT NOT NULL);
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        name TEXT,
        title TEXT,
        cwd TEXT,
        preview TEXT,
        updated_at INTEGER,
        archived INTEGER DEFAULT 0,
        agent_role TEXT DEFAULT ''
      );
    `);
    cdb.run("INSERT INTO projects VALUES (?, ?)", ["p1", "AI调研分析"]);
    cdb.run("INSERT INTO project_roots VALUES (?, ?)", ["p1", projDir]);
    cdb.run("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
      "01a1f8c8-bb49-7b10-bcd3-3c74e878f6f0",
      "学习笔记卡片",
      "原始长提示词",
      projDir,
      "预览文本",
      1795178000,
      0,
      "",
    ]);
    cdb.close();

    const quotaResetSeconds = Math.floor(Date.now() / 1000) + 3600;
    fs.writeFileSync(
      path.join(codexSessions, "rollout-2026-11-20T19-47-47-01a1f8c8-bb49-7b10-bcd3-3c74e878f6f0.jsonl"),
      [
        JSON.stringify({ timestamp: "2026-11-20T11:47:47Z", type: "session_meta", payload: { id: "01a1f8c8-bb49-7b10-bcd3-3c74e878f6f0", cwd: projDir } }),
        JSON.stringify({ timestamp: "2026-11-20T11:48:00Z", type: "turn_context", payload: { model: "gpt-5.4", cwd: projDir } }),
        JSON.stringify({
          timestamp: new Date().toISOString(),
          type: "event_msg",
          payload: {
            type: "token_count",
            rate_limits: {
              plan_type: "prolite",
              primary: { used_percent: 82, window_minutes: 10080, resets_at: quotaResetSeconds },
              secondary: null,
            },
          },
        }),
      ].join("\n") + "\n"
    );

    // 2. Seed Antigravity `conversation_summaries.db` + transcript containing regex-like source code output
    const adb = new Database(path.join(agyRoot, "conversation_summaries.db"));
    adb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        preview TEXT NOT NULL,
        workspace_uris TEXT NOT NULL,
        status TEXT NOT NULL,
        nesting_depth INTEGER NOT NULL DEFAULT 0,
        killed NUMERIC NOT NULL DEFAULT 0,
        last_modified_time DATETIME NOT NULL
      );
    `);
    adb.run("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
      "conv-agy-001",
      "OMS App Redesign Proposal",
      "Preview",
      JSON.stringify([`file://${projDir}`]),
      "CASCADE_RUN_STATUS_IDLE",
      0,
      0,
      "2026-11-20 12:15:33+00:00",
    ]);
    // Push the original project beyond the old 140-row SQL limit. A history
    // entry needs local backing, not just a stale row in the summary table.
    const conversations = path.join(agyRoot, "conversations");
    fs.mkdirSync(conversations);
    fs.writeFileSync(path.join(conversations, "conv-agy-001.db"), "");
    adb.transaction(() => {
      for (let i = 0; i < 155; i++) {
        const id = `other-${i}`;
        adb.run("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
          id, "Other project", "", JSON.stringify([`file://${tmpDir}`]), "IDLE",
          i === 152 ? 1 : 0, i === 153 ? 1 : 0, "2026-11-21 12:15:33+00:00",
        ]);
        if (i !== 154) fs.writeFileSync(path.join(conversations, id + ".db"), "");
      }
    })();
    adb.close();

    fs.writeFileSync(
      path.join(agyBrain, "conv-agy-001", ".system_generated", "logs", "transcript.jsonl"),
      [
        JSON.stringify({
          type: "GENERIC",
          created_at: "2026-11-20T12:10:00Z",
          content: "read_file output: content.match(/Command Working Directory:\\s*([^\\n<]+)/)",
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          created_at: "2026-11-20T12:15:00Z",
          model: "Gemini 4 Neon (High)",
          input_tokens: 1000,
          cache_read_tokens: 9000,
          output_tokens: 2000,
          content: "已完成体验升级。",
        }),
      ].join("\n") + "\n"
    );

    const hub = new AgentSessionHub({
      omsHomeDir: omsHome,
      codexSessionsDir: path.join(codexRoot, "sessions"),
      agyBrainDir: agyBrain,
      defaultWorkspacePath: tmpDir,
    });

    try {
      const cat = hub.getWorkspaceCatalog(20);
      const codexSess = cat.sessions.find((s) => s.backend === "codex");
      const agySess = cat.sessions.find((s) => s.backend === "agy");

      expect(codexSess?.title).toBe("学习笔记卡片");
      expect(codexSess?.projectDisplayName).toBe("AI调研分析");
      expect(agySess?.title).toBe("OMS App Redesign Proposal");
      expect(agySess?.workspacePath).toBe(projDir);
      expect(agySess?.projectDisplayName).toBe("AI调研分析");

      const first = hub.listAgyHistory();
      expect(first.total).toBe(153);
      expect(first.sessions).toHaveLength(30);
      const rows = [];
      for (let i = 0; i < first.total; i += 30) rows.push(...hub.listAgyHistory("", i).sessions);
      expect(new Set(rows.map(s => s.sessionId)).size).toBe(first.total);
      expect(rows.some(s => ["other-152", "other-153", "other-154"].includes(s.sessionId))).toBe(false);
      expect(hub.listAgyHistory("AI_RESEARCH").sessions[0]?.sessionId).toBe("conv-agy-001");
      expect(hub.listAgyHistory("redesign").sessions[0]?.canContinue).toBe(true);
      expect(hub.listAgyHistory("other project", 150).sessions).toHaveLength(2);
      expect(hub.listAgyHistory("missing-project").total).toBe(0);
      expect(hub.getSessionDetail("agy", "other-151").session.workspacePath).toBe(tmpDir);
      expect(hub.getSessionDetail("agy", "conv-agy-001").session.title).toBe("OMS App Redesign Proposal");
      expect(() => hub.continueSession({
        backend: "agy", sessionId: "conv-agy-001", clientRequestId: "gone",
        prompt: "test", workspacePath: path.join(tmpDir, "gone"),
      })).toThrow("目录已不可用");

      expect(cat.quotas?.codex.available).toBe(true);
      expect(cat.quotas?.codex.planLabel).toBe("Pro Lite");
      expect(cat.quotas?.codex.windows[0]?.remainingPercent).toBe(18);
      expect(cat.quotas?.codex.windows[0]?.resetsAtMs).toBe(quotaResetSeconds * 1000);
      expect(cat.quotas?.agy.activeModel).toBe("Gemini 4 Neon (High)");
    } finally {
      hub.stopAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("Codex response_item history, step compaction, active-writer in-place queue handoff (no fork), and Antigravity Desktop<->CLI sync", async () => {
    const { Database } = await import("bun:sqlite");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-hub-v32-"));
    const omsHome = path.join(tmpDir, "oms");
    const codexRoot = path.join(tmpDir, "codex");
    const codexSessDir = path.join(codexRoot, "sessions", "2026", "11", "20");
    const agyDesktopRoot = path.join(tmpDir, "agy_desktop");
    const agyDesktopBrain = path.join(agyDesktopRoot, "brain");
    const agyDesktopConv = path.join(agyDesktopRoot, "conversations");
    const agyCliRoot = path.join(tmpDir, "agy_cli");
    const projDir = path.join(tmpDir, "work_repo");

    for (const d of [omsHome, codexSessDir, agyDesktopBrain, agyDesktopConv, agyCliRoot, projDir]) {
      fs.mkdirSync(d, { recursive: true });
    }

    // 1. Seed Codex rollout using `response_item` user/assistant messages + 30 tool calls (verifying history isn't evicted!)
    const rolloutFile = path.join(codexSessDir, "rollout-019e-codex-locked.jsonl");
    const rolloutLines: string[] = [
      JSON.stringify({ type: "session_meta", payload: { id: "019e-codex-locked", cwd: projDir } }),
      JSON.stringify({
        type: "response_item",
        timestamp: "2026-11-20T10:00:00Z",
        payload: { type: "message", role: "user", content: [{ type: "input_text", text: "第一轮桌面端提问：分析订单模块" }] },
      }),
      JSON.stringify({
        type: "response_item",
        timestamp: "2026-11-20T10:00:05Z",
        payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "第一轮回复：已完成订单模块梳理。" }] },
      }),
    ];
    for (let i = 0; i < 35; i++) {
      rolloutLines.push(
        JSON.stringify({
          type: "response_item",
          timestamp: "2026-11-20T10:01:00Z",
          payload: { type: "function_call", name: `read_file_${i}`, arguments: "{}" },
        })
      );
    }
    rolloutLines.push(
      JSON.stringify({
        type: "response_item",
        timestamp: "2026-11-20T10:02:00Z",
        payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "第二轮回复：共检查 35 个文件。" }] },
      })
    );
    fs.writeFileSync(rolloutFile, rolloutLines.join("\n") + "\n");

    // Seed Codex state_5.sqlite + .codex-global-state.json so Desktop metadata & sidebar project sync can be verified
    const cdb = new Database(path.join(codexRoot, "state_5.sqlite"));
    cdb.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE project_roots (project_id TEXT NOT NULL, path TEXT NOT NULL);
      CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, cwd TEXT, source TEXT, thread_source TEXT, originator TEXT, project_id TEXT, preview TEXT, updated_at INTEGER, archived INTEGER DEFAULT 0, agent_role TEXT);
    `);
    cdb.run("INSERT INTO projects VALUES ('proj_work', '核心业务库')");
    cdb.run("INSERT INTO project_roots VALUES ('proj_work', ?)", [projDir]);
    cdb.run("INSERT INTO threads VALUES ('019e-codex-locked', '订单模块分析', '', ?, 'exec', NULL, NULL, NULL, '', 1795180000, 0, NULL)", [projDir]);
    cdb.close();

    fs.writeFileSync(
      path.join(codexRoot, ".codex-global-state.json"),
      JSON.stringify({
        "local-projects": {
          "local-proj-work-001": {
            id: "local-proj-work-001",
            name: "核心业务库",
            rootPaths: [projDir],
          },
        },
        "thread-project-assignments": {},
        "thread-project-membership-host-ids": {},
      }),
      "utf8"
    );

    // 2. Seed Antigravity Desktop `.db` + `brain` conversation (`conv-desktop-99`)
    const ddb = new Database(path.join(agyDesktopConv, "conv-desktop-99.db"));
    ddb.exec("CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY); INSERT INTO trajectory_meta VALUES ('conv-desktop-99');");
    ddb.close();
    const dLogs = path.join(agyDesktopBrain, "conv-desktop-99", ".system_generated", "logs");
    fs.mkdirSync(dLogs, { recursive: true });
    fs.writeFileSync(
      path.join(dLogs, "transcript.jsonl"),
      JSON.stringify({
        type: "USER_INPUT",
        created_at: "2026-11-20T11:00:00Z",
        content: `<user_information>\nCommand Working Directory: ${projDir}\n</user_information>\n<USER_REQUEST>桌面端 Antigravity 原始提问</USER_REQUEST>`,
      }) + "\n"
    );

    const rpcMethodsReceived: string[] = [];
    const hub = new AgentSessionHub({
      omsHomeDir: omsHome,
      codexSessionsDir: path.join(codexRoot, "sessions"),
      agyBrainDir: agyDesktopBrain,
      agyCliDir: agyCliRoot,
      defaultWorkspacePath: projDir,
      appServerSpawner: () => {
        const emitter = new EventEmitter() as ChildProcess;
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        (emitter as any).stdin = stdin;
        (emitter as any).stdout = stdout;
        (emitter as any).stderr = stderr;
        (emitter as any).kill = () => {
          stdout.end();
          emitter.emit("close", 0);
          return true;
        };

        let buf = "";
        stdin.on("data", (chunk: Buffer) => {
          buf += chunk.toString("utf8");
          const lines = buf.split("\n");
          buf = lines.pop() || "";
          for (const l of lines) {
            if (!l.trim()) continue;
            const req = JSON.parse(l);
            if (req.method) rpcMethodsReceived.push(req.method);
            if (req.method === "initialize") {
              expect(req.params?.clientInfo?.name).toBe("vscode");
              stdout.write(JSON.stringify({ id: req.id, result: {} }) + "\n");
            } else if (req.method === "thread/resume") {
              // Simulate Codex Desktop active writer lock (-32600)!
              stdout.write(
                JSON.stringify({
                  id: req.id,
                  error: { code: -32600, message: "thread 019e-codex-locked already has an active writer" },
                }) + "\n"
              );
            } else if (req.method === "thread/queue/add") {
              stdout.write(
                JSON.stringify({
                  id: req.id,
                  result: { queuedSubmission: { id: "queued-sub-001" } },
                }) + "\n"
              );
              setTimeout(() => {
                fs.appendFileSync(
                  rolloutFile,
                  [
                    JSON.stringify({
                      type: "event_msg",
                      payload: { type: "agent_message", message: "已在原会话队列无缝接续完成修改！" },
                    }),
                    JSON.stringify({
                      type: "event_msg",
                      payload: { type: "task_complete", last_agent_message: "已在原会话队列无缝接续完成修改！" },
                    }),
                  ].join("\n") + "\n"
                );
              }, 120);
            }
          }
        });
        return emitter;
      },
    });

    try {
      // Verify 3a: Codex response_item messages & compaction
      const codexDetail = hub.getSessionDetail("codex", "019e-codex-locked");
      expect(codexDetail.steps.some((s) => s.kind === "user" && s.detail.includes("第一轮桌面端提问"))).toBe(true);
      expect(codexDetail.steps.some((s) => s.kind === "assistant" && s.detail.includes("第一轮回复"))).toBe(true);
      expect(codexDetail.steps.some((s) => s.kind === "assistant" && s.detail.includes("第二轮回复"))).toBe(true);
      expect(codexDetail.steps.some((s) => s.title === "已折叠早期步骤")).toBe(true);

      // Verify 3b & 3c (Codex): Resume locked desktop thread -> queues onto same thread WITHOUT `thread/fork`!
      const streamEvents: any[] = [];
      hub.on("session_event", (ev) => streamEvents.push(ev));

      hub.continueSession({
        clientRequestId: "req_lock_test",
        backend: "codex",
        sessionId: "019e-codex-locked",
        prompt: "继续生成小红书配图",
        workspacePath: projDir,
      });

      await new Promise((r) => setTimeout(r, 650));
      expect(rpcMethodsReceived).toContain("thread/resume");
      expect(rpcMethodsReceived).toContain("thread/queue/add");
      expect(rpcMethodsReceived).not.toContain("thread/fork");
      expect(streamEvents.some((e) => e.sessionId === "019e-codex-locked" && e.status === "completed")).toBe(true);

      const sameSessionDetail = hub.getSessionDetail("codex", "019e-codex-locked");
      expect(sameSessionDetail.session.sessionId).toBe("019e-codex-locked");
      expect(sameSessionDetail.session.title).toBe("订单模块分析");
      expect(sameSessionDetail.session.title).not.toContain("手机接续");
      expect(sameSessionDetail.steps.some((s) => s.detail.includes("已在原会话队列无缝接续完成修改"))).toBe(true);

      const checkDb = new Database(path.join(codexRoot, "state_5.sqlite"), { readonly: true });
      const row = checkDb
        .query("SELECT source, thread_source, originator, name, project_id FROM threads WHERE id = '019e-codex-locked'")
        .get() as any;
      checkDb.close();
      expect(row?.source).toBe("vscode");
      expect(row?.thread_source).toBe("user");
      expect(row?.originator).toBe("Codex Desktop");
      expect(row?.name).toBe("订单模块分析");
      expect(row?.project_id).toBe("proj_work");

      const globalState = JSON.parse(fs.readFileSync(path.join(codexRoot, ".codex-global-state.json"), "utf8"));
      expect(globalState["thread-project-assignments"]?.["019e-codex-locked"]).toEqual({
        projectKind: "local",
        projectId: "local-proj-work-001",
      });
      expect(globalState["thread-project-membership-host-ids"]?.["019e-codex-locked"]).toBe("local");

      // Verify 3b & 3c (Antigravity): Desktop -> CLI snapshot before resume, and CLI -> Desktop sync after new conversation!
      hub.prepareAgySessionForCliResume("conv-desktop-99");
      expect(fs.existsSync(path.join(agyCliRoot, "conversations", "conv-desktop-99.db"))).toBe(true);
      expect(fs.existsSync(path.join(agyCliRoot, "brain", "conv-desktop-99", ".system_generated", "logs", "transcript.jsonl"))).toBe(true);

      // Simulate `agy` creating a brand-new conversation `conv-mobile-new-77` in `agy_cli`
      const startedMs = Date.now();
      fs.mkdirSync(path.join(agyCliRoot, "conversations"), { recursive: true });
      const newCliDb = new Database(path.join(agyCliRoot, "conversations", "conv-mobile-new-77.db"));
      newCliDb.exec("CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY); INSERT INTO trajectory_meta VALUES ('conv-mobile-new-77');");
      newCliDb.close();
      const newCliLogs = path.join(agyCliRoot, "brain", "conv-mobile-new-77", ".system_generated", "logs");
      fs.mkdirSync(newCliLogs, { recursive: true });
      fs.writeFileSync(path.join(newCliLogs, "transcript.jsonl"), JSON.stringify({ type: "USER_INPUT", content: "<USER_REQUEST>手机新建 Antigravity 会话</USER_REQUEST>" }) + "\n");

      const syncedUuid = hub.syncAgyCliSessionToDesktop("pending_1234", startedMs, projDir, "手机新建会话");
      expect(syncedUuid).toBe("conv-mobile-new-77");
      expect(fs.existsSync(path.join(agyDesktopConv, "conv-mobile-new-77.db"))).toBe(true);
      expect(fs.existsSync(path.join(agyDesktopBrain, "conv-mobile-new-77", ".system_generated", "logs", "transcript.jsonl"))).toBe(true);
      expect(fs.existsSync(path.join(agyCliRoot, "conversations", "conv-mobile-new-77.db"))).toBe(false);
    } finally {
      hub.stopAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("Desktop visibility regression: unregistered workspace auto-project creation, Antigravity metadata/pbtxt/CLI-duplicate cleanup, lock-safe fork, and structured stream-json parsing", async () => {
    const { Database } = await import("bun:sqlite");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-desktop-vis-"));
    const omsHome = path.join(tmpDir, "oms");
    const codexRoot = path.join(tmpDir, "codex");
    const codexSessDir = path.join(codexRoot, "sessions", "2026", "11", "22");
    const geminiRoot = path.join(tmpDir, "gemini");
    const agyDesktopRoot = path.join(geminiRoot, "antigravity");
    const agyDesktopBrain = path.join(agyDesktopRoot, "brain");
    const agyDesktopConv = path.join(agyDesktopRoot, "conversations");
    const agyDesktopAnn = path.join(agyDesktopRoot, "annotations");
    const agyCliRoot = path.join(geminiRoot, "antigravity-cli");
    const unregisteredRepo = path.join(tmpDir, "x_project", "poem");

    for (const d of [
      omsHome,
      codexSessDir,
      agyDesktopBrain,
      agyDesktopConv,
      agyDesktopAnn,
      path.join(agyCliRoot, "conversations"),
      unregisteredRepo,
      path.join(unregisteredRepo, ".git"),
    ]) {
      fs.mkdirSync(d, { recursive: true });
    }

    // 1. Seed Codex `state_5.sqlite` where `originator` is `'vscode'` and `poem` has NO project yet
    const cdb = new Database(path.join(codexRoot, "state_5.sqlite"));
    cdb.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', position INTEGER NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
      CREATE TABLE project_roots (project_id TEXT NOT NULL, position INTEGER NOT NULL, path TEXT NOT NULL);
      CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, cwd TEXT, source TEXT, thread_source TEXT, originator TEXT, project_id TEXT, updated_at INTEGER, archived INTEGER DEFAULT 0, agent_role TEXT);
    `);
    cdb.run(
      "INSERT INTO threads VALUES ('01a1-poem-new', '', '获取最新代码', ?, 'vscode', NULL, 'vscode', NULL, 1795216469, 0, NULL)",
      [unregisteredRepo]
    );
    cdb.close();

    fs.writeFileSync(
      path.join(codexRoot, ".codex-global-state.json"),
      JSON.stringify({
        "electron-renderer-content-owner": "owner123",
        "electron-owner-value:electron-saved-workspace-roots:owner123": [],
        "local-projects": {},
        "project-order": [],
        "thread-project-assignments": {},
        "thread-project-membership-host-ids": {},
      }),
      "utf8"
    );

    const hub = new AgentSessionHub({
      omsHomeDir: omsHome,
      codexSessionsDir: path.join(codexRoot, "sessions"),
      agyBrainDir: agyDesktopBrain,
      agyCliDir: agyCliRoot,
      defaultWorkspacePath: unregisteredRepo,
      cliSpawner: () => {
        const emitter = new EventEmitter() as ChildProcess;
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        (emitter as any).stdout = stdout;
        (emitter as any).stderr = stderr;
        (emitter as any).kill = () => true;
        queueMicrotask(() => {
          stdout.write(
            JSON.stringify({
              type: "assistant",
              conversation_id: "b7a4b44b-5a7c-45e2-866e-fa9ca48acbbb",
              content: [{ type: "text", text: "结构化数组消息已正确提取，完整保留 Markdown 正文！" }],
            }) + "\n"
          );
          stdout.write(
            JSON.stringify({
              type: "RESULT",
              conversation_id: "b7a4b44b-5a7c-45e2-866e-fa9ca48acbbb",
              result: { usage: { output_tokens: 42 } },
            }) + "\n"
          );
          stdout.end();
          emitter.emit("close", 0);
        });
        return emitter;
      },
    });

    try {
      // Test A: Codex unregistered workspace auto-creates project & overwrites originator 'vscode' -> 'Codex Desktop'
      hub.linkCodexThreadToWorkspaceProject("01a1-poem-new", unregisteredRepo, "获取最新代码优化项");
      const verifyCdb = new Database(path.join(codexRoot, "state_5.sqlite"), { readonly: true });
      const createdProj = verifyCdb
        .query("SELECT p.id, p.name, r.path FROM projects p JOIN project_roots r ON p.id = r.project_id")
        .get() as any;
      const updatedThread = verifyCdb
        .query("SELECT originator, thread_source, project_id, name FROM threads WHERE id = '01a1-poem-new'")
        .get() as any;
      verifyCdb.close();

      expect(createdProj?.name).toBe("poem");
      expect(createdProj?.path).toBe(unregisteredRepo);
      expect(updatedThread?.originator).toBe("Codex Desktop");
      expect(updatedThread?.thread_source).toBe("user");
      expect(updatedThread?.project_id).toBe(createdProj?.id);
      expect(updatedThread?.name).toBe("获取最新代码优化项");

      const gs = JSON.parse(fs.readFileSync(path.join(codexRoot, ".codex-global-state.json"), "utf8"));
      expect(gs["electron-owner-value:electron-saved-workspace-roots:owner123"]).toContain(unregisteredRepo);
      expect(gs["thread-project-assignments"]?.["01a1-poem-new"]?.projectKind).toBe("local");

      // Test B: Antigravity new CLI conversation with empty trajectory_metadata_blob & source=0 gets normalized, titled, and CLI duplicate removed
      const newConvId = "b7a4b44b-5a7c-45e2-866e-fa9ca48acbbb";
      const cliDbPath = path.join(agyCliRoot, "conversations", `${newConvId}.db`);
      const cliDb = new Database(cliDbPath);
      cliDb.exec(`
        CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT, trajectory_type INTEGER, source INTEGER);
        CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY);
        INSERT INTO trajectory_meta VALUES ('traj-1', '${newConvId}', 0, 0);
        INSERT INTO trajectory_metadata_blob VALUES ('main', X'');
        INSERT INTO steps VALUES (1), (2), (3);
      `);
      cliDb.close();

      const syncedId = hub.syncAgyCliSessionToDesktop(newConvId, Date.now(), unregisteredRepo, "移动端布局升级方案");
      expect(syncedId).toBe(newConvId);
      expect(fs.existsSync(cliDbPath)).toBe(false);

      const agyProjectsDir = path.join(geminiRoot, "config", "projects");
      const projFiles = fs.readdirSync(agyProjectsDir).filter((f) => f.endsWith(".json"));
      expect(projFiles.length).toBe(1);
      const createdAgyProj = JSON.parse(fs.readFileSync(path.join(agyProjectsDir, projFiles[0]), "utf8"));
      expect(createdAgyProj.name).toBe("poem");

      const desktopDb = new Database(path.join(agyDesktopConv, `${newConvId}.db`), { readonly: true });
      const tm = desktopDb.query("SELECT * FROM trajectory_meta").get() as any;
      const blobRow = desktopDb.query("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get() as any;
      desktopDb.close();
      expect(tm?.trajectory_type).toBe(4);
      expect(tm?.source).toBe(1);
      const blobBuf = Buffer.from(blobRow.data);
      expect(blobBuf.includes(createdAgyProj.id)).toBe(true);
      expect(blobBuf.includes("poem")).toBe(true);

      const pbtxt = fs.readFileSync(path.join(agyDesktopAnn, `${newConvId}.pbtxt`), "utf8");
      expect(pbtxt).toContain('title:"移动端布局升级方案"');

      // Test C: Antigravity idle Desktop conversation held open by language_server merges IN-PLACE on same inode without UUID fork!
      const lockedConvId = "80c08884-6fc4-4b73-8547-b51e68ca1d1d";
      fs.writeFileSync(path.join(agyDesktopAnn, `${lockedConvId}.pbtxt`), 'title:"OMS App Redesign Proposal" last_user_view_time:{seconds:1795000000 nanos:0}', "utf8");
      const origDesktopDbPath = path.join(agyDesktopConv, `${lockedConvId}.db`);
      const origDb = new Database(origDesktopDbPath);
      origDb.exec("PRAGMA journal_mode = WAL; CREATE TABLE steps (idx INTEGER PRIMARY KEY); INSERT INTO steps VALUES (1);");
      origDb.close();
      const origInode = fs.statSync(origDesktopDbPath).ino;

      const resumedCliDbPath = path.join(agyCliRoot, "conversations", `${lockedConvId}.db`);
      const resDb = new Database(resumedCliDbPath);
      resDb.exec(`
        CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT, trajectory_type INTEGER, source INTEGER);
        CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY);
        INSERT INTO trajectory_meta VALUES ('traj-locked', '${lockedConvId}', 4, 17);
        INSERT INTO trajectory_metadata_blob VALUES ('main', X'');
        INSERT INTO steps VALUES (1), (2), (3), (4);
      `);
      resDb.close();

      const heldOpenHub = new AgentSessionHub({
        omsHomeDir: omsHome,
        codexSessionsDir: path.join(codexRoot, "sessions"),
        agyBrainDir: agyDesktopBrain,
        agyCliDir: agyCliRoot,
        defaultWorkspacePath: unregisteredRepo,
        isFileHeldOpenOverride: (p) => p === origDesktopDbPath,
      });

      try {
        const mergedAgyId = heldOpenHub.syncAgyCliSessionToDesktop(lockedConvId, Date.now(), unregisteredRepo, "继续追问");
        expect(mergedAgyId).toBe(lockedConvId);
        expect(fs.statSync(origDesktopDbPath).ino).toBe(origInode);
        expect(fs.existsSync(resumedCliDbPath)).toBe(false);
        const preservedPbtxt = fs.readFileSync(path.join(agyDesktopAnn, `${lockedConvId}.pbtxt`), "utf8");
        expect(preservedPbtxt).toContain('title:"OMS App Redesign Proposal"');
        expect(preservedPbtxt).not.toContain("手机接续");
        const mergedDb = new Database(origDesktopDbPath, { readonly: true });
        expect((mergedDb.query("SELECT count(*) AS c FROM steps").get() as any)?.c).toBe(4);
        expect((mergedDb.query("SELECT cascade_id, source FROM trajectory_meta").get() as any)).toEqual({
          cascade_id: lockedConvId,
          source: 1,
        });
        mergedDb.close();
      } finally {
        heldOpenHub.stopAll();
      }

      // Test D: Structured stream-json content extracts clean text (never `[object Object]`)
      hub.startSession({
        clientRequestId: "req_obj_test",
        backend: "agy",
        prompt: "测试结构化输出",
      });
      await new Promise((r) => setTimeout(r, 40));
      const detail = hub.getSessionDetail("agy", newConvId);
      expect(detail.session.lastSummary).toContain("结构化数组消息已正确提取");
      expect(detail.session.lastSummary).not.toContain("[object Object]");
    } finally {
      hub.stopAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("Four-backend desktop visibility & anti-fork suite: Codex global-state.sqlite, Antigravity RUNNING guard & orphan reconcile, WorkBuddy workbuddy.db bridge & cloud guard, and OpenCode slash-dir & global.dat sync", async () => {
    const { Database } = await import("bun:sqlite");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-four-agent-sync-"));
    const omsHome = path.join(tmpDir, "oms");
    const codexRoot = path.join(tmpDir, "codex");
    const codexSessDir = path.join(codexRoot, "sessions", "2026", "11", "29");
    const geminiRoot = path.join(tmpDir, "gemini");
    const agyDesktopRoot = path.join(geminiRoot, "antigravity");
    const agyDesktopBrain = path.join(agyDesktopRoot, "brain");
    const agyDesktopConv = path.join(agyDesktopRoot, "conversations");
    const agyCliRoot = path.join(geminiRoot, "antigravity-cli");
    const wbDir = path.join(tmpDir, "workbuddy");
    const ocDataDir = path.join(tmpDir, "opencode_data");
    const ocDesktopDir = path.join(tmpDir, "opencode_desktop");
    const wbOrigProject = path.join(tmpDir, "wb_orig_proj");
    const wbNewProject = path.join(tmpDir, "wb_new_proj");
    const ocNewProject = path.join(tmpDir, "oc_new_proj");

    for (const d of [
      omsHome,
      codexSessDir,
      agyDesktopBrain,
      agyDesktopConv,
      path.join(agyCliRoot, "conversations"),
      wbDir,
      ocDataDir,
      ocDesktopDir,
      wbOrigProject,
      wbNewProject,
      ocNewProject,
    ]) {
      fs.mkdirSync(d, { recursive: true });
    }

    // 1. Seed Codex `.codex-global-state.sqlite` + `state_5.sqlite`
    const cStateDb = new Database(path.join(codexRoot, "state_5.sqlite"));
    cStateDb.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', position INTEGER NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
      CREATE TABLE project_roots (project_id TEXT NOT NULL, position INTEGER NOT NULL, path TEXT NOT NULL);
      CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, cwd TEXT, source TEXT, thread_source TEXT, originator TEXT, project_id TEXT, updated_at INTEGER, archived INTEGER DEFAULT 0, agent_role TEXT);
      INSERT INTO threads VALUES ('01a2-sqlite-thread', '', '移动端创建会话', '${ocNewProject}', 'exec', NULL, 'exec', NULL, 1795900000, 0, NULL);
    `);
    cStateDb.close();

    const cGlobalSqlite = new Database(path.join(codexRoot, ".codex-global-state.sqlite"));
    cGlobalSqlite.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE settings (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope, key)) WITHOUT ROWID;
      INSERT INTO settings VALUES ('global', 'local-projects', '{}');
      INSERT INTO settings VALUES ('global', 'thread-project-assignments', '{}');
      INSERT INTO settings VALUES ('global', 'thread-project-membership-host-ids', '{}');
      INSERT INTO settings VALUES ('global', 'electron-owner-value:electron-saved-workspace-roots:owner_abc', '[]');
    `);
    cGlobalSqlite.close();

    // 2. Seed Antigravity `conversation_summaries.db` with an actively RUNNING desktop conversation + an orphaned mobile task in CLI
    const agySumDb = new Database(path.join(agyDesktopRoot, "conversation_summaries.db"));
    agySumDb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        preview TEXT NOT NULL DEFAULT '',
        workspace_uris TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT '',
        nesting_depth INTEGER NOT NULL DEFAULT 0,
        killed NUMERIC NOT NULL DEFAULT 0,
        last_modified_time DATETIME NOT NULL
      );
      INSERT INTO conversation_summaries VALUES (
        'conv-agy-running',
        '正在桌面端推理的会话',
        'thinking...',
        '["file://${ocNewProject}"]',
        'CASCADE_RUN_STATUS_RUNNING',
        0,
        0,
        '${new Date().toISOString().replace("T", " ").replace("Z", "+00:00")}'
      );
    `);
    agySumDb.close();

    const orphanConvId = "conv-orphan-mobile-1";
    const orphanCliDb = new Database(path.join(agyCliRoot, "conversations", `${orphanConvId}.db`));
    orphanCliDb.exec(`
      CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT, trajectory_type INTEGER, source INTEGER);
      CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY);
      INSERT INTO trajectory_meta VALUES ('t-orphan', '${orphanConvId}', 0, 0);
      INSERT INTO steps VALUES (1), (2);
    `);
    orphanCliDb.close();
    fs.mkdirSync(path.join(omsHome, "agent_hub"), { recursive: true });
    fs.writeFileSync(
      path.join(omsHome, "agent_hub", "mobile_sessions.json"),
      JSON.stringify({
        tasks: [
          {
            summary: {
              sessionId: orphanConvId,
              backend: "agy",
              origin: "mobile",
              title: "孤儿会话自愈验证",
              workspacePath: ocNewProject,
              status: "completed",
              lastSummary: "已完成",
              updatedAtMs: Date.now() - 5000,
              canContinue: true,
            },
            steps: [],
          },
        ],
      }),
      "utf8"
    );

    // 3. Seed WorkBuddy `workbuddy.db` with 1 local craft session + 1 cloud session
    const wbDb = new Database(path.join(wbDir, "workbuddy.db"));
    wbDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE workspaces (path TEXT PRIMARY KEY, last_opened_at INTEGER NOT NULL);
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        cwd TEXT NOT NULL,
        user_id TEXT NOT NULL,
        title TEXT,
        custom_title TEXT,
        status TEXT NOT NULL DEFAULT 'Pending',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_activity_at INTEGER,
        deleted_at INTEGER,
        source_mode TEXT,
        mode TEXT,
        model TEXT,
        permission_mode TEXT,
        use_sandbox_cli INTEGER,
        transport TEXT NOT NULL DEFAULT 'local',
        conversation_origin TEXT,
        unread INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO sessions (id, cwd, user_id, title, status, created_at, updated_at, last_activity_at, source_mode, mode, model, transport)
      VALUES ('wb-local-001', '${wbOrigProject}', 'user-wb-99', '本地架构评审', 'completed', 1795800000000, 1795800050000, 1795800050000, 'craft', 'craft', 'auto', 'local');
      INSERT INTO sessions (id, cwd, user_id, title, status, created_at, updated_at, last_activity_at, transport, conversation_origin)
      VALUES ('2111310138950877184', '', 'user-wb-99', '云端闲聊歌曲', 'completed', 1795700000000, 1795700050000, 1795700050000, 'cloud', 'workbuddy-app');
    `);
    wbDb.close();

    // 4. Seed OpenCode `opencode.db` (global session with `directory = '/'`) + `opencode.global.dat`
    const ocDb = new Database(path.join(ocDataDir, "opencode.db"));
    ocDb.exec(`
      CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL, name TEXT);
      CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, directory TEXT NOT NULL, title TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER, model TEXT);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);
      INSERT INTO project VALUES ('global', '/', NULL);
      INSERT INTO session VALUES ('ses_global_root', 'global', '/', '全局问候会话', 1795800000000, 1795800010000, NULL, '{"modelID":"glm-5.3"}');
    `);
    ocDb.close();

    fs.writeFileSync(
      path.join(ocDesktopDir, "opencode.global.dat"),
      JSON.stringify({
        server: JSON.stringify({
          list: [],
          projects: { local: [{ worktree: "/", expanded: true }] },
          lastProject: { local: "/" },
          recentlyClosed: {},
        }),
      }),
      "utf8"
    );

    const spawnedSpecs: SpawnedCliSpec[] = [];
    let codexDesktopRunning = true;
    let opencodeDesktopRunning = false;

    const hub = new AgentSessionHub({
      omsHomeDir: omsHome,
      codexSessionsDir: path.join(codexRoot, "sessions"),
      agyBrainDir: agyDesktopBrain,
      agyCliDir: agyCliRoot,
      workbuddyDir: wbDir,
      opencodeDataDir: ocDataDir,
      opencodeDesktopDir: ocDesktopDir,
      defaultWorkspacePath: wbNewProject,
      isDesktopProcessRunningOverride: (backend) => {
        if (backend === "codex") return codexDesktopRunning;
        if (backend === "opencode") return opencodeDesktopRunning;
        return false;
      },
      cliSpawner: (spec) => {
        spawnedSpecs.push(spec);
        const emitter = new EventEmitter() as ChildProcess;
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        (emitter as any).stdout = stdout;
        (emitter as any).stderr = stderr;
        (emitter as any).kill = () => true;
        queueMicrotask(() => {
          stdout.write(JSON.stringify({ type: "assistant", content: "CLI 执行完成" }) + "\n");
          stdout.end();
          emitter.emit("close", 0);
        });
        return emitter;
      },
    });

    try {
      // A. Orphaned Antigravity CLI session promoted to Desktop even when desktop file didn't exist beforehand
      const reconcileRes = hub.reconcileDesktopVisibility();
      expect(reconcileRes.repairedAgy).toBeGreaterThanOrEqual(1);
      expect(fs.existsSync(path.join(agyDesktopConv, `${orphanConvId}.db`))).toBe(true);
      expect(fs.existsSync(path.join(agyCliRoot, "conversations", `${orphanConvId}.db`))).toBe(false);

      // B. Antigravity RUNNING desktop session rejects continuation instead of silently forking
      expect(() =>
        hub.continueSession({
          clientRequestId: "req_agy_busy",
          backend: "agy",
          sessionId: "conv-agy-running",
          prompt: "测试运行中冲突拦截",
        })
      ).toThrow(/正在 Mac 桌面端.*执行|运行中/);

      // C. Codex `.codex-global-state.sqlite` updated even while Codex Desktop is running
      codexDesktopRunning = true;
      hub.linkCodexThreadToWorkspaceProject("01a2-sqlite-thread", ocNewProject, "SQLite状态同步验证");
      const verifyGsDb = new Database(path.join(codexRoot, ".codex-global-state.sqlite"), { readonly: true });
      const getSetting = (k: string) =>
        JSON.parse(
          (verifyGsDb.query("SELECT value FROM settings WHERE scope = 'global' AND key = ?").get(k) as any)?.value || "{}"
        );
      const localProjs = getSetting("local-projects");
      const savedRoots = getSetting("electron-owner-value:electron-saved-workspace-roots:owner_abc");
      const assignments = getSetting("thread-project-assignments");
      const memberships = getSetting("thread-project-membership-host-ids");
      verifyGsDb.close();

      expect(Object.values(localProjs).some((lp: any) => lp.rootPaths?.includes(ocNewProject))).toBe(true);
      expect(savedRoots).toContain(ocNewProject);
      expect(assignments["01a2-sqlite-thread"]?.projectKind).toBe("local");
      expect(memberships["01a2-sqlite-thread"]).toBe("local");

      // D. WorkBuddy cloud session marked read-only (`canContinue = false`) & blocked from CLI continuation
      const allSessions = hub.listSessions(50);
      const wbCloud = allSessions.find((s) => s.backend === "workbuddy" && s.sessionId === "2111310138950877184");
      expect(wbCloud).toBeDefined();
      expect(wbCloud?.canContinue).toBe(false);
      expect(() =>
        hub.continueSession({
          clientRequestId: "req_wb_cloud",
          backend: "workbuddy",
          sessionId: "2111310138950877184",
          prompt: "尝试接续云端会话",
        })
      ).toThrow(/云端对话/);

      // E. WorkBuddy local session start pre-allocates `--session-id` & writes `workbuddy.db` (`sessions` + `workspaces`)
      const startedWb = hub.startSession({
        clientRequestId: "req_wb_new",
        backend: "workbuddy",
        workspacePath: wbNewProject,
        titleHint: "WB 跨端新建会话",
        prompt: "帮我检查项目依赖",
      });
      expect(startedWb.sessionId).not.toStartWith("pending_");
      await new Promise((r) => setTimeout(r, 40));

      const wbStartSpec = spawnedSpecs.find((s) => s.command.includes("codebuddy") && s.args.includes("--session-id"));
      expect(wbStartSpec).toBeDefined();
      expect(wbStartSpec?.args).toContain(startedWb.sessionId);

      const checkWbDb = new Database(path.join(wbDir, "workbuddy.db"), { readonly: true });
      const wbRow = checkWbDb.query("SELECT * FROM sessions WHERE id = ?").get(startedWb.sessionId) as any;
      const wbWsRow = checkWbDb.query("SELECT * FROM workspaces WHERE path = ?").get(wbNewProject) as any;
      checkWbDb.close();
      expect(wbRow?.title).toBe("WB 跨端新建会话");
      expect(wbRow?.cwd).toBe(wbNewProject);
      expect(wbRow?.status).toBe("completed");
      expect(wbRow?.transport).toBe("local");
      expect(wbRow?.user_id).toBe("user-wb-99");
      expect(wbWsRow?.path).toBe(wbNewProject);

      // WorkBuddy local continuation strictly locks to original `wbOrigProject` even if caller sends `wbNewProject`
      hub.continueSession({
        clientRequestId: "req_wb_cont",
        backend: "workbuddy",
        sessionId: "wb-local-001",
        workspacePath: wbNewProject,
        prompt: "继续评审本地架构",
      });
      await new Promise((r) => setTimeout(r, 40));
      const wbResumeSpec = spawnedSpecs.find((s) => s.command.includes("codebuddy") && s.args.includes("-r"));
      expect(wbResumeSpec?.cwd).toBe(wbOrigProject);

      // F. OpenCode preserves `directory === "/"` on continuation & registers new workspace in `opencode.global.dat`
      const ocRootSess = hub.listSessions(50).find((s) => s.backend === "opencode" && s.sessionId === "ses_global_root");
      expect(ocRootSess?.workspacePath).toBe("/");
      hub.continueSession({
        clientRequestId: "req_oc_cont",
        backend: "opencode",
        sessionId: "ses_global_root",
        workspacePath: wbNewProject,
        prompt: "继续全局会话追问",
      });
      await new Promise((r) => setTimeout(r, 40));
      const ocResumeSpec = spawnedSpecs.find((s) => s.command.includes("opencode") && s.args.includes("--session"));
      expect(ocResumeSpec?.args).toContain("/");
      expect(ocResumeSpec?.args[ocResumeSpec.args.indexOf("--dir") + 1]).toBe("/");

      opencodeDesktopRunning = false;
      hub.startSession({
        clientRequestId: "req_oc_new",
        backend: "opencode",
        workspacePath: ocNewProject,
        titleHint: "OC 新项目任务",
        prompt: "初始化配置",
      });
      await new Promise((r) => setTimeout(r, 40));
      const ocGlobalRaw = JSON.parse(fs.readFileSync(path.join(ocDesktopDir, "opencode.global.dat"), "utf8"));
      const ocServerParsed = JSON.parse(ocGlobalRaw.server);
      expect(ocServerParsed.projects.local.some((p: any) => p.worktree === ocNewProject && p.expanded === true)).toBe(true);
    } finally {
      hub.stopAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("Older session continuation regressions: Antigravity WAL/pb/sentinel/gitFolder/blob-workspace & Codex zst/guardian/1MB-line-tailing", async () => {
    const { Database } = await import("bun:sqlite");
    const { pathToFileURL } = await import("node:url");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-older-sessions-"));
    const omsHome = path.join(tmpDir, "oms");
    const codexRoot = path.join(tmpDir, "codex");
    const codexSessDir = path.join(codexRoot, "sessions", "2026", "05", "13");
    const codexRecentDir = path.join(codexRoot, "sessions", "2026", "12", "21");
    const geminiRoot = path.join(tmpDir, "gemini");
    const agyDesktopRoot = path.join(geminiRoot, "antigravity");
    const agyDesktopBrain = path.join(agyDesktopRoot, "brain");
    const agyDesktopConv = path.join(agyDesktopRoot, "conversations");
    const agyCliRoot = path.join(geminiRoot, "antigravity-cli");
    const projectsConfigDir = path.join(geminiRoot, "config", "projects");
    const chineseWorkspace = path.join(tmpDir, "儿童兴趣学习");
    const gitWorkspace = path.join(tmpDir, "git_repo");

    for (const d of [
      omsHome,
      codexSessDir,
      codexRecentDir,
      agyDesktopBrain,
      agyDesktopConv,
      agyCliRoot,
      projectsConfigDir,
      chineseWorkspace,
      gitWorkspace,
    ]) {
      fs.mkdirSync(d, { recursive: true });
    }

    // 1. Seed Antigravity closed WAL-mode `.db` + stale destination `-wal`/`-shm`
    const closedWalDbPath = path.join(agyDesktopConv, "agy-closed-wal.db");
    const wdb = new Database(closedWalDbPath);
    wdb.exec("PRAGMA journal_mode = WAL;");
    wdb.exec("CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY);");
    wdb.exec("CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);");
    wdb.run("INSERT INTO trajectory_meta VALUES ('agy-closed-wal')");
    wdb.run(
      "INSERT INTO trajectory_metadata_blob VALUES ('main', ?)",
      [Buffer.from(`prefix ${pathToFileURL(gitWorkspace).href} suffix`, "utf8")]
    );
    wdb.close();
    // Ensure cleanly closed WAL (no -wal/-shm sidecars)
    for (const sfx of ["-wal", "-shm"]) {
      if (fs.existsSync(closedWalDbPath + sfx)) fs.unlinkSync(closedWalDbPath + sfx);
    }
    // Plant stale sidecars in CLI destination to verify snapshotSqliteDatabaseSafely cleans them
    fs.mkdirSync(path.join(agyCliRoot, "conversations"), { recursive: true });
    fs.writeFileSync(path.join(agyCliRoot, "conversations", "agy-closed-wal.db-wal"), "CORRUPT_STALE_WAL");
    fs.writeFileSync(path.join(agyCliRoot, "conversations", "agy-closed-wal.db-shm"), "CORRUPT_STALE_SHM");

    // 2. Seed legacy `.pb` Antigravity conversation (no `.db`)
    fs.writeFileSync(path.join(agyDesktopConv, "agy-legacy-pb.pb"), Buffer.from("PROTOBUF_TRAJECTORY_BYTES"));

    // 3. Seed Antigravity `conversation_summaries.db` with:
    //    - `agy-closed-wal`: empty `workspace_uris` (must recover from DB blob!) + sentinel `0001-01-01` RUNNING status (must NOT block resume!)
    //    - `agy-legacy-pb`: valid workspace + `.pb` only (must have `canContinue: true`!)
    const sdb = new Database(path.join(agyDesktopRoot, "conversation_summaries.db"));
    sdb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        preview TEXT NOT NULL,
        workspace_uris TEXT NOT NULL,
        status TEXT NOT NULL,
        nesting_depth INTEGER NOT NULL DEFAULT 0,
        killed NUMERIC NOT NULL DEFAULT 0,
        last_modified_time DATETIME NOT NULL,
        project_id TEXT NOT NULL DEFAULT ''
      );
    `);
    sdb.run("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [
      "agy-closed-wal",
      "旧版 WAL 会话",
      "preview",
      "[]",
      "CASCADE_RUN_STATUS_RUNNING",
      0,
      0,
      "0001-01-01 00:00:00+00:00",
      "proj-git-001",
    ]);
    sdb.run("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [
      "agy-legacy-pb",
      "早期 PB 格式会话",
      "pb preview",
      JSON.stringify([pathToFileURL(chineseWorkspace).href]),
      "CASCADE_RUN_STATUS_IDLE",
      0,
      0,
      "2026-06-08 02:42:26+00:00",
      "",
    ]);
    sdb.close();

    // Seed Antigravity project configs using `gitFolder.folderUri` and Chinese path URI
    fs.writeFileSync(
      path.join(projectsConfigDir, "proj-git-001.json"),
      JSON.stringify({
        id: "proj-git-001",
        name: "git_repo",
        projectResources: {
          resources: [{ gitFolder: { folderUri: pathToFileURL(gitWorkspace).href } }],
        },
      })
    );
    fs.writeFileSync(
      path.join(projectsConfigDir, "proj-cn-002.json"),
      JSON.stringify({
        id: "proj-cn-002",
        name: "儿童兴趣学习",
        projectResources: {
          resources: [{ folderUri: pathToFileURL(chineseWorkspace).href.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()) }],
        },
      })
    );

    // 4. Seed Codex `state_5.sqlite` with 200 Guardian review rows + 1 old `.jsonl.zst` real thread + 1 archived thread + 1 live `.jsonl` thread
    const oldCodexId = "019e1f45-1111-7222-8333-444455556666";
    const archivedCodexId = "019e1f45-aaaa-7bbb-8ccc-dddd55556666";
    const bigLineCodexId = "01a28702-040e-7b92-8fc2-acb160e2b302";
    const cdb = new Database(path.join(codexRoot, "state_5.sqlite"));
    cdb.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE project_roots (project_id TEXT NOT NULL, path TEXT NOT NULL);
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        name TEXT,
        title TEXT,
        cwd TEXT,
        preview TEXT,
        updated_at INTEGER,
        archived INTEGER DEFAULT 0,
        agent_role TEXT DEFAULT ''
      );
    `);
    cdb.run("INSERT INTO projects VALUES ('p_git', '核心工程')");
    cdb.run("INSERT INTO project_roots VALUES ('p_git', ?)", [gitWorkspace]);
    cdb.transaction(() => {
      for (let i = 0; i < 200; i++) {
        const gid = `01a99999-0000-7000-8000-${String(i).padStart(12, "0")}`;
        cdb.run("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
          gid,
          `Guardian review ${i}`,
          `Guardian review: check command ${i}`,
          gitWorkspace,
          "",
          1798000000 + i,
          0,
          "guardian",
        ]);
        // Also write matching Guardian rollout files with newer mtimes to verify scanCodexSessions isn't starved!
        if (i < 50) {
          fs.writeFileSync(
            path.join(codexRecentDir, `rollout-2026-12-21T10-00-${String(i).padStart(2, "0")}-${gid}.jsonl`),
            JSON.stringify({ type: "session_meta", payload: { id: gid, cwd: gitWorkspace } }) + "\n"
          );
        }
      }
      cdb.run("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
        oldCodexId,
        "压缩历史论文整理",
        "原始压缩会话",
        gitWorkspace,
        "预览",
        1778630400,
        0,
        "",
      ]);
      cdb.run("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
        archivedCodexId,
        "已归档旧会话",
        "已归档",
        gitWorkspace,
        "",
        1778630300,
        1,
        "",
      ]);
      cdb.run("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
        bigLineCodexId,
        "超长图片输出会话",
        "超长图片输出",
        gitWorkspace,
        "",
        1797900000,
        0,
        "",
      ]);
    })();
    cdb.close();

    // Write real zstd-compressed `.jsonl.zst` Codex rollout
    const oldCodexRaw =
      [
        JSON.stringify({ timestamp: "2026-05-13T01:00:00Z", type: "session_meta", payload: { id: oldCodexId, cwd: gitWorkspace } }),
        JSON.stringify({ timestamp: "2026-05-13T01:00:02Z", type: "event_msg", payload: { type: "user_message", message: "整理五月论文笔记" } }),
        JSON.stringify({ timestamp: "2026-05-13T01:00:10Z", type: "event_msg", payload: { type: "agent_message", message: "已完成 zstd 归档会话中的论文整理。" } }),
      ].join("\n") + "\n";
    const oldZstPath = path.join(codexSessDir, `rollout-2026-05-13T09-00-00-${oldCodexId}.jsonl.zst`);
    fs.writeFileSync(oldZstPath, Bun.zstdCompressSync(Buffer.from(oldCodexRaw, "utf8")));
    fs.utimesSync(oldZstPath, new Date("2026-05-13T01:00:10Z"), new Date("2026-05-13T01:00:10Z"));

    const bigLineRolloutPath = path.join(codexRecentDir, `rollout-2026-12-21T08-00-00-${bigLineCodexId}.jsonl`);
    fs.writeFileSync(
      bigLineRolloutPath,
      JSON.stringify({ timestamp: "2026-12-21T08:00:00Z", type: "session_meta", payload: { id: bigLineCodexId, cwd: gitWorkspace } }) + "\n"
    );

    const spawnedSpecs: SpawnedCliSpec[] = [];
    const hub = new AgentSessionHub({
      omsHomeDir: omsHome,
      codexSessionsDir: path.join(codexRoot, "sessions"),
      agyBrainDir: agyDesktopBrain,
      agyCliDir: agyCliRoot,
      defaultWorkspacePath: gitWorkspace,
      cliSpawner: (spec) => {
        spawnedSpecs.push(spec);
        const emitter = new EventEmitter() as ChildProcess;
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        (emitter as any).stdout = stdout;
        (emitter as any).stderr = stderr;
        (emitter as any).kill = () => true;
        queueMicrotask(() => {
          stdout.write(JSON.stringify({ type: "PLANNER_RESPONSE", content: "ok" }) + "\n");
          stdout.end();
          emitter.emit("close", 0);
        });
        return emitter;
      },
      appServerSpawner: () => {
        const emitter = new EventEmitter() as ChildProcess;
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        (emitter as any).stdin = stdin;
        (emitter as any).stdout = stdout;
        (emitter as any).stderr = stderr;
        (emitter as any).kill = () => {
          stdout.end();
          emitter.emit("close", 0);
          return true;
        };
        let buf = "";
        stdin.on("data", (chunk: Buffer) => {
          buf += chunk.toString("utf8");
          const lines = buf.split("\n");
          buf = lines.pop() || "";
          for (const l of lines) {
            if (!l.trim()) continue;
            const req = JSON.parse(l);
            if (req.method === "initialize") {
              stdout.write(JSON.stringify({ id: req.id, result: {} }) + "\n");
            } else if (req.method === "thread/resume") {
              stdout.write(
                JSON.stringify({ id: req.id, error: { code: -32600, message: "already has an active writer" } }) + "\n"
              );
            } else if (req.method === "thread/queue/add") {
              stdout.write(JSON.stringify({ id: req.id, result: { queuedSubmission: { id: "q-big-line" } } }) + "\n");
              setTimeout(() => {
                // Append a >1.2MB single JSONL line (simulating base64 image output) followed by task_complete
                const hugeLine = JSON.stringify({
                  type: "response_item",
                  payload: { type: "function_call_output", output: "A".repeat(1_250_000) },
                });
                const doneLine = JSON.stringify({
                  type: "event_msg",
                  payload: { type: "task_complete", last_agent_message: "跳过 1.2MB 大行后正常完结！" },
                });
                fs.appendFileSync(bigLineRolloutPath, hugeLine + "\n" + doneLine + "\n");
              }, 80);
            }
          }
        });
        return emitter;
      },
    });

    try {
      // A. Antigravity: closed WAL snapshot succeeds & cleans stale destination -wal/-shm; legacy `.pb` mirrors cleanly
      hub.prepareAgySessionForCliResume("agy-closed-wal");
      const dstWalDb = path.join(agyCliRoot, "conversations", "agy-closed-wal.db");
      expect(fs.existsSync(dstWalDb)).toBe(true);
      expect(fs.existsSync(`${dstWalDb}-wal`)).toBe(false);
      expect(fs.existsSync(`${dstWalDb}-shm`)).toBe(false);
      const checkSnap = new Database(`${pathToFileURL(dstWalDb).href}?immutable=1`, { readonly: true });
      const snapRow = checkSnap.query("SELECT trajectory_id FROM trajectory_meta").get() as any;
      checkSnap.close();
      expect(snapRow?.trajectory_id).toBe("agy-closed-wal");

      hub.prepareAgySessionForCliResume("agy-legacy-pb");
      expect(fs.existsSync(path.join(agyCliRoot, "conversations", "agy-legacy-pb.pb"))).toBe(true);

      // B. Antigravity project matching handles `gitFolder.folderUri`, lowercase-encoded Chinese URIs, and preferredProjectId without duplicates
      expect(hub.resolveOrCreateAgyProjectForWorkspace(gitWorkspace)).toBe("proj-git-001");
      expect(hub.resolveOrCreateAgyProjectForWorkspace(chineseWorkspace)).toBe("proj-cn-002");
      expect(hub.resolveOrCreateAgyProjectForWorkspace(gitWorkspace, "proj-git-001")).toBe("proj-git-001");
      expect(fs.readdirSync(projectsConfigDir).filter((f) => f.endsWith(".json"))).toHaveLength(2);

      // C. Antigravity history recovers workspace from DB blob, includes `.pb`-only sessions, and ignores `0001-01-01` sentinel RUNNING
      const agyHist = hub.listAgyHistory("", 0);
      const walRow = agyHist.sessions.find((s) => s.sessionId === "agy-closed-wal");
      const pbRow = agyHist.sessions.find((s) => s.sessionId === "agy-legacy-pb");
      expect(walRow?.workspacePath).toBe(gitWorkspace);
      expect(walRow?.canContinue).toBe(true);
      expect(walRow?.status).toBe("idle");
      expect(pbRow?.canContinue).toBe(true);
      // Must NOT throw "正在 Mac 桌面端执行中" on sentinel timestamp!
      const resumedWal = hub.continueSession({
        clientRequestId: "req_sentinel_ok",
        backend: "agy",
        sessionId: "agy-closed-wal",
        workspacePath: gitWorkspace,
        prompt: "测试旧 WAL 接续",
      });
      expect(resumedWal.status).toBe("running");

      // D. Codex: Guardian reviews do NOT starve catalog, `.jsonl.zst` loads cleanly in catalog, detail & listCodexHistory
      const list = hub.listSessions(60);
      const oldCodexInList = list.find((s) => s.backend === "codex" && s.sessionId === oldCodexId);
      expect(oldCodexInList).toBeDefined();
      expect(oldCodexInList?.title).toBe("压缩历史论文整理");
      expect(oldCodexInList?.projectDisplayName).toBe("核心工程");

      const oldCodexDetail = hub.getSessionDetail("codex", oldCodexId);
      expect(oldCodexDetail.steps.some((st) => st.detail.includes("zstd 归档会话中的论文整理"))).toBe(true);

      const codexHist = hub.listCodexHistory("论文");
      expect(codexHist.total).toBe(1);
      expect(codexHist.sessions[0]?.sessionId).toBe(oldCodexId);
      expect(codexHist.sessions[0]?.canContinue).toBe(true);

      // Archived Codex session fails fast with actionable message
      expect(() =>
        hub.continueSession({
          clientRequestId: "req_arch",
          backend: "codex",
          sessionId: archivedCodexId,
          workspacePath: gitWorkspace,
          prompt: "尝试接续已归档会话",
        })
      ).toThrow("已归档");

      // E. Codex live tailer skips >1MB single JSONL line without deadlocking and finalizes on `task_complete`
      const events: any[] = [];
      hub.on("session_event", (ev) => events.push(ev));
      hub.continueSession({
        clientRequestId: "req_bigline",
        backend: "codex",
        sessionId: bigLineCodexId,
        workspacePath: gitWorkspace,
        prompt: "查看大截图并总结",
      });
      await new Promise((r) => setTimeout(r, 700));
      const doneEvt = events.find((e) => e.sessionId === bigLineCodexId && e.status === "completed");
      expect(doneEvt).toBeDefined();
      expect(doneEvt?.finalSummary).toContain("跳过 1.2MB 大行后正常完结");
    } finally {
      hub.stopAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
