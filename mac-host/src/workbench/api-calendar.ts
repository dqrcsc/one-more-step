import type { OmsDaemon } from "../daemon/oms-daemon.js";
import { formatLocalDateYmd } from "../calendar/calendar-journal-store.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function handleWorkbenchCalendarRequest(
  daemon: OmsDaemon,
  req: Request,
  url: URL
): Promise<Response | null> {
  if (!url.pathname.startsWith("/api/workbench/calendar")) return null;

  if (url.pathname === "/api/workbench/calendar/month" && req.method === "GET") {
    const month = url.searchParams.get("month") || formatLocalDateYmd().slice(0, 7);
    const includeAdjacent = url.searchParams.get("includeAdjacent") === "1";
    const overview = daemon.calendarJournal.getMonthOverview(month, { includeAdjacent });
    return jsonResponse({ ok: true, ...overview });
  }

  if (url.pathname === "/api/workbench/calendar/entries" && req.method === "GET") {
    const month = url.searchParams.get("month") || undefined;
    const date = url.searchParams.get("date") || undefined;
    const category = url.searchParams.get("category") || "all";
    const query = url.searchParams.get("q") || "";
    const statusRaw = url.searchParams.get("status") || "all";
    const status = statusRaw === "open" || statusRaw === "done" ? statusRaw : "all";
    const order = url.searchParams.get("order") === "desc" ? "desc" : "asc";
    const limit = Number(url.searchParams.get("limit") || 500);
    const entries = daemon.calendarJournal.listEntries({
      month,
      date,
      category,
      query,
      status,
      order,
      limit,
    });
    return jsonResponse({ ok: true, entries });
  }

  if (url.pathname === "/api/workbench/calendar/entries" && req.method === "POST") {
    let body: Record<string, any>;
    try {
      body = (await req.json()) as Record<string, any>;
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    try {
      const entry = daemon.calendarJournal.upsertEntry({
        id: typeof body.id === "string" ? body.id : undefined,
        date: String(body.date || formatLocalDateYmd()),
        timeHint: typeof body.timeHint === "string" ? body.timeHint : undefined,
        content: String(body.content || ""),
        category: typeof body.category === "string" ? body.category : undefined,
        done: typeof body.done === "boolean" ? body.done : undefined,
        source: body.source === "assistant" ? "assistant" : "manual",
      });
      daemon.emitWorkbenchEvent?.("calendar", { id: entry.id, date: entry.date });
      daemon.notifyPhoneCalendarUpdated?.();
      return jsonResponse({ ok: true, entry });
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "保存记录失败" }, 400);
    }
  }

  if (url.pathname === "/api/workbench/calendar/toggle" && req.method === "POST") {
    let body: Record<string, any>;
    try {
      body = (await req.json()) as Record<string, any>;
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    const id = String(body.id || "").trim();
    if (!id) return jsonResponse({ ok: false, error: "缺少记录 ID" }, 400);
    const done = typeof body.done === "boolean" ? body.done : undefined;
    const entry = daemon.calendarJournal.toggleDone(id, done);
    if (!entry) return jsonResponse({ ok: false, error: "未找到该记录" }, 404);
    daemon.emitWorkbenchEvent?.("calendar", { id: entry.id, date: entry.date });
    daemon.notifyPhoneCalendarUpdated?.();
    return jsonResponse({ ok: true, entry });
  }

  if (url.pathname === "/api/workbench/calendar/entries" && req.method === "DELETE") {
    const id = String(url.searchParams.get("id") || "").trim();
    if (!id) return jsonResponse({ ok: false, error: "缺少记录 ID" }, 400);
    const ok = daemon.calendarJournal.deleteEntry(id);
    if (ok) {
      daemon.emitWorkbenchEvent?.("calendar", { id, deleted: true });
      daemon.notifyPhoneCalendarUpdated?.();
    }
    return jsonResponse({ ok });
  }

  return jsonResponse({ ok: false, error: "Not found" }, 404);
}
