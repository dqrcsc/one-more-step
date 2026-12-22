import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProactiveChiefEngine, type ProactiveCard } from "../src/chief/proactive-engine.js";
import {
  OpenLoopTrackerEngine,
  parseCommitmentDueTimeMs,
  parseJournalDateTimeMs,
} from "../src/chief/open-loop-tracker.js";
import { ChiefAgentHub } from "../src/chief/chief-agent-hub.js";
import { SecretaryCore } from "../src/memory/secretary-core.js";
import { CalendarJournalStore } from "../src/calendar/calendar-journal-store.js";

function makeTempHome(): { homeDir: string; cleanup: () => void } {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-v51-"));
  return {
    homeDir,
    cleanup: () => fs.rmSync(homeDir, { recursive: true, force: true }),
  };
}

function localMs(year: number, month: number, day: number, hour: number, minute: number): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function localIso(year: number, month: number, day: number, hour: number, minute: number): string {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

describe("v5.1 Prepare-then-Approve (Auto Mail Draft & Auto Meeting Pre-Brief)", () => {
  test("auto-drafts reply for needsReply human mails (never auto-sends) and skips noreply bots", async () => {
    const { homeDir, cleanup } = makeTempHome();
    try {
      const createdDrafts: any[] = [];
      let sendMailCalled = false;

      const engine = new ProactiveChiefEngine({
        homeDir,
        mail: {
          getStatus: () => ({ accountCount: 1, counts: { urgent: 1, action: 1, digest: 0, noise: 0 } }),
          listMessages: () => [
            {
              id: "m_human_1",
              category: "urgent",
              fromName: "王总",
              fromEmail: "wang@partner.com",
              subject: "请确认周四合作方案终稿",
              oneLineSummary: "希望今天下班前确认合作方案终稿",
              snippet: "请今天确认合作方案",
              needsReply: true,
              isReadRemote: false,
              dateMs: localMs(2026, 12, 22, 10, 0),
              actionItems: ["回复确认合作方案"],
            },
            {
              id: "m_bot_1",
              category: "urgent",
              fromName: "系统告警",
              fromEmail: "no-reply@cloud.example.com",
              subject: "账单扣款通知",
              oneLineSummary: "月度扣款已完成",
              snippet: "无需回复",
              needsReply: true,
              isReadRemote: false,
              dateMs: localMs(2026, 12, 22, 10, 5),
              actionItems: [],
            },
          ],
          listDrafts: () => createdDrafts,
          createReplyDraft: async ({ mailId }: { mailId: string }) => {
            const draft = {
              draftId: `dr_${mailId}`,
              replyToMailId: mailId,
              to: ["wang@partner.com"],
              subject: "Re: 请确认周四合作方案终稿",
              bodyText: "王总您好，\n\n合作方案终稿我已查收，核对无误，按此版本推进即可。\n\n祝好",
              status: "draft",
            };
            createdDrafts.push(draft);
            return draft;
          },
          sendDraft: async () => {
            sendMailCalled = true;
            throw new Error("MUST NEVER AUTO-SEND");
          },
        } as any,
        dingtalk: {
          getSchedule: async (range: "today" | "tomorrow") => ({ ok: true, range, count: 0, events: [] }),
        } as any,
        driveRadar: {
          getConfig: () => ({ enabled: false, scheduleTime: "09:00" }),
          getSnapshotSummary: () => ({ ok: false, totalDocs: 0, totalIndexPapers: 0, recentTitles: [], rootPaths: [] }),
        } as any,
        deliverCard: async () => ({ deliveredVia: "direct" }),
      });

      const cards = await engine.handleMailSyncCompleted(localMs(2026, 12, 22, 10, 10));
      expect(sendMailCalled).toBe(false);
      expect(cards.length).toBe(2);

      const humanCard = cards.find((c) => c.cardId === "mail:m_human_1")!;
      expect(humanCard.subtitle).toContain("已备好草稿");
      expect(humanCard.assistantMarkdown).toContain("已在后台预起草回复");
      const primaryAct = humanCard.actions[0]!;
      expect(primaryAct.mode).toBe("confirm_draft_send");
      expect(primaryAct.label).toBe("审阅并发送草稿");
      expect((primaryAct.toolArgs as any)?.draftId).toBe("dr_m_human_1");
      expect((humanCard.metadata as any)?.draftPreview?.draftId).toBe("dr_m_human_1");

      // Bot noreply mail must NOT auto-draft
      const botCard = cards.find((c) => c.cardId === "mail:m_bot_1")!;
      expect((botCard.metadata as any)?.draftPreview).toBeUndefined();
      expect(botCard.actions[0]!.mode).toBe("chat_prompt");
      expect(createdDrafts.length).toBe(1);
    } finally {
      cleanup();
    }
  });

  test("auto-generates meeting 1-page pre-brief with LLM and degrades cleanly when LLM fails", async () => {
    const { homeDir, cleanup } = makeTempHome();
    try {
      const event = {
        id: "ev_arch_review",
        calendarId: "primary",
        title: "AI Agent 记忆架构评审",
        startTime: localIso(2026, 12, 22, 15, 0),
        endTime: localIso(2026, 12, 22, 16, 0),
        location: "线上会议",
        organizer: "技术总监",
        attendees: ["技术总监", "算法负责人"],
        description: "评审 v5.2 实体图谱与向量召回设计",
        status: "confirmed",
      };

      const engineWithLlm = new ProactiveChiefEngine({
        homeDir,
        mail: {
          getStatus: () => ({ accountCount: 1, counts: { urgent: 0, action: 1, digest: 0, noise: 0 } }),
          listMessages: () => [
            {
              id: "m_arch_1",
              category: "action",
              fromName: "技术总监",
              fromEmail: "cto@example.com",
              subject: "AI Agent 记忆架构评审前置问题",
              oneLineSummary: "重点关注离线降级与 SQLite 体积控制",
              snippet: "重点关注离线降级",
              needsReply: false,
              isReadRemote: false,
              dateMs: localMs(2026, 12, 21, 18, 0),
              actionItems: [],
            },
          ],
        } as any,
        dingtalk: {
          getSchedule: async (range: "today" | "tomorrow") => ({
            ok: true,
            range,
            count: range === "today" ? 1 : 0,
            events: range === "today" ? [event] : [],
          }),
        } as any,
        driveRadar: {
          getConfig: () => ({ enabled: false, scheduleTime: "09:00" }),
          getSnapshotSummary: () => ({ ok: false, totalDocs: 0, totalIndexPapers: 0, recentTitles: [], rootPaths: [] }),
        } as any,
        searchVaultNotes: () => [{ title: "Personal Agent 记忆架构笔记", relPath: "04_topics/agent_memory.md" }],
        getOpenCommitments: () => [{ title: "敲定记忆架构离线降级策略" }],
        llmInvoker: async () =>
          JSON.stringify({
            bullets: [
              "核心目标：拍板 v5.2 实体图谱与混合语义召回的落地方案",
              "技术总监邮件关切：必须保障无网/无 Key 下的离线降级与 SQLite 体积可控",
              "可参考 Vault 笔记《Personal Agent 记忆架构笔记》中的双层索引对比",
              "建议会前确认的拍板项：首版是否仅对高价值记忆增量建向量缓存",
            ],
          }),
        deliverCard: async () => ({ deliveredVia: "direct" }),
      });

      const res = await engineWithLlm.runTick(localMs(2026, 12, 22, 13, 30));
      expect(res.emitted.length).toBe(1);
      const card = res.emitted[0]!;
      expect(card.kind).toBe("meeting_prep_ask");
      expect(card.title).toContain("会前简报已备好");
      expect(card.assistantMarkdown).toContain("已预生成会前 1 页简报");
      expect((card.metadata as any)?.preBrief?.generatedBy).toBe("llm");
      expect((card.metadata as any)?.preBrief?.bullets?.length).toBe(4);
      expect(card.actions[0]!.label).toBe("查看完整材料");

      // Test graceful heuristic fallback when LLM throws
      const home2 = makeTempHome();
      try {
        const engineFallback = new ProactiveChiefEngine({
          homeDir: home2.homeDir,
          mail: {
            getStatus: () => ({ accountCount: 0, counts: { urgent: 0, action: 0, digest: 0, noise: 0 } }),
            listMessages: () => [],
          } as any,
          dingtalk: {
            getSchedule: async (range: "today" | "tomorrow") => ({
              ok: true,
              range,
              count: range === "today" ? 1 : 0,
              events: range === "today" ? [event] : [],
            }),
          } as any,
          driveRadar: {
            getConfig: () => ({ enabled: false, scheduleTime: "09:00" }),
            getSnapshotSummary: () => ({ ok: false, totalDocs: 0, totalIndexPapers: 0, recentTitles: [], rootPaths: [] }),
          } as any,
          searchVaultNotes: () => [{ title: "Personal Agent 记忆架构笔记", relPath: "04_topics/agent_memory.md" }],
          llmInvoker: async () => {
            throw new Error("offline");
          },
          deliverCard: async () => ({ deliveredVia: "direct" }),
        });

        const fbRes = await engineFallback.runTick(localMs(2026, 12, 22, 13, 30));
        expect(fbRes.emitted.length).toBe(1);
        expect((fbRes.emitted[0]!.metadata as any)?.preBrief?.generatedBy).toBe("heuristic");
        expect(fbRes.emitted[0]!.assistantMarkdown).toContain("Personal Agent 记忆架构笔记");
      } finally {
        home2.cleanup();
      }
    } finally {
      cleanup();
    }
  });
});

describe("v5.1 OpenLoopTrackerEngine & ChiefAgentHub Commitment/Journal Actions", () => {
  test("parses due hints, fires due-soon reminders, consolidates >48h open loops, and closes loops via tools", async () => {
    const { homeDir, cleanup } = makeTempHome();
    try {
      const nowDueCheck = localMs(2026, 12, 22, 14, 25);
      expect(parseJournalDateTimeMs("2026-12-22", "15:00")).toBe(localMs(2026, 12, 22, 15, 0));
      expect(parseCommitmentDueTimeMs("今日下午3点", nowDueCheck)).toBe(localMs(2026, 12, 22, 15, 0));
      expect(parseCommitmentDueTimeMs("明天 15:00", nowDueCheck)).toBeNull();

      const secretary = new SecretaryCore(homeDir);
      const journal = new CalendarJournalStore(homeDir);

      // 1. Today's timed journal entry at 15:00 (due in 35m at 14:25)
      const todayEntry = journal.upsertEntry({
        date: "2026-12-22",
        timeHint: "15:00",
        content: "给财务核对发票抬头",
        category: "work",
        done: false,
      });

      // 2. Overdue yesterday journal entry
      const oldEntry = journal.upsertEntry({
        date: "2026-12-20",
        content: "整理客户拜访纪要",
        category: "work",
        done: false,
      });

      // 3. Stale (>48h) commitment + today due commitment
      const staleCmt = secretary.upsertCommitment({
        title: "发送 Q4 复盘报告给老板",
        dueHint: "本周内",
        source: "mobile",
      });
      // Backdate staleCmt createdAtMs to 3 days ago
      const statePath = path.join(homeDir, "chat", "secretary_state.json");
      const rawState = JSON.parse(fs.readFileSync(statePath, "utf8"));
      rawState.commitments[0].createdAtMs = localMs(2026, 12, 19, 10, 0);
      fs.writeFileSync(statePath, JSON.stringify(rawState, null, 2));

      const todayCmt = secretary.upsertCommitment({
        title: "确认下午供应商电话结论",
        dueHint: "今天 15:10",
        source: "mobile",
      });

      const delivered: ProactiveCard[] = [];
      const dispatched: string[] = [];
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
        hooks: {
          getOpenCommitments: () => secretary.listCommitments(false),
          listCommitments: (inc, ms) => secretary.listCommitments(inc, ms),
          updateCommitmentStatus: (id, st, opts) => secretary.setCommitmentStatus(id, st, opts),
          deleteCommitment: (id) => secretary.deleteCommitment(id),
          listCalendarEntries: (opts) => journal.listEntries(opts),
          toggleCalendarEntryDone: (id, d) => journal.toggleDone(id, d),
          snoozeCalendarEntry: (id, nextDate) => journal.snoozeEntryToDate(id, nextDate),
          dispatchMacAgent: async ({ prompt }) => {
            dispatched.push(prompt);
            return { ok: true, backend: "codex", sessionId: "sess_loop_1" };
          },
          deliverProactiveCard: async (card) => {
            delivered.push(card);
            return { deliveredVia: "direct" };
          },
        },
      });

      // Disable heartbeat so tick isolates open-loop cards cleanly
      hub.proactive.updateConfig({ heartbeatEnabled: false, openLoopReviewTime: "17:30" });

      // At 14:25: fires 2 due-soon cards (todayEntry @ 15:00 & todayCmt @ 15:10), NOT the 17:30 stale digest yet
      const tick1425 = await hub.runSchedulerTick(nowDueCheck);
      expect(tick1425.openLoopEmittedCount).toBe(2);
      expect(delivered.some((c) => c.cardId === `open_loop:journal:${todayEntry.id}:2026-12-22`)).toBe(true);
      expect(delivered.some((c) => c.cardId === `open_loop:cmt_due:${todayCmt.id}:2026-12-22`)).toBe(true);

      // Re-tick at 14:30 -> deduplicated, 0 new cards
      const tick1430 = await hub.runSchedulerTick(localMs(2026, 12, 22, 14, 30));
      expect(tick1430.openLoopEmittedCount).toBe(0);

      // At 17:45 (inside 17:30 catch-up window): emits 1 consolidated stale review card
      const tick1745 = await hub.runSchedulerTick(localMs(2026, 12, 22, 17, 45));
      expect(tick1745.openLoopEmittedCount).toBe(1);
      const reviewCard = delivered.find((c) => c.cardId === "open_loop:review:2026-12-22")!;
      expect(reviewCard.kind).toBe("open_loop_review");
      expect(reviewCard.assistantMarkdown).toContain("发送 Q4 复盘报告给老板");
      expect(reviewCard.assistantMarkdown).toContain("整理客户拜访纪要");

      // Re-tick at 17:50 -> daily review card already sent today -> 0 new cards
      const tick1750 = await hub.runSchedulerTick(localMs(2026, 12, 22, 17, 50));
      expect(tick1750.openLoopEmittedCount).toBe(0);

      // Close loops via ChiefAgentHub tools:
      // A. Snooze stale commitment -> disappears from open list until snooze expires
      const snoozeRes = await hub.executeTool("chief_commitment_action", {
        action: "snooze",
        commitmentId: staleCmt.id,
        snoozeHours: 24,
      });
      expect(snoozeRes.ok).toBe(true);
      expect(secretary.listCommitments(false, Date.now()).some((c) => c.id === staleCmt.id)).toBe(false);
      // After 25 hours, snoozed commitment automatically resurfaces!
      expect(secretary.listCommitments(false, Date.now() + 25 * 3600_000).some((c) => c.id === staleCmt.id)).toBe(true);

      // B. Mark todayCmt done
      const doneRes = await hub.executeTool("chief_commitment_action", {
        action: "done",
        commitmentId: todayCmt.id,
      });
      expect(doneRes.ok).toBe(true);
      expect(secretary.listCommitments(true).find((c) => c.id === todayCmt.id)?.status).toBe("done");

      // C. Dispatch staleCmt to Mac Agent
      const dispRes = await hub.executeTool("chief_commitment_action", {
        action: "dispatch",
        commitmentId: staleCmt.id,
      });
      expect(dispRes.ok).toBe(true);
      expect(dispatched.length).toBe(1);

      // D. Mark todayEntry done & snooze oldEntry to tomorrow
      const jDoneRes = await hub.executeTool("chief_journal_done", {
        entryId: todayEntry.id,
        done: true,
      });
      expect(jDoneRes.ok).toBe(true);
      expect(journal.getEntry(todayEntry.id)?.done).toBe(true);

      const jSnoozeRes = await hub.executeTool("chief_journal_done", {
        entryId: oldEntry.id,
        snoozeToDate: "2026-12-23",
      });
      expect(jSnoozeRes.ok).toBe(true);
      expect(journal.getEntry(oldEntry.id)?.date).toBe("2026-12-23");
      expect(journal.getEntry(oldEntry.id)?.done).toBe(false);

      // E. Direct OpenLoopTrackerEngine test card works cleanly
      const tracker = new OpenLoopTrackerEngine({
        listCommitments: () => [],
        listCalendarEntries: () => [],
      });
      const demoCard = tracker.buildTestCard(nowDueCheck);
      expect(demoCard.kind).toBe("open_loop_review");
    } finally {
      cleanup();
    }
  });
});
