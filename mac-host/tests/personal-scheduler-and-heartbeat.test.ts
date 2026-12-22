import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  PersonalSchedulerService,
  computeNextCronRunMs,
  describeScheduleHuman,
  isWithinDailyCatchUpWindow,
  parseCronExpression,
} from "../src/chief/personal-scheduler.js";
import { HeartbeatPatrolEngine } from "../src/chief/heartbeat-patrol.js";
import { ProactiveChiefEngine, type ProactiveCard } from "../src/chief/proactive-engine.js";
import { ChiefAgentHub } from "../src/chief/chief-agent-hub.js";

function makeTempHome(): { homeDir: string; cleanup: () => void } {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-v5-"));
  return {
    homeDir,
    cleanup: () => fs.rmSync(homeDir, { recursive: true, force: true }),
  };
}

function localMs(year: number, month: number, day: number, hour: number, minute: number, second = 0): number {
  return new Date(year, month - 1, day, hour, minute, second).getTime();
}

describe("v5.0 PersonalScheduler & Catch-up Windows", () => {
  test("parses 5-field cron, computes next occurrence, and formats human descriptions", () => {
    const parsed = parseCronExpression("0 16 * * 5");
    expect(parsed.minutes.has(0)).toBe(true);
    expect(parsed.hours.has(16)).toBe(true);
    expect(parsed.daysOfWeek.has(5)).toBe(true);
    expect(parsed.daysOfWeek.size).toBe(1);

    // 2026-12-22 is Tuesday; next Friday 16:00 is 2026-12-25 16:00
    const tueMorning = localMs(2026, 12, 22, 9, 0);
    const nextFri = computeNextCronRunMs("0 16 * * 5", tueMorning);
    const d = new Date(nextFri);
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth() + 1).toBe(12);
    expect(d.getDate()).toBe(25);
    expect(d.getHours()).toBe(16);
    expect(d.getMinutes()).toBe(0);

    expect(describeScheduleHuman({ kind: "cron", cronExpr: "0 16 * * 5" })).toBe("每周五 16:00");
    expect(describeScheduleHuman({ kind: "cron", cronExpr: "30 8 * * 1-5" })).toBe("工作日 08:30");
    expect(describeScheduleHuman({ kind: "watcher", intervalMinutes: 120 })).toBe("每 2 小时监控");

    expect(() => parseCronExpression("0 16 *")).toThrow();
    expect(() => parseCronExpression("99 16 * * *")).toThrow();
  });

  test("daily catch-up window catches sleep delays within grace and skips stale windows", () => {
    const wakeWithin = isWithinDailyCatchUpWindow(localMs(2026, 12, 22, 8, 52), "08:30", 90);
    expect(wakeWithin.inWindow).toBe(true);
    expect(wakeWithin.delayMinutes).toBe(22);

    const beforeSlot = isWithinDailyCatchUpWindow(localMs(2026, 12, 22, 8, 29), "08:30", 90);
    expect(beforeSlot.inWindow).toBe(false);

    const tooStale = isWithinDailyCatchUpWindow(localMs(2026, 12, 22, 11, 5), "08:30", 90);
    expect(tooStale.inWindow).toBe(false);
  });

  test("ProactiveChiefEngine catches up missed morning mail digest after 22m Mac sleep without duplicating", async () => {
    const { homeDir, cleanup } = makeTempHome();
    try {
      const delivered: ProactiveCard[] = [];
      const engine = new ProactiveChiefEngine({
        homeDir,
        mail: {
          getStatus: () => ({ accountCount: 1, counts: { urgent: 0, action: 1, digest: 0, noise: 0 } }),
          listMessages: () => [
            {
              id: "m_sleep_1",
              category: "action",
              fromName: "合作方",
              fromEmail: "partner@example.com",
              subject: "下周方案确认",
              oneLineSummary: "请确认下周方案节奏",
              snippet: "请确认下周方案节奏",
              needsReply: true,
              isReadRemote: false,
              dateMs: localMs(2026, 12, 22, 8, 10),
              actionItems: [],
            },
          ],
        } as any,
        dingtalk: {
          getSchedule: async (range: "today" | "tomorrow") => ({ ok: true, range, count: 0, events: [] }),
        } as any,
        driveRadar: {
          getConfig: () => ({ enabled: false, scheduleTime: "09:00" }),
          getSnapshotSummary: () => ({ ok: false, totalDocs: 0, totalIndexPapers: 0, recentTitles: [], rootPaths: [] }),
          buildDailyPush: async () => ({ ok: false, dateKey: "2026-12-22", mode: "empty", title: "", subtitle: "", items: [], markdown: "", spokenSummary: "", curatedBy: "heuristic", rootPaths: [] }),
        } as any,
        deliverCard: async (card) => {
          delivered.push(card);
          return { deliveredVia: "direct" };
        },
      });

      // Mac wakes at 08:52 (22 min after 08:30) -> catches up once!
      const res1 = await engine.runTick(localMs(2026, 12, 22, 8, 52));
      expect(res1.emitted.filter((c) => c.kind === "mail_digest").length).toBe(1);

      // Next minute tick at 08:53 -> no duplicate
      const res2 = await engine.runTick(localMs(2026, 12, 22, 8, 53));
      expect(res2.emitted.filter((c) => c.kind === "mail_digest").length).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("PersonalSchedulerService handles once tasks, cron catch-up vs stale skip, and SSRF-guarded url_watch", async () => {
    const { homeDir, cleanup } = makeTempHome();
    try {
      const delivered: ProactiveCard[] = [];
      let pageBody = "<html><body><h1>Release v1.0</h1><p>Initial release notes</p></body></html>";
      const svc = new PersonalSchedulerService(homeDir, {
        fetchUrlText: async () => pageBody.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
        deliverCard: async (card) => {
          delivered.push(card);
          return true;
        },
      });

      // SSRF protection blocks localhost & private LAN URLs
      expect(() =>
        svc.create({
          title: "非法内网监控",
          kind: "watcher",
          actionKind: "url_watch",
          payload: { url: "http://127.0.0.1:8080/health" },
        })
      ).toThrow();
      expect(() =>
        svc.create({
          title: "非法局域网监控",
          kind: "watcher",
          actionKind: "url_watch",
          payload: { url: "http://192.168.1.1/admin" },
        })
      ).toThrow();

      // 1. Once reminder fires once and marks itself completed
      const t0 = localMs(2026, 12, 22, 10, 0);
      const onceItem = svc.create(
        {
          title: "给供应商回电话",
          kind: "once",
          delayMinutes: 30,
          payload: { message: "确认芯片交付排期" },
        },
        t0
      );
      expect(onceItem.nextRunAtMs).toBe(localMs(2026, 12, 22, 10, 30));
      const before = await svc.runDueTasks(localMs(2026, 12, 22, 10, 29), 90);
      expect(before.executedIds.length).toBe(0);

      const atDue = await svc.runDueTasks(localMs(2026, 12, 22, 10, 35), 90);
      expect(atDue.executedIds).toContain(onceItem.id);
      expect(atDue.emitted[0]!.kind).toBe("custom_schedule");
      expect(svc.get(onceItem.id)?.completed).toBe(true);
      expect(svc.get(onceItem.id)?.enabled).toBe(false);

      // 2. Cron task: catches up at +25m delay, skips stale slot at +4h delay
      const cronItem = svc.create(
        {
          title: "每日工作复盘提醒",
          kind: "cron",
          cronExpr: "0 18 * * *",
          payload: { message: "花 5 分钟复盘今日重点" },
        },
        localMs(2026, 12, 22, 11, 0)
      );
      expect(cronItem.nextRunAtMs).toBe(localMs(2026, 12, 22, 18, 0));

      // Delayed 25m -> within 90m grace -> fires and rolls to Dec 23 18:00
      const catchUpRes = await svc.runDueTasks(localMs(2026, 12, 22, 18, 25), 90);
      expect(catchUpRes.executedIds).toContain(cronItem.id);
      expect(svc.get(cronItem.id)?.nextRunAtMs).toBe(localMs(2026, 12, 23, 18, 0));

      // Delayed 4 hours (Dec 23 22:00) -> exceeds 90m grace -> skipped without firing & rolled to Dec 24 18:00
      const staleRes = await svc.runDueTasks(localMs(2026, 12, 23, 22, 0), 90);
      expect(staleRes.skippedStaleIds).toContain(cronItem.id);
      expect(staleRes.executedIds).not.toContain(cronItem.id);
      expect(svc.get(cronItem.id)?.nextRunAtMs).toBe(localMs(2026, 12, 24, 18, 0));

      // 3. URL watcher: baseline run is silent; content update emits watcher_alert
      const watcher = svc.create(
        {
          title: "监控开源发布页",
          kind: "watcher",
          intervalMinutes: 30,
          actionKind: "url_watch",
          payload: { url: "https://example.com/releases" },
        },
        localMs(2026, 12, 22, 12, 0)
      );
      const wRun1 = await svc.runDueTasks(localMs(2026, 12, 22, 12, 31), 90);
      expect(wRun1.executedIds).toContain(watcher.id);
      expect(wRun1.emitted.filter((c) => c.kind === "watcher_alert").length).toBe(0);

      // Unchanged on second poll -> still silent
      const wRun2 = await svc.runDueTasks(localMs(2026, 12, 22, 13, 5), 90);
      expect(wRun2.emitted.filter((c) => c.kind === "watcher_alert").length).toBe(0);

      // Page updates -> emits watcher_alert
      pageBody = "<html><body><h1>Release v2.0</h1><p>Major agent runtime upgrade</p></body></html>";
      const wRun3 = await svc.runDueTasks(localMs(2026, 12, 22, 13, 40), 90);
      expect(wRun3.emitted.filter((c) => c.kind === "watcher_alert").length).toBe(1);
      expect(wRun3.emitted[0]!.title).toContain("监控开源发布页");
    } finally {
      cleanup();
    }
  });
});

describe("v5.0 HeartbeatPatrolEngine & ChiefAgentHub integration", () => {
  test("short-circuits with zero LLM calls when all clear, respects LLM silence, and emits on high signal", async () => {
    let llmCalls = 0;
    const clearEngine = new HeartbeatPatrolEngine({
      mail: { listMessages: () => [] } as any,
      dingtalk: {
        getSchedule: async () => ({ ok: true, range: "today" as const, count: 0, events: [] }),
        getTodos: async () => ({ ok: true, mode: "overdue" as const, count: 0, tasks: [] }),
      } as any,
      getOpenCommitments: () => [],
      getAgentSessions: () => [],
      llmInvoker: async () => {
        llmCalls += 1;
        return null;
      },
    });

    const clearRes = await clearEngine.evaluate({ nowMs: localMs(2026, 12, 22, 10, 30) });
    expect(clearRes.decision.engine).toBe("silent_short_circuit");
    expect(clearRes.decision.shouldNotify).toBe(false);
    expect(clearRes.card).toBeNull();
    expect(llmCalls).toBe(0);

    // Weekday slot check: Saturday 2026-12-26 skipped when weekdaysOnly=true
    expect(clearEngine.isSlotDue(localMs(2026, 12, 26, 10, 30), ["10:30"], true, 90, {})).toBeNull();
    expect(clearEngine.isSlotDue(localMs(2026, 12, 26, 10, 30), ["10:30"], false, 90, {})).toBe("2026-12-26_10:30");

    // With real signals: LLM chooses shouldNotify=false -> stays quiet
    const quietByLlm = new HeartbeatPatrolEngine({
      mail: {
        listMessages: () => [
          {
            id: "stale_1",
            category: "action",
            fromName: "李总",
            fromEmail: "li@example.com",
            subject: "合作条款确认",
            oneLineSummary: "待回复条款意见",
            snippet: "",
            needsReply: true,
            isReadRemote: false,
            dateMs: localMs(2026, 12, 21, 9, 0),
          },
        ],
      } as any,
      dingtalk: {
        getSchedule: async () => ({ ok: true, range: "today" as const, count: 0, events: [] }),
        getTodos: async () => ({ ok: true, mode: "overdue" as const, count: 0, tasks: [] }),
      } as any,
      llmInvoker: async () =>
        JSON.stringify({
          shouldNotify: false,
          priority: "normal",
          title: "",
          subtitle: "",
          summaryMarkdown: "",
          suggestedPrompt: "",
          reason: "not_urgent_now",
        }),
    });
    const silentRes = await quietByLlm.evaluate({ nowMs: localMs(2026, 12, 22, 10, 30) });
    expect(silentRes.decision.engine).toBe("llm");
    expect(silentRes.decision.shouldNotify).toBe(false);
    expect(silentRes.card).toBeNull();

    // LLM returns shouldNotify=true -> emits heartbeat_insight card
    const alertByLlm = new HeartbeatPatrolEngine({
      mail: { listMessages: () => [] } as any,
      dingtalk: {
        getSchedule: async () => ({ ok: true, range: "today" as const, count: 0, events: [] }),
        getTodos: async () => ({ ok: true, mode: "overdue" as const, count: 0, tasks: [] }),
      } as any,
      getAgentSessions: () => [
        {
          backend: "codex",
          sessionId: "sess_fail_1",
          title: "修复 Android 构建失败",
          projectDisplayName: "one_more_step",
          status: "failed",
          updatedAtMs: localMs(2026, 12, 22, 9, 50),
          lastSummary: "Gradle compileDebugKotlin exited with code 1",
        },
      ],
      llmInvoker: async () =>
        JSON.stringify({
          shouldNotify: true,
          priority: "urgent",
          title: "Mac 后台任务构建失败需处理",
          subtitle: "Codex · one_more_step",
          summaryMarkdown: "你的 Codex 任务「修复 Android 构建失败」已报错退出，建议查看日志并重试。",
          suggestedPrompt: "帮我检查 sess_fail_1 的报错原因并重新拉起修复。",
          reason: "failed_mac_agent",
        }),
    });
    const alertRes = await alertByLlm.evaluate({ nowMs: localMs(2026, 12, 22, 10, 30) });
    expect(alertRes.decision.shouldNotify).toBe(true);
    expect(alertRes.card?.kind).toBe("heartbeat_insight");
    expect(alertRes.card?.priority).toBe("urgent");
    expect(alertRes.card?.title).toContain("Mac 后台任务构建失败需处理");
  });

  test("ChiefAgentHub executes chief_schedule_manage CRUD, chief_heartbeat_run, and enforces daily heartbeat cap", async () => {
    const { homeDir, cleanup } = makeTempHome();
    try {
      const delivered: ProactiveCard[] = [];
      const hub = new ChiefAgentHub({
        homeDir,
        mail: {
          getStatus: () => ({ accountCount: 0, counts: { urgent: 0, action: 0, digest: 0, noise: 0 } }),
          listMessages: () => [],
          listDrafts: () => [],
        } as any,
        dingtalk: {
          getSchedule: async (range: "today" | "tomorrow") => ({ ok: true, range, count: 0, events: [] }),
          getTodos: async (mode: "overdue" | "due_today") => ({ ok: true, mode, count: 0, tasks: [] }),
        } as any,
        hfRadar: {
          getConfig: () => ({ enabled: false, scheduleTime: "08:30" }),
          getCachedSnapshot: () => null,
          hasTodaySnapshot: () => true,
        } as any,
        driveRadar: {
          getConfig: () => ({ enabled: false, scheduleTime: "09:00" }),
          getSnapshotSummary: () => ({ ok: false, totalDocs: 0, totalIndexPapers: 0, recentTitles: [], rootPaths: [] }),
          buildDailyPush: async () => ({ ok: false, dateKey: "2026-12-22", mode: "empty", title: "", subtitle: "", items: [], markdown: "", spokenSummary: "", curatedBy: "heuristic", rootPaths: [] }),
        } as any,
        llmInvoker: async () =>
          JSON.stringify({
            shouldNotify: true,
            priority: "normal",
            title: "有 1 项未闭环待办建议跟进",
            subtitle: "参谋巡检",
            summaryMarkdown: "「发送周报」尚未闭环，建议今日下班前处理。",
            suggestedPrompt: "帮我整理本周周报要点。",
            reason: "open_commitment",
          }),
        hooks: {
          getOpenCommitments: () => [{ title: "发送周报", dueHint: "今日" }],
          deliverProactiveCard: async (card) => {
            delivered.push(card);
            return { deliveredVia: "direct" };
          },
        },
      });

      // 1. chief_schedule_manage create / list / pause / resume / run_now / delete
      const created = await hub.executeTool("chief_schedule_manage", {
        action: "create",
        title: "周五复盘邮件与待办",
        kind: "cron",
        cronExpr: "0 16 * * 5",
        actionKind: "reminder",
        message: "核对本周未回复邮件和未完成承诺",
      });
      expect(created.ok).toBe(true);
      const id = (created.data?.item as any)?.id as string;
      expect(id).toBeTruthy();

      const listed = await hub.executeTool("chief_schedule_manage", { action: "list" });
      expect(listed.ok).toBe(true);
      expect(((listed.data?.items as any[]) || []).length).toBe(1);

      const paused = await hub.executeTool("chief_schedule_manage", { action: "pause", id });
      expect(paused.ok).toBe(true);
      expect((paused.data?.item as any)?.enabled).toBe(false);

      const resumed = await hub.executeTool("chief_schedule_manage", { action: "resume", id });
      expect(resumed.ok).toBe(true);
      expect((resumed.data?.item as any)?.enabled).toBe(true);

      const ranNow = await hub.executeTool("chief_schedule_manage", { action: "run_now", id });
      expect(ranNow.ok).toBe(true);
      expect(delivered.some((c) => c.kind === "custom_schedule")).toBe(true);

      const deleted = await hub.executeTool("chief_schedule_manage", { action: "delete", id });
      expect(deleted.ok).toBe(true);
      expect(hub.listSchedulesForUi().length).toBe(0);

      // 2. Daily Heartbeat cap = 1: first slot (10:30) emits, second slot (15:30) is capped!
      hub.proactive.updateConfig({
        heartbeatEnabled: true,
        heartbeatTimes: ["10:30", "15:30"],
        heartbeatWeekdaysOnly: true,
        heartbeatMaxDailyCards: 1,
      });

      const tick1 = await hub.runSchedulerTick(localMs(2026, 12, 22, 10, 40)); // Tuesday +10m catch-up
      expect(tick1.heartbeatEmitted).toBe(true);

      const tick2 = await hub.runSchedulerTick(localMs(2026, 12, 22, 15, 30));
      expect(tick2.heartbeatEmitted).toBe(false);

      // 3. Manual chief_heartbeat_run tool
      const manualHb = await hub.executeTool("chief_heartbeat_run", { emitCard: false });
      expect(manualHb.ok).toBe(true);
      expect(manualHb.spokenSummary.length).toBeGreaterThan(5);
    } finally {
      cleanup();
    }
  });
});
