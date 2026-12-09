import fs from "node:fs";
import path from "node:path";
import type { MailSecretaryService } from "../mail/mail-service.js";
import { createDefaultMailLlmInvoker, type MailLlmInvoker } from "../mail/mail-triage.js";
import { HuggingFaceRadarService, type HfRadarSnapshot } from "../radar/hf-radar.js";
import { GoogleDriveRadarService } from "../radar/drive-radar.js";
import {
  DingTalkWorkspaceBridge,
  type DingTalkEventItem,
  type DingTalkTodoItem,
} from "./dingtalk-bridge.js";
import {
  ProactiveChiefEngine,
  type ProactiveCardDeliverer,
} from "./proactive-engine.js";

export interface ChiefAgentHooks {
  getOpenCommitments?: () => Array<{ title: string; dueHint?: string; source?: string }>;
  searchVaultNotes?: (query: string, limit?: number) => Array<{ title: string; relPath: string; snippet?: string }>;
  dispatchMacAgent?: (params: {
    prompt: string;
    titleHint?: string;
    backend?: "codex" | "agy";
    workspacePath?: string;
  }) => Promise<{ ok: boolean; backend?: string; sessionId?: string; message?: string }>;
  pushMarkdownToPhone?: (params: {
    title: string;
    fileName: string;
    markdown: string;
    speakTts?: boolean;
    ttsScript?: string;
  }) => Promise<{ pushed: boolean; ttsPlayed: boolean }>;
  publishCloudSnapshot?: (
    snapshot: Record<string, unknown>
  ) => Promise<{ ok: boolean; updatedAtMs?: number; error?: string }>;
  deliverProactiveCard?: ProactiveCardDeliverer;
  onLog?: (msg: string) => void;
}

export interface ChiefToolExecutionResult {
  ok: boolean;
  tool: string;
  spokenSummary: string;
  markdown?: string;
  data?: Record<string, unknown>;
  error?: string;
}

function safeSlug(raw: string): string {
  return (
    String(raw || "meeting")
      .replace(/[^\p{L}\p{N}_-]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "meeting"
  );
}

function formatEventTimeWindow(ev: DingTalkEventItem): string {
  const fmt = (iso: string) => {
    if (!iso) return "";
    const m = /T(\d{2}:\d{2})/.exec(iso);
    return m ? m[1] : iso.slice(0, 16);
  };
  const s = fmt(ev.startTime);
  const e = fmt(ev.endTime);
  if (s && e) return `${s}-${e}`;
  return s || "时间待定";
}

export class ChiefAgentHub {
  public readonly dingtalk: DingTalkWorkspaceBridge;
  public readonly hfRadar: HuggingFaceRadarService;
  public readonly driveRadar: GoogleDriveRadarService;
  public readonly proactive: ProactiveChiefEngine;
  private readonly homeDir: string;
  private readonly prepDir: string;
  private readonly mail: MailSecretaryService;
  private readonly llmInvoker: MailLlmInvoker;
  private readonly hooks: ChiefAgentHooks;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private initialSnapshotTimer: ReturnType<typeof setTimeout> | null = null;
  private lastCloudSnapshotAtMs = 0;

  constructor(opts: {
    homeDir: string;
    mail: MailSecretaryService;
    dingtalk?: DingTalkWorkspaceBridge;
    hfRadar?: HuggingFaceRadarService;
    driveRadar?: GoogleDriveRadarService;
    llmInvoker?: MailLlmInvoker;
    hooks?: ChiefAgentHooks;
  }) {
    this.homeDir = path.resolve(opts.homeDir);
    this.prepDir = path.join(this.homeDir, "chief", "meeting-preps");
    fs.mkdirSync(this.prepDir, { recursive: true, mode: 0o700 });
    this.mail = opts.mail;
    this.dingtalk = opts.dingtalk || new DingTalkWorkspaceBridge();
    this.llmInvoker = opts.llmInvoker || createDefaultMailLlmInvoker(this.homeDir);
    this.hfRadar =
      opts.hfRadar ||
      new HuggingFaceRadarService({
        homeDir: this.homeDir,
        llmInvoker: this.llmInvoker,
      });
    this.driveRadar =
      opts.driveRadar ||
      new GoogleDriveRadarService({
        homeDir: this.homeDir,
        llmInvoker: this.llmInvoker,
      });
    this.hooks = opts.hooks || {};
    this.proactive = new ProactiveChiefEngine({
      homeDir: this.homeDir,
      mail: this.mail,
      dingtalk: this.dingtalk,
      driveRadar: this.driveRadar,
      searchVaultNotes: this.hooks.searchVaultNotes,
      deliverCard: this.hooks.deliverProactiveCard,
      onLog: this.hooks.onLog,
    });
  }

  public startScheduler(): void {
    if (this.schedulerTimer) return;
    this.schedulerTimer = setInterval(() => {
      void this.runSchedulerTick();
    }, 60_000);
    (this.schedulerTimer as any).unref?.();
    if (this.hooks.publishCloudSnapshot && !this.initialSnapshotTimer) {
      this.initialSnapshotTimer = setTimeout(() => {
        this.initialSnapshotTimer = null;
        void this.publishCloudSnapshotNow().catch(() => {});
      }, 12_000);
      (this.initialSnapshotTimer as any).unref?.();
    }
  }

  public stopScheduler(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.initialSnapshotTimer) {
      clearTimeout(this.initialSnapshotTimer);
      this.initialSnapshotTimer = null;
    }
  }

  public dispose(): void {
    this.stopScheduler();
  }

  public async buildCloudSnapshotPayload(nowMs = Date.now()): Promise<Record<string, unknown>> {
    const d = new Date(nowMs);
    const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

    const mailStatus = this.mail.getStatus();
    const activeMails = this.mail
      .listMessages({ limit: 15, includeArchived: false })
      .filter((m) => m.category !== "noise")
      .slice(0, 12)
      .map((m) => ({
        id: m.id,
        fromName: m.fromName,
        fromEmail: m.fromEmail,
        subject: m.subject.slice(0, 100),
        category: m.category,
        needsReply: m.needsReply,
        oneLineSummary: (m.oneLineSummary || m.snippet || "").slice(0, 140),
        dateMs: m.dateMs,
      }));
    const pendingDrafts = this.mail.listDrafts("draft").slice(0, 5).map((dr) => ({
      draftId: dr.draftId,
      to: dr.to,
      subject: dr.subject.slice(0, 80),
    }));

    const [todaySched, tomorrowSched, dueTodos, overdueTodos] = await Promise.all([
      this.dingtalk.getSchedule("today").catch(() => ({ ok: false, range: "today" as const, count: 0, events: [] as DingTalkEventItem[] })),
      this.dingtalk.getSchedule("tomorrow").catch(() => ({ ok: false, range: "tomorrow" as const, count: 0, events: [] as DingTalkEventItem[] })),
      this.dingtalk.getTodos("due_today").catch(() => ({ ok: false, mode: "due_today" as const, count: 0, tasks: [] as DingTalkTodoItem[] })),
      this.dingtalk.getTodos("overdue").catch(() => ({ ok: false, mode: "overdue" as const, count: 0, tasks: [] as DingTalkTodoItem[] })),
    ]);

    const latestRadar = this.hfRadar.getCachedSnapshot(dateKey);
    const driveSummary = this.driveRadar.getSnapshotSummary();
    const commitments = (this.hooks.getOpenCommitments?.() || []).slice(0, 10);

    return {
      v: 1,
      generatedAtMs: nowMs,
      dateKey,
      mail: {
        accountCount: mailStatus.accountCount,
        counts: mailStatus.counts,
        messages: activeMails,
        pendingDrafts,
      },
      schedule: {
        dingtalkOk: Boolean(todaySched.ok || tomorrowSched.ok),
        today: todaySched.events.slice(0, 10).map((e) => ({
          title: e.title.slice(0, 90),
          timeWindow: formatEventTimeWindow(e),
          startTime: e.startTime,
          endTime: e.endTime,
          location: e.location || "",
          organizer: e.organizer || "",
        })),
        tomorrow: tomorrowSched.events.slice(0, 10).map((e) => ({
          title: e.title.slice(0, 90),
          timeWindow: formatEventTimeWindow(e),
          startTime: e.startTime,
          endTime: e.endTime,
          location: e.location || "",
          organizer: e.organizer || "",
        })),
        dueTodayTodos: dueTodos.tasks.slice(0, 8).map((t) => ({
          title: t.title.slice(0, 90),
          dueTime: t.dueTime || "",
        })),
        overdueTodos: overdueTodos.tasks.slice(0, 8).map((t) => ({
          title: t.title.slice(0, 90),
          dueTime: t.dueTime || "",
        })),
      },
      radar: latestRadar
        ? {
            dateKey: latestRadar.dateKey,
            generatedAtMs: latestRadar.generatedAtMs,
            items: latestRadar.items.slice(0, 8).map((it) => ({
              id: it.id,
              track: it.track,
              likes: it.likes,
              downloads: it.downloads,
              whyWatch: it.whyWatch.slice(0, 120),
              useCase: it.useCase.slice(0, 100),
              url: it.url,
            })),
          }
        : null,
      drive: driveSummary,
      commitments,
    };
  }

  public async publishCloudSnapshotNow(nowMs = Date.now()): Promise<{ ok: boolean; error?: string }> {
    if (!this.hooks.publishCloudSnapshot) {
      return { ok: false, error: "publishCloudSnapshot_not_configured" };
    }
    try {
      const payload = await this.buildCloudSnapshotPayload(nowMs);
      const res = await this.hooks.publishCloudSnapshot(payload);
      if (res.ok) {
        this.lastCloudSnapshotAtMs = nowMs;
      }
      return res;
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  }

  public async runSchedulerTick(
    nowMs = Date.now()
  ): Promise<{ hfRefreshed: boolean; cloudSnapshotPublished?: boolean; proactiveEmittedCount?: number }> {
    const cfg = this.hfRadar.getConfig();
    let hfRefreshed = false;
    if (cfg.enabled) {
      const d = new Date(nowMs);
      const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
      if (hhmm === cfg.scheduleTime && !this.hfRadar.hasTodaySnapshot(nowMs)) {
        try {
          await this.hfRadar.fetchAndCurate({ forceRefresh: true, nowMs });
          this.hooks.onLog?.(`[chief] daily HuggingFace radar updated at ${hhmm}`);
          hfRefreshed = true;
        } catch (err: any) {
          this.hooks.onLog?.(`[chief] daily HuggingFace radar failed: ${err?.message || err}`);
        }
      }
    }

    let proactiveEmittedCount = 0;
    try {
      const proactiveRes = await this.proactive.runTick(nowMs);
      proactiveEmittedCount = proactiveRes.emitted.length;
    } catch (err: any) {
      this.hooks.onLog?.(`[chief] proactive tick failed: ${err?.message || err}`);
    }

    let cloudSnapshotPublished = false;
    if (
      this.hooks.publishCloudSnapshot &&
      (hfRefreshed || proactiveEmittedCount > 0 || nowMs - this.lastCloudSnapshotAtMs >= 10 * 60_000)
    ) {
      const res = await this.publishCloudSnapshotNow(nowMs);
      cloudSnapshotPublished = res.ok;
    }
    return { hfRefreshed, cloudSnapshotPublished, proactiveEmittedCount };
  }

  public async executeTool(
    rawToolName: string,
    args: Record<string, any> = {}
  ): Promise<ChiefToolExecutionResult> {
    const tool = String(rawToolName || "").trim().toLowerCase();
    try {
      switch (tool) {
        case "chief_check_mail":
        case "check_mail":
          return await this.handleCheckMail(args);

        case "chief_mail_action":
        case "mail_action":
          return await this.handleMailAction(args);

        case "chief_check_schedule":
        case "check_dingtalk_schedule":
        case "check_schedule":
          return await this.handleCheckSchedule(args);

        case "chief_prepare_meeting":
        case "prepare_meeting":
          return await this.handlePrepareMeeting(args);

        case "chief_hf_radar":
        case "get_hf_radar":
        case "hf_radar":
          return await this.handleHfRadar(args);

        case "chief_daily_brief":
        case "daily_executive_brief":
        case "daily_brief":
          return await this.handleDailyBrief(args);

        case "chief_dispatch_task":
        case "dispatch_mac_task":
          return await this.handleDispatchTask(args);

        case "chief_drive_radar":
        case "drive_radar":
        case "drive_daily":
          return await this.handleDriveRadar(args);

        case "chief_drive_search":
        case "drive_search":
          return await this.handleDriveSearch(args);

        case "chief_proactive_dismiss":
        case "proactive_dismiss": {
          const cardId = String(args.cardId || "").trim();
          const meetingEventKey = typeof args.meetingEventKey === "string" ? args.meetingEventKey : undefined;
          const res = this.proactive.dismissCard(cardId, meetingEventKey);
          return {
            ok: res.ok,
            tool: "chief_proactive_dismiss",
            spokenSummary: "好的，这项提醒已为你标记处理，不再重复打扰。",
            data: { cardId, meetingEventKey },
          };
        }

        case "chief_proactive_config":
        case "proactive_config": {
          const patch = args.config && typeof args.config === "object" ? args.config : args;
          const hasPatchKeys = Object.keys(patch).some((k) => k !== "tool" && k !== "name");
          const cfg = hasPatchKeys
            ? this.proactive.updateConfig(patch as any)
            : this.proactive.getConfig();
          return {
            ok: true,
            tool: "chief_proactive_config",
            spokenSummary: hasPatchKeys
              ? `已更新主动参谋提醒设置：静默时段 ${cfg.quietStart}-${cfg.quietEnd}，早间邮件 ${cfg.mailMorningEnabled ? cfg.mailMorningTime : "关闭"}，晚间邮件 ${cfg.mailEveningEnabled ? cfg.mailEveningTime : "关闭"}，Drive 每日 ${cfg.driveDailyEnabled ? cfg.driveDailyTime : "关闭"}。`
              : `当前主动参谋已${cfg.enabled ? "开启" : "暂停"}，静默时段 ${cfg.quietStart}-${cfg.quietEnd}。`,
            data: { config: cfg, status: this.proactive.getStatus() },
          };
        }

        default:
          return {
            ok: false,
            tool,
            spokenSummary: `暂不支持的参谋工具：${tool}`,
            error: `Unknown chief tool: ${tool}`,
          };
      }
    } catch (err: any) {
      const msg = err?.message || String(err);
      return {
        ok: false,
        tool,
        spokenSummary: `执行 ${tool} 时遇到问题：${msg}`,
        error: msg,
      };
    }
  }

  private async handleCheckMail(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    if (args.syncFirst) {
      await this.mail.syncAllAccounts().catch(() => {});
    }
    const category = (args.category as any) || "all";
    const hours = typeof args.hours === "number" ? args.hours : 48;
    const query = typeof args.query === "string" ? args.query.trim() : "";
    const status = this.mail.getStatus();
    if (status.accountCount === 0) {
      return {
        ok: true,
        tool: "chief_check_mail",
        spokenSummary: "你还没有接入邮箱账号，可以在 Mac 终端用 oms mail add 接入 163、126 或 QQ 邮箱。",
        data: { accountCount: 0, messages: [] },
      };
    }

    const messages = this.mail.listMessages({
      category,
      hours,
      query: query || undefined,
      onlyUnread: Boolean(args.onlyUnread),
      limit: typeof args.limit === "number" ? Math.min(30, args.limit) : 15,
    });
    const urgent = messages.filter((m) => m.category === "urgent");
    const action = messages.filter((m) => m.category === "action");
    const digest = messages.filter((m) => m.category === "digest");
    const noiseCount = status.counts.noise;

    const spokenParts: string[] = [];
    if (urgent.length === 0 && action.length === 0) {
      spokenParts.push(
        `最近${hours}小时内没有紧急或必须立刻处理的邮件，有${digest.length}封普通资讯邮件，另外帮你挡掉了${noiseCount}封低优广告噪音。`
      );
      if (digest.length > 0) {
        spokenParts.push(`其中值得一看的是：${digest.slice(0, 2).map((m) => m.oneLineSummary).join("；")}。`);
      }
    } else {
      spokenParts.push(
        `邮箱里有${urgent.length}封紧急邮件、${action.length}封待办邮件，另外拦截了${noiseCount}封广告噪音。`
      );
      if (urgent.length > 0) {
        spokenParts.push(`紧急的包括：${urgent.slice(0, 3).map((m) => m.oneLineSummary).join("；")}。`);
      }
      if (action.length > 0) {
        spokenParts.push(`需要跟进的包括：${action.slice(0, 3).map((m) => m.oneLineSummary).join("；")}。`);
      }
    }

    return {
      ok: true,
      tool: "chief_check_mail",
      spokenSummary: spokenParts.join(""),
      data: {
        counts: status.counts,
        messages: messages.map((m) => ({
          id: m.id,
          category: m.category,
          from: m.fromName || m.fromEmail,
          fromEmail: m.fromEmail,
          subject: m.subject,
          oneLineSummary: m.oneLineSummary,
          actionItems: m.actionItems,
          needsReply: m.needsReply,
          isReadRemote: m.isReadRemote,
        })),
      },
    };
  }

  private async handleMailAction(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const action = String(args.action || "").trim().toLowerCase();
    if (action === "archive_noise") {
      const res = await this.mail.archiveNoise({
        mailIds: Array.isArray(args.mailIds) ? args.mailIds.map(String) : undefined,
        dryRun: Boolean(args.dryRun),
      });
      return {
        ok: true,
        tool: "chief_mail_action",
        spokenSummary: args.dryRun
          ? `预览找到${res.items.length}封广告噪音邮件，确认后我可以帮你一键归档。`
          : `已经把${res.archivedCount}封低优广告邮件标为已读并移入归档文件夹了，没有删除任何邮件。`,
        data: res as unknown as Record<string, unknown>,
      };
    }
    if (action === "draft_reply") {
      const mailId = String(args.mailId || "").trim();
      const draft = await this.mail.createReplyDraft({
        mailId,
        instruction: typeof args.instruction === "string" ? args.instruction : undefined,
        customBody: typeof args.customBody === "string" ? args.customBody : undefined,
      });
      return {
        ok: true,
        tool: "chief_mail_action",
        spokenSummary: `已经帮你起草好回复给${draft.to.join("、")}的草稿，主题是${draft.subject}，正文大意是：${draft.bodyText.slice(0, 120)}。如果你确认没问题，告诉我发吧，我再正式发送。`,
        data: { draft },
      };
    }
    if (action === "send_draft") {
      const draftId = String(args.draftId || "").trim();
      const confirmed = args.confirmed === true;
      if (!confirmed) {
        return {
          ok: false,
          tool: "chief_mail_action",
          spokenSummary: "为了防止误发，发邮件前需要你明确确认。请先告诉我确认发送这封草稿。",
          error: "confirmed=true required",
        };
      }
      const sent = await this.mail.sendDraft({ draftId, confirmed: true });
      return {
        ok: true,
        tool: "chief_mail_action",
        spokenSummary: `已经帮你把主题为${sent.draft.subject}的回复发送给${sent.draft.to.join("、")}了。`,
        data: sent as unknown as Record<string, unknown>,
      };
    }
    if (action === "mark_read") {
      const ids = Array.isArray(args.mailIds)
        ? args.mailIds.map(String)
        : args.mailId
          ? [String(args.mailId)]
          : [];
      const res = await this.mail.markRead(ids);
      return {
        ok: true,
        tool: "chief_mail_action",
        spokenSummary: `已将${res.updated}封邮件标记为已读。`,
        data: res,
      };
    }
    return {
      ok: false,
      tool: "chief_mail_action",
      spokenSummary: `未知的邮箱操作：${action}`,
      error: `Unsupported mail action: ${action}`,
    };
  }

  private async handleCheckSchedule(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const rawRange = String(args.range || "today").trim().toLowerCase();
    const range: "today" | "tomorrow" | "week" | "next" =
      rawRange === "tomorrow" || rawRange === "week" || rawRange === "next" ? rawRange : "today";
    const includeTodos = args.includeTodos !== false;

    const [sched, dueToday, overdue] = await Promise.all([
      this.dingtalk.getSchedule(range),
      includeTodos ? this.dingtalk.getTodos("due_today") : Promise.resolve(null),
      includeTodos ? this.dingtalk.getTodos("overdue") : Promise.resolve(null),
    ]);

    const rangeLabel =
      range === "tomorrow" ? "明天" : range === "week" ? "本周" : range === "next" ? "接下来" : "今天";
    const spokenParts: string[] = [];

    if (!sched.ok) {
      spokenParts.push(`钉钉日程暂时没能拉取到（${sched.error || "请检查 dws 登录状态"}）。`);
    } else if (sched.events.length === 0) {
      spokenParts.push(`钉钉上${rangeLabel}没有安排会议或日程，时间比较自由。`);
    } else {
      const itemsText = sched.events
        .slice(0, 5)
        .map(
          (e) =>
            `${formatEventTimeWindow(e)}的「${e.title}」${e.location ? `（地点${e.location}）` : ""}`
        )
        .join("；");
      spokenParts.push(`钉钉上${rangeLabel}一共有${sched.events.length}个日程：${itemsText}。`);
    }

    const dueTasks: DingTalkTodoItem[] = dueToday?.ok ? dueToday.tasks : [];
    const overdueTasks: DingTalkTodoItem[] = overdue?.ok ? overdue.tasks : [];
    if (overdueTasks.length > 0 || dueTasks.length > 0) {
      spokenParts.push(
        `钉钉待办方面，有${overdueTasks.length}项已逾期、${dueTasks.length}项今日到期。`
      );
    }

    return {
      ok: sched.ok || Boolean(dueToday?.ok),
      tool: "chief_check_schedule",
      spokenSummary: spokenParts.join(""),
      data: {
        range,
        schedule: sched,
        dueTodayTodos: dueTasks,
        overdueTodos: overdueTasks,
      },
      ...(sched.ok ? {} : { error: sched.error }),
    };
  }

  private async handlePrepareMeeting(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const queryTitle = String(args.meetingTitle || args.title || "").trim();
    const deepPrep = Boolean(args.deepPrep);
    const pushToPhone = args.pushToPhone !== false;

    // 1. Locate matching DingTalk meeting (check today, then tomorrow/week)
    let matchedEvent: DingTalkEventItem | null = null;
    const todaySched = await this.dingtalk.getSchedule("today");
    const candidates: DingTalkEventItem[] = [...(todaySched.ok ? todaySched.events : [])];
    if (candidates.length === 0 || (queryTitle && !candidates.some((e) => e.title.toLowerCase().includes(queryTitle.toLowerCase())))) {
      const weekSched = await this.dingtalk.getSchedule("week");
      if (weekSched.ok) candidates.push(...weekSched.events);
    }

    if (queryTitle) {
      const qLower = queryTitle.toLowerCase();
      matchedEvent =
        candidates.find((e) => e.title.toLowerCase().includes(qLower)) ||
        candidates.find((e) => e.description.toLowerCase().includes(qLower)) ||
        null;
    } else {
      matchedEvent = candidates[0] || null;
    }

    const topic = matchedEvent?.title || queryTitle || "下一场重要会议";
    const searchKeywords = [topic, matchedEvent?.organizer || ""].filter(Boolean).join(" ").trim();

    // 2. Gather cross-source context in parallel: recent related mails, DingTalk search, Vault notes, commitments
    const relatedMails = this.mail.listMessages({
      query: topic.slice(0, 24),
      limit: 6,
      includeArchived: false,
    });
    const dtSearch = await this.dingtalk.searchWorkspace(topic).catch(() => ({
      ok: false,
      query: topic,
      hits: [] as Array<{ title: string; type: string; snippet: string; url?: string }>,
    }));
    const vaultHits = this.hooks.searchVaultNotes ? this.hooks.searchVaultNotes(topic, 5) : [];
    const commitments = (this.hooks.getOpenCommitments ? this.hooks.getOpenCommitments() : []).slice(0, 6);

    // 3. Build structured meeting prep brief (LLM-enhanced with deterministic fallback)
    const contextBlob = [
      matchedEvent
        ? `会议信息：${matchedEvent.title}\n时间：${matchedEvent.startTime} ~ ${matchedEvent.endTime}\n地点：${matchedEvent.location || "线上/未指定"}\n组织人：${matchedEvent.organizer || "未知"}\n参会人：${matchedEvent.attendees.join("、") || "未列出"}\n议程说明：${matchedEvent.description || "无"}`
        : `目标会议主题：${topic}（未在钉钉日历中精确匹配到日程条目，按主题整合准备材料）`,
      relatedMails.length > 0
        ? `相关邮件：\n${relatedMails.map((m) => `- [${m.category}] ${m.fromName || m.fromEmail}: ${m.oneLineSummary} (${m.subject})`).join("\n")}`
        : "相关邮件：暂无直接匹配",
      dtSearch.hits.length > 0
        ? `钉钉相关资料：\n${dtSearch.hits.map((h) => `- [${h.type}] ${h.title}: ${h.snippet}`).join("\n")}`
        : "",
      vaultHits.length > 0
        ? `个人知识库笔记：\n${vaultHits.map((v) => `- ${v.title} (${v.relPath}): ${v.snippet || ""}`).join("\n")}`
        : "",
      commitments.length > 0
        ? `近期开放待办：\n${commitments.map((c) => `- ${c.title}${c.dueHint ? ` (${c.dueHint})` : ""}`).join("\n")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    let prepMarkdown = "";
    let spokenChecklist = "";
    const llmPrompt = [
      "你是用户的首席参谋，请基于以下跨源信息，为用户生成一份精炼、可直接上会使用的「会前准备包」。",
      "严格返回 JSON：{ \"markdown\": \"Markdown格式会前准备包（含会议概览、关键背景、建议提前准备的3-5项清单、需要拍板的问题）\", \"spokenSummary\": \"80-150字口语化汇报，告诉用户需要准备什么以及你已经整理好了哪些资料\" }",
      "",
      contextBlob,
    ].join("\n");

    const llmRaw = await this.llmInvoker(llmPrompt).catch(() => null);
    if (llmRaw) {
      try {
        const cleaned = llmRaw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
        const s = cleaned.indexOf("{");
        const e = cleaned.lastIndexOf("}");
        if (s >= 0 && e > s) {
          const parsed = JSON.parse(cleaned.slice(s, e + 1)) as any;
          if (typeof parsed.markdown === "string" && parsed.markdown.trim()) {
            prepMarkdown = parsed.markdown.trim();
          }
          if (typeof parsed.spokenSummary === "string" && parsed.spokenSummary.trim()) {
            spokenChecklist = parsed.spokenSummary.trim();
          }
        }
      } catch {}
    }

    if (!prepMarkdown) {
      prepMarkdown = [
        `# 📋 会前准备包：${topic}`,
        matchedEvent
          ? `- **时间**：${formatEventTimeWindow(matchedEvent)}\n- **地点**：${matchedEvent.location || "未指定"}\n- **参会人**：${matchedEvent.attendees.join("、") || "未列出"}`
          : `- **主题**：${topic}`,
        "",
        "## 1. 相关邮件与背景",
        relatedMails.length > 0
          ? relatedMails.map((m) => `- **${m.oneLineSummary}**（${m.fromName || m.fromEmail}）`).join("\n")
          : "- 近期未检索到直接关联的未归档邮件。",
        "",
        "## 2. 钉钉与知识库线索",
        ...(dtSearch.hits.length > 0
          ? dtSearch.hits.map((h) => `- [钉钉/${h.type}] ${h.title}：${h.snippet}`)
          : []),
        ...(vaultHits.length > 0
          ? vaultHits.map((v) => `- [知识库] ${v.title} (\`${v.relPath}\`)`)
          : []),
        ...(dtSearch.hits.length === 0 && vaultHits.length === 0 ? ["- 暂无历史关联文档，建议会前明确本次议题的核心决策目标。"] : []),
        "",
        "## 3. 建议会前准备清单",
        "- 明确本次会议最核心的 1～2 个待拍板结论；",
        "- 核对参会人关切点与历史遗留待办；",
        "- 准备好需要同步的进展数据或演示材料。",
      ].join("\n");
    }

    // Save locally
    const datePrefix = new Date().toISOString().slice(0, 10);
    const prepFileName = `${datePrefix}-${safeSlug(topic)}.md`;
    const prepPath = path.join(this.prepDir, prepFileName);
    fs.writeFileSync(prepPath, prepMarkdown + "\n", { mode: 0o600 });

    let pushed = false;
    if (pushToPhone && this.hooks.pushMarkdownToPhone) {
      const pRes = await this.hooks
        .pushMarkdownToPhone({
          title: `📋 会前准备：${topic}`,
          fileName: prepFileName,
          markdown: prepMarkdown,
          speakTts: false,
        })
        .catch(() => ({ pushed: false, ttsPlayed: false }));
      pushed = pRes.pushed;
    }

    let dispatchedSession: { backend?: string; sessionId?: string } | null = null;
    if (deepPrep && this.hooks.dispatchMacAgent) {
      const dRes = await this.hooks.dispatchMacAgent({
        titleHint: `会前深度准备：${topic}`,
        prompt: `请基于以下会议与上下文资料，帮用户深度起草完整的会前准备文档与讨论提纲，并保存到 ${prepPath}：\n\n${contextBlob}`,
      });
      if (dRes.ok) {
        dispatchedSession = { backend: dRes.backend, sessionId: dRes.sessionId };
      }
    }

    const finalSpoken =
      spokenChecklist ||
      `已经帮你整理好「${topic}」的会前准备包${
        relatedMails.length > 0 ? `，关联了${relatedMails.length}封相关邮件` : ""
      }${vaultHits.length > 0 ? `和${vaultHits.length}篇知识库笔记` : ""}${
        pushed ? "，并推送到你手机时间流里了" : ""
      }${dispatchedSession ? "。同时我已经在 Mac 后台派单做深度材料起草，完成后通知你。" : "。"}`;

    return {
      ok: true,
      tool: "chief_prepare_meeting",
      spokenSummary: finalSpoken,
      markdown: prepMarkdown,
      data: {
        topic,
        event: matchedEvent,
        prepPath,
        pushedToPhone: pushed,
        relatedMailCount: relatedMails.length,
        dingtalkHitCount: dtSearch.hits.length,
        vaultHitCount: vaultHits.length,
        dispatchedSession,
      },
    };
  }

  private async handleHfRadar(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const snap: HfRadarSnapshot = await this.hfRadar.fetchAndCurate({
      forceRefresh: Boolean(args.refresh || args.forceRefresh),
      topN: typeof args.limit === "number" ? args.limit : undefined,
      focusQuery: typeof args.query === "string" ? args.query : undefined,
    });

    if (args.pushToPhone && this.hooks.pushMarkdownToPhone) {
      await this.hooks
        .pushMarkdownToPhone({
          title: `🤗 HuggingFace 热门模型雷达 (${snap.dateKey})`,
          fileName: `hf-radar-${snap.dateKey}.md`,
          markdown: snap.markdown,
          speakTts: Boolean(args.speakTts),
          ttsScript: snap.ttsScript,
        })
        .catch(() => {});
    }

    return {
      ok: true,
      tool: "chief_hf_radar",
      spokenSummary: snap.ttsScript,
      markdown: snap.markdown,
      data: {
        dateKey: snap.dateKey,
        totalScanned: snap.totalScanned,
        curatedBy: snap.curatedBy,
        items: snap.items,
      },
    };
  }

  private async handleDailyBrief(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const [mailRes, schedRes, hfRes] = await Promise.all([
      this.handleCheckMail({ syncFirst: Boolean(args.syncFirst), hours: 24 }),
      this.handleCheckSchedule({ range: "today", includeTodos: true }),
      this.handleHfRadar({ refresh: Boolean(args.refreshRadar), limit: 5 }).catch(() => null),
    ]);

    const dateStr = new Date().toISOString().slice(0, 10);
    const mdLines: string[] = [
      `# 🧭 首席参谋每日晨报（${dateStr}）`,
      "",
      "## 1. 📅 钉钉日程与待办",
      schedRes.spokenSummary,
      "",
      "## 2. 📬 邮箱重点",
      mailRes.spokenSummary,
      "",
      "## 3. 🤗 HuggingFace 今日热门模型",
      hfRes?.markdown || "今日模型雷达暂未拉取。",
    ];
    const markdown = mdLines.join("\n").trim();
    const ttsScript = [
      "为你播报今日首席参谋晨报。",
      schedRes.spokenSummary,
      mailRes.spokenSummary,
      hfRes?.spokenSummary || "",
    ]
      .filter(Boolean)
      .join(" ")
      .slice(0, 750);

    let pushed = false;
    let ttsPlayed = false;
    if ((args.pushToPhone || args.speakTts) && this.hooks.pushMarkdownToPhone) {
      const d = await this.hooks
        .pushMarkdownToPhone({
          title: `🧭 首席参谋每日晨报 (${dateStr})`,
          fileName: `chief-daily-brief-${dateStr}.md`,
          markdown,
          speakTts: Boolean(args.speakTts),
          ttsScript,
        })
        .catch(() => ({ pushed: false, ttsPlayed: false }));
      pushed = d.pushed;
      ttsPlayed = d.ttsPlayed;
    }

    return {
      ok: true,
      tool: "chief_daily_brief",
      spokenSummary: ttsScript,
      markdown,
      data: {
        pushedToPhone: pushed,
        ttsPlayed,
        mail: mailRes.data,
        schedule: schedRes.data,
        hfRadar: hfRes?.data || null,
      },
    };
  }

  private async handleDispatchTask(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const prompt = String(args.prompt || args.task || "").trim();
    if (!prompt) {
      return {
        ok: false,
        tool: "chief_dispatch_task",
        spokenSummary: "请告诉我具体要交给 Mac 后台处理的任务内容。",
        error: "Missing prompt",
      };
    }
    if (!this.hooks.dispatchMacAgent) {
      return {
        ok: false,
        tool: "chief_dispatch_task",
        spokenSummary: "当前未配置 Mac 后台重脑派单器。",
        error: "dispatchMacAgent hook unavailable",
      };
    }
    const res = await this.hooks.dispatchMacAgent({
      prompt,
      titleHint: typeof args.title === "string" ? args.title : prompt.slice(0, 40),
      backend: args.backend === "codex" || args.backend === "agy" ? args.backend : undefined,
      workspacePath: typeof args.workspacePath === "string" ? args.workspacePath : undefined,
    });
    return {
      ok: res.ok,
      tool: "chief_dispatch_task",
      spokenSummary: res.ok
        ? `已经帮你把这个任务派给 Mac 后台的 ${res.backend || "智能体"} 开始执行了，你可以继续聊别的，做完后我会提醒你。`
        : `派单暂时没成功：${res.message || "请检查 Mac 后台状态"}`,
      data: res as unknown as Record<string, unknown>,
    };
  }

  private async handleDriveRadar(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const digest = await this.driveRadar.buildDailyPush({
      forceEvergreenNext: Boolean(args.next || args.forceEvergreenNext),
      dryRun: Boolean(args.dryRun),
    });
    return {
      ok: digest.ok,
      tool: "chief_drive_radar",
      spokenSummary: digest.spokenSummary,
      markdown: digest.markdown,
      data: {
        mode: digest.mode,
        dateKey: digest.dateKey,
        title: digest.title,
        subtitle: digest.subtitle,
        items: digest.items,
        rootPaths: digest.rootPaths,
      },
      error: digest.error,
    };
  }

  private async handleDriveSearch(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const query = String(args.query || args.q || "").trim();
    if (!query) {
      const summary = this.driveRadar.getSnapshotSummary();
      return {
        ok: summary.ok,
        tool: "chief_drive_search",
        spokenSummary: summary.ok
          ? `你的 Google Drive 监控目录下共有 ${summary.totalDocs} 份文档和 ${summary.totalIndexPapers} 篇索引论文，包括：${summary.recentTitles.slice(0, 3).join("、")}。你想查哪个主题？`
          : "当前未检测到本机 Google Drive 监控目录。",
        data: summary as unknown as Record<string, unknown>,
      };
    }
    const limit = typeof args.limit === "number" ? Math.min(12, Math.max(1, args.limit)) : 6;
    const hits = this.driveRadar.search(query, limit);
    if (hits.length === 0) {
      return {
        ok: true,
        tool: "chief_drive_search",
        spokenSummary: `在你的 Google Drive 调研目录里暂时没有搜到和「${query}」直接相关的笔记或论文。`,
        data: { query, hits: [] },
      };
    }
    const markdown = [
      `在你的 Google Drive 中找到 **${hits.length} 条** 与「${query}」相关的研究资料：`,
      "",
      ...hits.map(
        (h, i) =>
          `${i + 1}. **${h.title}**（${h.folder}）\n   - ${h.snippet || h.relPath}${h.url ? `\n   - 链接：${h.url}` : ""}`
      ),
    ].join("\n");
    const spoken = `在你的 Google Drive 里找到${hits.length}条关于${query}的资料，最相关的是${hits
      .slice(0, 2)
      .map((h) => h.title)
      .join("和")}。`;
    return {
      ok: true,
      tool: "chief_drive_search",
      spokenSummary: spoken,
      markdown,
      data: { query, hits },
    };
  }
}
