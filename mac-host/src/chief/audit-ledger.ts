import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Database } from "bun:sqlite";

export type ChiefAuditCategory =
  | "llm_call"
  | "heartbeat"
  | "schedule"
  | "proactive_card"
  | "workflow"
  | "skill"
  | "mail"
  | "commitment"
  | "security";

export interface ChiefAuditEventInput {
  category: ChiefAuditCategory;
  action: string;
  title: string;
  summary?: string;
  status?: "ok" | "folded" | "blocked" | "error";
  caller?: string;
  provider?: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  estimatedCostUsd?: number;
  latencyMs?: number;
  metadata?: Record<string, unknown>;
  createdAtMs?: number;
}

export interface ChiefAuditEventRecord {
  id: string;
  category: ChiefAuditCategory;
  action: string;
  title: string;
  summary: string;
  status: "ok" | "folded" | "blocked" | "error";
  caller: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  metadata: Record<string, unknown>;
  createdAtMs: number;
}

export interface ChiefAuditSummary {
  windowHours: number;
  sinceMs: number;
  totalEvents: number;
  byCategory: Record<string, number>;
  llmCalls: number;
  llmFailures: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  estimatedCostUsd: number;
  proactiveDelivered: number;
  proactiveFolded: number;
  schedulesFired: number;
  workflowSteps: number;
  skillInvocations: number;
  securityBlocks: number;
  recentEvents: ChiefAuditEventRecord[];
}

interface SqlAuditRow {
  id: string;
  category: string;
  action: string;
  title: string;
  summary: string;
  status: string;
  caller: string;
  provider: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  estimated_cost_usd: number;
  latency_ms: number;
  metadata_json: string;
  created_at_ms: number;
}

const MAX_RETAINED_ROWS = 5000;
const RETENTION_MS = 30 * 24 * 60 * 60_000;

/**
 * v5.4 Unified Action & Cost Audit Ledger (`~/.one_more_step/chief/audit-ledger.sqlite`).
 * Tracks every autonomous action taken by the Personal Agent (LLM calls + token/USD cost,
 * heartbeat runs, scheduled triggers, proactive card deliveries/folds, workflow steps,
 * skill invocations, email drafts/sends, and security blocks) for full user transparency.
 */
export class ChiefAuditLedger {
  public readonly dbPath: string;
  private readonly db: Database;
  private writesSincePrune = 0;

  constructor(homeDir: string) {
    const chiefDir = path.join(path.resolve(homeDir), "chief");
    fs.mkdirSync(chiefDir, { recursive: true, mode: 0o700 });
    this.dbPath = path.join(chiefDir, "audit-ledger.sqlite");
    this.db = new Database(this.dbPath, { create: true });
    try {
      fs.chmodSync(this.dbPath, 0o600);
    } catch {}
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS chief_audit_events (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        action TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'ok',
        caller TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chief_audit_time ON chief_audit_events(created_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_chief_audit_cat ON chief_audit_events(category, created_at_ms DESC);
    `);
  }

  public dispose(): void {
    try {
      this.db.close();
    } catch {}
  }

  public record(input: ChiefAuditEventInput): ChiefAuditEventRecord {
    const now = input.createdAtMs ?? Date.now();
    const rec: ChiefAuditEventRecord = {
      id: `aud_${crypto.randomBytes(6).toString("hex")}`,
      category: input.category,
      action: String(input.action || "").trim().slice(0, 64) || "event",
      title: String(input.title || "").trim().slice(0, 140) || "未命名事件",
      summary: String(input.summary || "").trim().slice(0, 320),
      status: input.status || "ok",
      caller: String(input.caller || "").trim().slice(0, 64),
      provider: String(input.provider || "").trim().slice(0, 40),
      model: String(input.model || "").trim().slice(0, 80),
      inputTokens: Math.max(0, Math.round(Number(input.inputTokens || 0))),
      outputTokens: Math.max(0, Math.round(Number(input.outputTokens || 0))),
      estimatedCostUsd: Math.max(0, Number(input.estimatedCostUsd || 0)),
      latencyMs: Math.max(0, Math.round(Number(input.latencyMs || 0))),
      metadata: input.metadata || {},
      createdAtMs: now,
    };

    this.db
      .prepare(
        `INSERT INTO chief_audit_events (
          id, category, action, title, summary, status, caller, provider, model,
          input_tokens, output_tokens, estimated_cost_usd, latency_ms, metadata_json, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        rec.id,
        rec.category,
        rec.action,
        rec.title,
        rec.summary,
        rec.status,
        rec.caller,
        rec.provider,
        rec.model,
        rec.inputTokens,
        rec.outputTokens,
        rec.estimatedCostUsd,
        rec.latencyMs,
        JSON.stringify(rec.metadata),
        rec.createdAtMs
      );

    this.writesSincePrune += 1;
    if (this.writesSincePrune >= 100) {
      this.writesSincePrune = 0;
      this.prune(now);
    }
    return rec;
  }

  public prune(nowMs = Date.now()): void {
    const cutoff = nowMs - RETENTION_MS;
    this.db.prepare("DELETE FROM chief_audit_events WHERE created_at_ms < ?").run(cutoff);
    this.db
      .prepare(
        `DELETE FROM chief_audit_events WHERE id NOT IN (
          SELECT id FROM chief_audit_events ORDER BY created_at_ms DESC LIMIT ?
        )`
      )
      .run(MAX_RETAINED_ROWS);
  }

  public list(opts?: {
    limit?: number;
    category?: ChiefAuditCategory;
    sinceMs?: number;
  }): ChiefAuditEventRecord[] {
    const limit = Math.max(1, Math.min(200, Math.round(opts?.limit ?? 40)));
    const clauses: string[] = [];
    const params: any[] = [];
    if (opts?.category) {
      clauses.push("category = ?");
      params.push(opts.category);
    }
    if (typeof opts?.sinceMs === "number" && opts.sinceMs > 0) {
      clauses.push("created_at_ms >= ?");
      params.push(opts.sinceMs);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM chief_audit_events ${where} ORDER BY created_at_ms DESC LIMIT ?`)
      .all(...params, limit) as SqlAuditRow[];
    return rows.map((r) => this.rowToRecord(r));
  }

  public getSummary(opts?: { windowHours?: number; nowMs?: number; recentLimit?: number }): ChiefAuditSummary {
    const now = opts?.nowMs ?? Date.now();
    const windowHours = Math.max(1, Math.min(24 * 30, Math.round(opts?.windowHours ?? 24)));
    const sinceMs = now - windowHours * 3_600_000;
    const rows = this.db
      .prepare("SELECT * FROM chief_audit_events WHERE created_at_ms >= ? ORDER BY created_at_ms DESC")
      .all(sinceMs) as SqlAuditRow[];

    const byCategory: Record<string, number> = {};
    let llmCalls = 0;
    let llmFailures = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let estimatedCostUsd = 0;
    let proactiveDelivered = 0;
    let proactiveFolded = 0;
    let schedulesFired = 0;
    let workflowSteps = 0;
    let skillInvocations = 0;
    let securityBlocks = 0;

    for (const r of rows) {
      byCategory[r.category] = (byCategory[r.category] || 0) + 1;
      if (r.category === "llm_call") {
        llmCalls += 1;
        if (r.status === "error") llmFailures += 1;
        totalInputTokens += Number(r.input_tokens || 0);
        totalOutputTokens += Number(r.output_tokens || 0);
        estimatedCostUsd += Number(r.estimated_cost_usd || 0);
      } else if (r.category === "proactive_card") {
        if (r.status === "folded") proactiveFolded += 1;
        else if (r.status === "ok") proactiveDelivered += 1;
      } else if (r.category === "schedule") {
        schedulesFired += 1;
      } else if (r.category === "workflow") {
        workflowSteps += 1;
      } else if (r.category === "skill") {
        skillInvocations += 1;
      } else if (r.category === "security" && r.status === "blocked") {
        securityBlocks += 1;
      }
    }

    const recentLimit = Math.max(1, Math.min(50, Math.round(opts?.recentLimit ?? 20)));
    return {
      windowHours,
      sinceMs,
      totalEvents: rows.length,
      byCategory,
      llmCalls,
      llmFailures,
      totalInputTokens,
      totalOutputTokens,
      estimatedCostUsd: Number(estimatedCostUsd.toFixed(5)),
      proactiveDelivered,
      proactiveFolded,
      schedulesFired,
      workflowSteps,
      skillInvocations,
      securityBlocks,
      recentEvents: rows.slice(0, recentLimit).map((r) => this.rowToRecord(r)),
    };
  }

  private rowToRecord(r: SqlAuditRow): ChiefAuditEventRecord {
    let metadata: Record<string, unknown> = {};
    try {
      metadata = JSON.parse(r.metadata_json || "{}");
    } catch {}
    return {
      id: r.id,
      category: r.category as ChiefAuditCategory,
      action: r.action,
      title: r.title,
      summary: r.summary,
      status: (r.status as ChiefAuditEventRecord["status"]) || "ok",
      caller: r.caller,
      provider: r.provider,
      model: r.model,
      inputTokens: Number(r.input_tokens || 0),
      outputTokens: Number(r.output_tokens || 0),
      estimatedCostUsd: Number(r.estimated_cost_usd || 0),
      latencyMs: Number(r.latency_ms || 0),
      metadata,
      createdAtMs: Number(r.created_at_ms || 0),
    };
  }
}
