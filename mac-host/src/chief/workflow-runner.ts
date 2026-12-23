import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Database } from "bun:sqlite";
import type {
  DurableWorkflowStatus,
  DurableWorkflowSummary,
  WorkflowRoutineSummary,
  WorkflowStepSummary,
} from "@oms/shared-protocol";
import type { MailLlmInvoker } from "../mail/mail-triage.js";
import type { ProactiveCard } from "./proactive-engine.js";

export type WorkflowStepKind =
  | "chief_tool"
  | "skill_invoke"
  | "llm_synthesize"
  | "user_approval"
  | "mac_agent"
  | "wait_external";

export interface WorkflowExternalWaitSpec {
  kind: "mac_agent_done" | "mail_reply" | "webhook";
  sessionId?: string;
  sender?: string;
  subjectContains?: string;
  token?: string;
  sinceMs?: number;
}

export interface WorkflowStepInput {
  name: string;
  kind: WorkflowStepKind;
  toolName?: string;
  toolId?: string;
  args?: Record<string, unknown>;
  prompt?: string;
  approvalQuestion?: string;
  backend?: "agy" | "codex";
  /** v5.6: Wait for an external event before advancing to next step (e.g. Mac Agent completion or email reply) */
  waitFor?: WorkflowExternalWaitSpec;
  /** v5.6: Bounded step retry count (0..3) with exponential backoff */
  maxRetries?: number;
  /** v5.6: Step execution timeout in ms (default 60_000) */
  timeoutMs?: number;
  /** v5.6: Fault policy when step exhausts retries */
  onError?: "fail" | "skip" | "ask_user";
}

export interface CreateWorkflowInput {
  title: string;
  goal: string;
  steps: WorkflowStepInput[];
  autoRun?: boolean;
}

export interface DurableWorkflowHooks {
  executeChiefTool?: (
    toolName: string,
    args: Record<string, unknown>
  ) => Promise<{ ok: boolean; spokenSummary: string; markdown?: string; data?: Record<string, unknown>; error?: string }>;
  invokeGatewaySkill?: (
    toolId: string,
    args: Record<string, unknown>,
    opts?: { confirmed?: boolean }
  ) => Promise<{ ok: boolean; spokenSummary: string; markdown?: string; data?: Record<string, unknown>; error?: string }>;
  dispatchMacAgent?: (params: {
    prompt: string;
    titleHint?: string;
    backend?: "codex" | "agy";
  }) => Promise<{ ok: boolean; backend?: string; sessionId?: string; message?: string }>;
  llmInvoker?: MailLlmInvoker;
  deliverCard?: (card: ProactiveCard) => Promise<boolean>;
  sleepMs?: (ms: number) => Promise<void>;
  onLog?: (msg: string) => void;
}

interface SqlWorkflowRow {
  workflow_id: string;
  title: string;
  goal: string;
  status: string;
  current_step_index: number;
  context_json: string;
  external_wait_json?: string | null;
  last_error: string | null;
  created_at_ms: number;
  updated_at_ms: number;
  completed_at_ms: number | null;
}

interface SqlStepRow {
  step_id: string;
  workflow_id: string;
  step_index: number;
  name: string;
  kind: string;
  config_json: string;
  status: string;
  output_json: string | null;
  summary: string;
  started_at_ms: number | null;
  completed_at_ms: number | null;
}

interface SqlRoutineRow {
  routine_id: string;
  name: string;
  description: string;
  steps_json: string;
  created_at_ms: number;
  updated_at_ms: number;
  run_count: number;
}

function interpolateTemplate(raw: string, vars: Record<string, string>): string {
  return String(raw || "").replace(/\{\{([\w.]+)\}\}/g, (_, key: string) => vars[key] ?? "");
}

function interpolateArgs(
  args: Record<string, unknown> | undefined,
  vars: Record<string, string>
): Record<string, unknown> {
  if (!args) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    out[k] = typeof v === "string" ? interpolateTemplate(v, vars) : v;
  }
  return out;
}

/**
 * v5.3 Durable Asynchronous Workflow Engine (`~/.one_more_step/chief/workflows.sqlite`).
 * Persists multi-step personal workflows across `omsd` restarts, supports human-in-the-loop
 * `waiting_user` approval checkpoints via mobile proactive cards, and saves proven flows as reusable routines.
 */
export class DurableWorkflowRunner {
  public readonly dbPath: string;
  private readonly db: Database;
  private readonly hooks: DurableWorkflowHooks;
  private readonly inFlight = new Set<string>();

  constructor(homeDir: string, hooks: DurableWorkflowHooks = {}) {
    const chiefDir = path.join(path.resolve(homeDir), "chief");
    fs.mkdirSync(chiefDir, { recursive: true, mode: 0o700 });
    this.dbPath = path.join(chiefDir, "workflows.sqlite");
    this.hooks = hooks;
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
      CREATE TABLE IF NOT EXISTS workflows (
        workflow_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        goal TEXT NOT NULL,
        status TEXT NOT NULL,
        current_step_index INTEGER NOT NULL DEFAULT 0,
        context_json TEXT NOT NULL DEFAULT '{}',
        external_wait_json TEXT,
        last_error TEXT,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        completed_at_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_wf_status_updated ON workflows(status, updated_at_ms DESC);
      CREATE TABLE IF NOT EXISTS workflow_steps (
        step_id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        step_index INTEGER NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        config_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending',
        output_json TEXT,
        summary TEXT NOT NULL DEFAULT '',
        started_at_ms INTEGER,
        completed_at_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_wf_steps_wf ON workflow_steps(workflow_id, step_index ASC);
      CREATE TABLE IF NOT EXISTS workflow_routines (
        routine_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        steps_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        run_count INTEGER NOT NULL DEFAULT 0
      );
    `);
    // Safe idempotent migration for pre-v5.6 SQLite files
    try {
      this.db.exec(`ALTER TABLE workflows ADD COLUMN external_wait_json TEXT`);
    } catch {}
  }

  public close(): void {
    try {
      this.db.close();
    } catch {}
  }

  private hydrateWorkflow(row: SqlWorkflowRow): DurableWorkflowSummary {
    const stepRows = this.db
      .query(`SELECT * FROM workflow_steps WHERE workflow_id = $id ORDER BY step_index ASC`)
      .all({ $id: row.workflow_id }) as SqlStepRow[];
    const steps: WorkflowStepSummary[] = stepRows.map((s) => ({
      stepId: s.step_id,
      stepIndex: s.step_index,
      name: s.name,
      kind: s.kind as WorkflowStepKind,
      status: s.status as WorkflowStepSummary["status"],
      summary: s.summary || "",
      ...(s.started_at_ms ? { startedAtMs: s.started_at_ms } : {}),
      ...(s.completed_at_ms ? { completedAtMs: s.completed_at_ms } : {}),
    }));
    return {
      workflowId: row.workflow_id,
      title: row.title,
      goal: row.goal,
      status: row.status as DurableWorkflowStatus,
      currentStepIndex: row.current_step_index,
      totalSteps: steps.length,
      steps,
      ...(row.last_error ? { lastError: row.last_error } : {}),
      createdAtMs: row.created_at_ms,
      updatedAtMs: row.updated_at_ms,
      ...(row.completed_at_ms ? { completedAtMs: row.completed_at_ms } : {}),
    };
  }

  public getWorkflow(workflowId: string): DurableWorkflowSummary | null {
    const row = this.db
      .query(`SELECT * FROM workflows WHERE workflow_id = $id LIMIT 1`)
      .get({ $id: workflowId }) as SqlWorkflowRow | null;
    if (!row) return null;
    return this.hydrateWorkflow(row);
  }

  public listWorkflows(limit = 20): DurableWorkflowSummary[] {
    const rows = this.db
      .query(`SELECT * FROM workflows ORDER BY updated_at_ms DESC LIMIT $limit`)
      .all({ $limit: Math.max(1, Math.min(50, limit)) }) as SqlWorkflowRow[];
    return rows.map((r) => this.hydrateWorkflow(r));
  }

  public async createWorkflow(input: CreateWorkflowInput): Promise<DurableWorkflowSummary> {
    const title = String(input.title || "").trim().slice(0, 100);
    const goal = String(input.goal || title).trim().slice(0, 600);
    if (!title) throw new Error("工作流标题不能为空");
    const steps = Array.isArray(input.steps) && input.steps.length > 0 ? input.steps.slice(0, 10) : [];
    if (steps.length === 0) throw new Error("工作流至少需要 1 个步骤");

    const now = Date.now();
    const workflowId = `wf_${crypto.randomBytes(4).toString("hex")}`;

    const tx = this.db.transaction(() => {
      this.db
        .query(
          `INSERT INTO workflows (workflow_id, title, goal, status, current_step_index, context_json, created_at_ms, updated_at_ms)
           VALUES ($id, $title, $goal, 'planning', 0, $ctx, $now, $now)`
        )
        .run({
          $id: workflowId,
          $title: title,
          $goal: goal,
          $ctx: JSON.stringify({ goal }),
          $now: now,
        });

      steps.forEach((st, idx) => {
        const stepId = `${workflowId}_s${idx + 1}`;
        this.db
          .query(
            `INSERT INTO workflow_steps (step_id, workflow_id, step_index, name, kind, config_json, status, summary)
             VALUES ($stepId, $wfId, $idx, $name, $kind, $cfg, 'pending', '')`
          )
          .run({
            $stepId: stepId,
            $wfId: workflowId,
            $idx: idx,
            $name: String(st.name || `步骤 ${idx + 1}`).slice(0, 80),
            $kind: st.kind,
            $cfg: JSON.stringify(st),
          });
      });
    });
    tx();

    if (input.autoRun !== false) {
      return await this.advanceWorkflow(workflowId);
    }
    return this.getWorkflow(workflowId)!;
  }

  public async advanceWorkflow(workflowId: string): Promise<DurableWorkflowSummary> {
    if (this.inFlight.has(workflowId)) {
      return this.getWorkflow(workflowId)!;
    }
    this.inFlight.add(workflowId);
    try {
      while (true) {
        const row = this.db
          .query(`SELECT * FROM workflows WHERE workflow_id = $id LIMIT 1`)
          .get({ $id: workflowId }) as SqlWorkflowRow | null;
        if (!row) throw new Error(`Workflow not found: ${workflowId}`);
        if (["completed", "failed", "cancelled", "waiting_user", "waiting_external"].includes(row.status)) {
          return this.hydrateWorkflow(row);
        }

        const stepRows = this.db
          .query(`SELECT * FROM workflow_steps WHERE workflow_id = $id ORDER BY step_index ASC`)
          .all({ $id: workflowId }) as SqlStepRow[];
        const nextStep = stepRows.find((s) => s.status === "pending" || s.status === "running");
        if (!nextStep) {
          const now = Date.now();
          this.db
            .query(`UPDATE workflows SET status = 'completed', updated_at_ms = $now, completed_at_ms = $now WHERE workflow_id = $id`)
            .run({ $now: now, $id: workflowId });
          const finalWf = this.getWorkflow(workflowId)!;
          await this.emitWorkflowCompletedCard(finalWf);
          return finalWf;
        }

        const now = Date.now();
        this.db
          .query(`UPDATE workflows SET status = 'running', current_step_index = $idx, updated_at_ms = $now WHERE workflow_id = $id`)
          .run({ $idx: nextStep.step_index, $now: now, $id: workflowId });
        this.db
          .query(`UPDATE workflow_steps SET status = 'running', started_at_ms = COALESCE(started_at_ms, $now) WHERE step_id = $sid`)
          .run({ $now: now, $sid: nextStep.step_id });

        const cfg = JSON.parse(nextStep.config_json || "{}") as WorkflowStepInput;
        const completedBefore = stepRows.filter((s) => s.status === "completed");
        const prevStep = completedBefore[completedBefore.length - 1];
        const allPrevSummary = completedBefore.map((s) => `[${s.name}] ${s.summary}`).join("\n");
        const vars: Record<string, string> = {
          goal: row.goal,
          title: row.title,
          "prev.summary": prevStep?.summary || "",
          "all.summary": allPrevSummary,
        };

        // Human-in-the-loop approval checkpoint
        if (nextStep.kind === "user_approval") {
          const question = interpolateTemplate(
            cfg.approvalQuestion || cfg.prompt || `请确认是否继续执行下一步？`,
            vars
          );
          const pausedAt = Date.now();
          this.db
            .query(`UPDATE workflow_steps SET status = 'waiting_user', summary = $sum WHERE step_id = $sid`)
            .run({ $sum: question.slice(0, 260), $sid: nextStep.step_id });
          this.db
            .query(`UPDATE workflows SET status = 'waiting_user', updated_at_ms = $now WHERE workflow_id = $id`)
            .run({ $now: pausedAt, $id: workflowId });

          const pausedWf = this.getWorkflow(workflowId)!;
          await this.emitApprovalCheckpointCard(pausedWf, nextStep.step_index, question, allPrevSummary);
          return pausedWf;
        }

        // v5.6: Standalone event-driven wait step (`wait_external`)
        if (nextStep.kind === "wait_external") {
          const waitSpec: WorkflowExternalWaitSpec = {
            ...(cfg.waitFor || { kind: "webhook" }),
            sinceMs: cfg.waitFor?.sinceMs || Date.now(),
          };
          const waitLabel =
            waitSpec.kind === "mac_agent_done"
              ? `等待 Mac Agent 会话完成 (${waitSpec.sessionId || "任意匹配"})`
              : waitSpec.kind === "mail_reply"
                ? `等待邮件回复 (${waitSpec.sender || waitSpec.subjectContains || "匹配邮件"})`
                : `等待外部触发 (${waitSpec.token || workflowId})`;
          const pausedAt = Date.now();
          this.db
            .query(`UPDATE workflow_steps SET status = 'waiting_external', summary = $sum WHERE step_id = $sid`)
            .run({ $sum: waitLabel.slice(0, 260), $sid: nextStep.step_id });
          this.db
            .query(`UPDATE workflows SET status = 'waiting_external', external_wait_json = $wait, updated_at_ms = $now WHERE workflow_id = $id`)
            .run({ $wait: JSON.stringify(waitSpec), $now: pausedAt, $id: workflowId });
          return this.getWorkflow(workflowId)!;
        }

        const maxRetries = Math.max(0, Math.min(3, Math.round(cfg.maxRetries ?? 0)));
        const timeoutMs = Math.max(1000, Math.min(300_000, Math.round(cfg.timeoutMs ?? 60_000)));
        const sleepFn = this.hooks.sleepMs || ((ms: number) => new Promise((r) => setTimeout(r, ms)));

        const runWithTimeout = async <T>(fn: () => Promise<T>): Promise<T> => {
          let timer: ReturnType<typeof setTimeout> | null = null;
          try {
            return await Promise.race([
              fn(),
              new Promise<T>((_, reject) => {
                timer = setTimeout(() => reject(new Error(`步骤超时 (${timeoutMs}ms)`)), timeoutMs);
              }),
            ]);
          } finally {
            if (timer) clearTimeout(timer);
          }
        };

        try {
          let stepSummary = "";
          let stepOutput: Record<string, unknown> = {};
          let externalWaitAfterDispatch: WorkflowExternalWaitSpec | null = null;
          let lastAttemptErr: any = null;

          for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
              if (nextStep.kind === "chief_tool") {
                if (!this.hooks.executeChiefTool) throw new Error("executeChiefTool not available");
                const toolName = String(cfg.toolName || "").trim();
                const args = interpolateArgs(cfg.args, vars);
                const res = await runWithTimeout(() => this.hooks.executeChiefTool!(toolName, args));
                if (!res.ok) throw new Error(res.error || res.spokenSummary || `${toolName} failed`);
                stepSummary = res.markdown || res.spokenSummary;
                stepOutput = { spokenSummary: res.spokenSummary, data: res.data };
              } else if (nextStep.kind === "skill_invoke") {
                if (!this.hooks.invokeGatewaySkill) throw new Error("invokeGatewaySkill not available");
                const toolId = String(cfg.toolId || cfg.toolName || "").trim();
                const args = interpolateArgs(cfg.args, vars);
                const res = await runWithTimeout(() =>
                  this.hooks.invokeGatewaySkill!(toolId, args, { confirmed: Boolean(args.confirmed) })
                );
                if (!res.ok) throw new Error(res.error || res.spokenSummary || `${toolId} failed`);
                stepSummary = res.markdown || res.spokenSummary;
                stepOutput = { spokenSummary: res.spokenSummary, data: res.data };
              } else if (nextStep.kind === "llm_synthesize") {
                const prompt = interpolateTemplate(
                  cfg.prompt || `基于以下前置步骤结果，围绕目标「${row.goal}」整理一份精炼结论：\n${allPrevSummary}`,
                  vars
                );
                const llmOut = this.hooks.llmInvoker
                  ? await runWithTimeout(() =>
                      this.hooks.llmInvoker!(`${prompt}\n\n前置产出：\n${allPrevSummary.slice(0, 2200)}`).catch(() => null)
                    )
                  : null;
                stepSummary =
                  llmOut?.trim() ||
                  (allPrevSummary ? `已完成阶段整理：\n${allPrevSummary.slice(0, 400)}` : `已完成步骤「${nextStep.name}」`);
                stepOutput = { synthesizedBy: llmOut ? "llm" : "fallback" };
              } else if (nextStep.kind === "mac_agent") {
                if (!this.hooks.dispatchMacAgent) throw new Error("dispatchMacAgent not available");
                const prompt = interpolateTemplate(cfg.prompt || `${row.goal}\n${allPrevSummary}`, vars);
                const res = await runWithTimeout(() =>
                  this.hooks.dispatchMacAgent!({
                    prompt,
                    titleHint: `${row.title} · ${nextStep.name}`.slice(0, 40),
                    backend: cfg.backend,
                  })
                );
                if (!res.ok) throw new Error(res.message || "dispatchMacAgent failed");
                stepSummary = `已派发 Mac Agent (${res.backend || "auto"} / ${res.sessionId || "ok"})`;
                stepOutput = { ...res };
                if (cfg.waitFor?.kind === "mac_agent_done") {
                  externalWaitAfterDispatch = {
                    kind: "mac_agent_done",
                    sessionId: res.sessionId || cfg.waitFor.sessionId,
                    sinceMs: Date.now(),
                  };
                }
              }
              lastAttemptErr = null;
              break;
            } catch (attemptErr: any) {
              lastAttemptErr = attemptErr;
              if (attempt < maxRetries) {
                const backoffMs = Math.min(8000, 400 * Math.pow(2, attempt));
                await sleepFn(backoffMs);
              }
            }
          }

          if (lastAttemptErr) {
            throw lastAttemptErr;
          }

          if (externalWaitAfterDispatch) {
            const pausedAt = Date.now();
            this.db
              .query(`UPDATE workflow_steps SET status = 'waiting_external', summary = $sum, output_json = $out WHERE step_id = $sid`)
              .run({
                $sum: `${stepSummary} · 等待完成后自动续跑`.slice(0, 800),
                $out: JSON.stringify(stepOutput).slice(0, 4000),
                $sid: nextStep.step_id,
              });
            this.db
              .query(`UPDATE workflows SET status = 'waiting_external', external_wait_json = $wait, updated_at_ms = $now WHERE workflow_id = $id`)
              .run({ $wait: JSON.stringify(externalWaitAfterDispatch), $now: pausedAt, $id: workflowId });
            return this.getWorkflow(workflowId)!;
          }

          const doneMs = Date.now();
          this.db
            .query(
              `UPDATE workflow_steps SET status = 'completed', summary = $sum, output_json = $out, completed_at_ms = $now WHERE step_id = $sid`
            )
            .run({
              $sum: stepSummary.slice(0, 800),
              $out: JSON.stringify(stepOutput).slice(0, 4000),
              $now: doneMs,
              $sid: nextStep.step_id,
            });
          this.db
            .query(`UPDATE workflows SET updated_at_ms = $now WHERE workflow_id = $id`)
            .run({ $now: doneMs, $id: workflowId });
        } catch (err: any) {
          const errMsg = err?.message || String(err);
          const failMs = Date.now();
          if (cfg.onError === "skip") {
            this.db
              .query(`UPDATE workflow_steps SET status = 'completed', summary = $sum, completed_at_ms = $now WHERE step_id = $sid`)
              .run({ $sum: `已跳过失败步骤 (${errMsg.slice(0, 140)})`, $now: failMs, $sid: nextStep.step_id });
            this.db
              .query(`UPDATE workflows SET updated_at_ms = $now WHERE workflow_id = $id`)
              .run({ $now: failMs, $id: workflowId });
            continue;
          }
          if (cfg.onError === "ask_user") {
            const q = `步骤「${nextStep.name}」执行失败（${errMsg.slice(0, 120)}），是否跳过该步并继续后续流程？`;
            this.db
              .query(`UPDATE workflow_steps SET status = 'waiting_user', summary = $sum WHERE step_id = $sid`)
              .run({ $sum: q.slice(0, 260), $sid: nextStep.step_id });
            this.db
              .query(`UPDATE workflows SET status = 'waiting_user', last_error = $err, updated_at_ms = $now WHERE workflow_id = $id`)
              .run({ $err: errMsg.slice(0, 240), $now: failMs, $id: workflowId });
            const pausedWf = this.getWorkflow(workflowId)!;
            await this.emitApprovalCheckpointCard(pausedWf, nextStep.step_index, q, allPrevSummary);
            return pausedWf;
          }
          this.db
            .query(`UPDATE workflow_steps SET status = 'failed', summary = $sum, completed_at_ms = $now WHERE step_id = $sid`)
            .run({ $sum: `失败: ${errMsg.slice(0, 200)}`, $now: failMs, $sid: nextStep.step_id });
          this.db
            .query(`UPDATE workflows SET status = 'failed', last_error = $err, updated_at_ms = $now WHERE workflow_id = $id`)
            .run({ $err: errMsg.slice(0, 240), $now: failMs, $id: workflowId });
          this.hooks.onLog?.(`[workflow] ${workflowId} failed at step ${nextStep.step_index}: ${errMsg}`);
          return this.getWorkflow(workflowId)!;
        }
      }
    } finally {
      this.inFlight.delete(workflowId);
    }
  }

  public async approveCheckpoint(workflowId: string, decisionNote?: string): Promise<DurableWorkflowSummary> {
    const row = this.db
      .query(`SELECT * FROM workflows WHERE workflow_id = $id LIMIT 1`)
      .get({ $id: workflowId }) as SqlWorkflowRow | null;
    if (!row) throw new Error(`未找到工作流 ${workflowId}`);
    if (row.status !== "waiting_user") {
      return this.hydrateWorkflow(row);
    }
    const waitingStep = this.db
      .query(`SELECT * FROM workflow_steps WHERE workflow_id = $id AND status = 'waiting_user' ORDER BY step_index ASC LIMIT 1`)
      .get({ $id: workflowId }) as SqlStepRow | null;
    const now = Date.now();
    if (waitingStep) {
      const note = String(decisionNote || "用户已批准继续").trim();
      this.db
        .query(`UPDATE workflow_steps SET status = 'completed', summary = $sum, completed_at_ms = $now WHERE step_id = $sid`)
        .run({ $sum: note.slice(0, 240), $now: now, $sid: waitingStep.step_id });
    }
    this.db
      .query(`UPDATE workflows SET status = 'running', updated_at_ms = $now WHERE workflow_id = $id`)
      .run({ $now: now, $id: workflowId });
    return await this.advanceWorkflow(workflowId);
  }

  public cancelWorkflow(workflowId: string, reason = "用户已取消"): DurableWorkflowSummary | null {
    const row = this.db
      .query(`SELECT * FROM workflows WHERE workflow_id = $id LIMIT 1`)
      .get({ $id: workflowId }) as SqlWorkflowRow | null;
    if (!row) return null;
    const now = Date.now();
    this.db
      .query(`UPDATE workflows SET status = 'cancelled', last_error = $reason, updated_at_ms = $now WHERE workflow_id = $id`)
      .run({ $reason: reason.slice(0, 160), $now: now, $id: workflowId });
    this.db
      .query(`UPDATE workflow_steps SET status = 'skipped' WHERE workflow_id = $id AND status IN ('pending', 'waiting_user', 'waiting_external')`)
      .run({ $id: workflowId });
    this.db
      .query(`UPDATE workflows SET external_wait_json = NULL WHERE workflow_id = $id`)
      .run({ $id: workflowId });
    return this.getWorkflow(workflowId);
  }

  private async resumeExternalWorkflow(
    workflowId: string,
    summary: string,
    output: Record<string, unknown>
  ): Promise<DurableWorkflowSummary> {
    const waitingStep = this.db
      .query(
        `SELECT * FROM workflow_steps WHERE workflow_id = $id AND status = 'waiting_external' ORDER BY step_index ASC LIMIT 1`
      )
      .get({ $id: workflowId }) as SqlStepRow | null;
    const now = Date.now();
    if (waitingStep) {
      this.db
        .query(
          `UPDATE workflow_steps SET status = 'completed', summary = $sum, output_json = $out, completed_at_ms = $now WHERE step_id = $sid`
        )
        .run({
          $sum: summary.slice(0, 800),
          $out: JSON.stringify(output).slice(0, 4000),
          $now: now,
          $sid: waitingStep.step_id,
        });
    }
    this.db
      .query(
        `UPDATE workflows SET status = 'running', external_wait_json = NULL, updated_at_ms = $now WHERE workflow_id = $id`
      )
      .run({ $now: now, $id: workflowId });
    return await this.advanceWorkflow(workflowId);
  }

  /**
   * v5.6 Event-Driven Resume: wakes `waiting_external` workflows waiting on a Mac Agent session completion.
   */
  public async onExternalMacAgentCompleted(evt: {
    sessionId: string;
    status: string;
    summary?: string;
    title?: string;
  }): Promise<DurableWorkflowSummary[]> {
    const rows = this.db
      .query(`SELECT workflow_id, external_wait_json FROM workflows WHERE status = 'waiting_external'`)
      .all() as Array<{ workflow_id: string; external_wait_json: string | null }>;
    const resumed: DurableWorkflowSummary[] = [];
    for (const r of rows) {
      if (!r.external_wait_json) continue;
      let spec: WorkflowExternalWaitSpec | null = null;
      try {
        spec = JSON.parse(r.external_wait_json);
      } catch {}
      if (!spec || spec.kind !== "mac_agent_done") continue;
      if (spec.sessionId && spec.sessionId !== evt.sessionId) continue;
      const sum = `Mac Agent (${evt.sessionId}) 已${evt.status}${evt.summary ? `：${evt.summary}` : ""}`;
      const wf = await this.resumeExternalWorkflow(r.workflow_id, sum, { event: "mac_agent_done", ...evt });
      resumed.push(wf);
    }
    return resumed;
  }

  /**
   * v5.6 Event-Driven Resume: wakes `waiting_external` workflows waiting on an incoming email reply.
   */
  public async onExternalMailArrived(mail: {
    mailId?: string;
    fromEmail: string;
    fromName?: string;
    subject: string;
    snippet?: string;
    dateMs?: number;
  }): Promise<DurableWorkflowSummary[]> {
    const rows = this.db
      .query(`SELECT workflow_id, external_wait_json FROM workflows WHERE status = 'waiting_external'`)
      .all() as Array<{ workflow_id: string; external_wait_json: string | null }>;
    const resumed: DurableWorkflowSummary[] = [];
    const fromAll = `${mail.fromName || ""} ${mail.fromEmail || ""}`.toLowerCase();
    const subjLow = String(mail.subject || "").toLowerCase();
    for (const r of rows) {
      if (!r.external_wait_json) continue;
      let spec: WorkflowExternalWaitSpec | null = null;
      try {
        spec = JSON.parse(r.external_wait_json);
      } catch {}
      if (!spec || spec.kind !== "mail_reply") continue;
      if (spec.sinceMs && mail.dateMs && mail.dateMs < spec.sinceMs) continue;
      if (spec.sender && !fromAll.includes(spec.sender.toLowerCase())) continue;
      if (spec.subjectContains && !subjLow.includes(spec.subjectContains.toLowerCase())) continue;
      const sum = `收到回信（${mail.fromName || mail.fromEmail}）：${mail.subject}${mail.snippet ? ` — ${mail.snippet.slice(0, 120)}` : ""}`;
      const wf = await this.resumeExternalWorkflow(r.workflow_id, sum, { event: "mail_reply", ...mail });
      resumed.push(wf);
    }
    return resumed;
  }

  /**
   * v5.6 Event-Driven Resume: wakes `waiting_external` workflows waiting on a matching webhook token.
   */
  public async onExternalWebhook(evt: {
    token: string;
    summary?: string;
    payload?: Record<string, unknown>;
  }): Promise<DurableWorkflowSummary[]> {
    const cleanTok = String(evt.token || "").trim();
    if (!cleanTok) return [];
    const rows = this.db
      .query(`SELECT workflow_id, external_wait_json FROM workflows WHERE status = 'waiting_external'`)
      .all() as Array<{ workflow_id: string; external_wait_json: string | null }>;
    const resumed: DurableWorkflowSummary[] = [];
    for (const r of rows) {
      if (!r.external_wait_json) continue;
      let spec: WorkflowExternalWaitSpec | null = null;
      try {
        spec = JSON.parse(r.external_wait_json);
      } catch {}
      if (!spec || spec.kind !== "webhook") continue;
      const expected = spec.token || r.workflow_id;
      if (expected !== cleanTok) continue;
      const sum = evt.summary || `外部事件触发 (${cleanTok})`;
      const wf = await this.resumeExternalWorkflow(r.workflow_id, sum, { event: "webhook", payload: evt.payload || {} });
      resumed.push(wf);
    }
    return resumed;
  }

  /**
   * Resumes any `running` or `planning` workflows interrupted by an `omsd` restart.
   * (`waiting_user` checkpoints stay paused safely waiting for explicit user approval.)
   */
  public async resumePendingWorkflows(): Promise<number> {
    const rows = this.db
      .query(`SELECT workflow_id FROM workflows WHERE status IN ('running', 'planning') ORDER BY updated_at_ms ASC LIMIT 10`)
      .all() as Array<{ workflow_id: string }>;
    let resumed = 0;
    for (const r of rows) {
      try {
        await this.advanceWorkflow(r.workflow_id);
        resumed += 1;
      } catch (err: any) {
        this.hooks.onLog?.(`[workflow] resume ${r.workflow_id} failed: ${err?.message || err}`);
      }
    }
    return resumed;
  }

  public saveAsRoutine(workflowId: string, name?: string, description?: string): WorkflowRoutineSummary {
    const wf = this.getWorkflow(workflowId);
    if (!wf) throw new Error(`未找到工作流 ${workflowId}`);
    const stepRows = this.db
      .query(`SELECT config_json FROM workflow_steps WHERE workflow_id = $id ORDER BY step_index ASC`)
      .all({ $id: workflowId }) as Array<{ config_json: string }>;
    const steps = stepRows.map((r) => JSON.parse(r.config_json));
    const routineId = `rtn_${crypto.randomBytes(4).toString("hex")}`;
    const now = Date.now();
    const finalName = String(name || wf.title).trim().slice(0, 80);
    const finalDesc = String(description || wf.goal).trim().slice(0, 200);
    this.db
      .query(
        `INSERT INTO workflow_routines (routine_id, name, description, steps_json, created_at_ms, updated_at_ms, run_count)
         VALUES ($id, $name, $desc, $steps, $now, $now, 0)`
      )
      .run({
        $id: routineId,
        $name: finalName,
        $desc: finalDesc,
        $steps: JSON.stringify(steps),
        $now: now,
      });
    return {
      routineId,
      name: finalName,
      description: finalDesc,
      stepCount: steps.length,
      runCount: 0,
      updatedAtMs: now,
    };
  }

  public listRoutines(limit = 20): WorkflowRoutineSummary[] {
    const rows = this.db
      .query(`SELECT * FROM workflow_routines ORDER BY run_count DESC, updated_at_ms DESC LIMIT $limit`)
      .all({ $limit: Math.max(1, Math.min(50, limit)) }) as SqlRoutineRow[];
    return rows.map((r) => {
      let stepCount = 0;
      try {
        stepCount = JSON.parse(r.steps_json).length;
      } catch {}
      return {
        routineId: r.routine_id,
        name: r.name,
        description: r.description,
        stepCount,
        runCount: r.run_count,
        updatedAtMs: r.updated_at_ms,
      };
    });
  }

  public async startFromRoutine(routineId: string, goalOverride?: string): Promise<DurableWorkflowSummary> {
    const row = this.db
      .query(`SELECT * FROM workflow_routines WHERE routine_id = $id LIMIT 1`)
      .get({ $id: routineId }) as SqlRoutineRow | null;
    if (!row) throw new Error(`未找到常用流程模板 ${routineId}`);
    const steps = JSON.parse(row.steps_json) as WorkflowStepInput[];
    this.db
      .query(`UPDATE workflow_routines SET run_count = run_count + 1, updated_at_ms = $now WHERE routine_id = $id`)
      .run({ $now: Date.now(), $id: routineId });
    return await this.createWorkflow({
      title: row.name,
      goal: goalOverride?.trim() || row.description || row.name,
      steps,
      autoRun: true,
    });
  }

  private async emitApprovalCheckpointCard(
    wf: DurableWorkflowSummary,
    stepIdx: number,
    question: string,
    prevSummary: string
  ): Promise<void> {
    if (!this.hooks.deliverCard) return;
    const cardId = `workflow:ckpt:${wf.workflowId}:s${stepIdx}`;
    const card: ProactiveCard = {
      cardId,
      kind: "workflow_checkpoint",
      title: `🧩 工作流待拍板：${wf.title.slice(0, 30)}`,
      subtitle: `进度 ${stepIdx + 1}/${wf.totalSteps} · 等待你的确认`,
      assistantMarkdown: [
        `持久化工作流 **「${wf.title}」** 已推进到第 **${stepIdx + 1}/${wf.totalSteps}** 步，等你拍板继续：`,
        ...(prevSummary ? ["", "**前置步骤产出**：", prevSummary.slice(0, 360)] : []),
        "",
        `**待确认事项**：${question}`,
      ].join("\n"),
      notificationTitle: `🧩 工作流待确认 · ${wf.title.slice(0, 26)}`,
      notificationBody: question.slice(0, 90),
      actions: [
        {
          id: "wf_approve",
          label: "批准继续",
          style: "primary",
          mode: "chief_tool",
          toolName: "chief_workflow_manage",
          toolArgs: { action: "approve", workflowId: wf.workflowId },
          resolvedLabel: "已批准继续",
        },
        {
          id: "wf_cancel",
          label: "取消流程",
          style: "ghost",
          mode: "chief_tool",
          toolName: "chief_workflow_manage",
          toolArgs: { action: "cancel", workflowId: wf.workflowId },
          resolvedLabel: "已取消",
        },
        {
          id: "wf_discuss",
          label: "补充意见",
          style: "secondary",
          mode: "chat_prompt",
          prompt: `关于工作流 ${wf.workflowId}（「${wf.title}」），我想先调整一下方案再决定是否批准继续。`,
        },
      ],
      priority: "urgent",
      respectQuietHours: false,
      createdAtMs: Date.now(),
      metadata: {
        workflowId: wf.workflowId,
        stepIndex: stepIdx,
        totalSteps: wf.totalSteps,
        status: wf.status,
      },
    };
    await this.hooks.deliverCard(card).catch(() => false);
  }

  private async emitWorkflowCompletedCard(wf: DurableWorkflowSummary): Promise<void> {
    if (!this.hooks.deliverCard) return;
    const cardId = `workflow:done:${wf.workflowId}`;
    const stepLines = wf.steps.map((s, i) => `${i + 1}. **${s.name}**：${s.summary.slice(0, 90)}`);
    const card: ProactiveCard = {
      cardId,
      kind: "workflow_checkpoint",
      title: `✅ 工作流已完成：${wf.title.slice(0, 30)}`,
      subtitle: `全部 ${wf.totalSteps} 步已闭环`,
      assistantMarkdown: [
        `个人工作流 **「${wf.title}」** 已全部执行完成：`,
        "",
        ...stepLines,
        "",
        "如果这套流程以后还会常用，可以一键另存为个人模板。",
      ].join("\n"),
      notificationTitle: `✅ 工作流完成 · ${wf.title.slice(0, 28)}`,
      notificationBody: `全部 ${wf.totalSteps} 步已完成，点击查看产出或另存模板`,
      actions: [
        {
          id: "wf_save_routine",
          label: "另存为常用模板",
          style: "primary",
          mode: "chief_tool",
          toolName: "chief_workflow_manage",
          toolArgs: { action: "save_routine", workflowId: wf.workflowId, routineName: wf.title },
          resolvedLabel: "已存为常用模板",
        },
        {
          id: "wf_dismiss",
          label: "知道了",
          style: "ghost",
          mode: "chief_tool",
          toolName: "chief_proactive_dismiss",
          toolArgs: { cardId },
          resolvedLabel: "已阅",
        },
      ],
      priority: "normal",
      respectQuietHours: true,
      createdAtMs: Date.now(),
      metadata: { workflowId: wf.workflowId, status: wf.status },
    };
    await this.hooks.deliverCard(card).catch(() => false);
  }

  public buildTestCard(nowMs = Date.now()): ProactiveCard {
    const suffix = String(nowMs).slice(-6);
    const active = this.listWorkflows(5).find((w) => w.status === "waiting_user");
    if (active) {
      return {
        cardId: `workflow:test:${suffix}`,
        kind: "workflow_checkpoint",
        title: `🧩 工作流待拍板：${active.title.slice(0, 30)}`,
        subtitle: `进度 ${active.currentStepIndex + 1}/${active.totalSteps} · 等待确认`,
        assistantMarkdown: `当前有一条持久化工作流 **「${active.title}」**（\`${active.workflowId}\`）正在等待你的拍板确认。`,
        notificationTitle: `🧩 工作流待确认 · ${active.title.slice(0, 26)}`,
        notificationBody: "点击即可批准继续或取消",
        actions: [
          {
            id: "wf_approve",
            label: "批准继续",
            style: "primary",
            mode: "chief_tool",
            toolName: "chief_workflow_manage",
            toolArgs: { action: "approve", workflowId: active.workflowId },
            resolvedLabel: "已批准继续",
          },
          {
            id: "wf_cancel",
            label: "取消流程",
            style: "ghost",
            mode: "chief_tool",
            toolName: "chief_workflow_manage",
            toolArgs: { action: "cancel", workflowId: active.workflowId },
            resolvedLabel: "已取消",
          },
        ],
        priority: "normal",
        respectQuietHours: false,
        createdAtMs: nowMs,
        metadata: { workflowId: active.workflowId, status: active.status },
      };
    }
    return {
      cardId: `workflow:test:${suffix}`,
      kind: "workflow_checkpoint",
      title: "🧩 持久化工作流引擎已就绪（演示）",
      subtitle: "三层执行架构 · 断点可续跑",
      assistantMarkdown: [
        "现在你可以把复杂的多步事务直接托管给 Mac 持久化工作流引擎，例如：",
        "- **第 1 步**：拉取邮件/日程或按需调用本机 Skill 收集资料；",
        "- **第 2 步**：整理方案并推送审批卡等你拍板（`omsd` 重启不丢断点）；",
        "- **第 3 步**：你点「批准继续」后自动执行后续步骤，并支持一键另存为常用模板。",
      ].join("\n"),
      notificationTitle: "🧩 持久化工作流测试卡片",
      notificationBody: "支持跨重启断点续跑、审批拍板与个人常用模板沉淀",
      actions: [
        {
          id: "wf_try",
          label: "新建一条工作流",
          style: "primary",
          mode: "chat_prompt",
          prompt: "帮我建一个两步个人工作流：先汇总今天的重点邮件与日程，再发一张审批卡等我确认后再整理成今日行动清单。",
        },
        {
          id: "wf_dismiss",
          label: "知道了",
          style: "ghost",
          mode: "chief_tool",
          toolName: "chief_proactive_dismiss",
          toolArgs: { cardId: `workflow:test:${suffix}` },
          resolvedLabel: "已阅",
        },
      ],
      priority: "normal",
      respectQuietHours: false,
      createdAtMs: nowMs,
    };
  }
}
