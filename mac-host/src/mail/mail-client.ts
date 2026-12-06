import { ImapFlow } from "imapflow";
import { simpleParser, type ParsedMail } from "mailparser";
import nodemailer from "nodemailer";
import type {
  MailAccountConfig,
  MailAddress,
  MailAttachmentMeta,
  MailDraftRecord,
  MailSyncCursor,
  ParsedIncomingMail,
} from "./mail-types.js";

const MAX_BODY_CHARS = 16_000;
const MAX_SNIPPET_CHARS = 240;

export interface FetchNewMailsOptions {
  mailbox?: string;
  cursor: MailSyncCursor | null;
  initialLookbackHours: number;
  initialMaxMessages: number;
}

export interface FetchNewMailsResult {
  mailbox: string;
  uidValidity: string;
  lastUid: number;
  messages: ParsedIncomingMail[];
}

export interface MailConnectionTestResult {
  ok: boolean;
  imapOk: boolean;
  smtpOk: boolean;
  inboxMessages?: number;
  inboxUnseen?: number;
  error?: string;
}

export interface MailTransportAdapter {
  testConnection(account: MailAccountConfig): Promise<MailConnectionTestResult>;
  fetchNewMails(account: MailAccountConfig, opts: FetchNewMailsOptions): Promise<FetchNewMailsResult>;
  markRead(account: MailAccountConfig, uids: number[], mailbox?: string): Promise<number>;
  archiveMessages(
    account: MailAccountConfig,
    uids: number[],
    mailbox?: string,
    archiveFolder?: string
  ): Promise<number>;
  sendMail(
    account: MailAccountConfig,
    draft: Pick<MailDraftRecord, "to" | "cc" | "subject" | "bodyText" | "inReplyTo">
  ): Promise<{ messageId: string }>;
}

export function stripHtmlToPlainText(html: string): string {
  if (!html) return "";
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function normalizeAddresses(field: any): MailAddress[] {
  if (!field) return [];
  const list = Array.isArray(field) ? field : [field];
  const out: MailAddress[] = [];
  for (const entry of list) {
    const values = Array.isArray(entry?.value) ? entry.value : [];
    for (const v of values) {
      const address = String(v?.address || "").trim().toLowerCase();
      if (!address) continue;
      const name = String(v?.name || "").trim();
      out.push(name ? { name, address } : { address });
    }
  }
  return out;
}

function extractSafeHeaders(parsed: ParsedMail): Record<string, string> {
  const keys = new Set([
    "list-unsubscribe",
    "list-id",
    "precedence",
    "auto-submitted",
    "x-mailer",
    "x-priority",
    "importance",
    "in-reply-to",
    "reply-to",
  ]);
  const out: Record<string, string> = {};
  if (Array.isArray(parsed.headerLines)) {
    for (const hl of parsed.headerLines) {
      const k = String(hl?.key || "").toLowerCase();
      if (!keys.has(k) || out[k]) continue;
      const line = String(hl?.line || "");
      const colon = line.indexOf(":");
      const val = (colon >= 0 ? line.slice(colon + 1) : line).trim();
      if (val) out[k] = val.slice(0, 300);
    }
  }
  for (const k of keys) {
    if (out[k]) continue;
    const val = parsed.headers.get(k);
    if (val === undefined || val === null) continue;
    if (typeof val === "string") {
      out[k] = val.slice(0, 300);
    } else if (typeof val === "object" && "text" in val && typeof (val as any).text === "string") {
      out[k] = String((val as any).text).slice(0, 300);
    } else {
      out[k] = String(val).slice(0, 300);
    }
  }
  return out;
}

export async function parseRawMimeMessage(
  rawSource: Buffer | Uint8Array | string,
  meta: { uid: number; mailbox: string; isReadRemote: boolean }
): Promise<ParsedIncomingMail> {
  const buf = Buffer.isBuffer(rawSource)
    ? rawSource
    : typeof rawSource === "string"
      ? Buffer.from(rawSource, "utf8")
      : Buffer.from(rawSource);

  const parsed = await simpleParser(buf);
  const fromList = normalizeAddresses(parsed.from);
  const from: MailAddress = fromList[0] || { address: "unknown@invalid" };
  const to = normalizeAddresses(parsed.to);
  const cc = normalizeAddresses(parsed.cc);

  const rawText = (parsed.text || "").trim();
  const htmlFallback = typeof parsed.html === "string" ? stripHtmlToPlainText(parsed.html) : "";
  const bodyFull = (rawText || htmlFallback || "").replace(/\r\n/g, "\n").trim();
  const textBody = bodyFull.slice(0, MAX_BODY_CHARS);
  const snippet = bodyFull.replace(/\s+/g, " ").trim().slice(0, MAX_SNIPPET_CHARS);

  const attachments: MailAttachmentMeta[] = (parsed.attachments || []).map((att) => ({
    filename: String(att.filename || "attachment"),
    contentType: String(att.contentType || "application/octet-stream"),
    size: Number(att.size) || 0,
  }));

  const dateMs =
    parsed.date instanceof Date && Number.isFinite(parsed.date.getTime())
      ? parsed.date.getTime()
      : Date.now();

  return {
    uid: meta.uid,
    mailbox: meta.mailbox,
    messageId: String(parsed.messageId || `uid-${meta.mailbox}-${meta.uid}`).trim(),
    from,
    to,
    cc,
    subject: String(parsed.subject || "(无主题)").trim(),
    dateMs,
    snippet,
    textBody,
    attachments,
    headers: extractSafeHeaders(parsed),
    isReadRemote: meta.isReadRemote,
  };
}

export function buildImapClientOptions(account: MailAccountConfig) {
  return {
    host: account.imapHost,
    port: account.imapPort,
    secure: account.imapSecure,
    auth: {
      user: account.email,
      pass: account.authCode,
    },
    // Always identify clientInfo; critical for NetEase 163/126 RFC 2971 IMAP ID requirement
    // (otherwise SELECT INBOX fails with "NO SELECT Unsafe Login").
    clientInfo: {
      name: "OneMoreStep",
      version: "4.4.2",
      vendor: "OneMoreStep",
      "support-email": account.email,
    },
    logger: false as const,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 45_000,
  };
}

export class ImapSmtpMailClient implements MailTransportAdapter {
  private createImapClient(account: MailAccountConfig): ImapFlow {
    return new ImapFlow(buildImapClientOptions(account));
  }

  private async withImap<T>(account: MailAccountConfig, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    const client = this.createImapClient(account);
    try {
      await client.connect();
      return await fn(client);
    } finally {
      try {
        await client.logout();
      } catch {
        try {
          client.close();
        } catch {}
      }
    }
  }

  public async testConnection(account: MailAccountConfig): Promise<MailConnectionTestResult> {
    let imapOk = false;
    let smtpOk = false;
    let inboxMessages = 0;
    let inboxUnseen = 0;
    const errors: string[] = [];

    try {
      await this.withImap(account, async (client) => {
        const status = await client.status("INBOX", { messages: true, unseen: true });
        if (status && typeof status === "object") {
          inboxMessages = Number(status.messages) || 0;
          inboxUnseen = Number(status.unseen) || 0;
        }
        imapOk = true;
      });
    } catch (err: any) {
      errors.push(`IMAP: ${err?.responseText || err?.message || String(err)}`);
    }

    try {
      const transporter = nodemailer.createTransport({
        host: account.smtpHost,
        port: account.smtpPort,
        secure: account.smtpSecure,
        auth: {
          user: account.email,
          pass: account.authCode,
        },
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
      });
      await transporter.verify();
      smtpOk = true;
    } catch (err: any) {
      errors.push(`SMTP: ${err?.message || String(err)}`);
    }

    return {
      ok: imapOk && smtpOk,
      imapOk,
      smtpOk,
      ...(imapOk ? { inboxMessages, inboxUnseen } : {}),
      ...(errors.length > 0 ? { error: errors.join(" | ") } : {}),
    };
  }

  public async fetchNewMails(
    account: MailAccountConfig,
    opts: FetchNewMailsOptions
  ): Promise<FetchNewMailsResult> {
    const mailbox = opts.mailbox || "INBOX";
    return await this.withImap(account, async (client) => {
      const lock = await client.getMailboxLock(mailbox);
      try {
        const box = client.mailbox;
        const uidValidity = String(box && typeof box === "object" ? box.uidValidity ?? "0" : "0");
        const uidNext = Number(box && typeof box === "object" ? box.uidNext ?? 1 : 1);
        const sameValidity = opts.cursor && opts.cursor.uidValidity === uidValidity;
        const prevLastUid = sameValidity ? opts.cursor!.lastUid : 0;

        let targetUids: number[] = [];
        if (prevLastUid > 0) {
          const allAfter = await client.search({ uid: `${prevLastUid + 1}:*` }, { uid: true });
          const rawUids = Array.isArray(allAfter) ? allAfter : [];
          targetUids = rawUids
            .filter((u) => Number.isFinite(u) && u > prevLastUid)
            .sort((a, b) => a - b)
            .slice(-opts.initialMaxMessages);
        } else {
          const sinceDate = new Date(Date.now() - opts.initialLookbackHours * 3600_000);
          const recent = await client.search({ since: sinceDate }, { uid: true });
          const rawUids = Array.isArray(recent) ? recent : [];
          targetUids = rawUids
            .filter((u) => Number.isFinite(u) && u > 0)
            .sort((a, b) => a - b)
            .slice(-opts.initialMaxMessages);
        }

        const messages: ParsedIncomingMail[] = [];
        let maxSeenUid = prevLastUid;

        if (targetUids.length > 0) {
          for await (const msg of client.fetch(
            targetUids,
            { uid: true, flags: true, source: true },
            { uid: true }
          )) {
            if (!msg.uid || !msg.source) continue;
            if (msg.uid > maxSeenUid) maxSeenUid = msg.uid;
            const isReadRemote = Boolean(msg.flags && msg.flags.has("\\Seen"));
            const parsed = await parseRawMimeMessage(msg.source, {
              uid: msg.uid,
              mailbox,
              isReadRemote,
            });
            messages.push(parsed);
          }
        } else if (prevLastUid === 0 && uidNext > 1) {
          maxSeenUid = uidNext - 1;
        }

        return {
          mailbox,
          uidValidity,
          lastUid: Math.max(prevLastUid, maxSeenUid),
          messages,
        };
      } finally {
        lock.release();
      }
    });
  }

  public async markRead(account: MailAccountConfig, uids: number[], mailbox = "INBOX"): Promise<number> {
    const cleanUids = Array.from(new Set(uids.filter((u) => Number.isInteger(u) && u > 0)));
    if (cleanUids.length === 0) return 0;
    return await this.withImap(account, async (client) => {
      const lock = await client.getMailboxLock(mailbox);
      try {
        await client.messageFlagsAdd(cleanUids, ["\\Seen"], { uid: true });
        return cleanUids.length;
      } finally {
        lock.release();
      }
    });
  }

  public async archiveMessages(
    account: MailAccountConfig,
    uids: number[],
    mailbox = "INBOX",
    archiveFolder?: string
  ): Promise<number> {
    const cleanUids = Array.from(new Set(uids.filter((u) => Number.isInteger(u) && u > 0)));
    if (cleanUids.length === 0) return 0;
    const dest = (archiveFolder || account.archiveFolder || "OMS-Archive").trim();
    return await this.withImap(account, async (client) => {
      // Ensure archive mailbox exists (ignore error if already present)
      try {
        await client.mailboxCreate(dest);
      } catch {
        // already exists or server auto-handles
      }
      const lock = await client.getMailboxLock(mailbox);
      try {
        await client.messageFlagsAdd(cleanUids, ["\\Seen"], { uid: true });
        await client.messageMove(cleanUids, dest, { uid: true });
        return cleanUids.length;
      } finally {
        lock.release();
      }
    });
  }

  public async sendMail(
    account: MailAccountConfig,
    draft: Pick<MailDraftRecord, "to" | "cc" | "subject" | "bodyText" | "inReplyTo">
  ): Promise<{ messageId: string }> {
    const transporter = nodemailer.createTransport({
      host: account.smtpHost,
      port: account.smtpPort,
      secure: account.smtpSecure,
      auth: {
        user: account.email,
        pass: account.authCode,
      },
      connectionTimeout: 20_000,
      greetingTimeout: 15_000,
    });
    const info = await transporter.sendMail({
      from: account.label ? `"${account.label}" <${account.email}>` : account.email,
      to: draft.to.join(", "),
      ...(draft.cc.length > 0 ? { cc: draft.cc.join(", ") } : {}),
      subject: draft.subject,
      text: draft.bodyText,
      ...(draft.inReplyTo ? { inReplyTo: draft.inReplyTo, references: draft.inReplyTo } : {}),
    });
    return { messageId: String(info.messageId || `sent-${Date.now()}`) };
  }
}
