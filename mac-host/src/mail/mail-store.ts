import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Database } from "bun:sqlite";
import {
  DEFAULT_MAIL_SECRETARY_CONFIG,
  type MailAccountConfig,
  type MailActionItem,
  type MailAddress,
  type MailAttachmentMeta,
  type MailBriefCounts,
  type MailBriefingRecord,
  type MailCategory,
  type MailDraftRecord,
  type MailSecretaryConfig,
  type MailSyncCursor,
  type MailTriageResult,
  type ParsedIncomingMail,
  type StoredMailRecord,
} from "./mail-types.js";

interface EncryptedEnvelopeV1 {
  v: 1;
  alg: "aes-256-gcm";
  ivHex: string;
  tagHex: string;
  ciphertextB64: string;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeAtomicSecureFile(targetPath: string, content: string): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(tmpPath, 0o600);
  } catch {}
  fs.renameSync(tmpPath, targetPath);
}

export class MailStore {
  private readonly homeDir: string;
  private readonly keyPath: string;
  private readonly accountsPath: string;
  private readonly configPath: string;
  private readonly dbPath: string;
  private readonly db: Database;

  constructor(homeDir: string) {
    this.homeDir = path.resolve(homeDir);
    fs.mkdirSync(this.homeDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(this.homeDir, "keystore"), { recursive: true, mode: 0o700 });

    this.keyPath = path.join(this.homeDir, "keystore", "mail_secret.key");
    this.accountsPath = path.join(this.homeDir, "mail-accounts.enc.json");
    this.configPath = path.join(this.homeDir, "mail-config.json");
    this.dbPath = path.join(this.homeDir, "mail-secretary.sqlite");

    this.db = new Database(this.dbPath, { create: true });
    try {
      fs.chmodSync(this.dbPath, 0o600);
    } catch {}
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.initSchema();
  }

  public close(): void {
    try {
      this.db.close();
    } catch {}
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mail_sync_cursors (
        account_id TEXT NOT NULL,
        mailbox TEXT NOT NULL,
        uid_validity TEXT NOT NULL,
        last_uid INTEGER NOT NULL DEFAULT 0,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (account_id, mailbox)
      );

      CREATE TABLE IF NOT EXISTS mail_messages (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        account_email TEXT NOT NULL,
        mailbox TEXT NOT NULL,
        uid INTEGER NOT NULL,
        message_id TEXT NOT NULL,
        from_name TEXT NOT NULL,
        from_email TEXT NOT NULL,
        to_json TEXT NOT NULL,
        cc_json TEXT NOT NULL,
        subject TEXT NOT NULL,
        date_ms INTEGER NOT NULL,
        snippet TEXT NOT NULL,
        text_body TEXT NOT NULL,
        attachments_json TEXT NOT NULL,
        headers_json TEXT NOT NULL,
        category TEXT NOT NULL,
        score INTEGER NOT NULL,
        one_line_summary TEXT NOT NULL,
        key_points_json TEXT NOT NULL,
        action_items_json TEXT NOT NULL,
        needs_reply INTEGER NOT NULL DEFAULT 0,
        suggested_reply TEXT,
        rule_matched TEXT,
        triage_engine TEXT NOT NULL,
        is_read_remote INTEGER NOT NULL DEFAULT 0,
        archived_remote INTEGER NOT NULL DEFAULT 0,
        notified_urgent INTEGER NOT NULL DEFAULT 0,
        commitment_synced INTEGER NOT NULL DEFAULT 0,
        briefed_at_ms INTEGER,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        UNIQUE (account_id, mailbox, uid)
      );

      CREATE INDEX IF NOT EXISTS idx_mail_messages_date ON mail_messages(date_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_mail_messages_cat_arch ON mail_messages(category, archived_remote, date_ms DESC);

      CREATE TABLE IF NOT EXISTS mail_drafts (
        draft_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        reply_to_mail_id TEXT,
        to_json TEXT NOT NULL,
        cc_json TEXT NOT NULL,
        subject TEXT NOT NULL,
        body_text TEXT NOT NULL,
        in_reply_to TEXT,
        status TEXT NOT NULL DEFAULT 'draft',
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        sent_at_ms INTEGER,
        sent_message_id TEXT
      );

      CREATE TABLE IF NOT EXISTS mail_briefings (
        brief_id TEXT PRIMARY KEY,
        slot_key TEXT NOT NULL,
        generated_at_ms INTEGER NOT NULL,
        markdown TEXT NOT NULL,
        tts_script TEXT NOT NULL,
        counts_json TEXT NOT NULL,
        pushed_to_phone INTEGER NOT NULL DEFAULT 0,
        tts_played INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_mail_briefings_slot ON mail_briefings(slot_key, generated_at_ms DESC);
    `);
  }

  private loadOrCreateKey(): Buffer {
    if (fs.existsSync(this.keyPath)) {
      const hex = fs.readFileSync(this.keyPath, "utf8").trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        return Buffer.from(hex, "hex");
      }
    }
    const key = crypto.randomBytes(32);
    writeAtomicSecureFile(this.keyPath, key.toString("hex") + "\n");
    return key;
  }

  private encryptJson(value: unknown): string {
    const key = this.loadOrCreateKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const plain = Buffer.from(JSON.stringify(value), "utf8");
    const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const env: EncryptedEnvelopeV1 = {
      v: 1,
      alg: "aes-256-gcm",
      ivHex: iv.toString("hex"),
      tagHex: tag.toString("hex"),
      ciphertextB64: enc.toString("base64"),
    };
    return JSON.stringify(env, null, 2) + "\n";
  }

  private decryptJson<T>(raw: string, fallback: T): T {
    try {
      const env = JSON.parse(raw) as EncryptedEnvelopeV1;
      if (env?.v !== 1 || env.alg !== "aes-256-gcm") return fallback;
      const key = this.loadOrCreateKey();
      const iv = Buffer.from(env.ivHex, "hex");
      const tag = Buffer.from(env.tagHex, "hex");
      const ct = Buffer.from(env.ciphertextB64, "base64");
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
      return JSON.parse(plain) as T;
    } catch {
      return fallback;
    }
  }

  // ===== Accounts (Encrypted at rest) =====

  public listAccounts(): MailAccountConfig[] {
    if (!fs.existsSync(this.accountsPath)) return [];
    const raw = fs.readFileSync(this.accountsPath, "utf8");
    const parsed = this.decryptJson<MailAccountConfig[]>(raw, []);
    return Array.isArray(parsed) ? parsed : [];
  }

  public getAccount(idOrEmail: string): MailAccountConfig | null {
    const needle = String(idOrEmail || "").trim().toLowerCase();
    if (!needle) return null;
    return (
      this.listAccounts().find(
        (a) => a.id.toLowerCase() === needle || a.email.toLowerCase() === needle
      ) || null
    );
  }

  public saveAccounts(accounts: MailAccountConfig[]): void {
    writeAtomicSecureFile(this.accountsPath, this.encryptJson(accounts));
  }

  public upsertAccount(account: MailAccountConfig): MailAccountConfig {
    const all = this.listAccounts();
    const idx = all.findIndex(
      (a) => a.id === account.id || a.email.toLowerCase() === account.email.toLowerCase()
    );
    if (idx >= 0) {
      all[idx] = { ...all[idx], ...account, updatedAtMs: Date.now() };
      this.saveAccounts(all);
      return all[idx];
    }
    all.push(account);
    this.saveAccounts(all);
    return account;
  }

  public removeAccount(idOrEmail: string): boolean {
    const needle = String(idOrEmail || "").trim().toLowerCase();
    const all = this.listAccounts();
    const target = all.find(
      (a) => a.id.toLowerCase() === needle || a.email.toLowerCase() === needle
    );
    if (!target) return false;
    this.saveAccounts(all.filter((a) => a.id !== target.id));
    this.db.query("DELETE FROM mail_sync_cursors WHERE account_id = ?").run(target.id);
    return true;
  }

  public updateAccountSyncStatus(accountId: string, patch: { lastSyncAtMs?: number; lastError?: string }): void {
    const all = this.listAccounts();
    const idx = all.findIndex((a) => a.id === accountId);
    if (idx < 0) return;
    all[idx] = {
      ...all[idx],
      ...(patch.lastSyncAtMs !== undefined ? { lastSyncAtMs: patch.lastSyncAtMs } : {}),
      lastError: patch.lastError,
      updatedAtMs: Date.now(),
    };
    this.saveAccounts(all);
  }

  // ===== Config =====

  public getConfig(): MailSecretaryConfig {
    if (!fs.existsSync(this.configPath)) {
      return {
        ...DEFAULT_MAIL_SECRETARY_CONFIG,
        briefSchedule: [...DEFAULT_MAIL_SECRETARY_CONFIG.briefSchedule],
        vipSenders: [],
        mutedDomains: [],
      };
    }
    const parsed = safeJsonParse<Partial<MailSecretaryConfig>>(
      fs.readFileSync(this.configPath, "utf8"),
      {}
    );
    return {
      ...DEFAULT_MAIL_SECRETARY_CONFIG,
      ...parsed,
      briefSchedule: Array.isArray(parsed.briefSchedule)
        ? parsed.briefSchedule.filter((s) => /^\d{2}:\d{2}$/.test(String(s)))
        : [...DEFAULT_MAIL_SECRETARY_CONFIG.briefSchedule],
      vipSenders: Array.isArray(parsed.vipSenders)
        ? parsed.vipSenders.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
        : [],
      mutedDomains: Array.isArray(parsed.mutedDomains)
        ? parsed.mutedDomains.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
        : [],
    };
  }

  public updateConfig(patch: Partial<MailSecretaryConfig>): MailSecretaryConfig {
    const current = this.getConfig();
    const next: MailSecretaryConfig = {
      ...current,
      ...patch,
      pollIntervalMinutes: Math.max(
        2,
        Math.min(120, Number(patch.pollIntervalMinutes ?? current.pollIntervalMinutes) || 10)
      ),
      initialLookbackHours: Math.max(
        1,
        Math.min(720, Number(patch.initialLookbackHours ?? current.initialLookbackHours) || 48)
      ),
      initialMaxMessages: Math.max(
        5,
        Math.min(200, Number(patch.initialMaxMessages ?? current.initialMaxMessages) || 50)
      ),
      briefSchedule: patch.briefSchedule
        ? patch.briefSchedule.filter((s) => /^\d{2}:\d{2}$/.test(String(s)))
        : current.briefSchedule,
      vipSenders: patch.vipSenders
        ? Array.from(new Set(patch.vipSenders.map((s) => s.trim().toLowerCase()).filter(Boolean)))
        : current.vipSenders,
      mutedDomains: patch.mutedDomains
        ? Array.from(new Set(patch.mutedDomains.map((s) => s.trim().toLowerCase()).filter(Boolean)))
        : current.mutedDomains,
    };
    writeAtomicSecureFile(this.configPath, JSON.stringify(next, null, 2) + "\n");
    return next;
  }

  // ===== Cursors =====

  public getCursor(accountId: string, mailbox = "INBOX"): MailSyncCursor | null {
    const row = this.db
      .query(
        "SELECT account_id, mailbox, uid_validity, last_uid, updated_at_ms FROM mail_sync_cursors WHERE account_id = ? AND mailbox = ?"
      )
      .get(accountId, mailbox) as any;
    if (!row) return null;
    return {
      accountId: String(row.account_id),
      mailbox: String(row.mailbox),
      uidValidity: String(row.uid_validity),
      lastUid: Number(row.last_uid) || 0,
      updatedAtMs: Number(row.updated_at_ms) || 0,
    };
  }

  public upsertCursor(cursor: MailSyncCursor): void {
    this.db
      .query(
        `INSERT INTO mail_sync_cursors (account_id, mailbox, uid_validity, last_uid, updated_at_ms)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(account_id, mailbox) DO UPDATE SET
           uid_validity = excluded.uid_validity,
           last_uid = excluded.last_uid,
           updated_at_ms = excluded.updated_at_ms`
      )
      .run(
        cursor.accountId,
        cursor.mailbox,
        cursor.uidValidity,
        cursor.lastUid,
        cursor.updatedAtMs
      );
  }

  // ===== Messages =====

  public hasMessage(accountId: string, mailbox: string, uid: number): boolean {
    const row = this.db
      .query("SELECT 1 FROM mail_messages WHERE account_id = ? AND mailbox = ? AND uid = ?")
      .get(accountId, mailbox, uid);
    return Boolean(row);
  }

  public upsertMessage(
    account: Pick<MailAccountConfig, "id" | "email">,
    mail: ParsedIncomingMail,
    triage: MailTriageResult
  ): { record: StoredMailRecord; inserted: boolean } {
    const existing = this.db
      .query("SELECT id FROM mail_messages WHERE account_id = ? AND mailbox = ? AND uid = ?")
      .get(account.id, mail.mailbox, mail.uid) as { id: string } | null;

    const now = Date.now();
    const id = existing?.id || `mail_${crypto.randomBytes(6).toString("hex")}`;

    if (existing) {
      this.db
        .query(
          `UPDATE mail_messages SET
             category = ?, score = ?, one_line_summary = ?, key_points_json = ?, action_items_json = ?,
             needs_reply = ?, suggested_reply = ?, rule_matched = ?, triage_engine = ?,
             is_read_remote = ?, updated_at_ms = ?
           WHERE id = ?`
        )
        .run(
          triage.category,
          triage.score,
          triage.oneLineSummary,
          JSON.stringify(triage.keyPoints),
          JSON.stringify(triage.actionItems),
          triage.needsReply ? 1 : 0,
          triage.suggestedReply ?? null,
          triage.ruleMatched ?? null,
          triage.triageEngine,
          mail.isReadRemote ? 1 : 0,
          now,
          id
        );
      return { record: this.getMessageById(id)!, inserted: false };
    }

    this.db
      .query(
        `INSERT INTO mail_messages (
           id, account_id, account_email, mailbox, uid, message_id,
           from_name, from_email, to_json, cc_json, subject, date_ms,
           snippet, text_body, attachments_json, headers_json,
           category, score, one_line_summary, key_points_json, action_items_json,
           needs_reply, suggested_reply, rule_matched, triage_engine,
           is_read_remote, archived_remote, notified_urgent, commitment_synced, briefed_at_ms,
           created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, NULL, ?, ?)`
      )
      .run(
        id,
        account.id,
        account.email,
        mail.mailbox,
        mail.uid,
        mail.messageId,
        mail.from.name || "",
        mail.from.address,
        JSON.stringify(mail.to),
        JSON.stringify(mail.cc),
        mail.subject,
        mail.dateMs,
        mail.snippet,
        mail.textBody,
        JSON.stringify(mail.attachments),
        JSON.stringify(mail.headers),
        triage.category,
        triage.score,
        triage.oneLineSummary,
        JSON.stringify(triage.keyPoints),
        JSON.stringify(triage.actionItems),
        triage.needsReply ? 1 : 0,
        triage.suggestedReply ?? null,
        triage.ruleMatched ?? null,
        triage.triageEngine,
        mail.isReadRemote ? 1 : 0,
        now,
        now
      );

    return { record: this.getMessageById(id)!, inserted: true };
  }

  private rowToMailRecord(row: any): StoredMailRecord {
    return {
      id: String(row.id),
      accountId: String(row.account_id),
      accountEmail: String(row.account_email),
      mailbox: String(row.mailbox),
      uid: Number(row.uid),
      messageId: String(row.message_id || ""),
      fromName: String(row.from_name || ""),
      fromEmail: String(row.from_email || ""),
      to: safeJsonParse<MailAddress[]>(row.to_json, []),
      cc: safeJsonParse<MailAddress[]>(row.cc_json, []),
      subject: String(row.subject || ""),
      dateMs: Number(row.date_ms) || 0,
      snippet: String(row.snippet || ""),
      textBody: String(row.text_body || ""),
      attachments: safeJsonParse<MailAttachmentMeta[]>(row.attachments_json, []),
      headers: safeJsonParse<Record<string, string>>(row.headers_json, {}),
      category: (row.category as MailCategory) || "digest",
      score: Number(row.score) || 0,
      oneLineSummary: String(row.one_line_summary || ""),
      keyPoints: safeJsonParse<string[]>(row.key_points_json, []),
      actionItems: safeJsonParse<MailActionItem[]>(row.action_items_json, []),
      needsReply: Boolean(row.needs_reply),
      suggestedReply: row.suggested_reply ? String(row.suggested_reply) : undefined,
      ruleMatched: row.rule_matched ? String(row.rule_matched) : undefined,
      triageEngine: (row.triage_engine as "rule" | "llm" | "heuristic") || "heuristic",
      isReadRemote: Boolean(row.is_read_remote),
      archivedRemote: Boolean(row.archived_remote),
      notifiedUrgent: Boolean(row.notified_urgent),
      commitmentSynced: Boolean(row.commitment_synced),
      briefedAtMs: row.briefed_at_ms ? Number(row.briefed_at_ms) : undefined,
      createdAtMs: Number(row.created_at_ms) || 0,
      updatedAtMs: Number(row.updated_at_ms) || 0,
    };
  }

  public getMessageById(id: string): StoredMailRecord | null {
    const row = this.db.query("SELECT * FROM mail_messages WHERE id = ?").get(id);
    return row ? this.rowToMailRecord(row) : null;
  }

  public listMessages(opts?: {
    accountId?: string;
    category?: MailCategory | "all";
    includeArchived?: boolean;
    onlyUnread?: boolean;
    sinceMs?: number;
    query?: string;
    limit?: number;
  }): StoredMailRecord[] {
    const where: string[] = [];
    const args: any[] = [];

    if (opts?.accountId) {
      where.push("account_id = ?");
      args.push(opts.accountId);
    }
    if (opts?.category && opts.category !== "all") {
      where.push("category = ?");
      args.push(opts.category);
    }
    if (!opts?.includeArchived) {
      where.push("archived_remote = 0");
    }
    if (opts?.onlyUnread) {
      where.push("is_read_remote = 0");
    }
    if (opts?.sinceMs && opts.sinceMs > 0) {
      where.push("date_ms >= ?");
      args.push(opts.sinceMs);
    }
    if (opts?.query?.trim()) {
      const like = `%${opts.query.trim()}%`;
      where.push("(subject LIKE ? OR from_email LIKE ? OR from_name LIKE ? OR one_line_summary LIKE ? OR snippet LIKE ?)");
      args.push(like, like, like, like, like);
    }

    const limit = Math.max(1, Math.min(200, Number(opts?.limit) || 30));
    const sql = `SELECT * FROM mail_messages ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY date_ms DESC LIMIT ?`;
    args.push(limit);

    const rows = this.db.query(sql).all(...args) as any[];
    return rows.map((r) => this.rowToMailRecord(r));
  }

  public markMessageFlags(
    ids: string[],
    flags: Partial<{
      isReadRemote: boolean;
      archivedRemote: boolean;
      notifiedUrgent: boolean;
      commitmentSynced: boolean;
      briefedAtMs: number;
    }>
  ): void {
    if (ids.length === 0) return;
    const sets: string[] = ["updated_at_ms = ?"];
    const baseArgs: any[] = [Date.now()];
    if (flags.isReadRemote !== undefined) {
      sets.push("is_read_remote = ?");
      baseArgs.push(flags.isReadRemote ? 1 : 0);
    }
    if (flags.archivedRemote !== undefined) {
      sets.push("archived_remote = ?");
      baseArgs.push(flags.archivedRemote ? 1 : 0);
    }
    if (flags.notifiedUrgent !== undefined) {
      sets.push("notified_urgent = ?");
      baseArgs.push(flags.notifiedUrgent ? 1 : 0);
    }
    if (flags.commitmentSynced !== undefined) {
      sets.push("commitment_synced = ?");
      baseArgs.push(flags.commitmentSynced ? 1 : 0);
    }
    if (flags.briefedAtMs !== undefined) {
      sets.push("briefed_at_ms = ?");
      baseArgs.push(flags.briefedAtMs);
    }
    const placeholders = ids.map(() => "?").join(",");
    this.db
      .query(`UPDATE mail_messages SET ${sets.join(", ")} WHERE id IN (${placeholders})`)
      .run(...baseArgs, ...ids);
  }

  // ===== Drafts =====

  public createDraft(input: {
    accountId: string;
    replyToMailId?: string;
    to: string[];
    cc?: string[];
    subject: string;
    bodyText: string;
    inReplyTo?: string;
  }): MailDraftRecord {
    const now = Date.now();
    const draft: MailDraftRecord = {
      draftId: `draft_${crypto.randomBytes(6).toString("hex")}`,
      accountId: input.accountId,
      replyToMailId: input.replyToMailId,
      to: input.to,
      cc: input.cc || [],
      subject: input.subject,
      bodyText: input.bodyText,
      inReplyTo: input.inReplyTo,
      status: "draft",
      createdAtMs: now,
      updatedAtMs: now,
    };
    this.db
      .query(
        `INSERT INTO mail_drafts (
           draft_id, account_id, reply_to_mail_id, to_json, cc_json,
           subject, body_text, in_reply_to, status, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`
      )
      .run(
        draft.draftId,
        draft.accountId,
        draft.replyToMailId ?? null,
        JSON.stringify(draft.to),
        JSON.stringify(draft.cc),
        draft.subject,
        draft.bodyText,
        draft.inReplyTo ?? null,
        draft.createdAtMs,
        draft.updatedAtMs
      );
    return draft;
  }

  private rowToDraft(row: any): MailDraftRecord {
    return {
      draftId: String(row.draft_id),
      accountId: String(row.account_id),
      replyToMailId: row.reply_to_mail_id ? String(row.reply_to_mail_id) : undefined,
      to: safeJsonParse<string[]>(row.to_json, []),
      cc: safeJsonParse<string[]>(row.cc_json, []),
      subject: String(row.subject || ""),
      bodyText: String(row.body_text || ""),
      inReplyTo: row.in_reply_to ? String(row.in_reply_to) : undefined,
      status: (row.status as MailDraftRecord["status"]) || "draft",
      createdAtMs: Number(row.created_at_ms) || 0,
      updatedAtMs: Number(row.updated_at_ms) || 0,
      sentAtMs: row.sent_at_ms ? Number(row.sent_at_ms) : undefined,
      sentMessageId: row.sent_message_id ? String(row.sent_message_id) : undefined,
    };
  }

  public getDraft(draftId: string): MailDraftRecord | null {
    const row = this.db.query("SELECT * FROM mail_drafts WHERE draft_id = ?").get(draftId);
    return row ? this.rowToDraft(row) : null;
  }

  public listDrafts(status?: MailDraftRecord["status"], limit = 30): MailDraftRecord[] {
    const rows = status
      ? (this.db
          .query("SELECT * FROM mail_drafts WHERE status = ? ORDER BY updated_at_ms DESC LIMIT ?")
          .all(status, limit) as any[])
      : (this.db
          .query("SELECT * FROM mail_drafts ORDER BY updated_at_ms DESC LIMIT ?")
          .all(limit) as any[]);
    return rows.map((r) => this.rowToDraft(r));
  }

  public updateDraftBody(draftId: string, bodyText: string, subject?: string): MailDraftRecord | null {
    const existing = this.getDraft(draftId);
    if (!existing || existing.status !== "draft") return null;
    const now = Date.now();
    this.db
      .query("UPDATE mail_drafts SET body_text = ?, subject = ?, updated_at_ms = ? WHERE draft_id = ?")
      .run(bodyText, subject ?? existing.subject, now, draftId);
    return this.getDraft(draftId);
  }

  public markDraftSent(draftId: string, sentMessageId: string): MailDraftRecord | null {
    const now = Date.now();
    this.db
      .query(
        "UPDATE mail_drafts SET status = 'sent', sent_at_ms = ?, sent_message_id = ?, updated_at_ms = ? WHERE draft_id = ?"
      )
      .run(now, sentMessageId, now, draftId);
    return this.getDraft(draftId);
  }

  public discardDraft(draftId: string): boolean {
    const res = this.db
      .query("UPDATE mail_drafts SET status = 'discarded', updated_at_ms = ? WHERE draft_id = ? AND status = 'draft'")
      .run(Date.now(), draftId);
    return Number(res.changes) > 0;
  }

  // ===== Briefings =====

  public hasBriefingForSlot(slotKey: string): boolean {
    const row = this.db.query("SELECT 1 FROM mail_briefings WHERE slot_key = ? LIMIT 1").get(slotKey);
    return Boolean(row);
  }

  public saveBriefing(input: Omit<MailBriefingRecord, "briefId">): MailBriefingRecord {
    const brief: MailBriefingRecord = {
      briefId: `brief_${crypto.randomBytes(6).toString("hex")}`,
      ...input,
    };
    this.db
      .query(
        `INSERT INTO mail_briefings (
           brief_id, slot_key, generated_at_ms, markdown, tts_script,
           counts_json, pushed_to_phone, tts_played
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        brief.briefId,
        brief.slotKey,
        brief.generatedAtMs,
        brief.markdown,
        brief.ttsScript,
        JSON.stringify(brief.counts),
        brief.pushedToPhone ? 1 : 0,
        brief.ttsPlayed ? 1 : 0
      );
    return brief;
  }

  public getLatestBriefing(): MailBriefingRecord | null {
    const row = this.db
      .query("SELECT * FROM mail_briefings ORDER BY generated_at_ms DESC LIMIT 1")
      .get() as any;
    if (!row) return null;
    return {
      briefId: String(row.brief_id),
      slotKey: String(row.slot_key),
      generatedAtMs: Number(row.generated_at_ms) || 0,
      markdown: String(row.markdown || ""),
      ttsScript: String(row.tts_script || ""),
      counts: safeJsonParse<MailBriefCounts>(row.counts_json, {
        total: 0,
        urgent: 0,
        action: 0,
        digest: 0,
        noise: 0,
        needsReply: 0,
      }),
      pushedToPhone: Boolean(row.pushed_to_phone),
      ttsPlayed: Boolean(row.tts_played),
    };
  }
}
