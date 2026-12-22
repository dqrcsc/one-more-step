import type { MailSecretaryService } from "../mail/mail-service.js";
import type { MailLlmInvoker } from "../mail/mail-triage.js";
import type { DingTalkEventItem, DingTalkTodoItem, DingTalkWorkspaceBridge } from "./dingtalk-bridge.js";
import type { ProactiveCard } from "./proactive-engine.js";
import { isWithinDailyCatchUpWindow, type PersonalScheduleItem } from "./personal-scheduler.js";

export interface HeartbeatAgentSessionBrief {
  backend: string;
  sessionId: string;
  title: string;
  projectDisplayName?: string;
  status: string;
  updatedAtMs: number;
  lastSummary?: string;
}

export interface HeartbeatCommitmentBrief {
  title: string;
  dueHint?: string;
  source?: string;
}

export interface HeartbeatPatrolHooks {
  mail: MailSecretaryService;
  dingtalk: DingTalkWorkspaceBridge;
  llmInvoker?: MailLlmInvoker;
  getOpenCommitments?: () => HeartbeatCommitmentBrief[];
  getAgentSessions?: () => HeartbeatAgentSessionBrief[];
  getActiveSchedules?: () => PersonalScheduleItem[];
  onLog?: (msg: string) => void;
}

export interface HeartbeatDecision {
  shouldNotify: boolean;
  priority: "normal" | "urgent";
  title: string;
  subtitle: string;
  summaryMarkdown: string;
  suggestedPrompt: string;
  reason?: string;
  engine: "llm" | "heuristic" | "silent_short_circuit";
}

export interface HeartbeatRunOptions {
  nowMs?: number;
  force?: boolean;
  todayProactiveCount?: number;
}

function parseStrictHeartbeatJson(raw: string): Partial<HeartbeatDecision> | null {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(candidate.slice(start, end + 1));
    if (!obj || typeof obj !== "object") return null;
    return {
      shouldNotify: Boolean(obj.shouldNotify),
      priority: obj.priority === "urgent" ? "urgent" : "normal",
      title: typeof obj.title === "string" ? obj.title.trim().slice(0, 48) : "",
      subtitle: typeof obj.subtitle === "string" ? obj.subtitle.trim().slice(0, 40) : "",
      summaryMarkdown: typeof obj.summaryMarkdown === "string" ? obj.summaryMarkdown.trim().slice(0, 900) : "",
      suggestedPrompt: typeof obj.suggestedPrompt === "string" ? obj.suggestedPrompt.trim().slice(0, 240) : "",
      reason: typeof obj.reason === "string" ? obj.reason.trim().slice(0, 120) : undefined,
    };
  } catch {
    return null;
  }
}

export class HeartbeatPatrolEngine {
  private readonly hooks: HeartbeatPatrolHooks;

  constructor(hooks: HeartbeatPatrolHooks) {
    this.hooks = hooks;
  }

  public isSlotDue(
    nowMs: number,
    heartbeatTimes: string[],
    weekdaysOnly: boolean,
    graceMinutes: number,
    alreadyRanSlots: Record<string, number>
  ): string | null {
    const d = new Date(nowMs);
    if (weekdaysOnly) {
      const dow = d.getDay();
      if (dow === 0 || dow === 6) return null;
    }
    const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    for (const hhmm of heartbeatTimes) {
      const slotKey = `${dateKey}_${hhmm}`;
      if (alreadyRanSlots[slotKey]) continue;
      const win = isWithinDailyCatchUpWindow(nowMs, hhmm, graceMinutes);
      if (win.inWindow) {
        return slotKey;
      }
    }
    return null;
  }

  public async evaluate(opts: HeartbeatRunOptions = {}): Promise<{
    decision: HeartbeatDecision;
    card: ProactiveCard | null;
    signalCounts: {
      urgentOrStaleMails: number;
      upcomingMeetings: number;
      overdueTodos: number;
      openCommitments: number;
      failedOrStalledAgents: number;
    };
  }> {
    const nowMs = opts.nowMs ?? Date.now();
    const force = Boolean(opts.force);

    // 1. Gather compact multi-source signals
    const recentMails = this.hooks.mail
      .listMessages({ hours: 72, includeArchived: false, limit: 25 })
      .filter((m) => m.category !== "noise" && !m.isReadRemote);
    const urgentOrStaleMails = recentMails
      .filter((m) => m.category === "urgent" || (m.needsReply && nowMs - m.dateMs >= 18 * 3600_000))
      .slice(0, 4);

    const [todaySched, overdueTodosRes] = await Promise.all([
      this.hooks.dingtalk
        .getSchedule("today")
        .catch(() => ({ ok: false, range: "today" as const, count: 0, events: [] as DingTalkEventItem[] })),
      this.hooks.dingtalk
        .getTodos("overdue")
        .catch(() => ({ ok: false, mode: "overdue" as const, count: 0, tasks: [] as DingTalkTodoItem[] })),
    ]);

    const upcomingMeetings = (todaySched.events || [])
      .filter((ev) => {
        if (String(ev.status || "").toLowerCase() === "cancelled") return false;
        const st = Date.parse(ev.startTime);
        return Number.isFinite(st) && st > nowMs && st - nowMs <= 12 * 3600_000;
      })
      .slice(0, 4);
    const overdueTodos = (overdueTodosRes.tasks || []).slice(0, 5);
    const openCommitments = (this.hooks.getOpenCommitments?.() || []).slice(0, 6);

    const agentSessions = this.hooks.getAgentSessions?.() || [];
    const failedOrStalledAgents = agentSessions
      .filter(
        (s) =>
          (s.status === "failed" && nowMs - s.updatedAtMs <= 24 * 3600_000) ||
          (s.status === "running" && nowMs - s.updatedAtMs >= 20 * 60_000)
      )
      .slice(0, 4);

    const signalCounts = {
      urgentOrStaleMails: urgentOrStaleMails.length,
      upcomingMeetings: upcomingMeetings.length,
      overdueTodos: overdueTodos.length,
      openCommitments: openCommitments.length,
      failedOrStalledAgents: failedOrStalledAgents.length,
    };

    const totalSignals =
      signalCounts.urgentOrStaleMails +
      signalCounts.overdueTodos +
      signalCounts.openCommitments +
      signalCounts.failedOrStalledAgents;

    // 2. Zero-token short-circuit: stay silent when there is nothing actionable
    if (totalSignals === 0 && !force) {
      return {
        decision: {
          shouldNotify: false,
          priority: "normal",
          title: "",
          subtitle: "",
          summaryMarkdown: "",
          suggestedPrompt: "",
          reason: "all_clear",
          engine: "silent_short_circuit",
        },
        card: null,
        signalCounts,
      };
    }

    // 3. Build compact structured context (< 1200 tokens) for reflective LLM patrol
    const activeSchedules = (this.hooks.getActiveSchedules?.() || []).filter((s) => s.enabled).slice(0, 5);
    const contextLines: string[] = [
      `当前本地时间：${new Date(nowMs).toLocaleString("zh-CN", { hour12: false })}`,
      `今日已推送主动卡片数：${opts.todayProactiveCount ?? 0}`,
    ];
    if (urgentOrStaleMails.length > 0) {
      contextLines.push(
        "【需关注/超18h未回邮件】\n" +
          urgentOrStaleMails
            .map(
              (m) =>
                `- [${m.category}] ${m.fromName || m.fromEmail}：${m.subject.slice(0, 50)} (${Math.round((nowMs - m.dateMs) / 3600_000)}h前) — ${(m.oneLineSummary || m.snippet || "").slice(0, 70)}`
            )
            .join("\n")
      );
    }
    if (failedOrStalledAgents.length > 0) {
      contextLines.push(
        "【Mac 后台智能体异常/长运行任务】\n" +
          failedOrStalledAgents
            .map(
              (s) =>
                `- [${s.backend}/${s.status}] ${s.projectDisplayName || "Mac"} · ${s.title.slice(0, 44)}：${(s.lastSummary || "").slice(0, 80)}`
            )
            .join("\n")
      );
    }
    if (overdueTodos.length > 0) {
      contextLines.push(
        "【钉钉逾期待办】\n" +
          overdueTodos.map((t) => `- ${t.title.slice(0, 60)}${t.dueTime ? ` (截止 ${t.dueTime})` : ""}`).join("\n")
      );
    }
    if (openCommitments.length > 0) {
      contextLines.push(
        "【未闭环承诺】\n" +
          openCommitments.map((c) => `- ${c.title.slice(0, 60)}${c.dueHint ? ` (${c.dueHint})` : ""}`).join("\n")
      );
    }
    if (upcomingMeetings.length > 0) {
      contextLines.push(
        "【未来12h会议】\n" +
          upcomingMeetings.map((e) => `- ${e.title.slice(0, 50)} (${e.startTime.slice(11, 16)})`).join("\n")
      );
    }
    if (activeSchedules.length > 0) {
      contextLines.push(`【已设个人定时任务】${activeSchedules.map((s) => s.title).join("、")}`);
    }

    let decision: HeartbeatDecision | null = null;
    if (this.hooks.llmInvoker && totalSignals > 0) {
      const prompt = [
        "你是用户的首席随行参谋，正在执行一次后台静默巡检（Heartbeat Patrol）。",
        "原则：克制打扰、宁缺毋滥。只有当下方信号中存在真正高价值、值得现在主动提醒或提前介入的事项（例如：超 18 小时未回复的重要邮件、失败或卡住的 Mac 后台任务、逾期待办与今日日程冲突、关键未闭环承诺）时，才返回 `shouldNotify: true`；若仅是例行琐事或无紧迫感，务必返回 `shouldNotify: false`。",
        "严格仅输出一个 JSON 对象，不要附加解释：",
        `{"shouldNotify":boolean,"priority":"normal"|"urgent","title":"<=24字中文标题","subtitle":"<=22字来源短语","summaryMarkdown":"<=280字精炼要点与下一步建议","suggestedPrompt":"点击按钮后发给随行助理继续处理的指令","reason":"简短判断理由"}`,
        "",
        "当前巡检上下文：",
        contextLines.join("\n\n"),
      ].join("\n");

      try {
        const raw = await this.hooks.llmInvoker(prompt);
        const parsed = raw ? parseStrictHeartbeatJson(raw) : null;
        if (parsed) {
          decision = {
            shouldNotify: Boolean(parsed.shouldNotify),
            priority: parsed.priority === "urgent" ? "urgent" : "normal",
            title: parsed.title || "巡检发现待关注事项",
            subtitle: parsed.subtitle || "随行参谋主动巡检",
            summaryMarkdown: parsed.summaryMarkdown || "",
            suggestedPrompt: parsed.suggestedPrompt || "帮我逐条梳理这次巡检发现的重点事项并给出处理建议。",
            reason: parsed.reason,
            engine: "llm",
          };
        }
      } catch (err: any) {
        this.hooks.onLog?.(`[heartbeat-patrol] llm invoke failed, falling back to heuristic: ${err?.message || err}`);
      }
    }

    // 4. Deterministic fallback when LLM unavailable or force-testing
    if (!decision) {
      const hasHighSignal =
        signalCounts.urgentOrStaleMails > 0 ||
        signalCounts.failedOrStalledAgents > 0 ||
        signalCounts.overdueTodos > 0;
      const bullets: string[] = [];
      if (urgentOrStaleMails.length > 0) {
        bullets.push(`- **待回复/紧急邮件 (${urgentOrStaleMails.length})**：${urgentOrStaleMails[0]!.subject}`);
      }
      if (failedOrStalledAgents.length > 0) {
        bullets.push(`- **Mac 任务需关注 (${failedOrStalledAgents.length})**：${failedOrStalledAgents[0]!.title}`);
      }
      if (overdueTodos.length > 0) {
        bullets.push(`- **钉钉逾期待办 (${overdueTodos.length})**：${overdueTodos[0]!.title}`);
      }
      if (openCommitments.length > 0) {
        bullets.push(`- **未闭环承诺 (${openCommitments.length})**：${openCommitments[0]!.title}`);
      }

      decision = {
        shouldNotify: force || hasHighSignal,
        priority: signalCounts.urgentOrStaleMails > 0 || signalCounts.failedOrStalledAgents > 0 ? "urgent" : "normal",
        title: hasHighSignal ? "巡检发现需要你关注的事项" : "后台静默巡检：一切平稳",
        subtitle: "随行参谋 Heartbeat 巡检",
        summaryMarkdown:
          bullets.length > 0
            ? ["我刚完成一次跨通道后台巡检，发现以下值得跟进的信号：", ...bullets, "", "需要我帮你逐条起草处理方案吗？"].join("\n")
            : "我刚完成了跨通道后台巡检：邮箱无遗漏急件、钉钉无逾期待办、Mac 后台任务均正常，目前一切平稳。",
        suggestedPrompt: "请把这次后台巡检发现的待处理事项按优先级排好序，并告诉我第一件该怎么快速闭环。",
        reason: hasHighSignal ? "heuristic_high_signal" : "heuristic_all_clear",
        engine: "heuristic",
      };
    }

    if (!decision.shouldNotify && !force) {
      return { decision, card: null, signalCounts };
    }

    const d = new Date(nowMs);
    const slotId = force
      ? `manual_${nowMs}`
      : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}_${String(d.getHours()).padStart(2, "0")}`;
    const cardId = `heartbeat:${slotId}`;
    const card: ProactiveCard = {
      cardId,
      kind: "heartbeat_insight",
      title: `🧠 ${decision.title.replace(/^🧠\s*/, "")}`,
      subtitle: decision.subtitle || "随行参谋主动巡检",
      assistantMarkdown:
        decision.summaryMarkdown ||
        "我完成了后台综合巡检，建议你抽空核对一下待处理事项。",
      notificationTitle: `🧠 ${decision.title.replace(/^🧠\s*/, "")}`,
      notificationBody: decision.summaryMarkdown.replace(/[#*`>\n]+/g, " ").trim().slice(0, 96),
      actions: [
        {
          id: "hb_handle",
          label: "展开处理",
          style: "primary",
          mode: "chat_prompt",
          prompt: decision.suggestedPrompt,
        },
        {
          id: "hb_dismiss",
          label: "知道了",
          style: "ghost",
          mode: "chief_tool",
          toolName: "chief_proactive_dismiss",
          toolArgs: { cardId },
          resolvedLabel: "已阅",
        },
      ],
      priority: decision.priority,
      respectQuietHours: !force,
      createdAtMs: nowMs,
      metadata: {
        engine: decision.engine,
        reason: decision.reason,
        signalCounts,
      },
    };

    return { decision, card, signalCounts };
  }
}
