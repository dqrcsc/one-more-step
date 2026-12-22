import type { CalendarJournalEntry, SecretaryCommitmentItem } from "@oms/shared-protocol";
import type { ProactiveCard, ProactiveCardAction } from "./proactive-engine.js";
import { isWithinDailyCatchUpWindow } from "./personal-scheduler.js";

export interface OpenLoopTrackerHooks {
  listCommitments?: (includeDone?: boolean, nowMs?: number) => SecretaryCommitmentItem[];
  listCalendarEntries?: (opts: {
    date?: string;
    startDate?: string;
    endDate?: string;
    status?: "all" | "open" | "done";
    limit?: number;
  }) => CalendarJournalEntry[];
  onLog?: (msg: string) => void;
}

export interface OpenLoopRunOptions {
  nowMs?: number;
  reviewTime?: string; // HH:MM default "17:30"
  catchUpGraceMinutes?: number;
  staleHoursThreshold?: number; // Default 48
  dueLeadMinutes?: number; // Default 60
  alreadySentReviewDateKey?: string | null;
  forceReview?: boolean;
}

export interface OpenLoopScanResult {
  dueSoonCards: ProactiveCard[];
  staleReviewCard: ProactiveCard | null;
  counts: {
    dueSoonJournals: number;
    dueSoonCommitments: number;
    staleCommitments: number;
    overdueJournals: number;
  };
}

export function formatLocalYmd(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function addDaysYmd(baseMs: number, deltaDays: number): string {
  const d = new Date(baseMs);
  d.setDate(d.getDate() + deltaDays);
  return formatLocalYmd(d.getTime());
}

/**
 * Parses a local timestamp from a `YYYY-MM-DD` date + `HH:MM` timeHint.
 */
export function parseJournalDateTimeMs(dateYmd: string, timeHint?: string): number | null {
  if (!timeHint) return null;
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateYmd || "").trim());
  const tm = /^(\d{1,2})[:：](\d{2})$/.exec(String(timeHint || "").trim());
  if (!dm || !tm) return null;
  const y = Number(dm[1]);
  const mon = Number(dm[2]);
  const day = Number(dm[3]);
  const h = Number(tm[1]);
  const min = Number(tm[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return new Date(y, mon - 1, day, h, min, 0, 0).getTime();
}

/**
 * Best-effort parser for Chinese / ISO dueHint strings like:
 * - "15:00" / "今日 15:30" / "今天下午3点" / "今天晚上8点半" / "2026-12-22 14:30"
 * Returns local epoch ms only when a specific target clock time can be resolved unambiguously.
 */
export function parseCommitmentDueTimeMs(dueHint: string | undefined, nowMs: number): number | null {
  const raw = String(dueHint || "").trim();
  if (!raw) return null;

  // Reject hints explicitly pointing to future days like 明天/后天/下周 unless explicit YYYY-MM-DD matches today
  const explicitDateMatch = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(raw);
  const now = new Date(nowMs);
  let targetYear = now.getFullYear();
  let targetMonth = now.getMonth() + 1;
  let targetDay = now.getDate();

  if (explicitDateMatch) {
    targetYear = Number(explicitDateMatch[1]);
    targetMonth = Number(explicitDateMatch[2]);
    targetDay = Number(explicitDateMatch[3]);
  } else if (/(明天|明日|后天|下周|下个月)/.test(raw)) {
    return null;
  }

  // Case 1: explicit HH:MM
  const hhmm = /(\d{1,2})[:：](\d{2})/.exec(raw);
  if (hhmm) {
    let h = Number(hhmm[1]);
    const min = Number(hhmm[2]);
    if (/(下午|傍晚|晚上|晚间)/.test(raw) && h >= 1 && h <= 11) {
      h += 12;
    }
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      return new Date(targetYear, targetMonth - 1, targetDay, h, min, 0, 0).getTime();
    }
  }

  // Case 2: Chinese clock expression e.g. "下午3点", "15点半", "晚上8点15分"
  const cnClock = /(上午|早上|早晨|中午|下午|傍晚|晚上|晚间)?\s*(\d{1,2})\s*[点时](半|(\d{1,2})\s*分?)?/.exec(raw);
  if (cnClock) {
    const period = cnClock[1] || "";
    let h = Number(cnClock[2]);
    const tail = cnClock[3] || "";
    const min = tail === "半" ? 30 : cnClock[4] ? Number(cnClock[4]) : 0;
    if (/(下午|傍晚|晚上|晚间)/.test(period) && h >= 1 && h <= 11) {
      h += 12;
    } else if (period === "中午" && h >= 1 && h <= 5) {
      h += 12;
    }
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      return new Date(targetYear, targetMonth - 1, targetDay, h, min, 0, 0).getTime();
    }
  }

  return null;
}

/**
 * Tracks open commitments (`SecretaryCore`) and undone calendar journal entries (`CalendarJournalStore`):
 * 1. Emits timely due-soon cards 0..60 minutes before scheduled time hints.
 * 2. Consolidates >48h stale open commitments & overdue undone journal items into at most 1 daily review card.
 */
export class OpenLoopTrackerEngine {
  private readonly hooks: OpenLoopTrackerHooks;

  constructor(hooks: OpenLoopTrackerHooks) {
    this.hooks = hooks;
  }

  public scan(opts: OpenLoopRunOptions = {}): OpenLoopScanResult {
    const nowMs = opts.nowMs ?? Date.now();
    const todayYmd = formatLocalYmd(nowMs);
    const lookbackStartYmd = addDaysYmd(nowMs, -14);
    const staleThresholdMs = (opts.staleHoursThreshold ?? 48) * 3600_000;
    const dueLeadMs = (opts.dueLeadMinutes ?? 60) * 60_000;

    const openCommitments = (this.hooks.listCommitments?.(false, nowMs) || []).filter(
      (c) =>
        c.status === "open" ||
        (c.status === "snoozed" && typeof c.snoozedUntilMs === "number" && c.snoozedUntilMs <= nowMs)
    );
    const todayJournals =
      this.hooks.listCalendarEntries?.({
        date: todayYmd,
        status: "open",
        limit: 40,
      }) || [];
    const recentOpenJournals =
      this.hooks.listCalendarEntries?.({
        startDate: lookbackStartYmd,
        endDate: addDaysYmd(nowMs, -1),
        status: "open",
        limit: 40,
      }) || [];

    const dueSoonCards: ProactiveCard[] = [];
    let dueSoonJournals = 0;
    let dueSoonCommitments = 0;

    // 1A. Today's timed calendar journal entries due within 0..60 min
    for (const entry of todayJournals) {
      if (entry.done) continue;
      const dueAtMs = parseJournalDateTimeMs(entry.date, entry.timeHint);
      if (!dueAtMs) continue;
      const diffMs = dueAtMs - nowMs;
      if (diffMs < 0 || diffMs > dueLeadMs) continue;

      dueSoonJournals += 1;
      const minsLeft = Math.max(1, Math.round(diffMs / 60_000));
      const cardId = `open_loop:journal:${entry.id}:${todayYmd}`;
      dueSoonCards.push({
        cardId,
        kind: "open_loop_review",
        title: `🗓️ 手账临期提醒：${entry.content.slice(0, 30)}`,
        subtitle: `今日 ${entry.timeHint} · 还有约 ${minsLeft} 分钟`,
        assistantMarkdown: [
          `你在日历手账里记下的事项即将到点：`,
          `- **时间**：今日 ${entry.timeHint}（约 ${minsLeft} 分钟后）`,
          `- **内容**：${entry.content}`,
          "",
          "办妥后可以直接点下方标记完成，或顺延到明天。",
        ].join("\n"),
        notificationTitle: `🗓️ 手账提醒 · ${entry.timeHint}`,
        notificationBody: `${entry.content.slice(0, 80)}（约 ${minsLeft} 分钟后）`,
        actions: [
          {
            id: "journal_done",
            label: "标记完成",
            style: "primary",
            mode: "chief_tool",
            toolName: "chief_journal_done",
            toolArgs: { entryId: entry.id, done: true },
            resolvedLabel: "已完成",
          },
          {
            id: "journal_snooze",
            label: "顺延到明天",
            style: "secondary",
            mode: "chief_tool",
            toolName: "chief_journal_done",
            toolArgs: { entryId: entry.id, snoozeToTomorrow: true },
            resolvedLabel: "已顺延至明日",
          },
          {
            id: "journal_discuss",
            label: "展开处理",
            style: "ghost",
            mode: "chat_prompt",
            prompt: `帮我准备并推进日历手账里的这项临期任务：「${entry.content}」（时间：今日 ${entry.timeHint}）。`,
          },
        ],
        priority: entry.category === "important" ? "urgent" : "normal",
        respectQuietHours: true,
        createdAtMs: nowMs,
        metadata: { subtype: "due_soon_journal", entryId: entry.id, date: entry.date, timeHint: entry.timeHint },
      });
    }

    // 1B. Open commitments with explicit today clock dueHint due within 0..60 min
    for (const cmt of openCommitments) {
      const dueAtMs = parseCommitmentDueTimeMs(cmt.dueHint, nowMs);
      if (!dueAtMs) continue;
      const diffMs = dueAtMs - nowMs;
      if (diffMs < 0 || diffMs > dueLeadMs) continue;

      dueSoonCommitments += 1;
      const minsLeft = Math.max(1, Math.round(diffMs / 60_000));
      const cardId = `open_loop:cmt_due:${cmt.id}:${todayYmd}`;
      dueSoonCards.push({
        cardId,
        kind: "open_loop_review",
        title: `⏳ 承诺临期提醒：${cmt.title.slice(0, 30)}`,
        subtitle: `${cmt.dueHint || "今日"} · 还有约 ${minsLeft} 分钟`,
        assistantMarkdown: [
          `你有一项记下的待办承诺即将到期：`,
          `- **事项**：${cmt.title}`,
          ...(cmt.dueHint ? [`- **截止提示**：${cmt.dueHint}`] : []),
          ...(cmt.source ? [`- **来源**：${cmt.source}`] : []),
        ].join("\n"),
        notificationTitle: `⏳ 承诺临期 · ${cmt.dueHint || "今日"}`,
        notificationBody: `${cmt.title.slice(0, 84)}`,
        actions: [
          {
            id: "cmt_done",
            label: "标记完成",
            style: "primary",
            mode: "chief_tool",
            toolName: "chief_commitment_action",
            toolArgs: { action: "done", commitmentId: cmt.id },
            resolvedLabel: "已完成",
          },
          {
            id: "cmt_snooze",
            label: "顺延到明天",
            style: "secondary",
            mode: "chief_tool",
            toolName: "chief_commitment_action",
            toolArgs: { action: "snooze", commitmentId: cmt.id, snoozeHours: 24 },
            resolvedLabel: "已顺延 24 小时",
          },
          {
            id: "cmt_dispatch",
            label: "派 Mac 推进",
            style: "ghost",
            mode: "chat_prompt",
            prompt: `请帮我推进这项待办承诺「${cmt.title}」，先评估是否需要查邮件/文档或派给 Mac 后台智能体协助完成。`,
          },
        ],
        priority: "normal",
        respectQuietHours: true,
        createdAtMs: nowMs,
        metadata: { subtype: "due_soon_commitment", commitmentId: cmt.id },
      });
    }

    // 2. Daily consolidated Stale Open-Loop Review Card (>48h commitments + past undone journal entries)
    const staleCommitments = openCommitments
      .filter((c) => nowMs - c.createdAtMs >= staleThresholdMs)
      .sort((a, b) => a.createdAtMs - b.createdAtMs);
    const overdueJournals = recentOpenJournals
      .filter((e) => !e.done && e.date < todayYmd)
      .sort((a, b) => b.date.localeCompare(a.date));

    let staleReviewCard: ProactiveCard | null = null;
    const reviewTime = opts.reviewTime || "17:30";
    const graceMin = opts.catchUpGraceMinutes ?? 90;
    const inReviewWindow =
      Boolean(opts.forceReview) ||
      (opts.alreadySentReviewDateKey !== todayYmd &&
        isWithinDailyCatchUpWindow(nowMs, reviewTime, graceMin).inWindow);

    if (inReviewWindow && (staleCommitments.length > 0 || overdueJournals.length > 0)) {
      staleReviewCard = this.buildStaleReviewCard({
        nowMs,
        todayYmd,
        staleCommitments,
        overdueJournals,
        force: Boolean(opts.forceReview),
      });
    }

    return {
      dueSoonCards: dueSoonCards.slice(0, 3),
      staleReviewCard,
      counts: {
        dueSoonJournals,
        dueSoonCommitments,
        staleCommitments: staleCommitments.length,
        overdueJournals: overdueJournals.length,
      },
    };
  }

  public buildStaleReviewCard(params: {
    nowMs: number;
    todayYmd: string;
    staleCommitments: SecretaryCommitmentItem[];
    overdueJournals: CalendarJournalEntry[];
    force?: boolean;
  }): ProactiveCard {
    const { nowMs, todayYmd, staleCommitments, overdueJournals, force } = params;
    const totalCount = staleCommitments.length + overdueJournals.length;
    const lines: string[] = [
      `帮你盘点了 **${totalCount} 项**超过 48 小时或往日未闭环的事项，挑重点清理一下：`,
      "",
    ];
    if (staleCommitments.length > 0) {
      lines.push(`**📌 超过 48h 未闭环承诺 (${staleCommitments.length})**`);
      for (const c of staleCommitments.slice(0, 4)) {
        const ageDays = Math.max(2, Math.floor((nowMs - c.createdAtMs) / (24 * 3600_000)));
        lines.push(`- ${c.title}（已挂起 ${ageDays} 天${c.dueHint ? ` · ${c.dueHint}` : ""}）`);
      }
    }
    if (overdueJournals.length > 0) {
      lines.push(`**🗓️ 往日未完成日历手账 (${overdueJournals.length})**`);
      for (const e of overdueJournals.slice(0, 4)) {
        lines.push(`- [${e.date}${e.timeHint ? ` ${e.timeHint}` : ""}] ${e.content.slice(0, 72)}`);
      }
    }
    lines.push("", "可以直接一键标记最久的一项完成/顺延，或者点「逐条清理」让我在对话里帮你逐个闭环。");

    const topCmt = staleCommitments[0];
    const topJournal = !topCmt ? overdueJournals[0] : undefined;
    const cardId = force ? `open_loop:review:test:${String(nowMs).slice(-6)}` : `open_loop:review:${todayYmd}`;

    const actions: ProactiveCardAction[] = [];
    if (topCmt) {
      actions.push(
        {
          id: "open_loop_done_top",
          label: "首项已完成",
          style: "primary",
          mode: "chief_tool",
          toolName: "chief_commitment_action",
          toolArgs: { action: "done", commitmentId: topCmt.id },
          resolvedLabel: "首项已闭环",
        },
        {
          id: "open_loop_snooze_top",
          label: "顺延到明天",
          style: "secondary",
          mode: "chief_tool",
          toolName: "chief_commitment_action",
          toolArgs: { action: "snooze", commitmentId: topCmt.id, snoozeHours: 24 },
          resolvedLabel: "已顺延至明日",
        }
      );
    } else if (topJournal) {
      actions.push(
        {
          id: "open_loop_done_top",
          label: "首项已完成",
          style: "primary",
          mode: "chief_tool",
          toolName: "chief_journal_done",
          toolArgs: { entryId: topJournal.id, done: true },
          resolvedLabel: "首项已闭环",
        },
        {
          id: "open_loop_snooze_top",
          label: "顺延到明天",
          style: "secondary",
          mode: "chief_tool",
          toolName: "chief_journal_done",
          toolArgs: { entryId: topJournal.id, snoozeToTomorrow: true },
          resolvedLabel: "已顺延至明日",
        }
      );
    }

    actions.push({
      id: "open_loop_triage_all",
      label: "逐条清理",
      style: actions.length === 0 ? "primary" : "ghost",
      mode: "chat_prompt",
      prompt: "请把我当前所有超过 48 小时未闭环的承诺和往日未完成日历手账列出来，逐条建议该完成、顺延、放弃还是派给 Mac 后台智能体推进。",
    });

    return {
      cardId,
      kind: "open_loop_review",
      title: `🔄 未闭环事项清理（${totalCount} 项）`,
      subtitle: `${staleCommitments.length} 条逾期承诺 · ${overdueJournals.length} 条往日手账`,
      assistantMarkdown: lines.join("\n"),
      notificationTitle: `🔄 有 ${totalCount} 项未闭环事项待清理`,
      notificationBody: topCmt
        ? `挂起最久：${topCmt.title.slice(0, 68)}`
        : topJournal
          ? `往日手账：${topJournal.content.slice(0, 68)}`
          : "点击快速标记完成或顺延",
      actions,
      priority: "normal",
      respectQuietHours: !force,
      createdAtMs: nowMs,
      metadata: {
        subtype: "stale_review",
        dateKey: todayYmd,
        staleCommitmentIds: staleCommitments.slice(0, 6).map((c) => c.id),
        overdueJournalIds: overdueJournals.slice(0, 6).map((e) => e.id),
      },
    };
  }

  public buildTestCard(nowMs = Date.now()): ProactiveCard {
    const scan = this.scan({ nowMs, forceReview: true, staleHoursThreshold: 0 });
    if (scan.staleReviewCard) {
      return scan.staleReviewCard;
    }
    const suffix = String(nowMs).slice(-6);
    const cardId = `open_loop:test:${suffix}`;
    return {
      cardId,
      kind: "open_loop_review",
      title: "🔄 未闭环事项追踪（演示）",
      subtitle: "承诺与日历手账闭环引擎",
      assistantMarkdown: [
        "我刚核查了你的承诺清单与日历手账，目前所有事项都已及时闭环，没有超期遗留。",
        "",
        "当存在以下情况时，我会自动推送闭环卡片：",
        "- 今日日历手账或带具体时间的承诺**提前 30~60 分钟**临期提醒；",
        "- 超过 **48 小时未闭环**的承诺或往日未完成手账，每天汇总 1 张轻量清理卡。",
      ].join("\n"),
      notificationTitle: "🔄 未闭环追踪状态良好",
      notificationBody: "当前无超期承诺与未完成手账，闭环追踪引擎运行中",
      actions: [
        {
          id: "open_loop_check",
          label: "查看全部承诺",
          style: "primary",
          mode: "chat_prompt",
          prompt: "帮我查看目前所有开放中的待办承诺，看看有没有需要拆解或顺延的。",
        },
        {
          id: "open_loop_dismiss",
          label: "知道了",
          style: "ghost",
          mode: "chief_tool",
          toolName: "chief_proactive_dismiss",
          toolArgs: { cardId },
          resolvedLabel: "已阅",
        },
      ],
      priority: "normal",
      respectQuietHours: false,
      createdAtMs: nowMs,
      metadata: { subtype: "test_all_clear" },
    };
  }
}
