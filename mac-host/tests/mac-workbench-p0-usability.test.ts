import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateUuidV7 } from "@oms/shared-protocol";
import { AgentSessionHub } from "../src/agent/agent-session-hub.js";
import { InboxManager } from "../src/inbox/inbox-manager.js";
import { handleDashboardHttpRequest } from "../src/inbox/inbox-web-dashboard.js";
import type { OmsDaemon } from "../src/daemon/oms-daemon.js";

describe("P0 Mac Workbench Usability & Status Accuracy", () => {
  test("Codex rollout lifecycle events accurately resolve running, completed, and failed even across cache hits", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-p0-codex-"));
    const codexDir = path.join(tmpDir, "codex_sessions", "2026", "12", "16");
    fs.mkdirSync(codexDir, { recursive: true });

    const now = Date.now();
    // 1. Active turn modified 45s ago (past old 20s window) -> MUST be running
    const runningFile = path.join(codexDir, "rollout-2026-12-16T10-00-00-11111111-1111-1111-1111-111111111111.jsonl");
    fs.writeFileSync(
      runningFile,
      [
        JSON.stringify({ type: "session_meta", payload: { id: "11111111-1111-1111-1111-111111111111", cwd: tmpDir } }),
        JSON.stringify({ type: "event_msg", payload: { type: "task_started" } }),
        JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "运行长时间测试任务" } }),
      ].join("\n") + "\n",
      "utf8"
    );
    const t45 = new Date(now - 45_000);
    fs.utimesSync(runningFile, t45, t45);

    // 2. Just completed turn modified 1s ago -> MUST be completed (NOT running)
    const doneFile = path.join(codexDir, "rollout-2026-12-16T10-01-00-22222222-2222-2222-2222-222222222222.jsonl");
    fs.writeFileSync(
      doneFile,
      [
        JSON.stringify({ type: "session_meta", payload: { id: "22222222-2222-2222-2222-222222222222", cwd: tmpDir } }),
        JSON.stringify({ type: "event_msg", payload: { type: "task_started" } }),
        JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "快速修复样式" } }),
        JSON.stringify({ type: "event_msg", payload: { type: "agent_message", message: "已完成修复" } }),
        JSON.stringify({ type: "event_msg", payload: { type: "task_complete" } }),
      ].join("\n") + "\n",
      "utf8"
    );

    // 3. Aborted turn -> MUST be failed
    const abortedFile = path.join(codexDir, "rollout-2026-12-16T10-02-00-33333333-3333-3333-3333-333333333333.jsonl");
    fs.writeFileSync(
      abortedFile,
      [
        JSON.stringify({ type: "session_meta", payload: { id: "33333333-3333-3333-3333-333333333333", cwd: tmpDir } }),
        JSON.stringify({ type: "event_msg", payload: { type: "task_started" } }),
        JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "中止任务" } }),
        JSON.stringify({ type: "event_msg", payload: { type: "turn_aborted" } }),
      ].join("\n") + "\n",
      "utf8"
    );

    const hub = new AgentSessionHub({
      omsHomeDir: path.join(tmpDir, "oms_home"),
      codexSessionsDir: path.join(tmpDir, "codex_sessions"),
      agyBrainDir: path.join(tmpDir, "empty_agy"),
      workbuddyDir: path.join(tmpDir, "empty_wb"),
      opencodeDataDir: path.join(tmpDir, "empty_oc"),
    });

    try {
      // First scan (cold parse) + second scan (fileSummaryCache hit)
      for (let pass = 0; pass < 2; pass++) {
        const list = hub.listSessions(20);
        const sRun = list.find((s) => s.sessionId === "11111111-1111-1111-1111-111111111111");
        const sDone = list.find((s) => s.sessionId === "22222222-2222-2222-2222-222222222222");
        const sFail = list.find((s) => s.sessionId === "33333333-3333-3333-3333-333333333333");
        expect(sRun?.status).toBe("running");
        expect(sDone?.status).toBe("completed");
        expect(sFail?.status).toBe("failed");
      }

      const runningSummary = hub.getRunningAgentsSummary(true);
      expect(runningSummary.count).toBe(1);
      expect(runningSummary.sessions[0]?.sessionId).toBe("11111111-1111-1111-1111-111111111111");
    } finally {
      hub.stopAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("OpenCode inspects latest message status and WorkBuddy downgrades stale running rows", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-p0-oc-wb-"));
    const wbDir = path.join(tmpDir, "wb");
    const ocDir = path.join(tmpDir, "oc");
    fs.mkdirSync(wbDir, { recursive: true });
    fs.mkdirSync(ocDir, { recursive: true });
    const now = Date.now();

    const wbDb = new Database(path.join(wbDir, "workbuddy.db"));
    wbDb.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, cwd TEXT, title TEXT, custom_title TEXT, status TEXT,
        created_at INTEGER, updated_at INTEGER, last_activity_at INTEGER, model TEXT, deleted_at INTEGER
      );
      INSERT INTO sessions VALUES ('wb_live', '${tmpDir}', '活跃任务', NULL, 'running', ${now - 20_000}, ${now - 5_000}, ${now - 5_000}, 'claude', NULL);
      INSERT INTO sessions VALUES ('wb_stale', '${tmpDir}', '崩溃残留任务', NULL, 'running', ${now - 3_600_000}, ${now - 1_200_000}, ${now - 1_200_000}, 'claude', NULL);
    `);
    wbDb.close();

    const ocDb = new Database(path.join(ocDir, "opencode.db"));
    ocDb.exec(`
      CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL, name TEXT);
      CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, directory TEXT NOT NULL, title TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER, model TEXT);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);
      INSERT INTO project VALUES ('p1', '${tmpDir}', 'DemoProj');
      INSERT INTO session VALUES ('oc_running', 'p1', '${tmpDir}', '正在生成代码', ${now - 15_000}, ${now - 5_000}, NULL, '{"modelID":"gpt-5"}');
      INSERT INTO session VALUES ('oc_done', 'p1', '${tmpDir}', '已完成代码', ${now - 20_000}, ${now - 2_000}, NULL, '{"modelID":"gpt-5"}');
      INSERT INTO session VALUES ('oc_failed', 'p1', '${tmpDir}', '报错会话', ${now - 20_000}, ${now - 2_000}, NULL, '{"modelID":"gpt-5"}');
      INSERT INTO message VALUES ('m1', 'oc_running', ${now - 5_000}, '${JSON.stringify({ role: "assistant", time: { created: now - 5_000 } })}');
      INSERT INTO message VALUES ('m2', 'oc_done', ${now - 2_000}, '${JSON.stringify({ role: "assistant", finish: "stop", time: { created: now - 4_000, completed: now - 2_000 } })}');
      INSERT INTO message VALUES ('m3', 'oc_failed', ${now - 2_000}, '${JSON.stringify({ role: "assistant", finish: "error", error: "quota" })}');
    `);
    ocDb.close();

    const hub = new AgentSessionHub({
      omsHomeDir: path.join(tmpDir, "oms_home"),
      codexSessionsDir: path.join(tmpDir, "empty_codex"),
      agyBrainDir: path.join(tmpDir, "empty_agy"),
      workbuddyDir: wbDir,
      opencodeDataDir: ocDir,
    });

    try {
      const list = hub.listSessions(20);
      expect(list.find((s) => s.sessionId === "wb_live")?.status).toBe("running");
      expect(list.find((s) => s.sessionId === "wb_stale")?.status).toBe("idle");
      expect(list.find((s) => s.sessionId === "oc_running")?.status).toBe("running");
      expect(list.find((s) => s.sessionId === "oc_done")?.status).toBe("completed");
      expect(list.find((s) => s.sessionId === "oc_failed")?.status).toBe("failed");
    } finally {
      hub.stopAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("InboxManager supports batch markAllProcessed, updateItemTag, and deduplicates Xiaomi aggregate [2条] OTPs", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-p0-inbox-"));
    const inbox = new InboxManager(tmpDir);
    try {
      const now = Date.now();
      const otpId1 = generateUuidV7();
      inbox.storeSubmittedItem(
        {
          clientItemId: otpId1,
          intentTag: "sms_otp",
          title: "🔑 【招商银行】验证码: 340634",
          textContent: "【招商银行】验证码340634，您正在登录招商银行App，5分钟内有效。",
          otpCode: "340634",
          otpSender: "招商银行",
          sourceApp: "com.android.mms",
          createdAtMs: now,
        },
        () => undefined
      );

      // Xiaomi aggregate notification with sender="2条" 68ms later MUST deduplicate
      const dup = inbox.findRecentDuplicateOtp({
        clientItemId: generateUuidV7(),
        intentTag: "sms_otp",
        title: "🔑 【2条】验证码: 340634",
        textContent: "[2条] 95555: 【招商银行】验证码340634，您正在登录招商银行App，5分钟内有效。",
        otpCode: "340634",
        otpSender: "2条",
        sourceApp: "com.android.mms",
        createdAtMs: now + 68,
      });
      expect(dup?.itemId).toBe(otpId1);

      // Add a neutral screenshot item & update its tag
      const shotId = generateUuidV7();
      inbox.storeSubmittedItem(
        {
          clientItemId: shotId,
          intentTag: "default_inbox",
          title: "手机截屏：Screenshot_20261216.png",
          createdAtMs: now + 100,
        },
        () => undefined
      );
      const updated = inbox.updateItemTag(shotId, "ui_bug");
      expect(updated?.intentTag).toBe("ui_bug");
      expect(fs.readFileSync(path.join(tmpDir, "ui_bug_pending.jsonl"), "utf8")).toContain(shotId);

      // Tag-scoped markAllProcessed
      expect(inbox.markAllProcessed("sms_otp")).toBe(1);
      expect(inbox.getItem(otpId1)?.processed).toBe(true);
      expect(inbox.getItem(shotId)?.processed).toBe(false);

      // Global markAllProcessed
      expect(inbox.markAllProcessed()).toBe(1);
      expect(inbox.getItem(shotId)?.processed).toBe(true);
      expect(inbox.markAllProcessed()).toBe(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("Dashboard /api/inbox/action syncs HUD on mark_all_processed & update_tag and validates copy_image_clipboard", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-p0-api-"));
    const inbox = new InboxManager(tmpDir);
    let hudSyncs = 0;
    const itemId = generateUuidV7();
    inbox.storeSubmittedItem(
      { clientItemId: itemId, intentTag: "default_inbox", title: "测试条目", createdAtMs: Date.now() },
      () => undefined
    );

    const daemon = {
      inbox,
      session: { getActivePhoneRoute: () => "lan" },
      syncMacHudState: () => {
        hudSyncs += 1;
      },
      copyImageToMacClipboard: async () => true,
    } as unknown as OmsDaemon;

    const postAction = async (body: Record<string, unknown>) => {
      const url = new URL("http://127.0.0.1:19527/api/inbox/action");
      const req = new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return (await handleDashboardHttpRequest(daemon, req, url, "127.0.0.1"))!;
    };

    try {
      const tagRes = await postAction({ action: "update_tag", itemId, intentTag: "pkb_vault" });
      expect(tagRes.status).toBe(200);
      expect((await tagRes.json()).item.intentTag).toBe("pkb_vault");
      expect(hudSyncs).toBe(1);

      const badTagRes = await postAction({ action: "update_tag", itemId, intentTag: "invalid_tag" });
      expect(badTagRes.status).toBe(400);

      const markAllRes = await postAction({ action: "mark_all_processed" });
      expect((await markAllRes.json()).markedCount).toBe(1);
      expect(hudSyncs).toBe(2);

      // copy_image_clipboard must reject unregistered path
      const badImgRes = await postAction({ action: "copy_image_clipboard", itemId, absPath: "/etc/passwd" });
      expect(badImgRes.status).toBe(403);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("SSE /api/workbench/events streams ready + workbench events and enforces loopback boundary", async () => {
    const listeners = new Set<(evt: { topic: string; ts: number }) => void>();
    const daemon = {
      subscribeWorkbenchEvents: (fn: (evt: { topic: string; ts: number }) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    } as unknown as OmsDaemon;

    const url = new URL("http://127.0.0.1:19527/api/workbench/events");
    const blocked = (await handleDashboardHttpRequest(daemon, new Request(url), url, "192.168.1.99"))!;
    expect(blocked.status).toBe(403);

    const ac = new AbortController();
    const res = (await handleDashboardHttpRequest(daemon, new Request(url, { signal: ac.signal }), url, "127.0.0.1"))!;
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/event-stream");

    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    const first = await reader.read();
    expect(dec.decode(first.value)).toContain("event: ready");

    for (const fn of listeners) fn({ topic: "inbox", ts: Date.now() });
    const second = await reader.read();
    const chunk = dec.decode(second.value);
    expect(chunk).toContain("event: workbench");
    expect(chunk).toContain('"topic":"inbox"');

    ac.abort();
    await reader.cancel().catch(() => {});
    expect(listeners.size).toBe(0);
  });
});
