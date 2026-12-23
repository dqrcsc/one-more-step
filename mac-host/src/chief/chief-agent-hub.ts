import fs from "node:fs";
import path from "node:path";
import type {
  CalendarJournalEntry,
  PhoneDeviceStatus,
  SecretaryCommitmentItem,
} from "@oms/shared-protocol";
import type { MailSecretaryService } from "../mail/mail-service.js";
import { createDefaultMailLlmInvoker, type MailLlmInvoker } from "../mail/mail-triage.js";
import { MacLlmClient } from "../llm/mac-llm-client.js";
import { ChiefAuditLedger } from "./audit-ledger.js";
import { WakePulseNotifier } from "./wake-pulse-notifier.js";
import { HuggingFaceRadarService, type HfRadarSnapshot } from "../radar/hf-radar.js";
import { GoogleDriveRadarService } from "../radar/drive-radar.js";
import { EntityMemoryIndex, type HybridEntityHit, type TextEmbedder } from "../memory/entity-memory-index.js";
import {
  DingTalkWorkspaceBridge,
  type DingTalkEventItem,
  type DingTalkTodoItem,
} from "./dingtalk-bridge.js";
import {
  ProactiveChiefEngine,
  type ProactiveCard,
  type ProactiveCardDeliverer,
} from "./proactive-engine.js";
import {
  PersonalSchedulerService,
  describeScheduleHuman,
  isWithinDailyCatchUpWindow,
  type PersonalScheduleItem,
} from "./personal-scheduler.js";
import {
  HeartbeatPatrolEngine,
  type HeartbeatAgentSessionBrief,
  type HeartbeatDecision,
} from "./heartbeat-patrol.js";
import { OpenLoopTrackerEngine, addDaysYmd, formatLocalYmd } from "./open-loop-tracker.js";
import { AttentionGovernor } from "./attention-governor.js";
import { SkillMcpGateway } from "./skill-mcp-gateway.js";
import { DurableWorkflowRunner, type WorkflowStepInput } from "./workflow-runner.js";

export interface ChiefAgentHooks {
  getOpenCommitments?: () => Array<{ title: string; dueHint?: string; source?: string }>;
  listCommitments?: (includeDone?: boolean, nowMs?: number) => SecretaryCommitmentItem[];
  updateCommitmentStatus?: (
    id: string,
    status: "open" | "done" | "snoozed",
    opts?: { snoozedUntilMs?: number; dueHint?: string; nowMs?: number }
  ) => SecretaryCommitmentItem | null;
  deleteCommitment?: (id: string) => boolean;
  listCalendarEntries?: (opts: {
    date?: string;
    startDate?: string;
    endDate?: string;
    status?: "all" | "open" | "done";
    limit?: number;
  }) => CalendarJournalEntry[];
  toggleCalendarEntryDone?: (id: string, explicitDone?: boolean) => CalendarJournalEntry | undefined;
  snoozeCalendarEntry?: (id: string, nextDate: string) => CalendarJournalEntry | undefined;
  getAgentSessions?: () => HeartbeatAgentSessionBrief[];
  getAgentProjects?: () => Array<{ projectPath?: string; displayName: string; lastActiveAtMs?: number }>;
  getProfileMemories?: () => Array<{ text: string; dimension?: string }>;
  learnHabitMemory?: (text: string, originDetail: string) => void;
  getPhoneStatus?: () => PhoneDeviceStatus | null;
  textEmbedder?: TextEmbedder;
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
  public readonly attention: AttentionGovernor;
  public readonly entityMemory: EntityMemoryIndex;
  public readonly proactive: ProactiveChiefEngine;
  public readonly scheduler: PersonalSchedulerService;
  public readonly heartbeat: HeartbeatPatrolEngine;
  public readonly openLoops: OpenLoopTrackerEngine;
  public readonly gateway: SkillMcpGateway;
  public readonly workflows: DurableWorkflowRunner;
  public readonly auditLedger: ChiefAuditLedger;
  public readonly llmClient: MacLlmClient;
  public readonly wakePulse: WakePulseNotifier;
  private readonly homeDir: string;
  private readonly prepDir: string;
  private readonly mail: MailSecretaryService;
  private readonly llmInvoker: MailLlmInvoker;
  private readonly textLlmInvoker: MailLlmInvoker;
  private readonly effectiveTextEmbedder: TextEmbedder;
  private readonly hooks: ChiefAgentHooks;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private initialSnapshotTimer: ReturnType<typeof setTimeout> | null = null;
  private lastCloudSnapshotAtMs = 0;
  private lastEntitySyncAtMs = 0;

  constructor(opts: {
    homeDir: string;
    mail: MailSecretaryService;
    dingtalk?: DingTalkWorkspaceBridge;
    hfRadar?: HuggingFaceRadarService;
    driveRadar?: GoogleDriveRadarService;
    llmClient?: MacLlmClient;
    auditLedger?: ChiefAuditLedger;
    llmInvoker?: MailLlmInvoker;
    textLlmInvoker?: MailLlmInvoker;
    hooks?: ChiefAgentHooks;
  }) {
    this.homeDir = path.resolve(opts.homeDir);
    this.prepDir = path.join(this.homeDir, "chief", "meeting-preps");
    fs.mkdirSync(this.prepDir, { recursive: true, mode: 0o700 });
    this.mail = opts.mail;
    this.dingtalk = opts.dingtalk || new DingTalkWorkspaceBridge();
    this.hooks = opts.hooks || {};
    this.auditLedger = opts.auditLedger || new ChiefAuditLedger(this.homeDir);
    this.wakePulse = new WakePulseNotifier(this.homeDir, { onLog: this.hooks.onLog });
    this.llmClient =
      opts.llmClient ||
      new MacLlmClient({
        homeDir: this.homeDir,
        onUsage: (evt) => {
          this.auditLedger.record({
            category: "llm_call",
            action: evt.mode,
            title: `${evt.caller} (${evt.model})`,
            summary: evt.ok
              ? `in:${evt.inputTokens} out:${evt.outputTokens} · ${evt.latencyMs}ms · $${evt.estimatedCostUsd.toFixed(5)}`
              : evt.error || "LLM 调用失败",
            status: evt.ok ? "ok" : "error",
            caller: evt.caller,
            provider: evt.provider,
            model: evt.model,
            inputTokens: evt.inputTokens,
            outputTokens: evt.outputTokens,
            estimatedCostUsd: evt.estimatedCostUsd,
            latencyMs: evt.latencyMs,
            createdAtMs: evt.createdAtMs,
          });
        },
        onLog: this.hooks.onLog,
      });

    this.llmInvoker = opts.llmInvoker || createDefaultMailLlmInvoker(this.homeDir, this.llmClient);
    this.textLlmInvoker =
      opts.textLlmInvoker ||
      opts.llmInvoker ||
      this.llmClient.createTextInvoker(
        "chief_text",
        "你是用户的随身首席参谋，请用简洁、清晰、直接可行动的中文 Markdown 输出，不要输出 JSON。"
      );
    this.effectiveTextEmbedder =
      this.hooks.textEmbedder ||
      (async (text: string) => {
        const vecs = await this.llmClient.embedTexts([text], { caller: "entity_embed" });
        return vecs[0]?.length ? new Float32Array(vecs[0]) : null;
      });

    this.hfRadar =
      opts.hfRadar ||
      new HuggingFaceRadarService({
        homeDir: this.homeDir,
        llmInvoker: opts.llmInvoker || this.llmClient.createJsonInvoker("hf_radar"),
      });
    this.driveRadar =
      opts.driveRadar ||
      new GoogleDriveRadarService({
        homeDir: this.homeDir,
        llmInvoker: opts.llmInvoker || this.llmClient.createJsonInvoker("drive_radar"),
      });
    this.attention = new AttentionGovernor(this.homeDir, {
      onLearnHabitMemory: this.hooks.learnHabitMemory,
      onLog: this.hooks.onLog,
    });
    this.entityMemory = new EntityMemoryIndex(this.homeDir);
    this.proactive = new ProactiveChiefEngine({
      homeDir: this.homeDir,
      mail: this.mail,
      dingtalk: this.dingtalk,
      driveRadar: this.driveRadar,
      llmInvoker: opts.llmInvoker || this.llmClient.createJsonInvoker("meeting_pre_brief"),
      getOpenCommitments: this.hooks.getOpenCommitments,
      searchVaultNotes: this.hooks.searchVaultNotes,
      attentionGovernor: this.attention,
      getPhoneStatus: this.hooks.getPhoneStatus,
      deliverCard: this.hooks.deliverProactiveCard,
      onLog: this.hooks.onLog,
    });
    this.scheduler = new PersonalSchedulerService(this.homeDir, {
      mail: this.mail,
      llmInvoker:
        opts.textLlmInvoker ||
        opts.llmInvoker ||
        this.llmClient.createTextInvoker(
          "schedule_chief_prompt",
          "你是用户的随身首席参谋，请按用户的定时指令结合当前实况，输出简洁可行动的中文 Markdown 简报。"
        ),
      executeChiefTool: async (toolName, args) => {
        const res = await this.executeTool(toolName, args);
        return { ok: res.ok, spokenSummary: res.spokenSummary, markdown: res.markdown };
      },
      dispatchMacAgent: this.hooks.dispatchMacAgent,
      deliverCard: async (card) => {
        const delivered = await this.proactive.deliverExternalCard(card, card.createdAtMs);
        this.auditLedger.record({
          category: "schedule",
          action: card.kind,
          title: card.title,
          summary: card.notificationBody,
          status: delivered ? "ok" : "folded",
          caller: "personal_scheduler",
          metadata: { cardId: card.cardId, deliveryHint: (card.metadata as any)?.deliveryHint },
        });
        return delivered;
      },
      onLog: this.hooks.onLog,
    });
    this.heartbeat = new HeartbeatPatrolEngine({
      mail: this.mail,
      dingtalk: this.dingtalk,
      llmInvoker: opts.llmInvoker || this.llmClient.createJsonInvoker("heartbeat_patrol"),
      getOpenCommitments: this.hooks.getOpenCommitments,
      getAgentSessions: this.hooks.getAgentSessions,
      getActiveSchedules: () => this.scheduler.list(false),
      onLog: this.hooks.onLog,
    });
    this.openLoops = new OpenLoopTrackerEngine({
      listCommitments: this.hooks.listCommitments,
      listCalendarEntries: this.hooks.listCalendarEntries,
      onLog: this.hooks.onLog,
    });
    this.gateway = new SkillMcpGateway(this.homeDir, {
      executeChiefTool: async (toolName, args) => {
        const res = await this.executeTool(toolName, args);
        return { ok: res.ok, spokenSummary: res.spokenSummary, markdown: res.markdown, data: res.data, error: res.error };
      },
      dispatchMacAgent: this.hooks.dispatchMacAgent,
      onLog: this.hooks.onLog,
    });
    this.workflows = new DurableWorkflowRunner(this.homeDir, {
      executeChiefTool: async (toolName, args) => {
        const res = await this.executeTool(toolName, args);
        return { ok: res.ok, spokenSummary: res.spokenSummary, markdown: res.markdown, data: res.data, error: res.error };
      },
      invokeGatewaySkill: async (toolId, args, opts) => {
        const res = await this.gateway.invoke(toolId, args, opts);
        this.auditLedger.record({
          category: "skill",
          action: toolId,
          title: `Skill 网关调用：${toolId}`,
          summary: res.spokenSummary,
          status: res.ok ? "ok" : "error",
          caller: "workflow_runner",
        });
        return { ok: res.ok, spokenSummary: res.spokenSummary, markdown: res.markdown, data: res.data, error: res.error };
      },
      dispatchMacAgent: this.hooks.dispatchMacAgent,
      llmInvoker:
        opts.textLlmInvoker ||
        opts.llmInvoker ||
        this.llmClient.createTextInvoker(
          "workflow_synthesize",
          "你是用户的随身首席参谋，请综合前置工作流步骤的产出，输出结构清晰、简洁可直接行动的中文 Markdown 汇报。"
        ),
      deliverCard: async (card) => {
        const delivered = await this.proactive.deliverExternalCard(card, card.createdAtMs);
        this.auditLedger.record({
          category: "workflow",
          action: card.kind,
          title: card.title,
          summary: card.notificationBody,
          status: delivered ? "ok" : "folded",
          caller: "workflow_runner",
          metadata: { cardId: card.cardId },
        });
        return delivered;
      },
      onLog: this.hooks.onLog,
    });
  }

  public startScheduler(): void {
    if (this.schedulerTimer) return;
    void this.workflows.resumePendingWorkflows().catch(() => {});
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
    this.gateway.dispose();
    this.entityMemory.close();
    this.workflows.close();
    this.auditLedger.dispose();
  }

  public buildWorkflowTestCard(nowMs = Date.now()): ProactiveCard {
    return this.workflows.buildTestCard(nowMs);
  }

  public async syncEntityMemoryNow(nowMs = Date.now()): Promise<{ entitiesCount: number; edgesCount: number }> {
    const mails = this.mail.listMessages({ hours: 24 * 14, includeArchived: false, limit: 80 });
    const [todaySched, weekSched] = await Promise.all([
      this.dingtalk.getSchedule("today").catch(() => ({ ok: false, range: "today" as const, count: 0, events: [] as DingTalkEventItem[] })),
      this.dingtalk.getSchedule("week").catch(() => ({ ok: false, range: "week" as const, count: 0, events: [] as DingTalkEventItem[] })),
    ]);
    const meetingMap = new Map<string, DingTalkEventItem>();
    for (const ev of [...(todaySched.events || []), ...(weekSched.events || [])]) {
      const key = ev.id || `${ev.title}|${ev.startTime}`;
      if (!meetingMap.has(key)) meetingMap.set(key, ev);
    }
    const sessions = this.hooks.getAgentSessions?.() || [];
    const rawProjects = this.hooks.getAgentProjects?.() || [];
    const projByName = new Map<string, { projectPath?: string; displayName: string; lastActiveAtMs?: number; recentTitle?: string }>();
    for (const p of rawProjects) {
      projByName.set(p.displayName, { ...p });
    }
    for (const s of sessions) {
      const name = s.projectDisplayName || "Mac";
      const prev = projByName.get(name);
      if (!prev || (s.updatedAtMs || 0) >= (prev.lastActiveAtMs || 0)) {
        projByName.set(name, {
          projectPath: prev?.projectPath,
          displayName: name,
          lastActiveAtMs: s.updatedAtMs,
          recentTitle: s.title,
        });
      }
    }
    const commitments = this.hooks.listCommitments?.(false, nowMs) || [];
    const profileMemories = this.hooks.getProfileMemories?.() || [];
    const res = this.entityMemory.syncFromSources({
      mails,
      meetings: Array.from(meetingMap.values()),
      projects: Array.from(projByName.values()),
      commitments,
      profileMemories,
      nowMs,
    });
    this.lastEntitySyncAtMs = nowMs;
    await this.entityMemory.indexEntityEmbeddings(this.effectiveTextEmbedder, { limit: 16 }).catch(() => 0);
    return res;
  }

  public async hybridRecall(
    query: string,
    limit = 6
  ): Promise<{
    entityHits: HybridEntityHit[];
    vaultHits: Array<{ title: string; relPath: string; snippet?: string }>;
    formattedSummary: string;
  }> {
    const nowMs = Date.now();
    if (nowMs - this.lastEntitySyncAtMs >= 5 * 60_000) {
      await this.syncEntityMemoryNow(nowMs).catch(() => {});
    }
    const entityHits = await this.entityMemory.hybridSearch(query, {
      limit,
      embedder: this.effectiveTextEmbedder,
    });
    const vaultHits = this.hooks.searchVaultNotes ? this.hooks.searchVaultNotes(query, limit) : [];

    const lines: string[] = [];
    if (entityHits.length > 0) {
      lines.push("- 跨通道实体关系召回（邮件/会议/项目/承诺/Vault）：");
      for (const h of entityHits.slice(0, 4)) {
        const aliasTag = h.entity.aliases.length > 0 ? `（别名：${h.entity.aliases.slice(0, 3).join("/")}）` : "";
        lines.push(`  * [${h.entity.type}] ${h.entity.canonicalName}${aliasTag}：${h.entity.summary}`);
        for (const ev of h.evidence.slice(0, 3)) {
          lines.push(`    · (${ev.relation}) ${ev.snippet}`);
        }
      }
    }
    if (vaultHits.length > 0) {
      lines.push("- 个人知识库直接命中：");
      for (const v of vaultHits.slice(0, 5)) {
        lines.push(`  * [${v.title}] (${v.relPath}): ${(v.snippet || "").slice(0, 120)}`);
      }
    }
    return {
      entityHits,
      vaultHits,
      formattedSummary: lines.join("\n"),
    };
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
    const activeSchedules = this.scheduler
      .list(false)
      .filter((s) => s.enabled)
      .slice(0, 8)
      .map((s) => ({
        id: s.id,
        title: s.title,
        kind: s.kind,
        scheduleSummary: describeScheduleHuman(s),
        nextRunAtMs: s.nextRunAtMs,
      }));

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
      schedules: activeSchedules,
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

  public listSchedulesForUi(includeCompleted = false): Array<PersonalScheduleItem & { scheduleSummary: string }> {
    return this.scheduler.list(includeCompleted).map((item) => ({
      ...item,
      scheduleSummary: describeScheduleHuman(item),
    }));
  }

  public async runHeartbeatNow(opts: { nowMs?: number; emitCard?: boolean } = {}): Promise<{
    decision: HeartbeatDecision;
    card: ProactiveCard | null;
    signalCounts: Record<string, number>;
    delivered: boolean;
  }> {
    const nowMs = opts.nowMs ?? Date.now();
    const hbState = this.proactive.getHeartbeatStateSnapshot(nowMs);
    const evalRes = await this.heartbeat.evaluate({
      nowMs,
      force: true,
      todayProactiveCount: hbState.todayTotalCards,
    });
    let delivered = false;
    if (opts.emitCard && evalRes.card) {
      delivered = await this.proactive.deliverExternalCard(evalRes.card, nowMs);
    }
    return {
      decision: evalRes.decision,
      card: evalRes.card,
      signalCounts: evalRes.signalCounts,
      delivered,
    };
  }

  public buildOpenLoopTestCard(nowMs = Date.now()): ProactiveCard {
    return this.openLoops.buildTestCard(nowMs);
  }

  public async runSchedulerTick(nowMs = Date.now()): Promise<{
    hfRefreshed: boolean;
    cloudSnapshotPublished?: boolean;
    proactiveEmittedCount?: number;
    scheduleExecutedCount?: number;
    heartbeatEmitted?: boolean;
    openLoopEmittedCount?: number;
  }> {
    const proactiveCfg = this.proactive.getConfig();
    const cfg = this.hfRadar.getConfig();
    let hfRefreshed = false;
    if (cfg.enabled) {
      const win = isWithinDailyCatchUpWindow(nowMs, cfg.scheduleTime, proactiveCfg.catchUpGraceMinutes);
      if (win.inWindow && !this.hfRadar.hasTodaySnapshot(nowMs)) {
        try {
          await this.hfRadar.fetchAndCurate({ forceRefresh: true, nowMs });
          this.hooks.onLog?.(
            `[chief] daily HuggingFace radar updated (scheduled=${cfg.scheduleTime}, delay=${win.delayMinutes}m)`
          );
          hfRefreshed = true;
        } catch (err: any) {
          this.hooks.onLog?.(`[chief] daily HuggingFace radar failed: ${err?.message || err}`);
        }
      }
    }

    let proactiveEmittedCount = 0;
    let scheduleExecutedCount = 0;
    let heartbeatEmitted = false;
    let openLoopEmittedCount = 0;
    try {
      const proactiveRes = await this.proactive.runTick(nowMs);
      proactiveEmittedCount += proactiveRes.emitted.length;
    } catch (err: any) {
      this.hooks.onLog?.(`[chief] proactive tick failed: ${err?.message || err}`);
    }

    if (proactiveCfg.enabled) {
      try {
        const schedRes = await this.scheduler.runDueTasks(nowMs, proactiveCfg.catchUpGraceMinutes);
        scheduleExecutedCount = schedRes.executedIds.length;
        proactiveEmittedCount += schedRes.emitted.length;
      } catch (err: any) {
        this.hooks.onLog?.(`[chief] personal scheduler tick failed: ${err?.message || err}`);
      }

      if (proactiveCfg.openLoopTrackerEnabled) {
        try {
          const todayYmd = formatLocalYmd(nowMs);
          const scan = this.openLoops.scan({
            nowMs,
            reviewTime: proactiveCfg.openLoopReviewTime,
            catchUpGraceMinutes: proactiveCfg.catchUpGraceMinutes,
            alreadySentReviewDateKey: this.proactive.getLastOpenLoopDateKey(),
          });
          for (const card of scan.dueSoonCards) {
            if (await this.proactive.deliverExternalCard(card, nowMs)) {
              openLoopEmittedCount += 1;
              proactiveEmittedCount += 1;
            }
          }
          if (scan.staleReviewCard) {
            const delivered = await this.proactive.deliverExternalCard(scan.staleReviewCard, nowMs);
            if (delivered) {
              this.proactive.markOpenLoopReviewSent(todayYmd);
              openLoopEmittedCount += 1;
              proactiveEmittedCount += 1;
            }
          }
        } catch (err: any) {
          this.hooks.onLog?.(`[chief] open-loop tracker tick failed: ${err?.message || err}`);
        }
      }

      if (proactiveCfg.heartbeatEnabled && !this.proactive.isQuietHours(nowMs)) {
        try {
          const hbState = this.proactive.getHeartbeatStateSnapshot(nowMs);
          if (hbState.todayHeartbeatCount < proactiveCfg.heartbeatMaxDailyCards) {
            const dueSlot = this.heartbeat.isSlotDue(
              nowMs,
              proactiveCfg.heartbeatTimes,
              proactiveCfg.heartbeatWeekdaysOnly,
              proactiveCfg.catchUpGraceMinutes,
              hbState.lastHeartbeatSlots
            );
            if (dueSlot) {
              const evalRes = await this.heartbeat.evaluate({
                nowMs,
                force: false,
                todayProactiveCount: hbState.todayTotalCards,
              });
              let delivered = false;
              if (evalRes.card) {
                delivered = await this.proactive.deliverExternalCard(evalRes.card, nowMs);
              }
              this.proactive.recordHeartbeatRun(dueSlot, delivered, nowMs);
              if (delivered) {
                heartbeatEmitted = true;
                proactiveEmittedCount += 1;
              }
              this.hooks.onLog?.(
                `[chief][heartbeat] slot=${dueSlot} engine=${evalRes.decision.engine} notify=${evalRes.decision.shouldNotify} delivered=${delivered}`
              );
            }
          }
        } catch (err: any) {
          this.hooks.onLog?.(`[chief] heartbeat patrol failed: ${err?.message || err}`);
        }
      }
    }

    let cloudSnapshotPublished = false;
    await this.workflows.resumePendingWorkflows().catch(() => 0);
    if (nowMs - this.lastEntitySyncAtMs >= 10 * 60_000) {
      await this.syncEntityMemoryNow(nowMs).catch(() => {});
    }
    if (
      this.hooks.publishCloudSnapshot &&
      (hfRefreshed ||
        proactiveEmittedCount > 0 ||
        scheduleExecutedCount > 0 ||
        nowMs - this.lastCloudSnapshotAtMs >= 10 * 60_000)
    ) {
      const res = await this.publishCloudSnapshotNow(nowMs);
      cloudSnapshotPublished = res.ok;
    }
    return {
      hfRefreshed,
      cloudSnapshotPublished,
      proactiveEmittedCount,
      scheduleExecutedCount,
      heartbeatEmitted,
      openLoopEmittedCount,
    };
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
        case "mail_action": {
          const res = await this.handleMailAction(args);
          this.auditLedger.record({
            category: "mail",
            action: String(args.action || "mail_action"),
            title: `邮件动作：${String(args.action || "mail_action")}`,
            summary: res.spokenSummary,
            status: res.ok ? "ok" : "error",
            caller: "chief_tool",
          });
          return res;
        }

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
          const meetingTitle = typeof args.meetingTitle === "string" ? args.meetingTitle : undefined;
          const res = this.proactive.dismissCard(cardId, meetingEventKey, meetingTitle);
          return {
            ok: res.ok,
            tool: "chief_proactive_dismiss",
            spokenSummary: res.mutedNewPattern
              ? "好的，已标记跳过。因为这个例会连续两次不需要准备，我已自动帮你静默后续同主题会前提醒（随时可在记忆中心恢复）。"
              : "好的，这项提醒已为你标记处理，不再重复打扰。",
            data: { cardId, meetingEventKey, mutedNewPattern: res.mutedNewPattern || null },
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
              ? `已更新主动参谋提醒设置：静默时段 ${cfg.quietStart}-${cfg.quietEnd}，休眠补发窗口 ${cfg.catchUpGraceMinutes} 分钟，自主巡检 ${cfg.heartbeatEnabled ? cfg.heartbeatTimes.join("/") : "关闭"}。`
              : `当前主动参谋已${cfg.enabled ? "开启" : "暂停"}，静默时段 ${cfg.quietStart}-${cfg.quietEnd}，自主巡检 ${cfg.heartbeatEnabled ? cfg.heartbeatTimes.join("/") : "关闭"}。`,
            data: { config: cfg, status: this.proactive.getStatus() },
          };
        }

        case "chief_schedule_manage":
        case "schedule_manage":
          return await this.handleScheduleManage(args);

        case "chief_heartbeat_run":
        case "heartbeat_run": {
          const res = await this.handleHeartbeatRun(args);
          this.auditLedger.record({
            category: "heartbeat",
            action: "manual_patrol",
            title: "手动触发智能巡检",
            summary: res.spokenSummary,
            status: res.ok ? "ok" : "error",
            caller: "chief_tool",
          });
          return res;
        }

        case "chief_commitment_action":
        case "commitment_action": {
          const res = await this.handleCommitmentAction(args);
          this.auditLedger.record({
            category: "commitment",
            action: String(args.action || "update"),
            title: `开放承诺闭环：${String(args.action || "update")}`,
            summary: res.spokenSummary,
            status: res.ok ? "ok" : "error",
            caller: "chief_tool",
          });
          return res;
        }

        case "chief_journal_done":
        case "journal_done":
          return await this.handleJournalDone(args);

        case "mac_skill_search":
        case "mac_skill_list":
        case "chief_tools_search":
          return await this.handleSkillSearch(args);

        case "mac_skill_invoke":
        case "chief_tools_invoke": {
          const res = await this.handleSkillInvoke(args);
          this.auditLedger.record({
            category: "skill",
            action: String(args.toolId || args.id || "invoke"),
            title: `技能调用：${String(args.toolId || args.id || "skill")}`,
            summary: res.spokenSummary,
            status: res.ok ? "ok" : "error",
            caller: "chief_tool",
          });
          return res;
        }

        case "chief_workflow_manage":
        case "workflow_manage": {
          const res = await this.handleWorkflowManage(args);
          this.auditLedger.record({
            category: "workflow",
            action: String(args.action || "list"),
            title: `工作流操作：${String(args.action || "list")}`,
            summary: res.spokenSummary,
            status: res.ok ? "ok" : "error",
            caller: "chief_tool",
          });
          return res;
        }

        case "chief_audit_summary":
        case "audit_summary": {
          const windowHours = Number(args.windowHours) > 0 ? Number(args.windowHours) : 24;
          const summary = this.auditLedger.getSummary({ windowHours, recentLimit: 12 });
          const mdLines = [
            `# 🧾 随行助理后台行动与成本审计（近 ${summary.windowHours} 小时）`,
            `- **总计自主事件**：${summary.totalEvents} 条（主动推送 ${summary.proactiveDelivered} · 降噪折叠 ${summary.proactiveFolded} · 定时触发 ${summary.schedulesFired} · 工作流 ${summary.workflowSteps} · 技能调用 ${summary.skillInvocations}）`,
            `- **Mac 后台 LLM 调用**：${summary.llmCalls} 次（失败 ${summary.llmFailures} 次）`,
            `- **Token 与估算费用**：输入 ${summary.totalInputTokens.toLocaleString()} / 输出 ${summary.totalOutputTokens.toLocaleString()} · 约 **$${summary.estimatedCostUsd.toFixed(4)}**`,
          ];
          if (summary.recentEvents.length > 0) {
            mdLines.push("", "## 最近动态");
            for (const ev of summary.recentEvents.slice(0, 8)) {
              const t = new Date(ev.createdAtMs).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
              mdLines.push(`- \`${t}\` [${ev.category}/${ev.status}] **${ev.title}**${ev.summary ? ` — ${ev.summary.slice(0, 80)}` : ""}`);
            }
          }
          return {
            ok: true,
            tool: "chief_audit_summary",
            spokenSummary: `过去 ${summary.windowHours} 小时后台共执行 ${summary.totalEvents} 项动作：主动推送 ${summary.proactiveDelivered} 条、降噪折叠 ${summary.proactiveFolded} 条、后台 LLM 调用 ${summary.llmCalls} 次，估算费用约 ${summary.estimatedCostUsd.toFixed(4)} 美元。`,
            markdown: mdLines.join("\n"),
            data: summary as unknown as Record<string, unknown>,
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

  private extractSchedulePayload(args: Record<string, any>): Record<string, any> {
    const base = args.payload && typeof args.payload === "object" ? { ...args.payload } : {};
    const passKeys = [
      "message",
      "prompt",
      "projectQuery",
      "backend",
      "url",
      "keyword",
      "sender",
      "chiefTool",
      "chiefToolArgs",
    ];
    for (const k of passKeys) {
      if (args[k] !== undefined && base[k] === undefined) {
        base[k] = args[k];
      }
    }
    return base;
  }

  private async handleScheduleManage(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const inferredAction =
      typeof args.action === "string" && args.action.trim()
        ? args.action.trim().toLowerCase()
        : args.title || args.cronExpr || args.runAtIso || args.delayMinutes || args.url
          ? "create"
          : "list";

    if (inferredAction === "list") {
      const includeCompleted = Boolean(args.includeCompleted);
      const items = this.listSchedulesForUi(includeCompleted);
      if (items.length === 0) {
        return {
          ok: true,
          tool: "chief_schedule_manage",
          spokenSummary: "你目前还没有设置个人定时提醒或条件监控任务。随时告诉我时间或监控目标，我直接帮你建好。",
          data: { items: [] },
        };
      }
      const md = [
        `当前共有 **${items.length} 条**个人定时与盯办任务：`,
        ...items.map(
          (it, idx) =>
            `${idx + 1}. **${it.title}**（${it.scheduleSummary} · ${it.enabled ? "运行中" : "已暂停"} · \`${it.id}\`）`
        ),
      ].join("\n");
      return {
        ok: true,
        tool: "chief_schedule_manage",
        spokenSummary: `当前共有 ${items.length} 条个人定时任务，包括：${items
          .slice(0, 3)
          .map((it) => `${it.title}（${it.scheduleSummary}）`)
          .join("；")}。`,
        markdown: md,
        data: { items },
      };
    }

    if (inferredAction === "create") {
      const payload = this.extractSchedulePayload(args);
      const kind =
        args.kind === "cron" || args.kind === "watcher" || args.kind === "once"
          ? args.kind
          : args.cronExpr
            ? "cron"
            : args.intervalMinutes || payload.url || payload.sender || args.actionKind === "url_watch" || args.actionKind === "mail_watch"
              ? "watcher"
              : "once";
      const created = this.scheduler.create({
        title: String(args.title || payload.message || payload.prompt || "个人定时提醒").trim(),
        kind,
        cronExpr: typeof args.cronExpr === "string" ? args.cronExpr : undefined,
        runAtMs: typeof args.runAtMs === "number" ? args.runAtMs : undefined,
        runAtIso: typeof args.runAtIso === "string" ? args.runAtIso : undefined,
        delayMinutes: typeof args.delayMinutes === "number" ? args.delayMinutes : undefined,
        intervalMinutes: typeof args.intervalMinutes === "number" ? args.intervalMinutes : undefined,
        actionKind: typeof args.actionKind === "string" ? (args.actionKind as any) : undefined,
        payload,
        quietPolicy: args.quietPolicy === "urgent_bypass" ? "urgent_bypass" : "respect",
      });
      const summary = describeScheduleHuman(created);
      return {
        ok: true,
        tool: "chief_schedule_manage",
        spokenSummary: `已经帮你建好定时任务「${created.title}」（${summary}），到点会自动提醒你。`,
        markdown: `✅ 已创建个人定时任务 **「${created.title}」**\n- 计划：${summary}\n- 类型：\`${created.kind}\` / \`${created.actionKind}\`\n- 任务 ID：\`${created.id}\``,
        data: { item: { ...created, scheduleSummary: summary } },
      };
    }

    const id = String(args.id || args.scheduleId || "").trim();
    if (!id) {
      return {
        ok: false,
        tool: "chief_schedule_manage",
        spokenSummary: "请告诉我具体要操作哪一条定时任务的 ID。",
        error: "Missing schedule id",
      };
    }

    if (inferredAction === "pause" || inferredAction === "resume") {
      const enabled = inferredAction === "resume";
      const updated = this.scheduler.update(id, { enabled });
      if (!updated) {
        return {
          ok: false,
          tool: "chief_schedule_manage",
          spokenSummary: `没找到 ID 为 ${id} 的定时任务。`,
          error: `Schedule not found: ${id}`,
        };
      }
      return {
        ok: true,
        tool: "chief_schedule_manage",
        spokenSummary: `已${enabled ? "恢复" : "暂停"}定时任务「${updated.title}」。`,
        data: { item: { ...updated, scheduleSummary: describeScheduleHuman(updated) } },
      };
    }

    if (inferredAction === "update") {
      const payload = this.extractSchedulePayload(args);
      const updated = this.scheduler.update(id, {
        title: typeof args.title === "string" ? args.title : undefined,
        cronExpr: typeof args.cronExpr === "string" ? args.cronExpr : undefined,
        runAtMs: typeof args.runAtMs === "number" ? args.runAtMs : undefined,
        runAtIso: typeof args.runAtIso === "string" ? args.runAtIso : undefined,
        intervalMinutes: typeof args.intervalMinutes === "number" ? args.intervalMinutes : undefined,
        actionKind: typeof args.actionKind === "string" ? (args.actionKind as any) : undefined,
        payload: Object.keys(payload).length > 0 ? payload : undefined,
        quietPolicy: args.quietPolicy === "urgent_bypass" || args.quietPolicy === "respect" ? args.quietPolicy : undefined,
        enabled: typeof args.enabled === "boolean" ? args.enabled : undefined,
      });
      if (!updated) {
        return {
          ok: false,
          tool: "chief_schedule_manage",
          spokenSummary: `没找到 ID 为 ${id} 的定时任务。`,
          error: `Schedule not found: ${id}`,
        };
      }
      const summary = describeScheduleHuman(updated);
      return {
        ok: true,
        tool: "chief_schedule_manage",
        spokenSummary: `已更新定时任务「${updated.title}」（${summary}）。`,
        data: { item: { ...updated, scheduleSummary: summary } },
      };
    }

    if (inferredAction === "delete") {
      const ok = this.scheduler.delete(id);
      return {
        ok,
        tool: "chief_schedule_manage",
        spokenSummary: ok ? `已删除定时任务 ${id}。` : `未找到定时任务 ${id}。`,
        data: { id, deleted: ok },
        ...(ok ? {} : { error: `Schedule not found: ${id}` }),
      };
    }

    if (inferredAction === "run_now") {
      const res = await this.scheduler.runTaskNow(id);
      return {
        ok: res.ok,
        tool: "chief_schedule_manage",
        spokenSummary: res.ok ? `已立即执行任务：${res.summary}。` : res.summary,
        data: { id, summary: res.summary, emittedCard: res.emittedCard || null },
        ...(res.ok ? {} : { error: res.summary }),
      };
    }

    return {
      ok: false,
      tool: "chief_schedule_manage",
      spokenSummary: `不支持的定时任务操作：${inferredAction}`,
      error: `Unsupported schedule action: ${inferredAction}`,
    };
  }

  private async handleHeartbeatRun(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const res = await this.runHeartbeatNow({
      emitCard: args.emitCard === true,
    });
    const spoken = res.decision.summaryMarkdown
      ? res.decision.summaryMarkdown.replace(/[#*`>\n]+/g, " ").trim().slice(0, 220)
      : "刚做完一次跨通道巡检，邮箱、日程待办和 Mac 后台任务目前一切平稳，没有高优遗漏。";
    return {
      ok: true,
      tool: "chief_heartbeat_run",
      spokenSummary: spoken,
      markdown: res.decision.summaryMarkdown || spoken,
      data: {
        decision: res.decision,
        signalCounts: res.signalCounts,
        delivered: res.delivered,
      },
    };
  }

  private async handleCommitmentAction(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const action = String(args.action || "list").trim().toLowerCase();
    const id = String(args.commitmentId || args.id || "").trim();

    if (action === "list") {
      const items = this.hooks.listCommitments?.(Boolean(args.includeDone)) || [];
      const md =
        items.length > 0
          ? items
              .slice(0, 12)
              .map(
                (c, i) =>
                  `${i + 1}. [${c.status === "done" ? "已完成" : c.status === "snoozed" ? "已顺延" : "待闭环"}] **${c.title}**${c.dueHint ? ` (${c.dueHint})` : ""} \`${c.id}\``
              )
              .join("\n")
          : "当前没有开放中的待办承诺。";
      return {
        ok: true,
        tool: "chief_commitment_action",
        spokenSummary:
          items.length > 0
            ? `当前共有 ${items.length} 条待办承诺，优先项包括：${items.slice(0, 3).map((c) => c.title).join("；")}。`
            : "目前没有开放中的待办承诺。",
        markdown: md,
        data: { items },
      };
    }

    if (!id) {
      return {
        ok: false,
        tool: "chief_commitment_action",
        spokenSummary: "请提供要操作的承诺 ID。",
        error: "Missing commitmentId",
      };
    }

    if (action === "done") {
      const updated = this.hooks.updateCommitmentStatus?.(id, "done");
      if (!updated) {
        return {
          ok: false,
          tool: "chief_commitment_action",
          spokenSummary: `未找到承诺 ${id}。`,
          error: `Commitment not found: ${id}`,
        };
      }
      return {
        ok: true,
        tool: "chief_commitment_action",
        spokenSummary: `已将承诺「${updated.title}」标记为完成闭环。`,
        data: { commitment: updated },
      };
    }

    if (action === "snooze") {
      const hours =
        typeof args.snoozeHours === "number" && Number.isFinite(args.snoozeHours)
          ? Math.max(1, Math.min(168, Math.round(args.snoozeHours)))
          : 24;
      const nowMs = Date.now();
      const untilMs = nowMs + hours * 3600_000;
      const nextDueHint =
        typeof args.dueHint === "string" && args.dueHint.trim()
          ? args.dueHint.trim()
          : hours >= 20 && hours <= 28
            ? `顺延至 ${addDaysYmd(nowMs, 1)}`
            : `顺延 ${hours} 小时`;
      const updated = this.hooks.updateCommitmentStatus?.(id, "snoozed", {
        snoozedUntilMs: untilMs,
        dueHint: nextDueHint,
        nowMs,
      });
      if (!updated) {
        return {
          ok: false,
          tool: "chief_commitment_action",
          spokenSummary: `未找到承诺 ${id}。`,
          error: `Commitment not found: ${id}`,
        };
      }
      return {
        ok: true,
        tool: "chief_commitment_action",
        spokenSummary: `已将承诺「${updated.title}」顺延 ${hours} 小时，到期后再提醒你。`,
        data: { commitment: updated },
      };
    }

    if (action === "dismiss" || action === "delete") {
      const ok = Boolean(this.hooks.deleteCommitment?.(id));
      return {
        ok,
        tool: "chief_commitment_action",
        spokenSummary: ok ? "已放弃并移除这项承诺。" : `未找到承诺 ${id}。`,
        data: { commitmentId: id, deleted: ok },
        ...(ok ? {} : { error: `Commitment not found: ${id}` }),
      };
    }

    if (action === "dispatch") {
      const target = (this.hooks.listCommitments?.(true) || []).find((c) => c.id === id);
      if (!target) {
        return {
          ok: false,
          tool: "chief_commitment_action",
          spokenSummary: `未找到承诺 ${id}。`,
          error: `Commitment not found: ${id}`,
        };
      }
      if (!this.hooks.dispatchMacAgent) {
        return {
          ok: false,
          tool: "chief_commitment_action",
          spokenSummary: "当前未配置 Mac 后台派单通道。",
          error: "dispatchMacAgent unavailable",
        };
      }
      const prompt = String(args.prompt || `请协助推进以下个人待办承诺并整理可行产出：${target.title}${target.dueHint ? `（时间提示：${target.dueHint}）` : ""}`).trim();
      const dispatched = await this.hooks.dispatchMacAgent({
        prompt,
        titleHint: `推进承诺：${target.title.slice(0, 32)}`,
        backend: args.backend === "codex" || args.backend === "agy" ? args.backend : undefined,
      });
      return {
        ok: dispatched.ok,
        tool: "chief_commitment_action",
        spokenSummary: dispatched.ok
          ? `已把承诺「${target.title}」派给 Mac 后台智能体开始推进。`
          : `派单失败：${dispatched.message || "请检查 Mac 状态"}`,
        data: { commitment: target, dispatched },
      };
    }

    return {
      ok: false,
      tool: "chief_commitment_action",
      spokenSummary: `不支持的承诺操作：${action}`,
      error: `Unsupported commitment action: ${action}`,
    };
  }

  private async handleJournalDone(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const entryId = String(args.entryId || args.id || "").trim();
    if (!entryId) {
      return {
        ok: false,
        tool: "chief_journal_done",
        spokenSummary: "请提供要操作的日历手账条目 ID。",
        error: "Missing entryId",
      };
    }

    const snoozeDate =
      typeof args.snoozeToDate === "string" && args.snoozeToDate.trim()
        ? args.snoozeToDate.trim()
        : args.snoozeToTomorrow === true
          ? addDaysYmd(Date.now(), 1)
          : "";

    if (snoozeDate) {
      const updated = this.hooks.snoozeCalendarEntry?.(entryId, snoozeDate);
      if (!updated) {
        return {
          ok: false,
          tool: "chief_journal_done",
          spokenSummary: `未找到日历手账条目 ${entryId}。`,
          error: `Calendar entry not found: ${entryId}`,
        };
      }
      return {
        ok: true,
        tool: "chief_journal_done",
        spokenSummary: `已将手账「${updated.content.slice(0, 28)}」顺延到 ${updated.date}。`,
        data: { entry: updated },
      };
    }

    const explicitDone = typeof args.done === "boolean" ? args.done : true;
    const updated = this.hooks.toggleCalendarEntryDone?.(entryId, explicitDone);
    if (!updated) {
      return {
        ok: false,
        tool: "chief_journal_done",
        spokenSummary: `未找到日历手账条目 ${entryId}。`,
        error: `Calendar entry not found: ${entryId}`,
      };
    }
    return {
      ok: true,
      tool: "chief_journal_done",
      spokenSummary: updated.done
        ? `已将日历手账「${updated.content.slice(0, 28)}」标记为完成。`
        : `已将日历手账「${updated.content.slice(0, 28)}」恢复为未完成。`,
      data: { entry: updated },
    };
  }

  private async handleSkillSearch(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const query = String(args.query || args.q || "").trim();
    const limit = typeof args.limit === "number" ? Math.min(10, Math.max(1, args.limit)) : 5;
    const hits = this.gateway.search(query, limit);
    if (hits.length === 0) {
      return {
        ok: true,
        tool: "mac_skill_search",
        spokenSummary: `在 Mac 技能与 MCP 目录中暂未找到与「${query}」直接匹配的能力。`,
        data: { query, tools: [] },
      };
    }
    const md = [
      `在 Mac 能力网关中匹配到 **${hits.length} 项**能力：`,
      ...hits.map(
        (t, i) =>
          `${i + 1}. \`${t.toolId}\`（${t.source} · ${t.riskLevel}）：${t.description}${t.parametersHint ? ` | 参数：${JSON.stringify(t.parametersHint)}` : ""}`
      ),
    ].join("\n");
    return {
      ok: true,
      tool: "mac_skill_search",
      spokenSummary: `找到 ${hits.length} 项匹配能力：${hits.slice(0, 3).map((t) => t.name).join("、")}。`,
      markdown: md,
      data: { query, tools: hits },
    };
  }

  private async handleSkillInvoke(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const toolId = String(args.toolId || args.name || "").trim();
    let invokeArgs: Record<string, unknown> = {};
    if (args.args && typeof args.args === "object") {
      invokeArgs = args.args as Record<string, unknown>;
    } else if (typeof args.argsJson === "string" && args.argsJson.trim()) {
      try {
        const parsed = JSON.parse(args.argsJson);
        if (parsed && typeof parsed === "object") invokeArgs = parsed;
      } catch {}
    } else if (typeof args.prompt === "string" && args.prompt.trim()) {
      invokeArgs = { prompt: args.prompt.trim() };
    }
    const res = await this.gateway.invoke(toolId, invokeArgs, { confirmed: args.confirmed === true });
    return {
      ok: res.ok,
      tool: "mac_skill_invoke",
      spokenSummary: res.spokenSummary,
      markdown: res.markdown,
      data: {
        toolId: res.toolId,
        source: res.source,
        requiresConfirmation: res.requiresConfirmation || false,
        ...(res.data || {}),
      },
      error: res.error,
    };
  }

  private async handleWorkflowManage(args: Record<string, any>): Promise<ChiefToolExecutionResult> {
    const action = String(args.action || (args.title || args.steps ? "create" : "list")).trim().toLowerCase();

    if (action === "list") {
      const workflows = this.workflows.listWorkflows(15);
      const routines = this.workflows.listRoutines(15);
      return {
        ok: true,
        tool: "chief_workflow_manage",
        spokenSummary:
          workflows.length > 0
            ? `当前共有 ${workflows.length} 条个人工作流、${routines.length} 个常用流程模板，最近一条是「${workflows[0]!.title}」（状态：${workflows[0]!.status}）。`
            : `目前暂无进行中的个人工作流，共有 ${routines.length} 个常用流程模板。`,
        data: { workflows, routines },
      };
    }

    if (action === "list_routines") {
      const routines = this.workflows.listRoutines(20);
      return {
        ok: true,
        tool: "chief_workflow_manage",
        spokenSummary:
          routines.length > 0
            ? `你保存了 ${routines.length} 个常用流程模板：${routines.slice(0, 3).map((r) => r.name).join("、")}。`
            : "暂未保存常用流程模板。",
        data: { routines },
      };
    }

    if (action === "create") {
      const title = String(args.title || args.goal || "个人复合工作流").trim();
      const goal = String(args.goal || title).trim();
      let rawSteps: any[] = [];
      if (Array.isArray(args.steps)) {
        rawSteps = args.steps;
      } else if (typeof args.stepsJson === "string" && args.stepsJson.trim()) {
        try {
          const p = JSON.parse(args.stepsJson);
          if (Array.isArray(p)) rawSteps = p;
        } catch {}
      }
      const steps: WorkflowStepInput[] =
        rawSteps.length > 0
          ? rawSteps.map((s: any, idx: number) => ({
              name: String(s?.name || `步骤 ${idx + 1}`),
              kind: (["chief_tool", "skill_invoke", "llm_synthesize", "user_approval", "mac_agent"].includes(s?.kind)
                ? s.kind
                : "llm_synthesize") as WorkflowStepInput["kind"],
              toolName: typeof s?.toolName === "string" ? s.toolName : undefined,
              toolId: typeof s?.toolId === "string" ? s.toolId : undefined,
              args: s?.args && typeof s.args === "object" ? s.args : undefined,
              prompt: typeof s?.prompt === "string" ? s.prompt : undefined,
              approvalQuestion: typeof s?.approvalQuestion === "string" ? s.approvalQuestion : undefined,
              backend: s?.backend === "codex" || s?.backend === "agy" ? s.backend : undefined,
            }))
          : [
              { name: "收集实况上下文", kind: "chief_tool", toolName: "chief_daily_brief" },
              { name: "等待你的拍板确认", kind: "user_approval", approvalQuestion: `请确认是否基于以上资料继续完成「${goal}」？` },
              { name: "整合最终行动产出", kind: "llm_synthesize", prompt: `围绕目标「${goal}」输出清晰的最终可执行方案。` },
            ];
      const wf = await this.workflows.createWorkflow({ title, goal, steps, autoRun: args.autoRun !== false });
      return {
        ok: true,
        tool: "chief_workflow_manage",
        spokenSummary:
          wf.status === "waiting_user"
            ? `已启动持久化工作流「${wf.title}」（${wf.workflowId}），当前已跑到第 ${wf.currentStepIndex + 1}/${wf.totalSteps} 步并推送审批卡等你确认。`
            : wf.status === "completed"
              ? `工作流「${wf.title}」已全部执行完成（共 ${wf.totalSteps} 步）。`
              : `已创建工作流「${wf.title}」（状态：${wf.status}）。`,
        data: { workflow: wf },
      };
    }

    if (action === "run_routine") {
      const routineId = String(args.routineId || args.id || "").trim();
      const wf = await this.workflows.startFromRoutine(routineId, typeof args.goal === "string" ? args.goal : undefined);
      return {
        ok: true,
        tool: "chief_workflow_manage",
        spokenSummary: `已按常用模板启动工作流「${wf.title}」（当前状态：${wf.status}）。`,
        data: { workflow: wf },
      };
    }

    const workflowId = String(args.workflowId || args.id || "").trim();
    if (!workflowId) {
      return {
        ok: false,
        tool: "chief_workflow_manage",
        spokenSummary: "请提供要操作的工作流 ID。",
        error: "Missing workflowId",
      };
    }

    if (action === "approve") {
      const wf = await this.workflows.approveCheckpoint(
        workflowId,
        typeof args.decisionNote === "string" ? args.decisionNote : undefined
      );
      return {
        ok: true,
        tool: "chief_workflow_manage",
        spokenSummary:
          wf.status === "completed"
            ? `已批准并完成工作流「${wf.title}」全部步骤。`
            : `已批准工作流「${wf.title}」继续推进（当前状态：${wf.status}）。`,
        data: { workflow: wf },
      };
    }

    if (action === "cancel" || action === "reject") {
      const wf = this.workflows.cancelWorkflow(
        workflowId,
        typeof args.decisionNote === "string" ? args.decisionNote : "用户已取消"
      );
      return {
        ok: Boolean(wf),
        tool: "chief_workflow_manage",
        spokenSummary: wf ? `已取消工作流「${wf.title}」。` : `未找到工作流 ${workflowId}。`,
        data: { workflow: wf },
      };
    }

    if (action === "resume") {
      const wf = await this.workflows.advanceWorkflow(workflowId);
      return {
        ok: true,
        tool: "chief_workflow_manage",
        spokenSummary: `已恢复推进工作流「${wf.title}」（状态：${wf.status}）。`,
        data: { workflow: wf },
      };
    }

    if (action === "save_routine") {
      const routine = this.workflows.saveAsRoutine(
        workflowId,
        typeof args.routineName === "string" ? args.routineName : undefined,
        typeof args.description === "string" ? args.description : undefined
      );
      return {
        ok: true,
        tool: "chief_workflow_manage",
        spokenSummary: `已将工作流另存为个人常用模板「${routine.name}」（${routine.stepCount} 步），以后随时一句话复用。`,
        data: { routine },
      };
    }

    return {
      ok: false,
      tool: "chief_workflow_manage",
      spokenSummary: `不支持的工作流操作：${action}`,
      error: `Unsupported workflow action: ${action}`,
    };
  }
}
