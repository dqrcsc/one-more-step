import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildImapClientOptions,
  inferMailProvider,
  MailSecretaryService,
  MailStore,
  parseRawMimeMessage,
  triageIncomingMail,
  type FetchNewMailsOptions,
  type FetchNewMailsResult,
  type MailAccountConfig,
  type MailConnectionTestResult,
  type MailDraftRecord,
  type MailTransportAdapter,
  type ParsedIncomingMail,
} from "../src/mail/index.js";

const tempDirs: string[] = [];

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-mail-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {}
  }
});

class MockMailTransport implements MailTransportAdapter {
  public testOk = true;
  public inboxMessages: ParsedIncomingMail[] = [];
  public uidValidity = "9001";
  public markedReadUids: number[] = [];
  public archivedCalls: Array<{ uids: number[]; folder?: string }> = [];
  public sentDrafts: Array<Pick<MailDraftRecord, "to" | "cc" | "subject" | "bodyText" | "inReplyTo">> = [];

  async testConnection(): Promise<MailConnectionTestResult> {
    return this.testOk
      ? { ok: true, imapOk: true, smtpOk: true, inboxMessages: this.inboxMessages.length, inboxUnseen: 2 }
      : { ok: false, imapOk: false, smtpOk: false, error: "Invalid auth code" };
  }

  async fetchNewMails(_account: MailAccountConfig, opts: FetchNewMailsOptions): Promise<FetchNewMailsResult> {
    const prevUid = opts.cursor && opts.cursor.uidValidity === this.uidValidity ? opts.cursor.lastUid : 0;
    const newer = this.inboxMessages.filter((m) => m.uid > prevUid);
    const lastUid = newer.reduce((max, m) => Math.max(max, m.uid), prevUid);
    return {
      mailbox: opts.mailbox || "INBOX",
      uidValidity: this.uidValidity,
      lastUid,
      messages: newer,
    };
  }

  async markRead(_account: MailAccountConfig, uids: number[]): Promise<number> {
    this.markedReadUids.push(...uids);
    return uids.length;
  }

  async archiveMessages(
    _account: MailAccountConfig,
    uids: number[],
    _mailbox?: string,
    archiveFolder?: string
  ): Promise<number> {
    this.archivedCalls.push({ uids: [...uids], folder: archiveFolder });
    return uids.length;
  }

  async sendMail(
    _account: MailAccountConfig,
    draft: Pick<MailDraftRecord, "to" | "cc" | "subject" | "bodyText" | "inReplyTo">
  ): Promise<{ messageId: string }> {
    this.sentDrafts.push(draft);
    return { messageId: `<mock-sent-${this.sentDrafts.length}@163.com>` };
  }
}

describe("OMS Mail Secretary (163/126/QQ IMAP+SMTP)", () => {
  test("infers 163/126/qq providers and sets NetEase RFC 2971 IMAP ID clientInfo", () => {
    expect(inferMailProvider("alice@163.com")).toBe("163");
    expect(inferMailProvider("bob@126.com")).toBe("126");
    expect(inferMailProvider("carol@qq.com")).toBe("qq");
    expect(inferMailProvider("dave@foxmail.com")).toBe("qq");
    expect(inferMailProvider("eve@company.io")).toBe("custom");

    const opts = buildImapClientOptions({
      id: "acc_1",
      label: "163",
      email: "alice@163.com",
      provider: "163",
      authCode: "SECRET_AUTH_CODE",
      imapHost: "imap.163.com",
      imapPort: 993,
      imapSecure: true,
      smtpHost: "smtp.163.com",
      smtpPort: 465,
      smtpSecure: true,
      needsImapId: true,
      archiveFolder: "OMS-Archive",
      draftsFolder: "Drafts",
      enabled: true,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    });
    expect(opts.clientInfo.name).toBe("OneMoreStep");
    expect(opts.clientInfo["support-email"]).toBe("alice@163.com");
    expect(opts.secure).toBe(true);
  });

  test("decodes GB18030 Chinese MIME headers/body and sanitizes HTML-only emails", async () => {
    // Exact GB18030 bytes for "您好，明天下午三点召开架构评审会，请确认参会。"
    const gbkBody = Buffer.from(
      "c4fabac3a3acc3f7cceccfc2cee7c8fdb5e3d5d9bfaabcdcb9b9c6c0c9f3bbe1a3acc7ebc8b7c8cfb2cebbe1a1a3",
      "hex"
    );
    // Exact GB18030 base64 for "张总" and "架构评审会通知"
    const fromB64 = "1cXX3A==";
    const subjB64 = "vNy5ucbAyfO74c2o1qo=";
    const rawMime = Buffer.concat([
      Buffer.from(
        [
          `From: =?GB18030?B?${fromB64}?= <boss@example.com>`,
          "To: user@163.com",
          `Subject: =?GB18030?B?${subjB64}?=`,
          "Message-ID: <gbk-1@example.com>",
          "Content-Type: text/plain; charset=GB18030",
          "Content-Transfer-Encoding: 8bit",
          "",
          "",
        ].join("\r\n"),
        "ascii"
      ),
      gbkBody,
    ]);

    const parsed = await parseRawMimeMessage(rawMime, { uid: 101, mailbox: "INBOX", isReadRemote: false });
    expect(parsed.from.name).toBe("张总");
    expect(parsed.from.address).toBe("boss@example.com");
    expect(parsed.subject).toBe("架构评审会通知");
    expect(parsed.textBody).toContain("明天下午三点召开架构评审会");

    const htmlOnly = [
      "From: Promo <promo@shop.example>",
      "To: user@163.com",
      "Subject: Limited Time Sale",
      "List-Unsubscribe: <mailto:unsub@shop.example>",
      "Content-Type: text/html; charset=UTF-8",
      "",
      "<html><head><style>.x{color:red}</style></head><body><h1>50% OFF</h1><p>Click now!</p></body></html>",
    ].join("\r\n");
    const parsedHtml = await parseRawMimeMessage(htmlOnly, { uid: 102, mailbox: "INBOX", isReadRemote: false });
    expect(parsedHtml.textBody).toContain("50% OFF");
    expect(parsedHtml.textBody).not.toContain("<style>");
    expect(parsedHtml.headers["list-unsubscribe"]).toContain("unsub@shop.example");
  });

  test("encrypts mail auth codes on disk and never leaks authCode in public views", async () => {
    const home = makeTempHome();
    const transport = new MockMailTransport();
    const svc = new MailSecretaryService({ homeDir: home, transport });
    try {
      const added = await svc.addAccount({
        email: "dqrcsc@163.com",
        authCode: "SUPER_SECRET_163_AUTH_CODE_999",
      });
      expect(added.ok).toBe(true);
      expect(added.account.provider).toBe("163");
      expect(added.account.hasAuthCode).toBe(true);
      expect("authCode" in added.account).toBe(false);

      const encDisk = fs.readFileSync(path.join(home, "mail-accounts.enc.json"), "utf8");
      expect(encDisk).not.toContain("SUPER_SECRET_163_AUTH_CODE_999");
      expect(encDisk).toContain("aes-256-gcm");

      // Reopen store to verify round-trip decryption
      const store2 = new MailStore(home);
      try {
        const reloaded = store2.getAccount("dqrcsc@163.com");
        expect(reloaded?.authCode).toBe("SUPER_SECRET_163_AUTH_CODE_999");
      } finally {
        store2.close();
      }
    } finally {
      svc.dispose();
    }
  });

  test("rules filter bulk promos without LLM, while LLM triages real emails and falls back gracefully", async () => {
    let llmCalls = 0;
    const cfg = {
      enabled: true,
      pollIntervalMinutes: 10,
      initialLookbackHours: 48,
      initialMaxMessages: 50,
      briefSchedule: ["08:30", "18:30"],
      briefTtsEnabled: true,
      urgentPushEnabled: true,
      vipSenders: ["boss@corp.com"],
      mutedDomains: ["spam.example"],
      archiveFolder: "OMS-Archive",
    };

    const promoMail: ParsedIncomingMail = {
      uid: 1,
      mailbox: "INBOX",
      messageId: "<p1>",
      from: { name: "某电商", address: "deals@mall.com" },
      to: [{ address: "u@163.com" }],
      cc: [],
      subject: "双十一限时优惠满减红包",
      dateMs: Date.now(),
      snippet: "全场低至5折领券立减",
      textBody: "全场低至5折领券立减",
      attachments: [],
      headers: { "list-unsubscribe": "<https://mall.com/unsub>" },
      isReadRemote: false,
    };
    const promoRes = await triageIncomingMail(promoMail, cfg, async () => {
      llmCalls++;
      return "{}";
    });
    expect(promoRes.category).toBe("noise");
    expect(promoRes.triageEngine).toBe("rule");
    expect(llmCalls).toBe(0);

    const workMail: ParsedIncomingMail = {
      uid: 2,
      mailbox: "INBOX",
      messageId: "<w1>",
      from: { name: "王总监", address: "boss@corp.com" },
      to: [{ address: "u@163.com" }],
      cc: [],
      subject: "Q4 预算方案请今天确认",
      dateMs: Date.now(),
      snippet: "请确认附件中的最终预算数字并在下午五点前回复。",
      textBody: "请确认附件中的最终预算数字并在下午五点前回复。",
      attachments: [{ filename: "Q4.xlsx", contentType: "application/vnd.ms-excel", size: 20480 }],
      headers: {},
      isReadRemote: false,
    };
    const llmRes = await triageIncomingMail(workMail, cfg, async () => {
      llmCalls++;
      return JSON.stringify({
        category: "urgent",
        score: 95,
        oneLineSummary: "王总监要求今日 17:00 前确认 Q4 预算表并回复",
        keyPoints: ["需核对 Q4.xlsx 最终预算数字", "截止时间今日 17:00"],
        actionItems: [{ title: "核对并回复 Q4 预算表", dueHint: "今天 17:00" }],
        needsReply: true,
        suggestedReply: "王总监您好，Q4 预算表已收到，我核对后于今天下午 5 点前回复您。",
      });
    });
    expect(llmCalls).toBe(1);
    expect(llmRes.category).toBe("urgent");
    expect(llmRes.triageEngine).toBe("llm");
    expect(llmRes.actionItems[0]?.title).toBe("核对并回复 Q4 预算表");
    expect(llmRes.needsReply).toBe(true);
    expect(llmRes.suggestedReply).toContain("今天下午 5 点前");
  });

  test("runs full Smart Secretary workflow: idempotent sync, commitments, urgent push, scheduled briefing+TTS, safe archive, and confirmed send", async () => {
    const home = makeTempHome();
    const transport = new MockMailTransport();
    const commitments: Array<{ title: string; dueHint?: string; source: string }> = [];
    const urgentPushes: string[] = [];
    const briefDeliveries: Array<{ slotKey: string; pushToPhone: boolean; speakTts: boolean }> = [];

    const now = Date.now();
    transport.inboxMessages = [
      {
        uid: 10,
        mailbox: "INBOX",
        messageId: "<u10@bank.com>",
        from: { name: "银行风控", address: "alert@bank.com" },
        to: [{ address: "me@163.com" }],
        cc: [],
        subject: "安全警报：检测到异地登录尝试",
        dateMs: now - 10 * 60_000,
        snippet: "如非本人操作请立即修改密码并确认",
        textBody: "检测到异地登录尝试，如非本人操作请立即确认。",
        attachments: [],
        headers: {},
        isReadRemote: false,
      },
      {
        uid: 11,
        mailbox: "INBOX",
        messageId: "<p11@promo.com>",
        from: { name: "广告促销", address: "ads@promo.com" },
        to: [{ address: "me@163.com" }],
        cc: [],
        subject: "会员专享限时折扣满减特惠",
        dateMs: now - 8 * 60_000,
        snippet: "领券立减 50%",
        textBody: "领券立减 50%",
        attachments: [],
        headers: { "list-unsubscribe": "<mailto:u@promo.com>" },
        isReadRemote: false,
      },
      {
        uid: 12,
        mailbox: "INBOX",
        messageId: "<a12@partner.com>",
        from: { name: "李经理", address: "li@partner.com" },
        to: [{ address: "me@163.com" }],
        cc: [],
        subject: "下周合作方案请确认时间",
        dateMs: now - 5 * 60_000,
        snippet: "请回复确认周三上午是否方便线上评审？",
        textBody: "您好，请回复确认周三上午 10 点是否方便进行方案评审？",
        attachments: [],
        headers: {},
        isReadRemote: false,
      },
    ];

    const svc = new MailSecretaryService({
      homeDir: home,
      transport,
      llmInvoker: async () => null, // exercise deterministic rule + heuristic path
      hooks: {
        onAddCommitment: (c) => commitments.push(c),
        onUrgentMail: async (m) => {
          urgentPushes.push(m.id);
        },
        onDeliverBriefing: async (b, opts) => {
          briefDeliveries.push({ slotKey: b.slotKey, ...opts });
          return { pushed: opts.pushToPhone, ttsPlayed: opts.speakTts };
        },
      },
    });

    try {
      await svc.addAccount({ email: "me@163.com", authCode: "AUTH_CODE_123456" });

      // 1. First sync imports all 3 messages, pushes urgent alert, extracts commitments
      const sync1 = await svc.syncAllAccounts();
      expect(sync1.ok).toBe(true);
      expect(sync1.results[0].inserted).toBe(3);
      expect(urgentPushes.length).toBe(1);
      expect(commitments.length).toBeGreaterThanOrEqual(2);

      // 2. Second sync is strictly idempotent (no duplicate inserts or urgent alerts)
      const sync2 = await svc.syncAllAccounts();
      expect(sync2.results[0].inserted).toBe(0);
      expect(urgentPushes.length).toBe(1);

      // 3. Scheduler triggers 08:30 briefing exactly once silently by default (no proactive TTS)
      const morning = new Date(2026, 11, 6, 8, 30, 0).getTime();
      const tick1 = await svc.runSchedulerTick(morning);
      expect(tick1.briefedSlot).toBe("2026-12-06 08:30");
      expect(briefDeliveries.length).toBe(1);
      expect(briefDeliveries[0]).toEqual({
        slotKey: "2026-12-06 08:30",
        pushToPhone: true,
        speakTts: false,
      });
      const tick2 = await svc.runSchedulerTick(morning + 15_000);
      expect(tick2.briefedSlot).toBeUndefined();
      expect(briefDeliveries.length).toBe(1);

      // 4. Dry-run and real archive-noise only moves noise mail (uid=11) to OMS-Archive
      const dry = await svc.archiveNoise({ dryRun: true });
      expect(dry.items.length).toBe(1);
      expect(transport.archivedCalls.length).toBe(0);

      const cleaned = await svc.archiveNoise({ dryRun: false });
      expect(cleaned.archivedCount).toBe(1);
      expect(transport.archivedCalls).toEqual([{ uids: [11], folder: "OMS-Archive" }]);

      // 5. Draft reply + explicit confirmation guard before SMTP send
      const actionMail = svc.listMessages({ category: "action" })[0];
      expect(actionMail).toBeDefined();
      const draft = await svc.createReplyDraft({
        mailId: actionMail.id,
        instruction: "周三上午10点可以，准时参加。",
      });
      expect(draft.to).toEqual(["li@partner.com"]);
      expect(draft.subject).toBe("Re: 下周合作方案请确认时间");
      expect(draft.status).toBe("draft");

      // Must reject unconfirmed send
      await expect(svc.sendDraft({ draftId: draft.draftId, confirmed: false })).rejects.toThrow(/显式确认/);
      expect(transport.sentDrafts.length).toBe(0);

      // Confirmed send succeeds once and rejects replay
      const sent = await svc.sendDraft({ draftId: draft.draftId, confirmed: true });
      expect(sent.ok).toBe(true);
      expect(sent.draft.status).toBe("sent");
      expect(transport.sentDrafts.length).toBe(1);
      await expect(svc.sendDraft({ draftId: draft.draftId, confirmed: true })).rejects.toThrow(/禁止重复发送/);
    } finally {
      svc.dispose();
    }
  });
});
