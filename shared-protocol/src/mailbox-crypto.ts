import crypto from "node:crypto";
import { hkdfSha256 } from "./secure-session.js";

export type MailboxSenderRole = "host" | "phone";
export type MailboxCategory =
  | "agent_event"
  | "agent_cmd"
  | "approval_req"
  | "approval_resp"
  | "creative_job"
  | "chief_snapshot";
export type MailboxPriority = "normal" | "urgent";

export interface MailboxEnvelopeV2 {
  v: 2;
  clientMsgId: string;
  senderRole: MailboxSenderRole;
  category: MailboxCategory;
  priority: MailboxPriority;
  createdAtMs: number;
  nonceHex: string;
  ciphertextB64: string;
}

const DEFAULT_MAX_AGE_MS = 72 * 3600 * 1000;
const FUTURE_SKEW_MS = 5 * 60 * 1000;

const VALID_CATEGORIES = new Set<MailboxCategory>([
  "agent_event",
  "agent_cmd",
  "approval_req",
  "approval_resp",
  "creative_job",
  "chief_snapshot",
]);
const VALID_PRIORITIES = new Set<MailboxPriority>(["normal", "urgent"]);

function encodeFields(...values: string[]): Buffer {
  return Buffer.concat(
    values.map((val) => {
      const b = Buffer.from(val, "utf8");
      const len = Buffer.allocUnsafe(4);
      len.writeUInt32BE(b.length, 0);
      return Buffer.concat([len, b]);
    }),
  );
}

function parsePairSecret(pairSecretHex: string): Buffer {
  if (typeof pairSecretHex !== "string" || !/^[a-f0-9]{64}$/i.test(pairSecretHex)) {
    throw new Error("Invalid pairSecretHex for mailbox key derivation");
  }
  return Buffer.from(pairSecretHex.toLowerCase(), "hex");
}

export function deriveMailboxKey(
  pairSecretHex: string,
  wanRoomId: string,
  senderRole: MailboxSenderRole,
): Buffer {
  if (typeof wanRoomId !== "string" || wanRoomId.length < 16) {
    throw new Error("Invalid wanRoomId for mailbox key derivation");
  }
  if (senderRole !== "host" && senderRole !== "phone") {
    throw new Error("Invalid senderRole for mailbox key derivation");
  }
  const psk = parsePairSecret(pairSecretHex);
  const direction = senderRole === "host" ? "mac-to-phone" : "phone-to-mac";
  try {
    return hkdfSha256(
      psk,
      Buffer.from(wanRoomId, "utf8"),
      encodeFields("oms-v4-mailbox", direction),
      32,
    );
  } finally {
    psk.fill(0);
  }
}

function buildMailboxAad(
  wanRoomId: string,
  senderRole: MailboxSenderRole,
  clientMsgId: string,
  category: MailboxCategory,
  priority: MailboxPriority,
  createdAtMs: number,
): Buffer {
  return encodeFields(
    "oms-mailbox-v2",
    wanRoomId,
    senderRole,
    clientMsgId,
    category,
    priority,
    String(createdAtMs),
  );
}

export function sealMailboxEnvelope(params: {
  pairSecretHex: string;
  wanRoomId: string;
  senderRole: MailboxSenderRole;
  clientMsgId: string;
  category: MailboxCategory;
  priority?: MailboxPriority;
  createdAtMs?: number;
  payload: Record<string, unknown>;
  nonceHex?: string;
}): MailboxEnvelopeV2 {
  const priority: MailboxPriority = params.priority ?? "normal";
  if (!VALID_PRIORITIES.has(priority)) {
    throw new Error("Invalid mailbox priority");
  }
  if (!VALID_CATEGORIES.has(params.category)) {
    throw new Error("Invalid mailbox category");
  }
  if (typeof params.clientMsgId !== "string" || params.clientMsgId.length === 0) {
    throw new Error("Invalid mailbox clientMsgId");
  }
  const createdAtMs = params.createdAtMs ?? Date.now();
  if (typeof createdAtMs !== "number" || !Number.isFinite(createdAtMs)) {
    throw new Error("Invalid mailbox createdAtMs");
  }
  if (!params.payload || typeof params.payload !== "object" || Array.isArray(params.payload)) {
    throw new Error("Mailbox payload must be a JSON object");
  }

  let nonce: Buffer;
  if (params.nonceHex !== undefined) {
    if (typeof params.nonceHex !== "string" || !/^[a-f0-9]{24}$/i.test(params.nonceHex)) {
      throw new Error("Mailbox nonce must be 12 bytes");
    }
    nonce = Buffer.from(params.nonceHex.toLowerCase(), "hex");
  } else {
    nonce = crypto.randomBytes(12);
  }
  if (nonce.length !== 12) {
    throw new Error("Mailbox nonce must be 12 bytes");
  }

  const key = deriveMailboxKey(params.pairSecretHex, params.wanRoomId, params.senderRole);
  try {
    const aad = buildMailboxAad(
      params.wanRoomId,
      params.senderRole,
      params.clientMsgId,
      params.category,
      priority,
      createdAtMs,
    );
    const plaintext = Buffer.from(JSON.stringify(params.payload), "utf8");
    const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
    cipher.setAAD(aad);
    const body = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    return {
      v: 2,
      clientMsgId: params.clientMsgId,
      senderRole: params.senderRole,
      category: params.category,
      priority,
      createdAtMs,
      nonceHex: nonce.toString("hex"),
      ciphertextB64: body.toString("base64"),
    };
  } finally {
    key.fill(0);
  }
}

export function openMailboxEnvelope(params: {
  pairSecretHex: string;
  wanRoomId: string;
  expectedSenderRole: MailboxSenderRole;
  envelope: MailboxEnvelopeV2;
  nowMs?: number;
  maxAgeMs?: number;
}): Record<string, unknown> {
  const env = params.envelope;
  if (!env || env.v !== 2 || env.senderRole !== params.expectedSenderRole) {
    throw new Error("Invalid mailbox envelope version or senderRole");
  }
  if (typeof env.createdAtMs !== "number" || !Number.isFinite(env.createdAtMs)) {
    throw new Error("Invalid mailbox envelope createdAtMs");
  }
  const nowMs = params.nowMs ?? Date.now();
  const maxAgeMs = params.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  if (env.createdAtMs > nowMs + FUTURE_SKEW_MS || nowMs - env.createdAtMs > maxAgeMs) {
    throw new Error("Mailbox envelope expired or outside valid clock window");
  }
  if (typeof env.clientMsgId !== "string" || env.clientMsgId.length === 0) {
    throw new Error("Invalid mailbox envelope clientMsgId");
  }
  if (!VALID_CATEGORIES.has(env.category) || !VALID_PRIORITIES.has(env.priority)) {
    throw new Error("Invalid mailbox envelope category or priority");
  }
  if (
    typeof env.nonceHex !== "string" ||
    !/^[a-f0-9]{24}$/i.test(env.nonceHex) ||
    typeof env.ciphertextB64 !== "string"
  ) {
    throw new Error("Invalid mailbox nonce or ciphertext length");
  }
  const nonce = Buffer.from(env.nonceHex.toLowerCase(), "hex");
  const raw = Buffer.from(env.ciphertextB64, "base64");
  if (nonce.length !== 12 || raw.length < 18) {
    throw new Error("Invalid mailbox nonce or ciphertext length");
  }
  const ciphertext = raw.subarray(0, raw.length - 16);
  const authTag = raw.subarray(raw.length - 16);
  const key = deriveMailboxKey(params.pairSecretHex, params.wanRoomId, env.senderRole);
  try {
    const aad = buildMailboxAad(
      params.wanRoomId,
      env.senderRole,
      env.clientMsgId,
      env.category,
      env.priority,
      env.createdAtMs,
    );
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    const plainBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const parsed = JSON.parse(plainBuf.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Mailbox payload must be a JSON object");
    }
    return parsed as Record<string, unknown>;
  } finally {
    key.fill(0);
  }
}
