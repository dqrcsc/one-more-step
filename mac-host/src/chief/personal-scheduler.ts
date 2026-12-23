import crypto from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type { MailSecretaryService } from "../mail/mail-service.js";
import type { MailLlmInvoker } from "../mail/mail-triage.js";
import type { ProactiveCard, ProactiveCardAction } from "./proactive-engine.js";

export type PersonalScheduleKind = "once" | "cron" | "watcher";

export type PersonalScheduleActionKind =
  | "reminder"
  | "chief_prompt"
  | "agent_dispatch"
  | "url_watch"
  | "mail_watch";

export interface PersonalSchedulePayload {
  message?: string;
  prompt?: string;
  projectQuery?: string;
  backend?: "agy" | "codex" | "workbuddy" | "opencode";
  url?: string;
  keyword?: string;
  sender?: string;
  chiefTool?: string;
  chiefToolArgs?: Record<string, unknown>;
}

export interface PersonalScheduleItem {
  id: string;
  title: string;
  kind: PersonalScheduleKind;
  cronExpr?: string;
  runAtMs?: number;
  intervalMinutes?: number;
  actionKind: PersonalScheduleActionKind;
  payload: PersonalSchedulePayload;
  quietPolicy: "respect" | "urgent_bypass";
  enabled: boolean;
  completed?: boolean;
  createdAtMs: number;
  updatedAtMs: number;
  lastRunAtMs?: number;
  nextRunAtMs?: number;
  lastSummary?: string;
  lastFingerprint?: string;
  runCount: number;
}

export interface CreatePersonalScheduleInput {
  title: string;
  kind: PersonalScheduleKind;
  cronExpr?: string;
  runAtMs?: number;
  runAtIso?: string;
  delayMinutes?: number;
  intervalMinutes?: number;
  actionKind?: PersonalScheduleActionKind;
  payload?: PersonalSchedulePayload;
  quietPolicy?: "respect" | "urgent_bypass";
}

export interface UpdatePersonalSchedulePatch {
  title?: string;
  cronExpr?: string;
  runAtMs?: number;
  runAtIso?: string;
  intervalMinutes?: number;
  actionKind?: PersonalScheduleActionKind;
  payload?: PersonalSchedulePayload;
  quietPolicy?: "respect" | "urgent_bypass";
  enabled?: boolean;
}

export interface PersonalSchedulerHooks {
  mail?: MailSecretaryService;
  llmInvoker?: MailLlmInvoker;
  executeChiefTool?: (
    toolName: string,
    args: Record<string, unknown>
  ) => Promise<{ ok: boolean; spokenSummary: string; markdown?: string }>;
  dispatchMacAgent?: (params: {
    prompt: string;
    titleHint?: string;
    backend?: "codex" | "agy";
    workspacePath?: string;
  }) => Promise<{ ok: boolean; backend?: string; sessionId?: string; message?: string }>;
  deliverCard?: (card: ProactiveCard) => Promise<boolean>;
  fetchUrlText?: (url: string) => Promise<string>;
  onLog?: (msg: string) => void;
}

interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

const MAX_SCHEDULES = 64;
const ONCE_CATCHUP_MAX_MS = 24 * 60 * 60_000;

/**
 * Checks whether `nowMs` falls within `[scheduledTodayMs, scheduledTodayMs + graceMinutes]`
 * for a daily `HH:MM` target time in local timezone. Prevents missed triggers when macOS sleeps
 * across the exact scheduled minute without firing hours-old stale digests.
 */
export function isWithinDailyCatchUpWindow(
  nowMs: number,
  targetHhMm: string,
  graceMinutes = 90
): { inWindow: boolean; scheduledMs: number; delayMinutes: number } {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(targetHhMm || "").trim());
  if (!m) return { inWindow: false, scheduledMs: 0, delayMinutes: -1 };
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return { inWindow: false, scheduledMs: 0, delayMinutes: -1 };
  }
  const d = new Date(nowMs);
  const scheduled = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, min, 0, 0).getTime();
  const diffMs = nowMs - scheduled;
  const clampedGraceMs = Math.max(1, Math.min(240, Math.round(graceMinutes))) * 60_000;
  return {
    inWindow: diffMs >= 0 && diffMs <= clampedGraceMs,
    scheduledMs: scheduled,
    delayMinutes: Math.floor(diffMs / 60_000),
  };
}

function parseCronField(
  field: string,
  min: number,
  max: number,
  isDow = false
): { values: Set<number>; wildcard: boolean } {
  const raw = String(field || "").trim();
  if (!raw) throw new Error("Cron 字段不能为空");
  const wildcard = raw === "*";
  const out = new Set<number>();
  const normalizeVal = (n: number): number => {
    if (isDow && n === 7) return 0;
    return n;
  };
  for (const part of raw.split(",")) {
    const seg = part.trim();
    if (!seg) throw new Error(`无效的 Cron 片段: ${field}`);
    const [rangePart, stepStr] = seg.split("/");
    const step = stepStr !== undefined ? Number(stepStr) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`无效的 Cron 步长: ${seg}`);
    }
    let start = min;
    let end = max;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [aStr, bStr] = rangePart.split("-");
      start = Number(aStr);
      end = Number(bStr);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
        throw new Error(`无效的 Cron 范围: ${seg}`);
      }
    } else {
      const single = Number(rangePart);
      if (!Number.isInteger(single) || single < min || single > max) {
        throw new Error(`Cron 数值越界 (${min}-${max}): ${seg}`);
      }
      start = single;
      end = stepStr !== undefined ? max : single;
    }
    for (let v = start; v <= end; v += step) {
      out.add(normalizeVal(v));
    }
  }
  if (out.size === 0) throw new Error(`Cron 字段未匹配任何值: ${field}`);
  return { values: out, wildcard };
}

export function parseCronExpression(expr: string): ParsedCron {
  const parts = String(expr || "")
    .trim()
    .split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(`Cron 表达式必须为 5 段（分 时 日 月 周），当前收到: "${expr}"`);
  }
  const min = parseCronField(parts[0]!, 0, 59);
  const hour = parseCronField(parts[1]!, 0, 23);
  const dom = parseCronField(parts[2]!, 1, 31);
  const mon = parseCronField(parts[3]!, 1, 12);
  const dow = parseCronField(parts[4]!, 0, 7, true);
  return {
    minutes: min.values,
    hours: hour.values,
    daysOfMonth: dom.values,
    months: mon.values,
    daysOfWeek: dow.values,
    domWildcard: dom.wildcard,
    dowWildcard: dow.wildcard,
  };
}

export function computeNextCronRunMs(cronExpr: string, afterMs: number): number {
  const parsed = parseCronExpression(cronExpr);
  const start = new Date(afterMs);
  start.setSeconds(0, 0);
  start.setMinutes(start.getMinutes() + 1);

  const cur = new Date(start.getTime());
  const limitMs = afterMs + 367 * 24 * 60 * 60_000;

  while (cur.getTime() <= limitMs) {
    const month = cur.getMonth() + 1;
    if (!parsed.months.has(month)) {
      cur.setMonth(cur.getMonth() + 1, 1);
      cur.setHours(0, 0, 0, 0);
      continue;
    }

    const domMatch = parsed.daysOfMonth.has(cur.getDate());
    const dowMatch = parsed.daysOfWeek.has(cur.getDay());
    const dayMatches =
      parsed.domWildcard && parsed.dowWildcard
        ? true
        : parsed.domWildcard
          ? dowMatch
          : parsed.dowWildcard
            ? domMatch
            : domMatch || dowMatch;

    if (!dayMatches) {
      cur.setDate(cur.getDate() + 1);
      cur.setHours(0, 0, 0, 0);
      continue;
    }

    if (!parsed.hours.has(cur.getHours())) {
      cur.setHours(cur.getHours() + 1, 0, 0, 0);
      continue;
    }

    if (!parsed.minutes.has(cur.getMinutes())) {
      cur.setMinutes(cur.getMinutes() + 1, 0, 0);
      continue;
    }

    return cur.getTime();
  }

  throw new Error(`Cron 表达式在未来一年内无有效触发时间: "${cronExpr}"`);
}

export function describeScheduleHuman(item: Pick<PersonalScheduleItem, "kind" | "cronExpr" | "runAtMs" | "intervalMinutes">): string {
  if (item.kind === "once") {
    if (!item.runAtMs) return "一次性任务";
    const d = new Date(item.runAtMs);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  if (item.kind === "watcher") {
    const mins = item.intervalMinutes || 60;
    return mins >= 60 && mins % 60 === 0 ? `每 ${mins / 60} 小时监控` : `每 ${mins} 分钟监控`;
  }
  const expr = String(item.cronExpr || "").trim();
  const parts = expr.split(/\s+/);
  if (parts.length === 5) {
    const [m, h, dom, mon, dow] = parts;
    if (/^\d+$/.test(m!) && /^\d+$/.test(h!) && dom === "*" && mon === "*") {
      const hhmm = `${h!.padStart(2, "0")}:${m!.padStart(2, "0")}`;
      if (dow === "*") return `每天 ${hhmm}`;
      if (dow === "1-5") return `工作日 ${hhmm}`;
      if (dow === "0,6" || dow === "6,0") return `周末 ${hhmm}`;
      const dowNames: Record<string, string> = {
        "0": "周日",
        "1": "周一",
        "2": "周二",
        "3": "周三",
        "4": "周四",
        "5": "周五",
        "6": "周六",
        "7": "周日",
      };
      if (dowNames[dow!]) return `每${dowNames[dow!]} ${hhmm}`;
    }
  }
  return expr || "周期任务";
}

export function isPrivateOrLoopbackIp(rawIp: string): boolean {
  let ip = String(rawIp || "").trim().toLowerCase();
  if (!ip) return true;
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1);
  }
  // Unwrap IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1 or URL-normalized ::ffff:7f00:1
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) {
      ip = mapped;
    } else {
      const m = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(mapped);
      if (m) {
        const hi = parseInt(m[1]!, 16);
        const lo = parseInt(m[2]!, 16);
        ip = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      }
    }
  }
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);

  if (net.isIPv4(ip)) {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b! >= 16 && b! <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b! >= 64 && b! <= 127) return true; // CGNAT
    if (a! >= 224) return true; // multicast & reserved
    return false;
  }

  if (net.isIPv6(ip)) {
    if (ip === "::" || ip === "::1") return true;
    if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // ULA fc00::/7
    if (/^fe[89ab]/i.test(ip)) return true; // link-local fe80::/10
    if (ip.startsWith("ff")) return true; // multicast
    return false;
  }

  return false;
}

export function isSafeExternalWatchUrl(rawUrl: string): { ok: boolean; normalized?: string; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: "监控 URL 格式无效" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "仅支持 http/https 网址监控" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "出于安全限制，不允许携带凭据的监控 URL" };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost") ||
    (net.isIP(host) !== 0 && isPrivateOrLoopbackIp(host))
  ) {
    return { ok: false, reason: "出于安全限制，不允许监控本机或内网地址" };
  }
  return { ok: true, normalized: parsed.toString() };
}

export type DnsLookupAllFn = (hostname: string) => Promise<Array<{ address: string }>>;

const MAX_WATCH_REDIRECTS = 3;

/**
 * v5.4 SSRF-hardened external URL fetcher for `url_watch`:
 * - Validates protocol, hostname, and DNS-resolved IPs against loopback/private/link-local ranges
 * - Uses `redirect: "manual"` and re-validates EVERY redirect hop (blocks 302 -> 127.0.0.1 / metadata SSRF)
 */
export async function fetchSafeExternalUrlText(
  url: string,
  opts?: {
    fetchImpl?: typeof fetch;
    dnsLookup?: DnsLookupAllFn;
    timeoutMs?: number;
  }
): Promise<string> {
  const fetchFn = opts?.fetchImpl || fetch;
  const dnsLookup: DnsLookupAllFn =
    opts?.dnsLookup || ((hostname) => dns.lookup(hostname, { all: true }));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 10_000);

  const assertHostSafe = async (targetUrl: string): Promise<string> => {
    const check = isSafeExternalWatchUrl(targetUrl);
    if (!check.ok || !check.normalized) {
      throw new Error(check.reason || "不允许的监控地址");
    }
    const hostname = new URL(check.normalized).hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(hostname) === 0) {
      const addrs = await dnsLookup(hostname).catch(() => []);
      for (const entry of addrs) {
        if (isPrivateOrLoopbackIp(entry.address)) {
          throw new Error(`出于安全限制，拦截解析到内网地址 (${entry.address}) 的监控目标`);
        }
      }
    }
    return check.normalized;
  };

  try {
    let currentUrl = await assertHostSafe(url);
    for (let hop = 0; hop <= MAX_WATCH_REDIRECTS; hop++) {
      const resp = await fetchFn(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": "OneMoreStep-PersonalWatcher/5.4",
          Accept: "text/html,application/json,text/plain;q=0.9,*/*;q=0.5",
        },
      });
      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get("location");
        if (!location) {
          throw new Error(`重定向响应 (${resp.status}) 缺少 Location 头`);
        }
        if (hop >= MAX_WATCH_REDIRECTS) {
          throw new Error(`重定向次数超过安全上限 (${MAX_WATCH_REDIRECTS})`);
        }
        const resolvedNext = new URL(location, currentUrl).toString();
        currentUrl = await assertHostSafe(resolvedNext);
        continue;
      }
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const raw = (await resp.text()).slice(0, 256 * 1024);
      return raw
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 12_000);
    }
    throw new Error("监控请求未能完成");
  } finally {
    clearTimeout(timer);
  }
}

async function defaultFetchUrlText(url: string): Promise<string> {
  return fetchSafeExternalUrlText(url);
}

export class PersonalSchedulerService {
  private readonly storePath: string;
  private readonly hooks: PersonalSchedulerHooks;
  private readonly fetchUrlText: (url: string) => Promise<string>;

  constructor(homeDir: string, hooks: PersonalSchedulerHooks = {}) {
    const chiefDir = path.join(path.resolve(homeDir), "chief");
    fs.mkdirSync(chiefDir, { recursive: true, mode: 0o700 });
    this.storePath = path.join(chiefDir, "schedules.json");
    this.hooks = hooks;
    this.fetchUrlText = hooks.fetchUrlText || defaultFetchUrlText;
  }

  private loadAll(): PersonalScheduleItem[] {
    try {
      if (!fs.existsSync(this.storePath)) return [];
      const parsed = JSON.parse(fs.readFileSync(this.storePath, "utf8"));
      const arr = Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed) ? parsed : [];
      return arr.filter((x: any) => x && typeof x.id === "string" && typeof x.title === "string");
    } catch {
      return [];
    }
  }

  private saveAll(items: PersonalScheduleItem[]): void {
    const trimmed = items.slice(0, MAX_SCHEDULES);
    const tmp = `${this.storePath}.oms_${process.pid}_${Date.now()}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ v: 1, updatedAtMs: Date.now(), items: trimmed }, null, 2),
      { mode: 0o600 }
    );
    fs.renameSync(tmp, this.storePath);
  }

  public list(includeCompleted = false): PersonalScheduleItem[] {
    const items = this.loadAll();
    const filtered = includeCompleted ? items : items.filter((it) => !it.completed);
    return filtered.sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return (a.nextRunAtMs || Number.MAX_SAFE_INTEGER) - (b.nextRunAtMs || Number.MAX_SAFE_INTEGER);
    });
  }

  public get(id: string): PersonalScheduleItem | null {
    return this.loadAll().find((x) => x.id === id) || null;
  }

  public create(input: CreatePersonalScheduleInput, nowMs = Date.now()): PersonalScheduleItem {
    const items = this.loadAll();
    const activeCount = items.filter((x) => !x.completed).length;
    if (activeCount >= MAX_SCHEDULES) {
      throw new Error(`最多支持 ${MAX_SCHEDULES} 条个人定时/监控任务，请先清理旧任务`);
    }

    const title = String(input.title || "").trim().slice(0, 100);
    if (!title) throw new Error("任务标题不能为空");

    const kind: PersonalScheduleKind =
      input.kind === "cron" || input.kind === "watcher" ? input.kind : "once";

    const payload: PersonalSchedulePayload = { ...(input.payload || {}) };
    const defaultActionKind: PersonalScheduleActionKind =
      kind === "watcher" ? (payload.url ? "url_watch" : "mail_watch") : "reminder";
    const actionKind: PersonalScheduleActionKind = input.actionKind || defaultActionKind;

    if (actionKind === "url_watch") {
      const check = isSafeExternalWatchUrl(String(payload.url || ""));
      if (!check.ok || !check.normalized) {
        throw new Error(check.reason || "网址监控必须提供合法的 http/https URL");
      }
      payload.url = check.normalized;
    }

    let cronExpr: string | undefined;
    let runAtMs: number | undefined;
    let intervalMinutes: number | undefined;
    let nextRunAtMs: number;

    if (kind === "once") {
      if (typeof input.runAtMs === "number" && Number.isFinite(input.runAtMs) && input.runAtMs > 0) {
        runAtMs = Math.floor(input.runAtMs);
      } else if (typeof input.runAtIso === "string" && input.runAtIso.trim()) {
        const parsed = Date.parse(input.runAtIso.trim());
        if (!Number.isFinite(parsed)) throw new Error(`无法解析触发时间: ${input.runAtIso}`);
        runAtMs = Math.floor(parsed);
      } else if (typeof input.delayMinutes === "number" && Number.isFinite(input.delayMinutes) && input.delayMinutes > 0) {
        runAtMs = Math.floor(nowMs + Math.min(365 * 24 * 60, input.delayMinutes) * 60_000);
      } else {
        throw new Error("一次性提醒必须指定触发时间 (runAtMs / runAtIso / delayMinutes)");
      }
      nextRunAtMs = runAtMs;
    } else if (kind === "cron") {
      cronExpr = String(input.cronExpr || "").trim();
      nextRunAtMs = computeNextCronRunMs(cronExpr, nowMs);
    } else {
      intervalMinutes = Math.max(15, Math.min(1440, Math.round(Number(input.intervalMinutes) || 60)));
      nextRunAtMs = nowMs + intervalMinutes * 60_000;
    }

    const item: PersonalScheduleItem = {
      id: `sched_${crypto.randomBytes(4).toString("hex")}`,
      title,
      kind,
      ...(cronExpr ? { cronExpr } : {}),
      ...(runAtMs ? { runAtMs } : {}),
      ...(intervalMinutes ? { intervalMinutes } : {}),
      actionKind,
      payload,
      quietPolicy: input.quietPolicy === "urgent_bypass" ? "urgent_bypass" : "respect",
      enabled: true,
      completed: false,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      nextRunAtMs,
      runCount: 0,
    };

    items.unshift(item);
    this.saveAll(items);
    return item;
  }

  public update(id: string, patch: UpdatePersonalSchedulePatch, nowMs = Date.now()): PersonalScheduleItem | null {
    const items = this.loadAll();
    const idx = items.findIndex((x) => x.id === id);
    if (idx < 0) return null;
    const prev = items[idx]!;
    const nextPayload: PersonalSchedulePayload = patch.payload
      ? { ...prev.payload, ...patch.payload }
      : prev.payload;
    const nextActionKind = patch.actionKind || prev.actionKind;
    if (nextActionKind === "url_watch" && nextPayload.url) {
      const check = isSafeExternalWatchUrl(nextPayload.url);
      if (!check.ok || !check.normalized) {
        throw new Error(check.reason || "监控 URL 无效");
      }
      nextPayload.url = check.normalized;
    }

    let cronExpr = prev.cronExpr;
    let runAtMs = prev.runAtMs;
    let intervalMinutes = prev.intervalMinutes;
    let nextRunAtMs = prev.nextRunAtMs;

    if (prev.kind === "cron" && typeof patch.cronExpr === "string" && patch.cronExpr.trim()) {
      cronExpr = patch.cronExpr.trim();
      nextRunAtMs = computeNextCronRunMs(cronExpr, nowMs);
    } else if (prev.kind === "once") {
      if (typeof patch.runAtMs === "number" && Number.isFinite(patch.runAtMs)) {
        runAtMs = Math.floor(patch.runAtMs);
        nextRunAtMs = runAtMs;
      } else if (typeof patch.runAtIso === "string" && patch.runAtIso.trim()) {
        const parsed = Date.parse(patch.runAtIso.trim());
        if (!Number.isFinite(parsed)) throw new Error(`无效时间: ${patch.runAtIso}`);
        runAtMs = Math.floor(parsed);
        nextRunAtMs = runAtMs;
      }
    } else if (prev.kind === "watcher" && typeof patch.intervalMinutes === "number" && Number.isFinite(patch.intervalMinutes)) {
      intervalMinutes = Math.max(15, Math.min(1440, Math.round(patch.intervalMinutes)));
      nextRunAtMs = nowMs + intervalMinutes * 60_000;
    }

    const enabled = typeof patch.enabled === "boolean" ? patch.enabled : prev.enabled;
    if (enabled && !prev.enabled) {
      if (prev.kind === "cron" && cronExpr) {
        nextRunAtMs = computeNextCronRunMs(cronExpr, nowMs);
      } else if (prev.kind === "watcher") {
        nextRunAtMs = nowMs + (intervalMinutes || 60) * 60_000;
      }
    }

    const updated: PersonalScheduleItem = {
      ...prev,
      title: typeof patch.title === "string" && patch.title.trim() ? patch.title.trim().slice(0, 100) : prev.title,
      cronExpr,
      runAtMs,
      intervalMinutes,
      actionKind: nextActionKind,
      payload: nextPayload,
      quietPolicy: patch.quietPolicy || prev.quietPolicy,
      enabled,
      completed: enabled ? false : prev.completed,
      updatedAtMs: nowMs,
      nextRunAtMs,
    };

    items[idx] = updated;
    this.saveAll(items);
    return updated;
  }

  public delete(id: string): boolean {
    const items = this.loadAll();
    const next = items.filter((x) => x.id !== id);
    if (next.length === items.length) return false;
    this.saveAll(next);
    return true;
  }

  public async runTaskNow(id: string, nowMs = Date.now()): Promise<{ ok: boolean; emittedCard?: ProactiveCard; summary: string }> {
    const items = this.loadAll();
    const idx = items.findIndex((x) => x.id === id);
    if (idx < 0) return { ok: false, summary: `未找到任务 ${id}` };
    const item = items[idx]!;
    const res = await this.executeSingleItem(item, nowMs, true);
    items[idx] = res.updatedItem;
    this.saveAll(items);
    return { ok: true, emittedCard: res.card || undefined, summary: res.summary };
  }

  public async runDueTasks(
    nowMs = Date.now(),
    catchUpGraceMinutes = 90
  ): Promise<{ emitted: ProactiveCard[]; executedIds: string[]; skippedStaleIds: string[] }> {
    const items = this.loadAll();
    if (items.length === 0) return { emitted: [], executedIds: [], skippedStaleIds: [] };

    const graceMs = Math.max(15, Math.min(240, Math.round(catchUpGraceMinutes))) * 60_000;
    const emitted: ProactiveCard[] = [];
    const executedIds: string[] = [];
    const skippedStaleIds: string[] = [];
    let dirty = false;

    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      if (!item.enabled || item.completed) continue;
      const dueAt = item.nextRunAtMs ?? item.runAtMs;
      if (!dueAt || nowMs < dueAt) continue;

      const overdueMs = nowMs - dueAt;

      // Guard against stale burst firing after multi-hour/multi-day Mac sleep
      if (item.kind === "cron" && overdueMs > graceMs) {
        skippedStaleIds.push(item.id);
        items[i] = {
          ...item,
          nextRunAtMs: item.cronExpr ? computeNextCronRunMs(item.cronExpr, nowMs) : undefined,
          updatedAtMs: nowMs,
          lastSummary: `休眠跳过过期槽位（延迟 ${Math.round(overdueMs / 60_000)} 分钟），已滚动至下次计划`,
        };
        dirty = true;
        this.hooks.onLog?.(`[personal-scheduler] skipped stale cron ${item.id} (${item.title}), overdue=${Math.round(overdueMs / 60_000)}m`);
        continue;
      }

      if (item.kind === "once" && overdueMs > ONCE_CATCHUP_MAX_MS) {
        skippedStaleIds.push(item.id);
        items[i] = {
          ...item,
          enabled: false,
          completed: true,
          updatedAtMs: nowMs,
          lastSummary: "已超过 24 小时补发窗口，自动归档",
        };
        dirty = true;
        continue;
      }

      try {
        const exec = await this.executeSingleItem(item, nowMs, false);
        items[i] = exec.updatedItem;
        dirty = true;
        executedIds.push(item.id);
        if (exec.card) emitted.push(exec.card);
      } catch (err: any) {
        const msg = err?.message || String(err);
        this.hooks.onLog?.(`[personal-scheduler] task ${item.id} failed: ${msg}`);
        items[i] = this.advanceScheduleAfterRun(item, nowMs, `执行失败: ${msg.slice(0, 120)}`);
        dirty = true;
      }
    }

    if (dirty) {
      this.saveAll(items);
    }
    return { emitted, executedIds, skippedStaleIds };
  }

  private advanceScheduleAfterRun(
    item: PersonalScheduleItem,
    nowMs: number,
    summary: string,
    fingerprint?: string
  ): PersonalScheduleItem {
    if (item.kind === "once") {
      return {
        ...item,
        enabled: false,
        completed: true,
        lastRunAtMs: nowMs,
        updatedAtMs: nowMs,
        lastSummary: summary.slice(0, 180),
        ...(fingerprint !== undefined ? { lastFingerprint: fingerprint } : {}),
        runCount: (item.runCount || 0) + 1,
      };
    }
    if (item.kind === "cron" && item.cronExpr) {
      return {
        ...item,
        lastRunAtMs: nowMs,
        nextRunAtMs: computeNextCronRunMs(item.cronExpr, nowMs),
        updatedAtMs: nowMs,
        lastSummary: summary.slice(0, 180),
        ...(fingerprint !== undefined ? { lastFingerprint: fingerprint } : {}),
        runCount: (item.runCount || 0) + 1,
      };
    }
    const intervalMins = item.intervalMinutes || 60;
    return {
      ...item,
      lastRunAtMs: nowMs,
      nextRunAtMs: nowMs + intervalMins * 60_000,
      updatedAtMs: nowMs,
      lastSummary: summary.slice(0, 180),
      ...(fingerprint !== undefined ? { lastFingerprint: fingerprint } : {}),
      runCount: (item.runCount || 0) + 1,
    };
  }

  private buildScheduleActions(item: PersonalScheduleItem, cardId: string): ProactiveCardAction[] {
    const actions: ProactiveCardAction[] = [];
    if (item.payload.prompt || item.payload.message) {
      actions.push({
        id: "discuss",
        label: "展开处理",
        style: "primary",
        mode: "chat_prompt",
        prompt: item.payload.prompt || `请帮我处理刚到点的提醒「${item.title}」：${item.payload.message || ""}`.trim(),
      });
    }
    if (item.kind !== "once") {
      actions.push({
        id: "pause_sched",
        label: "暂停任务",
        style: "secondary",
        mode: "chief_tool",
        toolName: "chief_schedule_manage",
        toolArgs: { action: "pause", id: item.id },
        resolvedLabel: "已暂停",
      });
    }
    actions.push({
      id: "dismiss",
      label: "知道了",
      style: "ghost",
      mode: "chief_tool",
      toolName: "chief_proactive_dismiss",
      toolArgs: { cardId },
      resolvedLabel: "已阅",
    });
    return actions;
  }

  private async executeSingleItem(
    item: PersonalScheduleItem,
    nowMs: number,
    manualTrigger: boolean
  ): Promise<{ updatedItem: PersonalScheduleItem; card: ProactiveCard | null; summary: string }> {
    const slotTag = manualTrigger ? `manual_${nowMs}` : `${Math.floor(nowMs / 60_000)}`;
    const respectQuietHours = item.quietPolicy !== "urgent_bypass";

    // 1. URL Watcher — emits ONLY when content/keyword fingerprint changes
    if (item.actionKind === "url_watch") {
      const url = String(item.payload.url || "");
      const text = await this.fetchUrlText(url);
      const kw = String(item.payload.keyword || "").trim();
      const kwMatched = kw ? text.toLowerCase().includes(kw.toLowerCase()) : true;
      const hashBasis = kw ? `${kwMatched ? "1" : "0"}:${text.slice(0, 4000)}` : text.slice(0, 4000);
      const fp = crypto.createHash("sha1").update(hashBasis).digest("hex").slice(0, 16);

      const isFirstRun = !item.lastFingerprint;
      const changed = !isFirstRun && item.lastFingerprint !== fp;
      const shouldEmit = manualTrigger || (changed && kwMatched) || (isFirstRun && Boolean(kw) && kwMatched);

      if (!shouldEmit) {
        const sum = isFirstRun
          ? `已建立初始监控基线 (${fp.slice(0, 8)})`
          : kw && !kwMatched
            ? `未命中关键词「${kw}」`
            : "内容无变化";
        return {
          updatedItem: this.advanceScheduleAfterRun(item, nowMs, sum, fp),
          card: null,
          summary: sum,
        };
      }

      const cardId = `watcher:${item.id}:${fp}:${slotTag}`;
      const snippet = text.slice(0, 220);
      const card: ProactiveCard = {
        cardId,
        kind: "watcher_alert",
        title: `👀 监控发现变化：${item.title.slice(0, 32)}`,
        subtitle: kw ? `命中「${kw}」· ${describeScheduleHuman(item)}` : describeScheduleHuman(item),
        assistantMarkdown: [
          `你设置的网页监控 **「${item.title}」** 检测到${isFirstRun ? "目标条件已命中" : "内容更新"}：`,
          `- **监控地址**：${url}`,
          ...(kw ? [`- **关注关键词**：${kw}`] : []),
          `- **页面摘录**：${snippet || "（页面已更新）"}`,
        ].join("\n"),
        notificationTitle: `👀 监控提醒 · ${item.title.slice(0, 28)}`,
        notificationBody: snippet.slice(0, 90) || `${url} 检测到内容更新`,
        actions: this.buildScheduleActions(item, cardId),
        priority: item.quietPolicy === "urgent_bypass" ? "urgent" : "normal",
        respectQuietHours,
        createdAtMs: nowMs,
        metadata: { scheduleId: item.id, url, fingerprint: fp },
      };
      if (this.hooks.deliverCard) await this.hooks.deliverCard(card);
      return {
        updatedItem: this.advanceScheduleAfterRun(item, nowMs, `检测到变化并已推送 (${fp.slice(0, 8)})`, fp),
        card,
        summary: `已推送监控变化卡片`,
      };
    }

    // 2. Mail Watcher — emits ONLY when new matching mails arrive
    if (item.actionKind === "mail_watch") {
      const sender = String(item.payload.sender || "").trim().toLowerCase();
      const kw = String(item.payload.keyword || "").trim();
      const matches = (
        this.hooks.mail?.listMessages({
          hours: 48,
          query: kw || sender || undefined,
          includeArchived: false,
          limit: 10,
        }) || []
      ).filter((m) => {
        if (m.category === "noise") return false;
        if (sender) {
          const fromAll = `${m.fromName || ""} ${m.fromEmail || ""}`.toLowerCase();
          if (!fromAll.includes(sender)) return false;
        }
        if (kw) {
          const textAll = `${m.subject} ${m.oneLineSummary || ""} ${m.snippet || ""}`.toLowerCase();
          if (!textAll.includes(kw.toLowerCase())) return false;
        }
        return true;
      });

      const idsKey = matches
        .slice(0, 5)
        .map((m) => m.id)
        .join(",");
      const fp = idsKey ? crypto.createHash("sha1").update(idsKey).digest("hex").slice(0, 16) : "";
      const hasNew = Boolean(fp) && fp !== (item.lastFingerprint || "");
      if (!hasNew && !manualTrigger) {
        return {
          updatedItem: this.advanceScheduleAfterRun(item, nowMs, "暂无匹配新邮件", item.lastFingerprint),
          card: null,
          summary: "暂无匹配新邮件",
        };
      }

      const cardId = `watcher_mail:${item.id}:${fp || "empty"}:${slotTag}`;
      const topList = matches
        .slice(0, 3)
        .map((m) => `- **${m.fromName || m.fromEmail}**：${m.subject} — ${(m.oneLineSummary || m.snippet || "").slice(0, 70)}`);
      const card: ProactiveCard = {
        cardId,
        kind: "watcher_alert",
        title: `📩 邮件盯办命中：${item.title.slice(0, 30)}`,
        subtitle: `匹配 ${matches.length} 封邮件`,
        assistantMarkdown:
          matches.length > 0
            ? [`你的邮件盯办 **「${item.title}」** 收到新匹配邮件：`, ...topList].join("\n")
            : `手动复查了邮件盯办 **「${item.title}」**，最近 48 小时暂无新匹配邮件。`,
        notificationTitle: `📩 邮件盯办 · ${item.title.slice(0, 26)}`,
        notificationBody: matches[0] ? `${matches[0].fromName || matches[0].fromEmail}: ${matches[0].subject}` : "暂无新匹配邮件",
        actions: this.buildScheduleActions(item, cardId),
        priority: item.quietPolicy === "urgent_bypass" ? "urgent" : "normal",
        respectQuietHours,
        createdAtMs: nowMs,
        metadata: { scheduleId: item.id, matchedCount: matches.length },
      };
      if (this.hooks.deliverCard) await this.hooks.deliverCard(card);
      return {
        updatedItem: this.advanceScheduleAfterRun(item, nowMs, `命中 ${matches.length} 封邮件并推送`, fp || item.lastFingerprint),
        card,
        summary: `命中 ${matches.length} 封邮件并已推送`,
      };
    }

    // 3. Scheduled Mac Agent Dispatch
    if (item.actionKind === "agent_dispatch" && this.hooks.dispatchMacAgent) {
      const prompt = String(item.payload.prompt || item.payload.message || item.title).trim();
      const backend =
        item.payload.backend === "codex" || item.payload.backend === "agy" ? item.payload.backend : undefined;
      const dispatched = await this.hooks.dispatchMacAgent({
        prompt,
        titleHint: item.title.slice(0, 40),
        backend,
        workspacePath: item.payload.projectQuery,
      });
      const cardId = `sched_agent:${item.id}:${slotTag}`;
      const card: ProactiveCard = {
        cardId,
        kind: "custom_schedule",
        title: `🤖 定时派单已启动：${item.title.slice(0, 30)}`,
        subtitle: `${describeScheduleHuman(item)}${dispatched.backend ? ` · ${dispatched.backend}` : ""}`,
        assistantMarkdown: dispatched.ok
          ? `已按你的定时计划启动 Mac 后台任务 **「${item.title}」**：\n- 执行引擎：\`${dispatched.backend || "auto"}\`\n- 会话 ID：\`${dispatched.sessionId || "-"}\`\n- 指令摘要：${prompt.slice(0, 140)}`
          : `定时计划 **「${item.title}」** 触发派单失败：${dispatched.message || "未知错误"}`,
        notificationTitle: dispatched.ok ? `🤖 定时任务已启动 · ${item.title.slice(0, 24)}` : `⚠️ 定时任务派单失败`,
        notificationBody: dispatched.ok ? `已派发至 Mac 执行` : dispatched.message || "请检查 Mac 状态",
        actions: this.buildScheduleActions(item, cardId),
        priority: dispatched.ok ? "normal" : "urgent",
        respectQuietHours,
        createdAtMs: nowMs,
        metadata: { scheduleId: item.id, sessionId: dispatched.sessionId },
      };
      if (this.hooks.deliverCard) await this.hooks.deliverCard(card);
      return {
        updatedItem: this.advanceScheduleAfterRun(
          item,
          nowMs,
          dispatched.ok ? `已派单 (${dispatched.sessionId || "ok"})` : `派单失败: ${dispatched.message || "err"}`
        ),
        card,
        summary: dispatched.ok ? "已启动定时 Mac 任务" : "定时派单失败",
      };
    }

    // 4. Chief Tool / Prompt Scheduled Briefing
    if (item.actionKind === "chief_prompt") {
      let bodyMd = "";
      let spoken = "";
      if (item.payload.chiefTool && this.hooks.executeChiefTool) {
        const toolRes = await this.hooks.executeChiefTool(
          item.payload.chiefTool,
          item.payload.chiefToolArgs || {}
        );
        bodyMd = toolRes.markdown || toolRes.spokenSummary;
        spoken = toolRes.spokenSummary;
      } else if (this.hooks.executeChiefTool) {
        // Default: pull live daily brief snapshot and optionally summarize against user's prompt
        const brief = await this.hooks.executeChiefTool("chief_daily_brief", {});
        const baseText = brief.markdown || brief.spokenSummary || "";
        if (this.hooks.llmInvoker && item.payload.prompt) {
          const llmOut = await this.hooks
            .llmInvoker(
              `你是用户的首席随行助理。现在到了用户预定的定时任务「${item.title}」。\n用户要求：${item.payload.prompt}\n\n当前实况数据：\n${baseText.slice(0, 2400)}\n\n请用中文输出一份简洁、直接可行动的摘要（不超过 260 字，使用 Markdown 要点列表）。`
            )
            .catch(() => null);
          bodyMd = llmOut?.trim() || baseText;
        } else {
          bodyMd = baseText;
        }
        spoken = brief.spokenSummary;
      }

      const cardId = `sched_prompt:${item.id}:${slotTag}`;
      const card: ProactiveCard = {
        cardId,
        kind: "custom_schedule",
        title: `⏰ ${item.title.slice(0, 36)}`,
        subtitle: describeScheduleHuman(item),
        assistantMarkdown: bodyMd || item.payload.prompt || `定时任务「${item.title}」已到点触发。`,
        notificationTitle: `⏰ 定时简报 · ${item.title.slice(0, 26)}`,
        notificationBody: (spoken || bodyMd || item.title).replace(/[#*`>\n]+/g, " ").trim().slice(0, 96),
        actions: this.buildScheduleActions(item, cardId),
        priority: item.quietPolicy === "urgent_bypass" ? "urgent" : "normal",
        respectQuietHours,
        createdAtMs: nowMs,
        metadata: { scheduleId: item.id, kind: item.kind },
      };
      if (this.hooks.deliverCard) await this.hooks.deliverCard(card);
      return {
        updatedItem: this.advanceScheduleAfterRun(item, nowMs, "已生成并推送定时简报"),
        card,
        summary: "已生成并推送定时简报",
      };
    }

    // 5. Default: Direct Personal Reminder
    const cardId = `sched_rem:${item.id}:${slotTag}`;
    const body = String(item.payload.message || item.payload.prompt || item.title).trim();
    const card: ProactiveCard = {
      cardId,
      kind: "custom_schedule",
      title: `⏰ 个人提醒：${item.title.slice(0, 34)}`,
      subtitle: describeScheduleHuman(item),
      assistantMarkdown: `到点提醒你：**${item.title}**${body && body !== item.title ? `\n\n${body}` : ""}`,
      notificationTitle: `⏰ ${item.title.slice(0, 34)}`,
      notificationBody: body.slice(0, 96),
      actions: this.buildScheduleActions(item, cardId),
      priority: item.quietPolicy === "urgent_bypass" ? "urgent" : "normal",
      respectQuietHours,
      createdAtMs: nowMs,
      metadata: { scheduleId: item.id, kind: item.kind },
    };
    if (this.hooks.deliverCard) await this.hooks.deliverCard(card);
    return {
      updatedItem: this.advanceScheduleAfterRun(item, nowMs, "已推送提醒"),
      card,
      summary: "已推送提醒",
    };
  }
}
