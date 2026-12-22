import fs from "node:fs";
import path from "node:path";
import { Database } from "bun:sqlite";
import {
  generateUuidV7,
  type CalendarJournalCategory,
  type CalendarJournalEntry,
  type CalendarJournalSyncResult,
} from "@oms/shared-protocol";

const VALID_CATEGORIES = new Set<CalendarJournalCategory>([
  "work",
  "life",
  "important",
  "study",
  "health",
  "other",
]);

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_PATTERN = /^\d{4}-\d{2}$/;
const TIME_HINT_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface UpsertCalendarEntryInput {
  id?: string;
  date: string;
  timeHint?: string;
  content: string;
  category?: string;
  done?: boolean;
  source?: "manual" | "assistant";
}

export function normalizeCalendarCategory(raw?: string): CalendarJournalCategory {
  const s = String(raw || "").trim().toLowerCase() as CalendarJournalCategory;
  return VALID_CATEGORIES.has(s) ? s : "life";
}

export function normalizeTimeHint(raw?: string): string | undefined {
  const clean = String(raw || "").trim();
  if (!clean) return undefined;
  const m = clean.match(/^(\d{1,2})[:：](\d{2})$/);
  if (!m) return TIME_HINT_PATTERN.test(clean) ? clean : undefined;
  const hh = m[1]!.padStart(2, "0");
  const mm = m[2]!;
  const norm = `${hh}:${mm}`;
  return TIME_HINT_PATTERN.test(norm) ? norm : undefined;
}

export function formatLocalDateYmd(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

interface SqlCalendarRow {
  id: string;
  date: string;
  time_hint: string | null;
  content: string;
  category: string;
  done: number | null;
  source: string;
  created_at_ms: number;
  updated_at_ms: number;
  deleted_at_ms: number | null;
}

function rowToEntry(row: SqlCalendarRow): CalendarJournalEntry {
  return {
    id: row.id,
    date: row.date,
    ...(row.time_hint ? { timeHint: row.time_hint } : {}),
    content: row.content,
    category: normalizeCalendarCategory(row.category),
    ...(row.done === null || row.done === undefined ? {} : { done: row.done === 1 }),
    source: row.source === "assistant" ? "assistant" : "manual",
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
    ...(row.deleted_at_ms ? { deletedAtMs: Number(row.deleted_at_ms) } : {}),
  };
}

function sanitizeIncomingEntry(raw: Partial<CalendarJournalEntry>, nowMs: number): CalendarJournalEntry | null {
  const id = String(raw.id || "").trim();
  const date = String(raw.date || "").trim();
  if (!id || id.length > 80 || !DATE_PATTERN.test(date)) return null;
  const deletedAtMs =
    typeof raw.deletedAtMs === "number" && Number.isFinite(raw.deletedAtMs) && raw.deletedAtMs > 0
      ? Math.floor(raw.deletedAtMs)
      : undefined;
  const content = String(raw.content || "").trim().slice(0, 4000);
  if (!content && !deletedAtMs) return null;
  const createdAtMs =
    typeof raw.createdAtMs === "number" && Number.isFinite(raw.createdAtMs) && raw.createdAtMs > 0
      ? Math.floor(raw.createdAtMs)
      : nowMs;
  const updatedAtMs =
    typeof raw.updatedAtMs === "number" && Number.isFinite(raw.updatedAtMs) && raw.updatedAtMs > 0
      ? Math.floor(raw.updatedAtMs)
      : createdAtMs;
  const timeHint = normalizeTimeHint(raw.timeHint);
  return {
    id,
    date,
    ...(timeHint ? { timeHint } : {}),
    content: content || "(已删除)",
    category: normalizeCalendarCategory(raw.category),
    ...(typeof raw.done === "boolean" ? { done: raw.done } : {}),
    source: raw.source === "assistant" ? "assistant" : "manual",
    createdAtMs,
    updatedAtMs,
    ...(deletedAtMs ? { deletedAtMs } : {}),
  };
}

/**
 * Local-first SQLite Calendar Journal Store (`~/.one_more_step/calendar_journal/journal.sqlite`).
 * Supports multiple entries per date, monthly grid summaries, timeline lists, cross-month search,
 * and bidirectional LWW tombstone synchronization with Android.
 */
export class CalendarJournalStore {
  public readonly dirPath: string;
  public readonly dbPath: string;
  private readonly db: Database;

  constructor(omsHomeDir: string) {
    this.dirPath = path.join(omsHomeDir, "calendar_journal");
    this.dbPath = path.join(this.dirPath, "journal.sqlite");
    fs.mkdirSync(this.dirPath, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(this.dirPath, 0o700);
    } catch {}

    this.db = new Database(this.dbPath, { create: true });
    try {
      fs.chmodSync(this.dbPath, 0o600);
    } catch {}
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS calendar_entries (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        time_hint TEXT,
        content TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'life',
        done INTEGER,
        source TEXT NOT NULL DEFAULT 'manual',
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        deleted_at_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_cal_date ON calendar_entries(date, deleted_at_ms);
      CREATE INDEX IF NOT EXISTS idx_cal_updated ON calendar_entries(updated_at_ms DESC);
    `);
  }

  public listEntries(opts: {
    month?: string;
    date?: string;
    startDate?: string;
    endDate?: string;
    category?: string;
    query?: string;
    status?: "all" | "open" | "done";
    includeDeleted?: boolean;
    order?: "asc" | "desc";
    limit?: number;
  } = {}): CalendarJournalEntry[] {
    const where: string[] = [];
    const params: Record<string, any> = {};

    if (!opts.includeDeleted) {
      where.push("deleted_at_ms IS NULL");
    }
    if (opts.date && DATE_PATTERN.test(opts.date.trim())) {
      where.push("date = $date");
      params.$date = opts.date.trim();
    } else if (opts.startDate && opts.endDate && DATE_PATTERN.test(opts.startDate.trim()) && DATE_PATTERN.test(opts.endDate.trim())) {
      where.push("date >= $startDate AND date <= $endDate");
      params.$startDate = opts.startDate.trim();
      params.$endDate = opts.endDate.trim();
    } else if (opts.month && MONTH_PATTERN.test(opts.month.trim())) {
      where.push("date LIKE $monthLike");
      params.$monthLike = `${opts.month.trim()}-%`;
    }
    const cat = String(opts.category || "all").trim().toLowerCase();
    if (cat && cat !== "all") {
      where.push("category = $category");
      params.$category = cat;
    }
    if (opts.status === "done") {
      where.push("done = 1");
    } else if (opts.status === "open") {
      where.push("(done IS NULL OR done = 0)");
    }
    const q = String(opts.query || "").trim();
    if (q) {
      where.push("(lower(content) LIKE $q OR date LIKE $q OR COALESCE(time_hint, '') LIKE $q)");
      params.$q = `%${q.toLowerCase()}%`;
    }

    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const dateDir = opts.order === "desc" ? "DESC" : "ASC";
    const limit = Math.max(1, Math.min(2000, Math.floor(opts.limit ?? 500)));
    params.$limit = limit;

    const rows = this.db
      .query(
        `SELECT id, date, time_hint, content, category, done, source, created_at_ms, updated_at_ms, deleted_at_ms
         FROM calendar_entries
         ${whereSql}
         ORDER BY date ${dateDir},
                  CASE WHEN time_hint IS NOT NULL AND time_hint != '' THEN 0 ELSE 1 END ASC,
                  COALESCE(time_hint, '') ASC,
                  created_at_ms ASC
         LIMIT $limit`
      )
      .all(params) as SqlCalendarRow[];

    return rows.map(rowToEntry);
  }

  public getMonthOverview(
    month: string,
    opts?: { includeAdjacent?: boolean }
  ): {
    month: string;
    entries: CalendarJournalEntry[];
    adjacentEntries?: CalendarJournalEntry[];
    summaryByDate: Record<string, { total: number; done: number; categories: CalendarJournalCategory[] }>;
  } {
    const normMonth = MONTH_PATTERN.test(month.trim()) ? month.trim() : formatLocalDateYmd().slice(0, 7);
    const entries = this.listEntries({ month: normMonth, order: "asc", limit: 1000 });
    const summaryByDate: Record<string, { total: number; done: number; categories: CalendarJournalCategory[] }> = {};
    for (const e of entries) {
      const slot = summaryByDate[e.date] || { total: 0, done: 0, categories: [] };
      slot.total += 1;
      if (e.done) slot.done += 1;
      if (!slot.categories.includes(e.category)) slot.categories.push(e.category);
      summaryByDate[e.date] = slot;
    }
    if (!opts?.includeAdjacent) {
      return { month: normMonth, entries, summaryByDate };
    }
    const [yStr, mStr] = normMonth.split("-");
    const y = Number(yStr);
    const m = Number(mStr);
    const first = new Date(y, m - 1, 1);
    const startOffset = (first.getDay() + 6) % 7;
    const gridStart = new Date(y, m - 1, 1 - startOffset);
    const gridEnd = new Date(y, m - 1, 1 - startOffset + 41);
    const allGridEntries = this.listEntries({
      startDate: formatLocalDateYmd(gridStart),
      endDate: formatLocalDateYmd(gridEnd),
      order: "asc",
      limit: 1200,
    });
    const monthPrefix = `${normMonth}-`;
    const adjacentEntries = allGridEntries.filter((e) => !e.date.startsWith(monthPrefix));
    return { month: normMonth, entries, adjacentEntries, summaryByDate };
  }

  public getEntry(id: string): CalendarJournalEntry | undefined {
    const row = this.db
      .query(
        `SELECT id, date, time_hint, content, category, done, source, created_at_ms, updated_at_ms, deleted_at_ms
         FROM calendar_entries WHERE id = $id LIMIT 1`
      )
      .get({ $id: id }) as SqlCalendarRow | null;
    if (!row || row.deleted_at_ms) return undefined;
    return rowToEntry(row);
  }

  public upsertEntry(input: UpsertCalendarEntryInput): CalendarJournalEntry {
    const date = String(input.date || "").trim();
    if (!DATE_PATTERN.test(date)) {
      throw new Error("日期格式须为 YYYY-MM-DD");
    }
    const content = String(input.content || "").trim();
    if (!content) {
      throw new Error("记录内容不能为空");
    }
    const id = String(input.id || "").trim() || generateUuidV7();
    const now = Date.now();
    const existingRow = this.db
      .query(`SELECT id, created_at_ms, updated_at_ms, category, done, source FROM calendar_entries WHERE id = $id LIMIT 1`)
      .get({ $id: id }) as {
      id: string;
      created_at_ms: number;
      updated_at_ms: number;
      category: string;
      done: number | null;
      source: string;
    } | null;

    const timeHint = normalizeTimeHint(input.timeHint);
    const category = normalizeCalendarCategory(input.category ?? existingRow?.category);
    const doneVal =
      typeof input.done === "boolean"
        ? input.done
          ? 1
          : 0
        : existingRow?.done ?? null;
    const source = input.source ?? (existingRow?.source === "assistant" ? "assistant" : "manual");
    const createdAtMs = existingRow?.created_at_ms ?? now;
    const updatedAtMs = Math.max(now, (existingRow?.updated_at_ms ?? 0) + 1);

    this.db
      .query(
        `INSERT INTO calendar_entries (id, date, time_hint, content, category, done, source, created_at_ms, updated_at_ms, deleted_at_ms)
         VALUES ($id, $date, $timeHint, $content, $category, $done, $source, $createdAtMs, $updatedAtMs, NULL)
         ON CONFLICT(id) DO UPDATE SET
           date = excluded.date,
           time_hint = excluded.time_hint,
           content = excluded.content,
           category = excluded.category,
           done = excluded.done,
           source = excluded.source,
           updated_at_ms = excluded.updated_at_ms,
           deleted_at_ms = NULL`
      )
      .run({
        $id: id,
        $date: date,
        $timeHint: timeHint ?? null,
        $content: content.slice(0, 4000),
        $category: category,
        $done: doneVal,
        $source: source,
        $createdAtMs: createdAtMs,
        $updatedAtMs: updatedAtMs,
      });

    return {
      id,
      date,
      ...(timeHint ? { timeHint } : {}),
      content: content.slice(0, 4000),
      category,
      ...(doneVal === null ? {} : { done: doneVal === 1 }),
      source,
      createdAtMs,
      updatedAtMs,
    };
  }

  public toggleDone(id: string, explicitDone?: boolean): CalendarJournalEntry | undefined {
    const existing = this.getEntry(id);
    if (!existing) return undefined;
    const nextDone = typeof explicitDone === "boolean" ? explicitDone : !existing.done;
    const updatedAtMs = Math.max(Date.now(), existing.updatedAtMs + 1);
    this.db
      .query(`UPDATE calendar_entries SET done = $done, updated_at_ms = $updatedAtMs WHERE id = $id`)
      .run({ $id: id, $done: nextDone ? 1 : 0, $updatedAtMs: updatedAtMs });
    return { ...existing, done: nextDone, updatedAtMs };
  }

  public snoozeEntryToDate(id: string, nextDate: string): CalendarJournalEntry | undefined {
    const cleanDate = String(nextDate || "").trim();
    if (!DATE_PATTERN.test(cleanDate)) {
      throw new Error("顺延日期格式须为 YYYY-MM-DD");
    }
    const existing = this.getEntry(id);
    if (!existing) return undefined;
    const updatedAtMs = Math.max(Date.now(), existing.updatedAtMs + 1);
    this.db
      .query(`UPDATE calendar_entries SET date = $date, done = 0, updated_at_ms = $updatedAtMs WHERE id = $id`)
      .run({ $id: id, $date: cleanDate, $updatedAtMs: updatedAtMs });
    return { ...existing, date: cleanDate, done: false, updatedAtMs };
  }

  public deleteEntry(id: string): boolean {
    const row = this.db
      .query(`SELECT id, updated_at_ms, deleted_at_ms FROM calendar_entries WHERE id = $id LIMIT 1`)
      .get({ $id: id }) as { id: string; updated_at_ms: number; deleted_at_ms: number | null } | null;
    if (!row || row.deleted_at_ms) return false;
    const now = Math.max(Date.now(), Number(row.updated_at_ms) + 1);
    this.db
      .query(`UPDATE calendar_entries SET deleted_at_ms = $now, updated_at_ms = $now WHERE id = $id`)
      .run({ $id: id, $now: now });
    return true;
  }

  public syncMerge(incomingEntries: CalendarJournalEntry[]): CalendarJournalSyncResult {
    const now = Date.now();
    const expireBefore = now - TOMBSTONE_TTL_MS;
    let mergedCount = 0;

    const upsertStmt = this.db.query(
      `INSERT INTO calendar_entries (id, date, time_hint, content, category, done, source, created_at_ms, updated_at_ms, deleted_at_ms)
       VALUES ($id, $date, $timeHint, $content, $category, $done, $source, $createdAtMs, $updatedAtMs, $deletedAtMs)
       ON CONFLICT(id) DO UPDATE SET
         date = excluded.date,
         time_hint = excluded.time_hint,
         content = excluded.content,
         category = excluded.category,
         done = excluded.done,
         source = excluded.source,
         created_at_ms = MIN(calendar_entries.created_at_ms, excluded.created_at_ms),
         updated_at_ms = excluded.updated_at_ms,
         deleted_at_ms = excluded.deleted_at_ms`
    );
    const selectOneStmt = this.db.query(
      `SELECT updated_at_ms, deleted_at_ms FROM calendar_entries WHERE id = $id LIMIT 1`
    );

    const runTx = this.db.transaction(() => {
      for (const raw of Array.isArray(incomingEntries) ? incomingEntries : []) {
        const clean = sanitizeIncomingEntry(raw, now);
        if (!clean) continue;
        if (clean.deletedAtMs && clean.deletedAtMs < expireBefore) continue;
        const existing = selectOneStmt.get({ $id: clean.id }) as {
          updated_at_ms: number;
          deleted_at_ms: number | null;
        } | null;
        if (
          !existing ||
          clean.updatedAtMs > existing.updated_at_ms ||
          (clean.updatedAtMs === existing.updated_at_ms && Boolean(clean.deletedAtMs) && !existing.deleted_at_ms)
        ) {
          upsertStmt.run({
            $id: clean.id,
            $date: clean.date,
            $timeHint: clean.timeHint ?? null,
            $content: clean.content,
            $category: clean.category,
            $done: typeof clean.done === "boolean" ? (clean.done ? 1 : 0) : null,
            $source: clean.source,
            $createdAtMs: clean.createdAtMs,
            $updatedAtMs: clean.updatedAtMs,
            $deletedAtMs: clean.deletedAtMs ?? null,
          });
          mergedCount += 1;
        }
      }
      this.db.query(`DELETE FROM calendar_entries WHERE deleted_at_ms IS NOT NULL AND deleted_at_ms < $expire`).run({
        $expire: expireBefore,
      });
    });

    runTx();

    const allRows = this.db
      .query(
        `SELECT id, date, time_hint, content, category, done, source, created_at_ms, updated_at_ms, deleted_at_ms
         FROM calendar_entries
         ORDER BY updated_at_ms DESC`
      )
      .all() as SqlCalendarRow[];

    return {
      ok: true,
      entries: allRows.map(rowToEntry),
      mergedCount,
      serverTimeMs: now,
    };
  }

  public close(): void {
    try {
      this.db.close();
    } catch {}
  }
}
