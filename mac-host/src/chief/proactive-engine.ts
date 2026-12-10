import fs from "node:fs";
import path from "node:path";
import type { MailSecretaryService } from "../mail/mail-service.js";
import type { GoogleDriveRadarService } from "../radar/drive-radar.js";
import type { DingTalkEventItem, DingTalkWorkspaceBridge } from "./dingtalk-bridge.js";

export type ProactiveCardKind =
  | "mail_alert"
  | "mail_digest"
  | "meeting_prep_ask"
  | "drive_daily";

export interface ProactiveCardAction {
  id: string;
  label: string;
  style?: "primary" | "secondary" | "ghost";
  mode: "chat_prompt" | "chief_tool" | "live_voice";
  prompt?: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  resolvedLabel?: string;
}

export interface ProactiveCard {
  cardId: string;
  kind: ProactiveCardKind;
  title: string;
  subtitle: string;
  assistantMarkdown: string;
  notificationTitle: string;
  notificationBody: string;
  actions: ProactiveCardAction[];
  priority: "urgent" | "normal";
  respectQuietHours: boolean;
  createdAtMs: number;
  metadata?: Record<string, unknown>;
}

export interface ProactiveConfig {
  enabled: boolean;
  mailRealtimeEnabled: boolean;
  mailMorningEnabled: boolean;
  mailMorningTime: string; // HH:MM
  mailEveningEnabled: boolean;
  mailEveningTime: string; // HH:MM
  meetingPrepEnabled: boolean;
  meetingLeadMinutes: number; // Default 90
  eveMeetingEnabled: boolean;
  eveMeetingTime: string; // HH:MM for tomorrow pre-10:00 meetings, default "20:30"
  earlyMeetingHourThreshold: number; // Default 10
  driveDailyEnabled: boolean;
  driveDailyTime: string; // HH:MM, default "09:00"
  quietStart: string; // HH:MM, default "22:30"
  quietEnd: string; // HH:MM, default "07:30"
}

export const DEFAULT_PROACTIVE_CONFIG: ProactiveConfig = {
  enabled: true,
  mailRealtimeEnabled: true,
  mailMorningEnabled: true,
  mailMorningTime: "08:30",
  mailEveningEnabled: true,
  mailEveningTime: "20:00",
  meetingPrepEnabled: true,
  meetingLeadMinutes: 90,
  eveMeetingEnabled: true,
  eveMeetingTime: "20:30",
  earlyMeetingHourThreshold: 10,
  driveDailyEnabled: true,
  driveDailyTime: "09:00",
  quietStart: "22:30",
  quietEnd: "07:30",
};

interface ProactiveState {
  sentCardIds: Record<string, number>;
  sentMailIds: Record<string, number>;
  dismissedMeetingKeys: Record<string, number>;
  lastDigestSlots: Record<string, number>;
  lastDriveDateKey: string | null;
}

export type ProactiveCardDeliverer = (
  card: ProactiveCard,
  opts: { isQuietHours: boolean }
) => Promise<{ deliveredVia: "direct" | "mailbox" | "none" }>;

function localDateKey(nowMs: number): string {
  const d = new Date(nowMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function localHhMm(nowMs: number): string {
  const d = new Date(nowMs);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function parseHhMmToMinutes(hhmm: string, fallbackMinutes: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
  if (!m) return fallbackMinutes;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return fallbackMinutes;
  }
  return h * 60 + min;
}

function formatEventTimeWindow(ev: DingTalkEventItem): string {
  const fmt = (iso: string) => {
    const m = /T(\d{2}:\d{2})/.exec(String(iso || ""));
    return m ? m[1] : String(iso || "").slice(0, 16);
  };
  const s = fmt(ev.startTime);
  const e = fmt(ev.endTime);
  if (s && e) return `${s}-${e}`;
  return s || "时间待定";
}

function makeMeetingKey(ev: DingTalkEventItem): string {
  const raw = String(ev.id || `${ev.title}|${ev.startTime}`).trim();
  return raw.replace(/\s+/g, "_").slice(0, 80);
}

function pruneMapByAge(map: Record<string, number>, maxEntries: number): Record<string, number> {
  const entries = Object.entries(map);
  if (entries.length <= maxEntries) return map;
  entries.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(entries.slice(0, maxEntries));
}

export class ProactiveChiefEngine {
  private readonly homeDir: string;
  private readonly chiefDir: string;
  private readonly configPath: string;
  private readonly statePath: string;
  private readonly mail: MailSecretaryService;
  private readonly dingtalk: DingTalkWorkspaceBridge;
  private readonly driveRadar: GoogleDriveRadarService;
  private readonly searchVaultNotes?: (query: string, limit?: number) => Array<{ title: string; relPath: string }>;
  private readonly deliverCard?: ProactiveCardDeliverer;
  private readonly onLog?: (msg: string) => void;

  private cachedTodaySchedule: { fetchedAtMs: number; events: DingTalkEventItem[] } | null = null;
  private cachedTomorrowSchedule: { fetchedAtMs: number; events: DingTalkEventItem[] } | null = null;

  constructor(opts: {
    homeDir: string;
    mail: MailSecretaryService;
    dingtalk: DingTalkWorkspaceBridge;
    driveRadar: GoogleDriveRadarService;
    searchVaultNotes?: (query: string, limit?: number) => Array<{ title: string; relPath: string }>;
    deliverCard?: ProactiveCardDeliverer;
    onLog?: (msg: string) => void;
  }) {
    this.homeDir = path.resolve(opts.homeDir);
    this.chiefDir = path.join(this.homeDir, "chief");
    fs.mkdirSync(this.chiefDir, { recursive: true, mode: 0o700 });
    this.configPath = path.join(this.chiefDir, "proactive-config.json");
    this.statePath = path.join(this.chiefDir, "proactive-state.json");
    this.mail = opts.mail;
    this.dingtalk = opts.dingtalk;
    this.driveRadar = opts.driveRadar;
    this.searchVaultNotes = opts.searchVaultNotes;
    this.deliverCard = opts.deliverCard;
    this.onLog = opts.onLog;
  }

  public getConfig(): ProactiveConfig {
    let saved: Partial<ProactiveConfig> = {};
    try {
      if (fs.existsSync(this.configPath)) {
        saved = JSON.parse(fs.readFileSync(this.configPath, "utf8"));
      }
    } catch {}
    return {
      ...DEFAULT_PROACTIVE_CONFIG,
      ...saved,
    };
  }

  public updateConfig(patch: Partial<ProactiveConfig>): ProactiveConfig {
    const cur = this.getConfig();
    const cleanTime = (v: unknown, fallback: string): string => {
      if (typeof v !== "string") return fallback;
      const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
      if (!m) return fallback;
      const h = Number(m[1]);
      const min = Number(m[2]);
      if (h < 0 || h > 23 || min < 0 || min > 59) return fallback;
      return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
    };
    const next: ProactiveConfig = {
      enabled: typeof patch.enabled === "boolean" ? patch.enabled : cur.enabled,
      mailRealtimeEnabled:
        typeof patch.mailRealtimeEnabled === "boolean" ? patch.mailRealtimeEnabled : cur.mailRealtimeEnabled,
      mailMorningEnabled:
        typeof patch.mailMorningEnabled === "boolean" ? patch.mailMorningEnabled : cur.mailMorningEnabled,
      mailMorningTime: cleanTime(patch.mailMorningTime, cur.mailMorningTime),
      mailEveningEnabled:
        typeof patch.mailEveningEnabled === "boolean" ? patch.mailEveningEnabled : cur.mailEveningEnabled,
      mailEveningTime: cleanTime(patch.mailEveningTime, cur.mailEveningTime),
      meetingPrepEnabled:
        typeof patch.meetingPrepEnabled === "boolean" ? patch.meetingPrepEnabled : cur.meetingPrepEnabled,
      meetingLeadMinutes:
        typeof patch.meetingLeadMinutes === "number" && Number.isFinite(patch.meetingLeadMinutes)
          ? Math.max(15, Math.min(240, Math.round(patch.meetingLeadMinutes)))
          : cur.meetingLeadMinutes,
      eveMeetingEnabled:
        typeof patch.eveMeetingEnabled === "boolean" ? patch.eveMeetingEnabled : cur.eveMeetingEnabled,
      eveMeetingTime: cleanTime(patch.eveMeetingTime, cur.eveMeetingTime),
      earlyMeetingHourThreshold:
        typeof patch.earlyMeetingHourThreshold === "number" && Number.isFinite(patch.earlyMeetingHourThreshold)
          ? Math.max(6, Math.min(13, Math.round(patch.earlyMeetingHourThreshold)))
          : cur.earlyMeetingHourThreshold,
      driveDailyEnabled:
        typeof patch.driveDailyEnabled === "boolean" ? patch.driveDailyEnabled : cur.driveDailyEnabled,
      driveDailyTime: cleanTime(patch.driveDailyTime, cur.driveDailyTime),
      quietStart: cleanTime(patch.quietStart, cur.quietStart),
      quietEnd: cleanTime(patch.quietEnd, cur.quietEnd),
    };
    fs.writeFileSync(this.configPath, JSON.stringify(next, null, 2), { mode: 0o600 });
    try {
      this.driveRadar.updateConfig({
        enabled: next.driveDailyEnabled,
        scheduleTime: next.driveDailyTime,
      });
    } catch {}
    return next;
  }

  private loadState(): ProactiveState {
    try {
      if (fs.existsSync(this.statePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.statePath, "utf8"));
        return {
          sentCardIds: parsed?.sentCardIds && typeof parsed.sentCardIds === "object" ? parsed.sentCardIds : {},
          sentMailIds: parsed?.sentMailIds && typeof parsed.sentMailIds === "object" ? parsed.sentMailIds : {},
          dismissedMeetingKeys:
            parsed?.dismissedMeetingKeys && typeof parsed.dismissedMeetingKeys === "object"
              ? parsed.dismissedMeetingKeys
              : {},
          lastDigestSlots:
            parsed?.lastDigestSlots && typeof parsed.lastDigestSlots === "object" ? parsed.lastDigestSlots : {},
          lastDriveDateKey: typeof parsed?.lastDriveDateKey === "string" ? parsed.lastDriveDateKey : null,
        };
      }
    } catch {}
    return {
      sentCardIds: {},
      sentMailIds: {},
      dismissedMeetingKeys: {},
      lastDigestSlots: {},
      lastDriveDateKey: null,
    };
  }

  private saveState(state: ProactiveState): void {
    const cleaned: ProactiveState = {
      sentCardIds: pruneMapByAge(state.sentCardIds, 400),
      sentMailIds: pruneMapByAge(state.sentMailIds, 400),
      dismissedMeetingKeys: pruneMapByAge(state.dismissedMeetingKeys, 200),
      lastDigestSlots: pruneMapByAge(state.lastDigestSlots, 60),
      lastDriveDateKey: state.lastDriveDateKey,
    };
    fs.writeFileSync(this.statePath, JSON.stringify(cleaned, null, 2), { mode: 0o600 });
  }

  public isQuietHours(nowMs = Date.now()): boolean {
    const cfg = this.getConfig();
    const d = new Date(nowMs);
    const cur = d.getHours() * 60 + d.getMinutes();
    const start = parseHhMmToMinutes(cfg.quietStart, 22 * 60 + 30);
    const end = parseHhMmToMinutes(cfg.quietEnd, 7 * 60 + 30);
    if (start === end) return false;
    if (start > end) {
      return cur >= start || cur < end;
    }
    return cur >= start && cur < end;
  }

  public getStatus(nowMs = Date.now()): Record<string, unknown> {
    const cfg = this.getConfig();
    const state = this.loadState();
    return {
      enabled: cfg.enabled,
      isQuietHours: this.isQuietHours(nowMs),
      config: cfg,
      sentCardsCount: Object.keys(state.sentCardIds).length,
      sentMailsCount: Object.keys(state.sentMailIds).length,
      lastDriveDateKey: state.lastDriveDateKey,
      driveSummary: this.driveRadar.getSnapshotSummary(),
    };
  }

  public dismissCard(cardId: string, meetingEventKey?: string): { ok: boolean } {
    const state = this.loadState();
    const nowMs = Date.now();
    if (cardId) {
      state.sentCardIds[cardId] = nowMs;
    }
    if (meetingEventKey) {
      state.dismissedMeetingKeys[meetingEventKey] = nowMs;
    }
    this.saveState(state);
    return { ok: true };
  }

  private async emitCard(card: ProactiveCard, state: ProactiveState, nowMs: number): Promise<boolean> {
    if (state.sentCardIds[card.cardId]) return false;
    state.sentCardIds[card.cardId] = nowMs;
    this.saveState(state);
    const quiet = card.respectQuietHours && this.isQuietHours(nowMs);
    if (this.deliverCard) {
      try {
        const res = await this.deliverCard(card, { isQuietHours: quiet });
        this.onLog?.(`[chief-proactive] emitted ${card.kind} (${card.cardId}) via ${res.deliveredVia}`);
      } catch (err: any) {
        this.onLog?.(`[chief-proactive] deliver failed for ${card.cardId}: ${err?.message || err}`);
      }
    }
    return true;
  }

  public async handleMailSyncCompleted(nowMs = Date.now()): Promise<ProactiveCard[]> {
    const cfg = this.getConfig();
    if (!cfg.enabled || !cfg.mailRealtimeEnabled) return [];
    const status = this.mail.getStatus();
    if (status.accountCount === 0) return [];

    const state = this.loadState();
    const recent = this.mail.listMessages({
      hours: 24,
      onlyUnread: false,
      includeArchived: false,
      limit: 25,
    });

    const candidates = recent
      .filter((m) => m.category !== "noise")
      .filter((m) => m.category === "urgent" || m.needsReply)
      .filter((m) => !m.isReadRemote)
      .filter((m) => !state.sentMailIds[m.id])
      .slice(0, 3);

    const emitted: ProactiveCard[] = [];
    for (const m of candidates) {
      const sender = m.fromName || m.fromEmail || "发件人";
      const summary = (m.oneLineSummary || m.snippet || m.subject || "").trim();
      const actionLine =
        Array.isArray(m.actionItems) && m.actionItems.length > 0
          ? `\n- 建议行动：${m.actionItems.slice(0, 2).join("；")}`
          : "";
      const isUrgent = m.category === "urgent";
      const card: ProactiveCard = {
        cardId: `mail:${m.id}`,
        kind: "mail_alert",
        title: `${isUrgent ? "⚡ 紧急邮件" : "✉️ 需回复邮件"}：${m.subject.slice(0, 38)}`,
        subtitle: `发件人：${sender}`,
        assistantMarkdown: [
          `刚收到一封${isUrgent ? "**紧急**" : "**需要你回复的**"}邮件，帮你提炼了重点：`,
          `- **发件人**：${sender}`,
          `- **主题**：${m.subject}`,
          `- **摘要**：${summary}${actionLine}`,
          "",
          "需要我先帮你起草回复，还是直接标为已读？",
        ].join("\n"),
        notificationTitle: `${isUrgent ? "⚡ 紧急邮件" : "✉️ 待回复邮件"} · ${sender}`,
        notificationBody: `${m.subject} — ${summary.slice(0, 80)}`,
        actions: [
          {
            id: "draft_reply",
            label: "起草回复",
            style: "primary",
            mode: "chat_prompt",
            prompt: `帮我查看邮件 ${m.id}（主题：${m.subject}），并先起草一封简洁得体的回复草稿给我确认，不要直接发送。`,
          },
          {
            id: "mark_read",
            label: "标为已读",
            style: "secondary",
            mode: "chief_tool",
            toolName: "chief_mail_action",
            toolArgs: { action: "mark_read", mailIds: [m.id] },
            resolvedLabel: "已标为已读",
          },
          {
            id: "dismiss",
            label: "稍后再看",
            style: "ghost",
            mode: "chief_tool",
            toolName: "chief_proactive_dismiss",
            toolArgs: { cardId: `mail:${m.id}` },
            resolvedLabel: "已延后",
          },
        ],
        priority: isUrgent ? "urgent" : "normal",
        respectQuietHours: true,
        createdAtMs: nowMs,
        metadata: { mailId: m.id, category: m.category, subject: m.subject },
      };

      state.sentMailIds[m.id] = nowMs;
      if (await this.emitCard(card, state, nowMs)) {
        emitted.push(card);
      }
    }
    return emitted;
  }

  private async maybeEmitMailDigest(nowMs: number, state: ProactiveState): Promise<ProactiveCard | null> {
    const cfg = this.getConfig();
    const hhmm = localHhMm(nowMs);
    let slotName: "morning" | "evening" | null = null;
    if (cfg.mailMorningEnabled && hhmm === cfg.mailMorningTime) slotName = "morning";
    else if (cfg.mailEveningEnabled && hhmm === cfg.mailEveningTime) slotName = "evening";
    if (!slotName) return null;

    const dateKey = localDateKey(nowMs);
    const slotKey = `${dateKey}_${slotName}`;
    if (state.lastDigestSlots[slotKey]) return null;

    const status = this.mail.getStatus();
    if (status.accountCount === 0) return null;

    const recent = this.mail.listMessages({
      hours: slotName === "morning" ? 16 : 12,
      includeArchived: false,
      limit: 30,
    });
    const nonNoise = recent.filter((m) => m.category !== "noise");
    if (nonNoise.length === 0) {
      state.lastDigestSlots[slotKey] = nowMs;
      this.saveState(state);
      return null;
    }

    const urgent = nonNoise.filter((m) => m.category === "urgent");
    const action = nonNoise.filter((m) => m.category === "action");
    const digest = nonNoise.filter((m) => m.category === "digest");

    const lines: string[] = [
      slotName === "morning"
        ? `早安，这是截至今天早上的邮箱重点整理（共 ${nonNoise.length} 封有效邮件，拦截 ${status.counts.noise} 封广告噪音）：`
        : `傍晚邮箱盘点（今日有效邮件 ${nonNoise.length} 封，拦截 ${status.counts.noise} 封广告噪音）：`,
      "",
    ];
    if (urgent.length > 0) {
      lines.push(`**⚡ 紧急 (${urgent.length})**`);
      urgent.slice(0, 3).forEach((m) => lines.push(`- ${m.fromName || m.fromEmail}：${m.oneLineSummary || m.subject}`));
    }
    if (action.length > 0) {
      lines.push(`**📌 待办跟进 (${action.length})**`);
      action.slice(0, 4).forEach((m) => lines.push(`- ${m.fromName || m.fromEmail}：${m.oneLineSummary || m.subject}`));
    }
    if (digest.length > 0) {
      lines.push(`**📰 资讯速览 (${digest.length})**`);
      digest.slice(0, 4).forEach((m) => lines.push(`- ${m.subject}：${(m.oneLineSummary || "").slice(0, 60)}`));
    }
    lines.push("", "有哪封需要我展开全文、起草回复，或者帮你把广告一键归档？");

    const card: ProactiveCard = {
      cardId: `mail_digest:${slotKey}`,
      kind: "mail_digest",
      title: slotName === "morning" ? "📬 早间邮箱摘要" : "📬 晚间邮箱盘点",
      subtitle: `${urgent.length} 紧急 · ${action.length} 待办 · ${digest.length} 资讯`,
      assistantMarkdown: lines.join("\n"),
      notificationTitle: slotName === "morning" ? "📬 早间邮箱摘要已整理" : "📬 晚间邮箱盘点已整理",
      notificationBody: `${urgent.length} 紧急 / ${action.length} 待办 / ${digest.length} 资讯，点击查看详情`,
      actions: [
        {
          id: "review_actions",
          label: "逐条过待办",
          style: "primary",
          mode: "chat_prompt",
          prompt: "把今天邮箱里需要我回复或跟进的重点邮件逐条展开，告诉我分别怎么处理最好。",
        },
        {
          id: "archive_noise",
          label: "归档广告噪音",
          style: "secondary",
          mode: "chief_tool",
          toolName: "chief_mail_action",
          toolArgs: { action: "archive_noise" },
          resolvedLabel: "已归档广告",
        },
      ],
      priority: urgent.length > 0 ? "urgent" : "normal",
      respectQuietHours: true,
      createdAtMs: nowMs,
      metadata: { slotKey, counts: status.counts },
    };

    state.lastDigestSlots[slotKey] = nowMs;
    if (await this.emitCard(card, state, nowMs)) {
      return card;
    }
    return null;
  }

  private async getSchedulesCached(nowMs: number): Promise<{ today: DingTalkEventItem[]; tomorrow: DingTalkEventItem[] }> {
    const ttlMs = 15 * 60 * 1000;
    const needToday =
      !this.cachedTodaySchedule || Math.abs(nowMs - this.cachedTodaySchedule.fetchedAtMs) >= ttlMs;
    const needTomorrow =
      !this.cachedTomorrowSchedule || Math.abs(nowMs - this.cachedTomorrowSchedule.fetchedAtMs) >= ttlMs;

    const [todayRes, tomorrowRes] = await Promise.all([
      needToday
        ? this.dingtalk.getSchedule("today").catch(() => ({ ok: false, range: "today" as const, count: 0, events: [] }))
        : Promise.resolve({ ok: true, range: "today" as const, count: this.cachedTodaySchedule!.events.length, events: this.cachedTodaySchedule!.events }),
      needTomorrow
        ? this.dingtalk.getSchedule("tomorrow").catch(() => ({ ok: false, range: "tomorrow" as const, count: 0, events: [] }))
        : Promise.resolve({ ok: true, range: "tomorrow" as const, count: this.cachedTomorrowSchedule!.events.length, events: this.cachedTomorrowSchedule!.events }),
    ]);

    if (needToday && todayRes.ok) {
      this.cachedTodaySchedule = { fetchedAtMs: nowMs, events: todayRes.events };
    }
    if (needTomorrow && tomorrowRes.ok) {
      this.cachedTomorrowSchedule = { fetchedAtMs: nowMs, events: tomorrowRes.events };
    }
    return {
      today: this.cachedTodaySchedule?.events || todayRes.events || [],
      tomorrow: this.cachedTomorrowSchedule?.events || tomorrowRes.events || [],
    };
  }

  private buildMeetingPrepCard(
    ev: DingTalkEventItem,
    slot: "pre_90m" | "eve_2030",
    nowMs: number
  ): ProactiveCard {
    const meetingKey = makeMeetingKey(ev);
    const timeWin = formatEventTimeWindow(ev);
    const attendees = Array.isArray(ev.attendees) && ev.attendees.length > 0 ? ev.attendees.slice(0, 5).join("、") : "";
    const relatedMails = this.mail.listMessages({ query: ev.title.slice(0, 16), hours: 168, limit: 3 });
    const relatedNotes = this.searchVaultNotes ? this.searchVaultNotes(ev.title, 3) : [];
    const clueParts: string[] = [];
    if (relatedMails.length > 0) clueParts.push(`${relatedMails.length} 封相关邮件`);
    if (relatedNotes.length > 0) clueParts.push(`${relatedNotes.length} 篇知识库笔记`);
    const clueLine =
      clueParts.length > 0
        ? `\n- 我顺手搜到 ${clueParts.join("和")}，随时可以整合进会前材料。`
        : "";

    const leadDesc =
      slot === "eve_2030"
        ? `明天一早（${timeWin}）有一场会议 **「${ev.title}」**，提前跟你确认一下：`
        : `大约 1.5 小时后（${timeWin}）有会议 **「${ev.title}」**：`;

    const metaLines: string[] = [];
    if (ev.location) metaLines.push(`- 地点/方式：${ev.location}`);
    if (ev.organizer) metaLines.push(`- 组织者：${ev.organizer}`);
    if (attendees) metaLines.push(`- 参会人：${attendees}`);

    return {
      cardId: `meeting:${meetingKey}:${slot}`,
      kind: "meeting_prep_ask",
      title: `📅 会前沟通：${ev.title.slice(0, 34)}`,
      subtitle: `${slot === "eve_2030" ? "明日早会" : "即将开始"} · ${timeWin}`,
      assistantMarkdown: [
        leadDesc,
        ...metaLines,
        clueLine ? clueLine.trim() : "",
        "",
        "需要我提前帮你准备会议提纲或调研材料吗？",
      ]
        .filter(Boolean)
        .join("\n"),
      notificationTitle: slot === "eve_2030" ? `📅 明日早会准备确认 · ${timeWin}` : `📅 会前准备提醒 · ${timeWin}`,
      notificationBody: `${ev.title} — 需要我提前帮你准备相关材料吗？`,
      actions: [
        {
          id: "prep_quick",
          label: "快速出提纲",
          style: "primary",
          mode: "chat_prompt",
          prompt: `帮我为会议「${ev.title}」（时间 ${timeWin}）准备一份精炼的会前简报和核心讨论要点。`,
        },
        {
          id: "prep_deep",
          label: "深度调研准备",
          style: "secondary",
          mode: "chat_prompt",
          prompt: `请为会议「${ev.title}」（时间 ${timeWin}）做深度会前准备（deepPrep=true），结合邮件、知识库和最新资料产出完整准备材料并同步给我。`,
        },
        {
          id: "skip_prep",
          label: "不用准备",
          style: "ghost",
          mode: "chief_tool",
          toolName: "chief_proactive_dismiss",
          toolArgs: { cardId: `meeting:${meetingKey}:${slot}`, meetingEventKey: meetingKey },
          resolvedLabel: "无需准备",
        },
      ],
      priority: "normal",
      respectQuietHours: true,
      createdAtMs: nowMs,
      metadata: { meetingKey, title: ev.title, startTime: ev.startTime, slot },
    };
  }

  private async maybeEmitMeetingPrepCards(nowMs: number, state: ProactiveState): Promise<ProactiveCard[]> {
    const cfg = this.getConfig();
    if (!cfg.meetingPrepEnabled) return [];
    const { today, tomorrow } = await this.getSchedulesCached(nowMs);
    const emitted: ProactiveCard[] = [];

    // 1. Pre-90m window (75..105 min before start) for today's meetings
    const leadMin = cfg.meetingLeadMinutes || 90;
    const minWindowMs = (leadMin - 15) * 60_000;
    const maxWindowMs = (leadMin + 15) * 60_000;

    for (const ev of today) {
      if (String(ev.status || "").toLowerCase() === "cancelled") continue;
      const startMs = Date.parse(ev.startTime);
      if (!Number.isFinite(startMs)) continue;
      const diffMs = startMs - nowMs;
      if (diffMs < minWindowMs || diffMs > maxWindowMs) continue;
      const meetingKey = makeMeetingKey(ev);
      if (state.dismissedMeetingKeys[meetingKey]) continue;
      // Skip if already asked the previous evening
      if (state.sentCardIds[`meeting:${meetingKey}:eve_2030`]) continue;

      const card = this.buildMeetingPrepCard(ev, "pre_90m", nowMs);
      if (await this.emitCard(card, state, nowMs)) {
        emitted.push(card);
      }
    }

    // 2. Eve 20:30 trigger for tomorrow's early meetings (start hour < earlyMeetingHourThreshold)
    if (cfg.eveMeetingEnabled && localHhMm(nowMs) === cfg.eveMeetingTime) {
      for (const ev of tomorrow) {
        if (String(ev.status || "").toLowerCase() === "cancelled") continue;
        const startMs = Date.parse(ev.startTime);
        if (!Number.isFinite(startMs)) continue;
        const startDate = new Date(startMs);
        if (startDate.getHours() >= cfg.earlyMeetingHourThreshold) continue;
        const meetingKey = makeMeetingKey(ev);
        if (state.dismissedMeetingKeys[meetingKey]) continue;

        const card = this.buildMeetingPrepCard(ev, "eve_2030", nowMs);
        if (await this.emitCard(card, state, nowMs)) {
          emitted.push(card);
        }
      }
    }

    return emitted;
  }

  private async maybeEmitDriveDailyCard(nowMs: number, state: ProactiveState): Promise<ProactiveCard | null> {
    const cfg = this.getConfig();
    if (!cfg.driveDailyEnabled) return null;
    const driveCfg = this.driveRadar.getConfig();
    if (!driveCfg.enabled) return null;

    const targetTime = cfg.driveDailyTime || driveCfg.scheduleTime || "09:00";
    if (localHhMm(nowMs) !== targetTime) return null;

    const dateKey = localDateKey(nowMs);
    if (state.lastDriveDateKey === dateKey) return null;

    const digest = await this.driveRadar.buildDailyPush({ nowMs });
    if (!digest.ok || digest.mode === "empty" || digest.items.length === 0) {
      return null;
    }

    const topItem = digest.items[0]!;
    const card: ProactiveCard = {
      cardId: `drive:${dateKey}`,
      kind: "drive_daily",
      title: digest.title,
      subtitle: digest.subtitle,
      assistantMarkdown: digest.markdown,
      notificationTitle: digest.title,
      notificationBody: digest.spokenSummary.slice(0, 96),
      actions: [
        {
          id: "drive_deep_dive",
          label: "展开深讲",
          style: "primary",
          mode: "chat_prompt",
          prompt: `请基于我的 Google Drive 调研文件，把「${topItem.title}」的核心观点、技术细节和对我当前项目的启发展开讲透。`,
        },
        {
          id: "drive_voice_chat",
          label: "语音聊这篇",
          style: "secondary",
          mode: "live_voice",
          prompt: `我们来聊聊今天 Google Drive 推送的「${topItem.title}」：${topItem.summary.slice(0, 180)}`,
        },
        {
          id: "drive_next",
          label: "换一篇",
          style: "ghost",
          mode: "chat_prompt",
          prompt: "换一篇 Google Drive 里我还没看过的论文或调研推荐给我。",
        },
      ],
      priority: "normal",
      respectQuietHours: true,
      createdAtMs: nowMs,
      metadata: {
        mode: digest.mode,
        dateKey,
        relPaths: digest.items.map((it) => it.relPath),
      },
    };

    state.lastDriveDateKey = dateKey;
    if (await this.emitCard(card, state, nowMs)) {
      return card;
    }
    return null;
  }

  public async runTick(nowMs = Date.now()): Promise<{ emitted: ProactiveCard[] }> {
    const cfg = this.getConfig();
    if (!cfg.enabled) return { emitted: [] };

    const state = this.loadState();
    const emitted: ProactiveCard[] = [];

    const mailDigest = await this.maybeEmitMailDigest(nowMs, state).catch(() => null);
    if (mailDigest) emitted.push(mailDigest);

    const meetingCards = await this.maybeEmitMeetingPrepCards(nowMs, state).catch(() => []);
    emitted.push(...meetingCards);

    const driveCard = await this.maybeEmitDriveDailyCard(nowMs, state).catch(() => null);
    if (driveCard) emitted.push(driveCard);

    return { emitted };
  }

  public async buildTestCard(
    kind: "mail" | "meeting" | "drive",
    nowMs = Date.now(),
    dryRun = true
  ): Promise<ProactiveCard> {
    const suffix = String(nowMs).slice(-6);
    if (kind === "drive") {
      const digest = await this.driveRadar.buildDailyPush({ nowMs, dryRun });
      const top = digest.items[0];
      return {
        cardId: `drive:test:${suffix}`,
        kind: "drive_daily",
        title: digest.ok && top ? digest.title : "📚 Drive 每日知识推送（演示）",
        subtitle: digest.ok && top ? digest.subtitle : "Google Drive 知识雷达",
        assistantMarkdown:
          digest.ok && top
            ? digest.markdown
            : "我巡检了你的 Google Drive，目前还没有可读文档。同步后每天 09:00 会为你推送新增论文雷达或存量专题精读。",
        notificationTitle: digest.ok && top ? digest.title : "📚 Drive 每日知识推送",
        notificationBody: digest.spokenSummary.slice(0, 96),
        actions: [
          {
            id: "drive_deep_dive",
            label: "展开深讲",
            style: "primary",
            mode: "chat_prompt",
            prompt: `请展开讲讲「${top?.title || "今天的 Drive 调研"}」的核心观点和实战启发。`,
          },
          {
            id: "drive_voice_chat",
            label: "语音聊这篇",
            style: "secondary",
            mode: "live_voice",
            prompt: `我们来聊聊今天 Google Drive 的「${top?.title || "论文调研"}」。`,
          },
          {
            id: "drive_next",
            label: "换一篇",
            style: "ghost",
            mode: "chat_prompt",
            prompt: "换一篇 Google Drive 里我还没看过的论文或调研推荐给我。",
          },
        ],
        priority: "normal",
        respectQuietHours: false,
        createdAtMs: nowMs,
      };
    }

    if (kind === "meeting") {
      const sched = await this.dingtalk.getSchedule("today").catch(() => ({ ok: false, range: "today" as const, count: 0, events: [] }));
      const ev: DingTalkEventItem = sched.events[0] || {
        id: `demo_${suffix}`,
        calendarId: "primary",
        title: "产品与技术方案评审会",
        startTime: new Date(nowMs + 90 * 60_000).toISOString(),
        endTime: new Date(nowMs + 150 * 60_000).toISOString(),
        location: "钉钉线上会议",
        organizer: "产品负责人",
        attendees: [],
        description: "",
        status: "confirmed",
      };
      const card = this.buildMeetingPrepCard(ev, "pre_90m", nowMs);
      return {
        ...card,
        cardId: `meeting:test:${suffix}`,
        respectQuietHours: false,
      };
    }

    const recent = this.mail.listMessages({ hours: 72, includeArchived: false, limit: 5 }).filter((m) => m.category !== "noise");
    const first = recent[0];
    return {
      cardId: `mail:test:${suffix}`,
      kind: "mail_alert",
      title: first ? `✉️ 重要邮件摘要：${first.subject.slice(0, 34)}` : "✉️ 重要邮件摘要（测试）",
      subtitle: first ? `发件人：${first.fromName || first.fromEmail}` : "随行助理邮件提醒测试",
      assistantMarkdown: first
        ? `帮你整理了这封邮件的重点：\n- **发件人**：${first.fromName || first.fromEmail}\n- **主题**：${first.subject}\n- **摘要**：${first.oneLineSummary || first.snippet}\n\n需要我帮你起草回复吗？`
        : "这是一条主动邮件提醒测试：当收到紧急或需要回复的新邮件时，我会第一时间提炼摘要推到这里，你可以一键让我起草回复。",
      notificationTitle: first ? `✉️ ${first.fromName || first.fromEmail}` : "✉️ 随行助理邮件提醒",
      notificationBody: first ? `${first.subject} — ${(first.oneLineSummary || "").slice(0, 70)}` : "主动邮件摘要卡片测试",
      actions: [
        {
          id: "draft_reply",
          label: "起草回复",
          style: "primary",
          mode: "chat_prompt",
          prompt: first ? `帮我起草一封回复给「${first.subject}」的邮件草稿，先给我看再决定发不发。` : "帮我看看最近有没有需要回复的邮件。",
        },
        {
          id: "dismiss",
          label: "知道了",
          style: "ghost",
          mode: "chief_tool",
          toolName: "chief_proactive_dismiss",
          toolArgs: { cardId: `mail:test:${suffix}` },
          resolvedLabel: "已阅",
        },
      ],
      priority: "urgent",
      respectQuietHours: false,
      createdAtMs: nowMs,
    };
  }
}
