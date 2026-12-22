import fs from "node:fs";
import path from "node:path";
import type {
  AttentionGovernorSnapshot,
  AttentionMutedMeetingItem,
  AttentionThrottledKindItem,
  PhoneDeviceStatus,
} from "@oms/shared-protocol";
import type { ProactiveCard, ProactiveCardKind } from "./proactive-engine.js";

export type ProactiveFeedbackOutcome = "emitted" | "acted" | "opened" | "dismissed" | "ignored";

export type SituationalDeliveryHint = "normal" | "commute_audio" | "desktop_silent";

export interface AttentionFeedbackRecord {
  cardId: string;
  kind: ProactiveCardKind;
  title: string;
  meetingPattern?: string;
  priority: "urgent" | "normal";
  outcome: ProactiveFeedbackOutcome;
  emittedAtMs: number;
  feedbackAtMs?: number;
}

export interface FoldedProactiveItem {
  cardId: string;
  kind: ProactiveCardKind;
  title: string;
  summary: string;
  foldedAtMs: number;
  reason: string;
}

interface PersistedAttentionState {
  v: number;
  events: AttentionFeedbackRecord[];
  dailyNonUrgentEmitted: Record<string, number>;
  foldedItems: FoldedProactiveItem[];
  meetingDismissStreaks: Record<string, { titleSample: string; count: number; lastAtMs: number }>;
  mutedMeetings: AttentionMutedMeetingItem[];
  kindIgnoreStreaks: Record<string, number>;
  throttledKinds: Record<string, AttentionThrottledKindItem>;
  updatedAtMs: number;
}

export interface AttentionGovernorHooks {
  onLearnHabitMemory?: (text: string, originDetail: string) => void;
  onLog?: (msg: string) => void;
}

const MAX_EVENTS = 400;
const MAX_FOLDED = 30;
const MEETING_DISMISS_MUTE_THRESHOLD = 2;
const KIND_IGNORE_THROTTLE_THRESHOLD = 4;
const IGNORE_SWEEP_AFTER_MS = 6 * 3600_000;

function localDateKey(nowMs: number): string {
  const d = new Date(nowMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Normalizes a recurring meeting title into a stable pattern key by stripping dates,
 * numbers, week indexes, and noisy punctuation so "W48 产品周会" and "W49 产品周会" match.
 */
export function normalizeMeetingPattern(rawTitle: string): string {
  return String(rawTitle || "")
    .toLowerCase()
    .replace(/^📋\s*会前简报已备好[：:]\s*/i, "")
    .replace(/^📅\s*会前沟通[：:]\s*/i, "")
    .replace(/\b20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, "")
    .replace(/\b(?:w|week|第)\s*\d+\s*周?\b/gi, "")
    .replace(/[#【】\[\]()（）\-_:：·\s]+/g, "")
    .trim()
    .slice(0, 48);
}

function isExemptFromDailyBudget(card: ProactiveCard): boolean {
  if (card.priority === "urgent") return true;
  if (card.kind === "custom_schedule") return true;
  if (card.cardId.includes(":test:")) return true;
  return false;
}

export function resolveSituationalDeliveryHint(
  phoneStatus: Partial<PhoneDeviceStatus> | null | undefined,
  nowMs: number
): SituationalDeliveryHint {
  if (!phoneStatus) return "normal";
  const d = new Date(nowMs);
  const hour = d.getHours();
  const isCommuteHours = (hour >= 7 && hour <= 9) || (hour >= 17 && hour <= 20);
  const isWanOrBt =
    phoneStatus.activeTransportTier === "WAN_WEBRTC" ||
    phoneStatus.activeTransportTier === "BLUETOOTH_RFCOMM";
  if (phoneStatus.bluetoothEnabled && phoneStatus.screenLocked && (isCommuteHours || isWanOrBt)) {
    return "commute_audio";
  }
  if (phoneStatus.activeTransportTier === "LAN_WS" && phoneStatus.screenLocked && !phoneStatus.bluetoothEnabled) {
    return "desktop_silent";
  }
  return "normal";
}

/**
 * v5.2 Attention Budget & Negative-Feedback Self-Learning Governor.
 * Prevents notification fatigue by enforcing a daily non-urgent budget, folding overflow cards
 * into digests, auto-muting recurring meetings after 2 consecutive dismissals, and throttling
 * ignored non-urgent categories — all transparently inspectable & reversible in Memory Center.
 */
export class AttentionGovernor {
  private readonly storePath: string;
  private readonly hooks: AttentionGovernorHooks;

  constructor(homeDir: string, hooks: AttentionGovernorHooks = {}) {
    const chiefDir = path.join(path.resolve(homeDir), "chief");
    fs.mkdirSync(chiefDir, { recursive: true, mode: 0o700 });
    this.storePath = path.join(chiefDir, "attention-feedback.json");
    this.hooks = hooks;
  }

  private loadState(): PersistedAttentionState {
    try {
      if (fs.existsSync(this.storePath)) {
        const p = JSON.parse(fs.readFileSync(this.storePath, "utf8"));
        return {
          v: 1,
          events: Array.isArray(p?.events) ? p.events.slice(-MAX_EVENTS) : [],
          dailyNonUrgentEmitted:
            p?.dailyNonUrgentEmitted && typeof p.dailyNonUrgentEmitted === "object" ? p.dailyNonUrgentEmitted : {},
          foldedItems: Array.isArray(p?.foldedItems) ? p.foldedItems.slice(-MAX_FOLDED) : [],
          meetingDismissStreaks:
            p?.meetingDismissStreaks && typeof p.meetingDismissStreaks === "object" ? p.meetingDismissStreaks : {},
          mutedMeetings: Array.isArray(p?.mutedMeetings) ? p.mutedMeetings : [],
          kindIgnoreStreaks:
            p?.kindIgnoreStreaks && typeof p.kindIgnoreStreaks === "object" ? p.kindIgnoreStreaks : {},
          throttledKinds:
            p?.throttledKinds && typeof p.throttledKinds === "object" ? p.throttledKinds : {},
          updatedAtMs: Number(p?.updatedAtMs) || 0,
        };
      }
    } catch {}
    return {
      v: 1,
      events: [],
      dailyNonUrgentEmitted: {},
      foldedItems: [],
      meetingDismissStreaks: {},
      mutedMeetings: [],
      kindIgnoreStreaks: {},
      throttledKinds: {},
      updatedAtMs: 0,
    };
  }

  private saveState(state: PersistedAttentionState): void {
    state.updatedAtMs = Date.now();
    state.events = state.events.slice(-MAX_EVENTS);
    state.foldedItems = state.foldedItems.slice(-MAX_FOLDED);
    const dayEntries = Object.entries(state.dailyNonUrgentEmitted)
      .sort((a, b) => b[0].localeCompare(a[0]))
      .slice(0, 30);
    state.dailyNonUrgentEmitted = Object.fromEntries(dayEntries);
    const tmp = `${this.storePath}.oms_${process.pid}_${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.storePath);
  }

  public isMeetingMuted(title: string): boolean {
    const pattern = normalizeMeetingPattern(title);
    if (!pattern) return false;
    const state = this.loadState();
    return state.mutedMeetings.some((m) => m.pattern === pattern);
  }

  public evaluateEmission(
    card: ProactiveCard,
    opts: {
      nowMs?: number;
      dailyBudget?: number;
      learningEnabled?: boolean;
      phoneStatus?: PhoneDeviceStatus | null;
      isTestCard?: boolean;
    } = {}
  ): {
    allow: boolean;
    reason: "ok" | "muted_meeting_pattern" | "kind_throttled_folded" | "daily_budget_folded";
    deliveryHint: SituationalDeliveryHint;
  } {
    const nowMs = opts.nowMs ?? Date.now();
    const deliveryHint = resolveSituationalDeliveryHint(opts.phoneStatus, nowMs);
    const learningEnabled = opts.learningEnabled !== false;
    if (opts.isTestCard || card.cardId.includes(":test:") || !learningEnabled) {
      return { allow: true, reason: "ok", deliveryHint };
    }

    const state = this.loadState();

    // 1. Check auto-muted recurring meeting patterns
    if (card.kind === "meeting_prep_ask") {
      const titleRaw = String((card.metadata as any)?.title || card.title || "");
      const pattern = normalizeMeetingPattern(titleRaw);
      if (pattern && state.mutedMeetings.some((m) => m.pattern === pattern)) {
        this.hooks.onLog?.(`[attention] suppressed muted meeting prep pattern="${pattern}" (${titleRaw})`);
        return { allow: false, reason: "muted_meeting_pattern", deliveryHint };
      }
    }

    // Urgent, explicit user schedules, and mail digests themselves bypass throttling/folding
    if (isExemptFromDailyBudget(card) || card.kind === "mail_digest") {
      return { allow: true, reason: "ok", deliveryHint };
    }

    // 2. Check auto-throttled card kinds (4 consecutive ignores)
    if (state.throttledKinds[card.kind]) {
      this.foldCard(state, card, nowMs, "连续多次忽略，已自动折叠进早晚摘要");
      this.saveState(state);
      this.hooks.onLog?.(`[attention] folded throttled kind=${card.kind} (${card.cardId})`);
      return { allow: false, reason: "kind_throttled_folded", deliveryHint };
    }

    // 3. Enforce daily non-urgent attention budget
    const budget = Math.max(2, Math.min(30, Math.round(opts.dailyBudget ?? 8)));
    const dateKey = localDateKey(nowMs);
    const usedToday = state.dailyNonUrgentEmitted[dateKey] || 0;
    if (usedToday >= budget) {
      this.foldCard(state, card, nowMs, `超出今日非紧急注意力预算 (${budget} 条/天)`);
      this.saveState(state);
      this.hooks.onLog?.(`[attention] folded over-budget card ${card.cardId} (${usedToday}/${budget})`);
      return { allow: false, reason: "daily_budget_folded", deliveryHint };
    }

    return { allow: true, reason: "ok", deliveryHint };
  }

  private foldCard(state: PersistedAttentionState, card: ProactiveCard, nowMs: number, reason: string): void {
    if (state.foldedItems.some((f) => f.cardId === card.cardId)) return;
    state.foldedItems.push({
      cardId: card.cardId,
      kind: card.kind,
      title: card.title.slice(0, 60),
      summary: (card.notificationBody || card.subtitle || card.title).slice(0, 100),
      foldedAtMs: nowMs,
      reason,
    });
  }

  public recordEmitted(card: ProactiveCard, nowMs = Date.now()): void {
    if (card.cardId.includes(":test:")) return;
    const state = this.loadState();
    const meetingPattern =
      card.kind === "meeting_prep_ask"
        ? normalizeMeetingPattern(String((card.metadata as any)?.title || card.title || ""))
        : undefined;

    if (!state.events.some((e) => e.cardId === card.cardId)) {
      state.events.push({
        cardId: card.cardId,
        kind: card.kind,
        title: String((card.metadata as any)?.title || card.title || "").slice(0, 80),
        ...(meetingPattern ? { meetingPattern } : {}),
        priority: card.priority,
        outcome: "emitted",
        emittedAtMs: nowMs,
      });
    }
    if (!isExemptFromDailyBudget(card)) {
      const dateKey = localDateKey(nowMs);
      state.dailyNonUrgentEmitted[dateKey] = (state.dailyNonUrgentEmitted[dateKey] || 0) + 1;
    }
    this.saveState(state);
  }

  public recordFeedback(input: {
    cardId?: string;
    kind?: ProactiveCardKind | string;
    title?: string;
    meetingPattern?: string;
    outcome: Exclude<ProactiveFeedbackOutcome, "emitted">;
    nowMs?: number;
  }): { mutedNewPattern?: string; throttledNewKind?: string } {
    const nowMs = input.nowMs ?? Date.now();
    const state = this.loadState();
    const cardId = String(input.cardId || "").trim();

    let ev = cardId ? state.events.find((e) => e.cardId === cardId) : undefined;
    const kind = (input.kind || ev?.kind || "drive_daily") as ProactiveCardKind;
    const title = String(input.title || ev?.title || "").trim();
    const pattern =
      normalizeMeetingPattern(input.meetingPattern || ev?.meetingPattern || (kind === "meeting_prep_ask" ? title : ""));

    if (ev) {
      ev.outcome = input.outcome;
      ev.feedbackAtMs = nowMs;
    } else if (cardId) {
      ev = {
        cardId,
        kind,
        title: title.slice(0, 80),
        ...(pattern ? { meetingPattern: pattern } : {}),
        priority: "normal",
        outcome: input.outcome,
        emittedAtMs: nowMs,
        feedbackAtMs: nowMs,
      };
      state.events.push(ev);
    }

    let mutedNewPattern: string | undefined;
    let throttledNewKind: string | undefined;

    if (input.outcome === "acted" || input.outcome === "opened") {
      // Positive engagement resets ignore & dismiss streaks and lifts throttling on this kind
      state.kindIgnoreStreaks[kind] = 0;
      if (state.throttledKinds[kind]) {
        delete state.throttledKinds[kind];
      }
      if (pattern && state.meetingDismissStreaks[pattern]) {
        state.meetingDismissStreaks[pattern]!.count = 0;
      }
    } else if (input.outcome === "dismissed") {
      if (kind === "meeting_prep_ask" && pattern) {
        const prev = state.meetingDismissStreaks[pattern] || { titleSample: title || pattern, count: 0, lastAtMs: 0 };
        const nextCount = prev.count + 1;
        state.meetingDismissStreaks[pattern] = {
          titleSample: title || prev.titleSample,
          count: nextCount,
          lastAtMs: nowMs,
        };
        if (nextCount >= MEETING_DISMISS_MUTE_THRESHOLD && !state.mutedMeetings.some((m) => m.pattern === pattern)) {
          const sample = title || prev.titleSample;
          state.mutedMeetings.unshift({
            pattern,
            titleSample: sample.slice(0, 60),
            mutedAtMs: nowMs,
            reason: `连续 ${nextCount} 次点击「不用准备」，已自动静默该例会会前提醒`,
          });
          mutedNewPattern = pattern;
          this.hooks.onLearnHabitMemory?.(
            `例会「${sample.slice(0, 32)}」不需要会前自动准备提醒`,
            "主动提醒负反馈自动沉淀（可在记忆中心恢复）"
          );
          this.hooks.onLog?.(`[attention] auto-muted recurring meeting pattern="${pattern}" after ${nextCount} dismissals`);
        }
      }
    } else if (input.outcome === "ignored") {
      if (kind !== "mail_alert" && kind !== "custom_schedule" && kind !== "mail_digest") {
        const nextStreak = (state.kindIgnoreStreaks[kind] || 0) + 1;
        state.kindIgnoreStreaks[kind] = nextStreak;
        if (nextStreak >= KIND_IGNORE_THROTTLE_THRESHOLD && !state.throttledKinds[kind]) {
          state.throttledKinds[kind] = {
            kind,
            throttledAtMs: nowMs,
            consecutiveIgnores: nextStreak,
            reason: `连续 ${nextStreak} 次超过 6 小时未互动，已自动折叠至摘要时段`,
          };
          throttledNewKind = kind;
          this.hooks.onLog?.(`[attention] auto-throttled kind=${kind} after ${nextStreak} consecutive ignores`);
        }
      }
    }

    this.saveState(state);
    return { mutedNewPattern, throttledNewKind };
  }

  /**
   * Marks emitted non-urgent cards older than `ignoreAfterMs` (default 6h) without interaction as `ignored`.
   */
  public sweepIgnoredCards(nowMs = Date.now(), ignoreAfterMs = IGNORE_SWEEP_AFTER_MS): { ignoredCount: number; newlyThrottledKinds: string[] } {
    const state = this.loadState();
    const newlyIgnored: AttentionFeedbackRecord[] = [];
    for (const ev of state.events) {
      if (ev.outcome !== "emitted") continue;
      if (ev.priority === "urgent") continue;
      if (nowMs - ev.emittedAtMs < ignoreAfterMs) continue;
      newlyIgnored.push(ev);
    }
    if (newlyIgnored.length === 0) {
      return { ignoredCount: 0, newlyThrottledKinds: [] };
    }
    const newlyThrottledKinds: string[] = [];
    for (const ev of newlyIgnored) {
      const res = this.recordFeedback({
        cardId: ev.cardId,
        kind: ev.kind,
        title: ev.title,
        meetingPattern: ev.meetingPattern,
        outcome: "ignored",
        nowMs,
      });
      if (res.throttledNewKind) newlyThrottledKinds.push(res.throttledNewKind);
    }
    return { ignoredCount: newlyIgnored.length, newlyThrottledKinds };
  }

  public consumeFoldedForDigest(nowMs = Date.now()): FoldedProactiveItem[] {
    const state = this.loadState();
    const cutoff = nowMs - 24 * 3600_000;
    const fresh = state.foldedItems.filter((it) => it.foldedAtMs >= cutoff);
    if (state.foldedItems.length > 0) {
      state.foldedItems = [];
      this.saveState(state);
    }
    return fresh;
  }

  public unmuteMeetingPattern(patternOrTitle: string): boolean {
    const raw = String(patternOrTitle || "").trim();
    const norm = normalizeMeetingPattern(raw);
    const state = this.loadState();
    const before = state.mutedMeetings.length;
    state.mutedMeetings = state.mutedMeetings.filter((m) => m.pattern !== raw && m.pattern !== norm);
    delete state.meetingDismissStreaks[raw];
    if (norm) delete state.meetingDismissStreaks[norm];
    if (state.mutedMeetings.length === before) return false;
    this.saveState(state);
    return true;
  }

  public unthrottleKind(kind: string): boolean {
    const clean = String(kind || "").trim();
    const state = this.loadState();
    const existed = Boolean(state.throttledKinds[clean]);
    delete state.throttledKinds[clean];
    state.kindIgnoreStreaks[clean] = 0;
    if (!existed) return false;
    this.saveState(state);
    return true;
  }

  public getSnapshot(dailyBudget = 8, nowMs = Date.now()): AttentionGovernorSnapshot {
    const state = this.loadState();
    const dateKey = localDateKey(nowMs);
    return {
      dateKey,
      todayNonUrgentUsed: state.dailyNonUrgentEmitted[dateKey] || 0,
      dailyNonUrgentBudget: dailyBudget,
      foldedCount: state.foldedItems.length,
      mutedMeetings: state.mutedMeetings.slice(0, 20),
      throttledKinds: Object.values(state.throttledKinds),
    };
  }
}
