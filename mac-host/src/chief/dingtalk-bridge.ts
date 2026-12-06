import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";

export interface DingTalkEventItem {
  id: string;
  calendarId: string;
  title: string;
  startTime: string;
  endTime: string;
  location: string;
  organizer: string;
  attendees: string[];
  description: string;
  status: string;
}

export interface DingTalkTodoItem {
  id: string;
  title: string;
  dueTime: string;
  priority: number;
  done: boolean;
  source: string;
}

export interface DingTalkScheduleResult {
  ok: boolean;
  range: "today" | "tomorrow" | "week" | "next";
  count: number;
  events: DingTalkEventItem[];
  error?: string;
}

export interface DingTalkTodoResult {
  ok: boolean;
  mode: "open" | "due_today" | "overdue";
  count: number;
  tasks: DingTalkTodoItem[];
  error?: string;
}

export interface DingTalkSearchResult {
  ok: boolean;
  query: string;
  hits: Array<{ title: string; type: string; snippet: string; url?: string }>;
  error?: string;
}

export type DwsCommandRunner = (
  args: string[],
  timeoutMs?: number
) => Promise<{ ok: boolean; stdout: string; stderr: string; exitCode: number }>;

export function resolveDwsBinaryPath(): string | null {
  const candidates = [
    process.env.OMS_DWS_BIN?.trim(),
    path.join(os.homedir(), ".local", "bin", "dws"),
    "/opt/homebrew/bin/dws",
    "/usr/local/bin/dws",
  ].filter((p): p is string => Boolean(p));

  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}

export function createDefaultDwsRunner(): DwsCommandRunner {
  return (args: string[], timeoutMs = 15_000) =>
    new Promise((resolve) => {
      const bin = resolveDwsBinaryPath() || "dws";
      // Strip corporate/local proxy env vars so DingTalk TLS connects directly without MITM cert errors
      const cleanEnv: Record<string, string | undefined> = { ...process.env };
      delete cleanEnv.http_proxy;
      delete cleanEnv.https_proxy;
      delete cleanEnv.HTTP_PROXY;
      delete cleanEnv.HTTPS_PROXY;
      delete cleanEnv.all_proxy;
      delete cleanEnv.ALL_PROXY;
      cleanEnv.PATH = `${path.join(os.homedir(), ".local", "bin")}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || "/usr/bin:/bin"}`;

      execFile(
        bin,
        args,
        { env: cleanEnv as NodeJS.ProcessEnv, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) {
            resolve({
              ok: false,
              stdout: String(stdout || ""),
              stderr: String(stderr || err.message || ""),
              exitCode: typeof (err as any).code === "number" ? (err as any).code : 1,
            });
            return;
          }
          resolve({
            ok: true,
            stdout: String(stdout || ""),
            stderr: String(stderr || ""),
            exitCode: 0,
          });
        }
      );
    });
}

function parseDwsJson(stdout: string): any | null {
  const trimmed = String(stdout || "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function extractTimeString(val: any): string {
  if (!val) return "";
  if (typeof val === "string") return val;
  if (typeof val === "number") return new Date(val).toISOString();
  if (typeof val === "object") {
    return String(val.dateTime || val.date || val.iso || val.timestamp || "");
  }
  return "";
}

function normalizeEvent(raw: any): DingTalkEventItem {
  const attendeesRaw = Array.isArray(raw?.attendees) ? raw.attendees : [];
  const attendees = attendeesRaw
    .map((a: any) =>
      typeof a === "string"
        ? a
        : String(a?.displayName || a?.name || a?.nick || a?.email || a?.id || "").trim()
    )
    .filter(Boolean);

  const locationObj = raw?.location;
  const location =
    typeof locationObj === "string"
      ? locationObj
      : String(locationObj?.displayName || locationObj?.name || raw?.meetingRoom || "").trim();

  const orgObj = raw?.organizer;
  const organizer =
    typeof orgObj === "string"
      ? orgObj
      : String(orgObj?.displayName || orgObj?.name || orgObj?.nick || "").trim();

  return {
    id: String(raw?.id || raw?.eventId || ""),
    calendarId: String(raw?.calendarId || raw?.calendar_id || "primary"),
    title: String(raw?.summary || raw?.title || raw?.subject || "(未命名日程)").trim(),
    startTime: extractTimeString(raw?.start || raw?.startTime || raw?.start_time),
    endTime: extractTimeString(raw?.end || raw?.endTime || raw?.end_time),
    location,
    organizer,
    attendees: attendees.slice(0, 20),
    description: String(raw?.description || raw?.remark || "").trim().slice(0, 1000),
    status: String(raw?.status || "confirmed"),
  };
}

function normalizeTodo(raw: any): DingTalkTodoItem {
  return {
    id: String(raw?.id || raw?.taskId || ""),
    title: String(raw?.subject || raw?.title || raw?.content || "(未命名待办)").trim(),
    dueTime: extractTimeString(raw?.dueTime || raw?.due_time || raw?.planFinishDate),
    priority: Number(raw?.priority) || 20,
    done: Boolean(raw?.done ?? raw?.isDone ?? raw?.status === "done"),
    source: String(raw?.sourceTitle || raw?.source || "dingtalk"),
  };
}

export class DingTalkWorkspaceBridge {
  private readonly runner: DwsCommandRunner;

  constructor(runner?: DwsCommandRunner) {
    this.runner = runner || createDefaultDwsRunner();
  }

  public isAvailable(): boolean {
    return resolveDwsBinaryPath() !== null;
  }

  public async getSchedule(
    range: "today" | "tomorrow" | "week" | "next" = "today"
  ): Promise<DingTalkScheduleResult> {
    const shortcut =
      range === "tomorrow"
        ? "+tomorrow"
        : range === "week"
          ? "+week"
          : range === "next"
            ? "+next-event"
            : "+today";
    const res = await this.runner(["calendar", shortcut, "--format", "json"], 18_000);
    const parsed = parseDwsJson(res.stdout);
    if (!parsed || parsed.ok === false) {
      const msg = parsed?.error?.message || res.stderr || "钉钉日程查询失败";
      return { ok: false, range, count: 0, events: [], error: String(msg).trim() };
    }
    const data = parsed.data || parsed.result || parsed;
    const rawEvents = Array.isArray(data?.events)
      ? data.events
      : Array.isArray(data?.items)
        ? data.items
        : data?.event
          ? [data.event]
          : [];
    const events = rawEvents
      .map(normalizeEvent)
      .filter((e: DingTalkEventItem) => e.status.toLowerCase() !== "cancelled");
    return {
      ok: true,
      range,
      count: events.length,
      events,
    };
  }

  public async getTodos(mode: "open" | "due_today" | "overdue" = "open"): Promise<DingTalkTodoResult> {
    const args =
      mode === "due_today"
        ? ["todo", "+due-today", "--format", "json"]
        : mode === "overdue"
          ? ["todo", "+overdue", "--format", "json"]
          : ["todo", "+get-my-tasks", "--all", "--status", "false", "--format", "json"];
    const res = await this.runner(args, 18_000);
    const parsed = parseDwsJson(res.stdout);
    if (!parsed || parsed.ok === false) {
      const msg = parsed?.error?.message || res.stderr || "钉钉待办查询失败";
      return { ok: false, mode, count: 0, tasks: [], error: String(msg).trim() };
    }
    const data = parsed.data || parsed.result || parsed;
    const rawTasks = Array.isArray(data?.tasks)
      ? data.tasks
      : Array.isArray(data?.items)
        ? data.items
        : Array.isArray(data?.todoCards)
          ? data.todoCards
          : [];
    const tasks = rawTasks.map(normalizeTodo).filter((t: DingTalkTodoItem) => !t.done);
    return {
      ok: true,
      mode,
      count: tasks.length,
      tasks: tasks.slice(0, 40),
    };
  }

  public async searchWorkspace(query: string): Promise<DingTalkSearchResult> {
    const q = String(query || "").trim();
    if (!q) return { ok: true, query: "", hits: [] };
    const res = await this.runner(["aisearch", "search", "--query", q, "--format", "json"], 15_000);
    const parsed = parseDwsJson(res.stdout);
    if (!parsed || parsed.ok === false) {
      return {
        ok: false,
        query: q,
        hits: [],
        error: String(parsed?.error?.message || res.stderr || "钉钉检索不可用").trim(),
      };
    }
    const data = parsed.data || parsed.result || parsed;
    const rawList = Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.results)
        ? data.results
        : Array.isArray(data?.hits)
          ? data.hits
          : [];
    const hits = rawList.slice(0, 8).map((item: any) => ({
      title: String(item?.title || item?.name || item?.subject || "").trim(),
      type: String(item?.type || item?.source || "dingtalk").trim(),
      snippet: String(item?.snippet || item?.summary || item?.content || "").trim().slice(0, 260),
      url: item?.url ? String(item.url) : undefined,
    }));
    return { ok: true, query: q, hits };
  }
}
