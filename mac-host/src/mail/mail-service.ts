import crypto from "node:crypto";
import {
  ImapSmtpMailClient,
  type MailConnectionTestResult,
  type MailTransportAdapter,
} from "./mail-client.js";
import { MailStore } from "./mail-store.js";
import { MacLlmClient } from "../llm/mac-llm-client.js";
import {
  buildMailBriefing,
  createDefaultMailLlmInvoker,
  triageIncomingMail,
  type MailLlmInvoker,
} from "./mail-triage.js";
import {
  inferMailProvider,
  MAIL_PROVIDER_PRESETS,
  toPublicMailAccount,
  type MailAccountConfig,
  type MailAccountPublic,
  type MailBriefingRecord,
  type MailCategory,
  type MailDraftRecord,
  type MailProviderPreset,
  type MailSecretaryConfig,
  type StoredMailRecord,
} from "./mail-types.js";

export interface MailSecretaryHooks {
  onAddCommitment?: (item: { title: string; dueHint?: string; source: string }) => void;
  onUrgentMail?: (mail: StoredMailRecord) => Promise<void>;
  onDeliverBriefing?: (
    brief: MailBriefingRecord,
    opts: { pushToPhone: boolean; speakTts: boolean }
  ) => Promise<{ pushed: boolean; ttsPlayed: boolean }>;
  onSyncCompleted?: (summary: { syncedAtMs: number; insertedTotal: number }) => Promise<void> | void;
  onLog?: (msg: string) => void;
}

export interface AddMailAccountInput {
  email: string;
  authCode: string;
  provider?: MailProviderPreset;
  label?: string;
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  archiveFolder?: string;
  skipTest?: boolean;
}

export interface SyncAccountSummary {
  accountId: string;
  email: string;
  ok: boolean;
  fetched: number;
  inserted: number;
  urgentTriggered: number;
  commitmentsAdded: number;
  error?: string;
}

export class MailSecretaryService {
  public readonly store: MailStore;
  private readonly transport: MailTransportAdapter;
  private readonly llmInvoker: MailLlmInvoker;
  private readonly textLlmInvoker: MailLlmInvoker;
  private readonly hooks: MailSecretaryHooks;

  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private syncInFlight = false;
  private lastAutoPollMs = 0;

  constructor(opts: {
    homeDir: string;
    transport?: MailTransportAdapter;
    llmClient?: MacLlmClient;
    llmInvoker?: MailLlmInvoker;
    textLlmInvoker?: MailLlmInvoker;
    hooks?: MailSecretaryHooks;
  }) {
    this.store = new MailStore(opts.homeDir);
    this.transport = opts.transport || new ImapSmtpMailClient();
    const sharedClient = opts.llmClient || new MacLlmClient({ homeDir: opts.homeDir });
    this.llmInvoker = opts.llmInvoker || createDefaultMailLlmInvoker(opts.homeDir, sharedClient);
    this.textLlmInvoker =
      opts.textLlmInvoker ||
      opts.llmInvoker ||
      sharedClient.createTextInvoker(
        "mail_reply_draft",
        "你是用户的私人邮箱秘书，负责起草得体、简洁、可直接发送的中文或英文回复邮件纯文本正文。严禁输出 JSON 或 Markdown 代码块。"
      );
    this.hooks = opts.hooks || {};
  }

  public dispose(): void {
    this.stopScheduler();
    this.store.close();
  }

  public startScheduler(): void {
    if (this.schedulerTimer) return;
    this.schedulerTimer = setInterval(() => {
      void this.runSchedulerTick();
    }, 60_000);
    (this.schedulerTimer as any).unref?.();
  }

  public stopScheduler(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  public async runSchedulerTick(nowMs = Date.now()): Promise<{
    polled: boolean;
    briefedSlot?: string;
  }> {
    const cfg = this.store.getConfig();
    if (!cfg.enabled) return { polled: false };
    const accounts = this.store.listAccounts().filter((a) => a.enabled);
    if (accounts.length === 0) return { polled: false };

    let polled = false;
    const pollIntervalMs = cfg.pollIntervalMinutes * 60_000;
    if (nowMs - this.lastAutoPollMs >= pollIntervalMs) {
      this.lastAutoPollMs = nowMs;
      await this.syncAllAccounts().catch((err) => {
        this.hooks.onLog?.(`[mail] periodic sync error: ${err?.message || err}`);
      });
      polled = true;
    }

    const d = new Date(nowMs);
    const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

    if (cfg.briefSchedule.includes(hhmm)) {
      const slotKey = `${dateKey} ${hhmm}`;
      if (!this.store.hasBriefingForSlot(slotKey)) {
        if (!polled) {
          await this.syncAllAccounts().catch(() => {});
          polled = true;
        }
        const slotLabel = d.getHours() < 12 ? "早间" : "晚间";
        await this.generateBriefing({
          slotKey,
          slotLabel,
          pushToPhone: true,
          speakTts: cfg.briefTtsEnabled,
          nowMs,
        }).catch((err) => {
          this.hooks.onLog?.(`[mail] scheduled brief error: ${err?.message || err}`);
        });
        return { polled, briefedSlot: slotKey };
      }
    }

    return { polled };
  }

  // ===== Accounts & Config =====

  public listAccounts(): MailAccountPublic[] {
    return this.store.listAccounts().map(toPublicMailAccount);
  }

  public getStatus() {
    const accounts = this.listAccounts();
    const config = this.store.getConfig();
    const activeMsgs = this.store.listMessages({ includeArchived: false, limit: 200 });
    const latestBrief = this.store.getLatestBriefing();
    const pendingDrafts = this.store.listDrafts("draft", 50);
    return {
      enabled: config.enabled,
      accountCount: accounts.length,
      accounts,
      config,
      counts: {
        totalActive: activeMsgs.length,
        urgent: activeMsgs.filter((m) => m.category === "urgent").length,
        action: activeMsgs.filter((m) => m.category === "action").length,
        digest: activeMsgs.filter((m) => m.category === "digest").length,
        noise: activeMsgs.filter((m) => m.category === "noise").length,
        needsReply: activeMsgs.filter((m) => m.needsReply).length,
        pendingDrafts: pendingDrafts.length,
      },
      latestBriefing: latestBrief
        ? {
            briefId: latestBrief.briefId,
            slotKey: latestBrief.slotKey,
            generatedAtMs: latestBrief.generatedAtMs,
            counts: latestBrief.counts,
            pushedToPhone: latestBrief.pushedToPhone,
            ttsPlayed: latestBrief.ttsPlayed,
          }
        : null,
    };
  }

  public async addAccount(input: AddMailAccountInput): Promise<{
    ok: boolean;
    account: MailAccountPublic;
    testResult?: MailConnectionTestResult;
  }> {
    const email = String(input.email || "").trim().toLowerCase();
    const authCode = String(input.authCode || "").trim();
    if (!email || !email.includes("@")) {
      throw new Error("请提供有效的邮箱地址");
    }
    if (!authCode) {
      throw new Error("请提供邮箱 IMAP/SMTP 授权码");
    }

    const provider = input.provider || inferMailProvider(email);
    const preset = provider !== "custom" ? MAIL_PROVIDER_PRESETS[provider] : null;
    const imapHost = input.imapHost?.trim() || preset?.imapHost || "";
    const smtpHost = input.smtpHost?.trim() || preset?.smtpHost || "";
    if (!imapHost || !smtpHost) {
      throw new Error("自定义邮箱必须指定 imapHost 与 smtpHost");
    }

    const existing = this.store.getAccount(email);
    const now = Date.now();
    const cfg = this.store.getConfig();
    const candidate: MailAccountConfig = {
      id: existing?.id || `acc_${crypto.randomBytes(4).toString("hex")}`,
      label: input.label?.trim() || preset?.label || email,
      email,
      provider,
      authCode,
      imapHost,
      imapPort: Number(input.imapPort ?? preset?.imapPort ?? 993),
      imapSecure: input.imapSecure ?? preset?.imapSecure ?? true,
      smtpHost,
      smtpPort: Number(input.smtpPort ?? preset?.smtpPort ?? 465),
      smtpSecure: input.smtpSecure ?? preset?.smtpSecure ?? true,
      needsImapId: preset?.needsImapId ?? false,
      archiveFolder: input.archiveFolder?.trim() || cfg.archiveFolder || "OMS-Archive",
      draftsFolder: preset?.draftsFolder || "Drafts",
      enabled: true,
      createdAtMs: existing?.createdAtMs || now,
      updatedAtMs: now,
    };

    let testResult: MailConnectionTestResult | undefined;
    if (!input.skipTest) {
      testResult = await this.transport.testConnection(candidate);
      if (!testResult.ok) {
        throw new Error(`邮箱连接校验失败（未保存）：${testResult.error || "请检查邮箱地址与授权码"}`);
      }
    }

    const saved = this.store.upsertAccount(candidate);
    return {
      ok: true,
      account: toPublicMailAccount(saved),
      testResult,
    };
  }

  public async testAccount(idOrEmail: string): Promise<MailConnectionTestResult & { account: MailAccountPublic }> {
    const account = this.store.getAccount(idOrEmail);
    if (!account) throw new Error(`未找到邮箱账号：${idOrEmail}`);
    const res = await this.transport.testConnection(account);
    return { ...res, account: toPublicMailAccount(account) };
  }

  public removeAccount(idOrEmail: string): { ok: boolean; removed: boolean } {
    const removed = this.store.removeAccount(idOrEmail);
    return { ok: true, removed };
  }

  public getConfig(): MailSecretaryConfig {
    return this.store.getConfig();
  }

  public updateConfig(patch: Partial<MailSecretaryConfig>): MailSecretaryConfig {
    return this.store.updateConfig(patch);
  }

  // ===== Sync & Triage =====

  public async syncAllAccounts(opts?: { accountId?: string }): Promise<{
    ok: boolean;
    syncedAtMs: number;
    results: SyncAccountSummary[];
  }> {
    if (this.syncInFlight) {
      return { ok: false, syncedAtMs: Date.now(), results: [] };
    }
    this.syncInFlight = true;
    try {
      const cfg = this.store.getConfig();
      const targets = opts?.accountId
        ? [this.store.getAccount(opts.accountId)].filter((a): a is MailAccountConfig => Boolean(a))
        : this.store.listAccounts().filter((a) => a.enabled);

      const results: SyncAccountSummary[] = [];
      for (const account of targets) {
        results.push(await this.syncSingleAccount(account, cfg));
      }
      const syncedAtMs = Date.now();
      const insertedTotal = results.reduce((acc, r) => acc + r.inserted, 0);
      if (this.hooks.onSyncCompleted) {
        try {
          await this.hooks.onSyncCompleted({ syncedAtMs, insertedTotal });
        } catch {}
      }
      return { ok: true, syncedAtMs, results };
    } finally {
      this.syncInFlight = false;
    }
  }

  private async syncSingleAccount(
    account: MailAccountConfig,
    cfg: MailSecretaryConfig
  ): Promise<SyncAccountSummary> {
    let fetched = 0;
    let inserted = 0;
    let urgentTriggered = 0;
    let commitmentsAdded = 0;

    try {
      const cursor = this.store.getCursor(account.id, "INBOX");
      const batch = await this.transport.fetchNewMails(account, {
        mailbox: "INBOX",
        cursor,
        initialLookbackHours: cfg.initialLookbackHours,
        initialMaxMessages: cfg.initialMaxMessages,
      });

      fetched = batch.messages.length;
      for (const mail of batch.messages) {
        if (this.store.hasMessage(account.id, mail.mailbox, mail.uid)) {
          continue;
        }
        const triage = await triageIncomingMail(mail, cfg, this.llmInvoker);
        const { record, inserted: isNew } = this.store.upsertMessage(account, mail, triage);
        if (!isNew) continue;
        inserted += 1;

        // Extract action items into SecretaryCore commitments
        if (
          (record.category === "urgent" || record.category === "action") &&
          record.actionItems.length > 0 &&
          !record.commitmentSynced &&
          this.hooks.onAddCommitment
        ) {
          for (const act of record.actionItems) {
            try {
              this.hooks.onAddCommitment({
                title: act.title,
                dueHint: act.dueHint,
                source: `mail:${record.accountEmail}`,
              });
              commitmentsAdded += 1;
            } catch {}
          }
          this.store.markMessageFlags([record.id], { commitmentSynced: true });
        }

        // Real-time push for urgent unread mails
        if (
          cfg.urgentPushEnabled &&
          record.category === "urgent" &&
          !record.isReadRemote &&
          !record.notifiedUrgent &&
          this.hooks.onUrgentMail
        ) {
          try {
            await this.hooks.onUrgentMail(record);
            this.store.markMessageFlags([record.id], { notifiedUrgent: true });
            urgentTriggered += 1;
          } catch (err: any) {
            this.hooks.onLog?.(`[mail] urgent push failed for ${record.id}: ${err?.message || err}`);
          }
        }
      }

      this.store.upsertCursor({
        accountId: account.id,
        mailbox: batch.mailbox,
        uidValidity: batch.uidValidity,
        lastUid: batch.lastUid,
        updatedAtMs: Date.now(),
      });
      this.store.updateAccountSyncStatus(account.id, { lastSyncAtMs: Date.now(), lastError: undefined });

      return {
        accountId: account.id,
        email: account.email,
        ok: true,
        fetched,
        inserted,
        urgentTriggered,
        commitmentsAdded,
      };
    } catch (err: any) {
      const errMsg = err?.responseText || err?.message || String(err);
      this.store.updateAccountSyncStatus(account.id, { lastError: errMsg });
      return {
        accountId: account.id,
        email: account.email,
        ok: false,
        fetched,
        inserted,
        urgentTriggered,
        commitmentsAdded,
        error: errMsg,
      };
    }
  }

  // ===== Queries & Briefings =====

  public listMessages(opts?: {
    accountId?: string;
    category?: MailCategory | "all";
    includeArchived?: boolean;
    onlyUnread?: boolean;
    hours?: number;
    query?: string;
    limit?: number;
  }): StoredMailRecord[] {
    const sinceMs =
      opts?.hours && opts.hours > 0 ? Date.now() - opts.hours * 3600_000 : undefined;
    return this.store.listMessages({
      accountId: opts?.accountId,
      category: opts?.category,
      includeArchived: opts?.includeArchived,
      onlyUnread: opts?.onlyUnread,
      sinceMs,
      query: opts?.query,
      limit: opts?.limit,
    });
  }

  public getMessage(id: string): StoredMailRecord | null {
    return this.store.getMessageById(id);
  }

  public async generateBriefing(opts?: {
    slotKey?: string;
    slotLabel?: string;
    hours?: number;
    syncFirst?: boolean;
    pushToPhone?: boolean;
    speakTts?: boolean;
    nowMs?: number;
  }): Promise<MailBriefingRecord> {
    if (opts?.syncFirst) {
      await this.syncAllAccounts().catch(() => {});
    }
    const nowMs = opts?.nowMs ?? Date.now();
    const hours = opts?.hours ?? 24;
    const messages = this.store.listMessages({
      includeArchived: false,
      sinceMs: nowMs - hours * 3600_000,
      limit: 120,
    });

    const built = buildMailBriefing(messages, {
      slotLabel: opts?.slotLabel,
      nowMs,
    });

    let pushedToPhone = false;
    let ttsPlayed = false;

    const draftBrief: MailBriefingRecord = {
      briefId: "pending",
      slotKey: opts?.slotKey || `manual-${new Date(nowMs).toISOString().slice(0, 16)}`,
      generatedAtMs: nowMs,
      markdown: built.markdown,
      ttsScript: built.ttsScript,
      counts: built.counts,
      pushedToPhone: false,
      ttsPlayed: false,
    };

    if ((opts?.pushToPhone || opts?.speakTts) && this.hooks.onDeliverBriefing) {
      const delivered = await this.hooks.onDeliverBriefing(draftBrief, {
        pushToPhone: Boolean(opts.pushToPhone),
        speakTts: Boolean(opts.speakTts),
      });
      pushedToPhone = delivered.pushed;
      ttsPlayed = delivered.ttsPlayed;
    }

    const saved = this.store.saveBriefing({
      slotKey: draftBrief.slotKey,
      generatedAtMs: nowMs,
      markdown: built.markdown,
      ttsScript: built.ttsScript,
      counts: built.counts,
      pushedToPhone,
      ttsPlayed,
    });

    if (messages.length > 0) {
      this.store.markMessageFlags(
        messages.map((m) => m.id),
        { briefedAtMs: nowMs }
      );
    }

    return saved;
  }

  // ===== Controlled Mailbox Organization (Non-destructive) =====

  public async markRead(mailIds: string[]): Promise<{ ok: boolean; updated: number }> {
    const records = mailIds
      .map((id) => this.store.getMessageById(id))
      .filter((m): m is StoredMailRecord => Boolean(m));
    if (records.length === 0) return { ok: true, updated: 0 };

    const byKey = new Map<string, StoredMailRecord[]>();
    for (const r of records) {
      const k = `${r.accountId}::${r.mailbox}`;
      const list = byKey.get(k) || [];
      list.push(r);
      byKey.set(k, list);
    }

    let updated = 0;
    for (const group of byKey.values()) {
      const acc = this.store.getAccount(group[0].accountId);
      if (!acc) continue;
      const count = await this.transport.markRead(
        acc,
        group.map((g) => g.uid),
        group[0].mailbox
      );
      this.store.markMessageFlags(
        group.map((g) => g.id),
        { isReadRemote: true }
      );
      updated += count;
    }
    return { ok: true, updated };
  }

  public async archiveNoise(opts?: {
    accountId?: string;
    mailIds?: string[];
    dryRun?: boolean;
    limit?: number;
  }): Promise<{
    ok: boolean;
    dryRun: boolean;
    archivedCount: number;
    items: Array<{ id: string; subject: string; fromEmail: string; accountEmail: string }>;
  }> {
    const candidates: StoredMailRecord[] =
      opts?.mailIds && opts.mailIds.length > 0
        ? opts.mailIds
            .map((id) => this.store.getMessageById(id))
            .filter((m): m is StoredMailRecord => Boolean(m && !m.archivedRemote))
        : this.store.listMessages({
            accountId: opts?.accountId,
            category: "noise",
            includeArchived: false,
            limit: opts?.limit ?? 100,
          });

    const summaryItems = candidates.map((m) => ({
      id: m.id,
      subject: m.subject,
      fromEmail: m.fromEmail,
      accountEmail: m.accountEmail,
    }));

    if (opts?.dryRun || candidates.length === 0) {
      return {
        ok: true,
        dryRun: Boolean(opts?.dryRun),
        archivedCount: opts?.dryRun ? 0 : 0,
        items: summaryItems,
      };
    }

    const cfg = this.store.getConfig();
    const byKey = new Map<string, StoredMailRecord[]>();
    for (const r of candidates) {
      const k = `${r.accountId}::${r.mailbox}`;
      const list = byKey.get(k) || [];
      list.push(r);
      byKey.set(k, list);
    }

    let archivedCount = 0;
    for (const group of byKey.values()) {
      const acc = this.store.getAccount(group[0].accountId);
      if (!acc) continue;
      const moved = await this.transport.archiveMessages(
        acc,
        group.map((g) => g.uid),
        group[0].mailbox,
        acc.archiveFolder || cfg.archiveFolder || "OMS-Archive"
      );
      this.store.markMessageFlags(
        group.map((g) => g.id),
        { isReadRemote: true, archivedRemote: true }
      );
      archivedCount += moved;
    }

    return {
      ok: true,
      dryRun: false,
      archivedCount,
      items: summaryItems,
    };
  }

  // ===== Drafts & Approval-Gated Send =====

  public async createReplyDraft(input: {
    mailId: string;
    instruction?: string;
    customBody?: string;
  }): Promise<MailDraftRecord> {
    const mail = this.store.getMessageById(input.mailId);
    if (!mail) throw new Error(`未找到邮件：${input.mailId}`);
    const account = this.store.getAccount(mail.accountId);
    if (!account) throw new Error(`未找到关联邮箱账号：${mail.accountId}`);

    const replyTarget = mail.headers["reply-to"]?.trim() || mail.fromEmail;
    const cleanTo = replyTarget.match(/<([^>]+)>/)?.[1] || replyTarget;
    const subject = /^re:/i.test(mail.subject) ? mail.subject : `Re: ${mail.subject}`;

    let bodyText = input.customBody?.trim() || "";
    if (!bodyText && !input.instruction?.trim() && mail.suggestedReply?.trim()) {
      bodyText = mail.suggestedReply.trim();
    }
    if (!bodyText) {
      const prompt = [
        "请根据原邮件起草一封简洁、专业、得体的回复邮件正文，只输出纯文本正文（不要主题行、不要 JSON、不要 Markdown）。",
        input.instruction?.trim() ? `用户回复意图：${input.instruction.trim()}` : "",
        `原发件人：${mail.fromName ? `${mail.fromName} <${mail.fromEmail}>` : mail.fromEmail}`,
        `原主题：${mail.subject}`,
        `原正文节选：\n${mail.textBody.slice(0, 2000)}`,
      ]
        .filter(Boolean)
        .join("\n");
      const generated = await this.textLlmInvoker(prompt).catch(() => null);
      bodyText =
        generated?.trim() ||
        (input.instruction?.trim()
          ? `您好，\n\n${input.instruction.trim()}\n\n祝好`
          : `您好，\n\n邮件已收到，我这边确认后尽快回复您。\n\n祝好`);
    }

    return this.store.createDraft({
      accountId: account.id,
      replyToMailId: mail.id,
      to: [cleanTo],
      cc: [],
      subject,
      bodyText,
      inReplyTo: mail.messageId,
    });
  }

  public listDrafts(status?: MailDraftRecord["status"]): MailDraftRecord[] {
    return this.store.listDrafts(status);
  }

  public updateDraft(draftId: string, bodyText: string, subject?: string): MailDraftRecord {
    const updated = this.store.updateDraftBody(draftId, bodyText, subject);
    if (!updated) throw new Error(`草稿不存在或已不可编辑：${draftId}`);
    return updated;
  }

  public discardDraft(draftId: string): { ok: boolean; discarded: boolean } {
    return { ok: true, discarded: this.store.discardDraft(draftId) };
  }

  public async sendDraft(input: {
    draftId: string;
    confirmed?: boolean;
  }): Promise<{ ok: boolean; draft: MailDraftRecord; messageId: string }> {
    if (input.confirmed !== true) {
      throw new Error("安全拦截：外发邮件必须显式确认 (confirmed=true / --confirm)，未执行发送");
    }
    const draft = this.store.getDraft(input.draftId);
    if (!draft) throw new Error(`未找到草稿：${input.draftId}`);
    if (draft.status !== "draft") {
      throw new Error(`草稿状态为 ${draft.status}，禁止重复发送`);
    }
    const account = this.store.getAccount(draft.accountId);
    if (!account) throw new Error(`未找到发送账号：${draft.accountId}`);

    const res = await this.transport.sendMail(account, draft);
    const sent = this.store.markDraftSent(draft.draftId, res.messageId)!;
    return { ok: true, draft: sent, messageId: res.messageId };
  }
}
