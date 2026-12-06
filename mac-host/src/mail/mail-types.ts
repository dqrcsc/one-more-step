export type MailProviderPreset = "163" | "126" | "qq" | "custom";

export type MailCategory = "urgent" | "action" | "digest" | "noise";

export interface MailProviderDefaults {
  provider: MailProviderPreset;
  label: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  needsImapId: boolean;
  defaultArchiveFolder: string;
  draftsFolder: string;
}

export const MAIL_PROVIDER_PRESETS: Record<Exclude<MailProviderPreset, "custom">, MailProviderDefaults> = {
  "163": {
    provider: "163",
    label: "网易 163 邮箱",
    imapHost: "imap.163.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    smtpSecure: true,
    needsImapId: true,
    defaultArchiveFolder: "OMS-Archive",
    draftsFolder: "Drafts",
  },
  "126": {
    provider: "126",
    label: "网易 126 邮箱",
    imapHost: "imap.126.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.126.com",
    smtpPort: 465,
    smtpSecure: true,
    needsImapId: true,
    defaultArchiveFolder: "OMS-Archive",
    draftsFolder: "Drafts",
  },
  qq: {
    provider: "qq",
    label: "QQ / Foxmail 邮箱",
    imapHost: "imap.qq.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    smtpSecure: true,
    needsImapId: false,
    defaultArchiveFolder: "OMS-Archive",
    draftsFolder: "Drafts",
  },
};

export function inferMailProvider(email: string): MailProviderPreset {
  const domain = String(email || "")
    .trim()
    .toLowerCase()
    .split("@")[1] || "";
  if (domain === "163.com" || domain === "yeah.net") return "163";
  if (domain === "126.com") return "126";
  if (domain === "qq.com" || domain === "foxmail.com" || domain === "vip.qq.com") return "qq";
  return "custom";
}

export interface MailAccountConfig {
  id: string;
  label: string;
  email: string;
  provider: MailProviderPreset;
  authCode: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  needsImapId: boolean;
  archiveFolder: string;
  draftsFolder: string;
  enabled: boolean;
  createdAtMs: number;
  updatedAtMs: number;
  lastSyncAtMs?: number;
  lastError?: string;
}

export type MailAccountPublic = Omit<MailAccountConfig, "authCode"> & {
  hasAuthCode: boolean;
};

export function toPublicMailAccount(acc: MailAccountConfig): MailAccountPublic {
  const { authCode, ...rest } = acc;
  return {
    ...rest,
    hasAuthCode: Boolean(authCode && authCode.trim().length > 0),
  };
}

export interface MailAddress {
  name?: string;
  address: string;
}

export interface MailAttachmentMeta {
  filename: string;
  contentType: string;
  size: number;
}

export interface ParsedIncomingMail {
  uid: number;
  mailbox: string;
  messageId: string;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  subject: string;
  dateMs: number;
  snippet: string;
  textBody: string;
  attachments: MailAttachmentMeta[];
  headers: Record<string, string>;
  isReadRemote: boolean;
}

export interface MailActionItem {
  title: string;
  dueHint?: string;
}

export interface MailTriageResult {
  category: MailCategory;
  score: number;
  oneLineSummary: string;
  keyPoints: string[];
  actionItems: MailActionItem[];
  needsReply: boolean;
  suggestedReply?: string;
  ruleMatched?: string;
  triageEngine: "rule" | "llm" | "heuristic";
}

export interface StoredMailRecord {
  id: string;
  accountId: string;
  accountEmail: string;
  mailbox: string;
  uid: number;
  messageId: string;
  fromName: string;
  fromEmail: string;
  to: MailAddress[];
  cc: MailAddress[];
  subject: string;
  dateMs: number;
  snippet: string;
  textBody: string;
  attachments: MailAttachmentMeta[];
  headers: Record<string, string>;
  category: MailCategory;
  score: number;
  oneLineSummary: string;
  keyPoints: string[];
  actionItems: MailActionItem[];
  needsReply: boolean;
  suggestedReply?: string;
  ruleMatched?: string;
  triageEngine: "rule" | "llm" | "heuristic";
  isReadRemote: boolean;
  archivedRemote: boolean;
  notifiedUrgent: boolean;
  commitmentSynced: boolean;
  briefedAtMs?: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface MailDraftRecord {
  draftId: string;
  accountId: string;
  replyToMailId?: string;
  to: string[];
  cc: string[];
  subject: string;
  bodyText: string;
  inReplyTo?: string;
  status: "draft" | "sent" | "discarded";
  createdAtMs: number;
  updatedAtMs: number;
  sentAtMs?: number;
  sentMessageId?: string;
}

export interface MailBriefCounts {
  total: number;
  urgent: number;
  action: number;
  digest: number;
  noise: number;
  needsReply: number;
}

export interface MailBriefingRecord {
  briefId: string;
  slotKey: string;
  generatedAtMs: number;
  markdown: string;
  ttsScript: string;
  counts: MailBriefCounts;
  pushedToPhone: boolean;
  ttsPlayed: boolean;
}

export interface MailSecretaryConfig {
  enabled: boolean;
  pollIntervalMinutes: number;
  initialLookbackHours: number;
  initialMaxMessages: number;
  briefSchedule: string[];
  briefTtsEnabled: boolean;
  urgentPushEnabled: boolean;
  vipSenders: string[];
  mutedDomains: string[];
  archiveFolder: string;
}

export const DEFAULT_MAIL_SECRETARY_CONFIG: MailSecretaryConfig = {
  enabled: true,
  pollIntervalMinutes: 10,
  initialLookbackHours: 48,
  initialMaxMessages: 50,
  briefSchedule: ["08:30", "18:30"],
  briefTtsEnabled: false,
  urgentPushEnabled: true,
  vipSenders: [],
  mutedDomains: [],
  archiveFolder: "OMS-Archive",
};

export interface MailSyncCursor {
  accountId: string;
  mailbox: string;
  uidValidity: string;
  lastUid: number;
  updatedAtMs: number;
}
