import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const ROOM_ID_RE = /^[A-Za-z0-9_-]{16,128}$/;
const MAX_ROOMS = 64;
const MAX_STORED_ROOMS = 256;
const MAX_MESSAGE_BYTES = 18 * 1024 * 1024; // 18 MiB (> 16 MiB OMS frame + AEAD tag)
const MAX_SOCKET_BUFFER_BYTES = 32 * 1024 * 1024; // 32 MiB backpressure cap
const PING_INTERVAL_MS = 20_000;
const IDLE_TIMEOUT_MS = 65_000;

const DEFAULT_MAX_ROOM_ITEMS = 256;
const DEFAULT_TTL_MS = 72 * 3600 * 1000;
const MAX_ENVELOPE_CIPHERTEXT_B64 = 262_144; // ~192 KB per mailbox control/diff envelope
const MAX_ACKED_MSG_ID_HISTORY = 512;

const MAX_OTA_APK_BYTES = 128 * 1024 * 1024; // 128 MiB cap (matches Android VerifiedOtaPolicy)
const OTA_KEEP_RECENT_FILES = 3;
const OTA_FILENAME_RE = /^[A-Za-z0-9._-]{1,128}\.apk$/;
const OTA_SHA256_RE = /^[0-9a-f]{64}$/i;
const OTA_SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9._-]+)?$/;
const OTA_CHANNELS = new Set(["release", "hotfix"]);
const MAX_OTA_RELEASE_NOTES_CHARS = 4096;

const VALID_MAILBOX_CATEGORIES = new Set([
  "agent_event",
  "agent_cmd",
  "approval_req",
  "approval_resp",
  "creative_job",
  "chief_snapshot",
]);
const VALID_MAILBOX_PRIORITIES = new Set(["normal", "urgent"]);

function sha256Buf(input) {
  return crypto.createHash("sha256").update(String(input), "utf8").digest();
}

function assertValidRoomId(roomId) {
  if (typeof roomId !== "string" || !ROOM_ID_RE.test(roomId)) {
    throw new Error("Invalid roomId");
  }
}

function parseAfterSeq(raw) {
  if (raw === null || raw === undefined || raw === "") return 0;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < 0) return null;
  return num;
}

export function verifyBearerToken(authHeader, expectedToken) {
  if (!expectedToken) return false;
  if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) return false;
  const provided = authHeader.slice(7).trim();
  if (!provided) return false;
  return crypto.timingSafeEqual(sha256Buf(provided), sha256Buf(expectedToken));
}

export class RoomMailboxStore {
  constructor({
    storageDir = "",
    maxRoomItems = DEFAULT_MAX_ROOM_ITEMS,
    ttlMs = DEFAULT_TTL_MS,
  } = {}) {
    this.storageDir = storageDir ? path.resolve(String(storageDir)) : "";
    this.maxRoomItems = Math.max(1, Math.floor(Number(maxRoomItems) || DEFAULT_MAX_ROOM_ITEMS));
    this.ttlMs = Math.max(1, Math.floor(Number(ttlMs) || DEFAULT_TTL_MS));
    this.stateByRoom = new Map();
    this.tmpSeq = 0;
    if (this.storageDir) {
      fs.mkdirSync(this.storageDir, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(this.storageDir, 0o700);
      } catch {}
      this.loadAllFromDisk();
    }
  }

  roomFilePath(roomId) {
    assertValidRoomId(roomId);
    if (!this.storageDir) {
      throw new Error("storageDir is not configured");
    }
    const target = path.resolve(this.storageDir, `${roomId}.json`);
    if (path.dirname(target) !== this.storageDir || path.basename(target) !== `${roomId}.json`) {
      throw new Error("Invalid roomId path");
    }
    return target;
  }

  loadAllFromDisk() {
    if (!this.storageDir || !fs.existsSync(this.storageDir)) return;
    for (const entry of fs.readdirSync(this.storageDir)) {
      if (!entry.endsWith(".json")) continue;
      const roomId = entry.slice(0, -5);
      if (!ROOM_ID_RE.test(roomId)) continue;
      try {
        const filePath = this.roomFilePath(roomId);
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile()) continue;
        const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
        if (!raw || typeof raw.nextSeq !== "number" || !Array.isArray(raw.items)) continue;
        const sanitizedItems = [];
        for (const it of raw.items) {
          if (
            it &&
            typeof it.seq === "number" &&
            Number.isSafeInteger(it.seq) &&
            it.seq >= 1 &&
            typeof it.storedAtMs === "number" &&
            Number.isFinite(it.storedAtMs) &&
            it.envelope &&
            (it.envelope.senderRole === "host" || it.envelope.senderRole === "phone") &&
            this.validateEnvelope(it.envelope, it.envelope.senderRole)
          ) {
            sanitizedItems.push({
              seq: it.seq,
              storedAtMs: it.storedAtMs,
              envelope: this.sanitizeEnvelope(it.envelope),
            });
          }
        }
        const ackedClientMsgs = Array.isArray(raw.ackedClientMsgs)
          ? raw.ackedClientMsgs
              .filter(
                (m) =>
                  m &&
                  (m.senderRole === "host" || m.senderRole === "phone") &&
                  typeof m.clientMsgId === "string" &&
                  typeof m.seq === "number",
              )
              .slice(-MAX_ACKED_MSG_ID_HISTORY)
          : [];
        let chiefSnapshot = null;
        if (
          raw.chiefSnapshot &&
          typeof raw.chiefSnapshot.storedAtMs === "number" &&
          Number.isFinite(raw.chiefSnapshot.storedAtMs) &&
          raw.chiefSnapshot.envelope &&
          raw.chiefSnapshot.envelope.senderRole === "host" &&
          raw.chiefSnapshot.envelope.category === "chief_snapshot" &&
          this.validateEnvelope(raw.chiefSnapshot.envelope, "host")
        ) {
          chiefSnapshot = {
            storedAtMs: raw.chiefSnapshot.storedAtMs,
            envelope: this.sanitizeEnvelope(raw.chiefSnapshot.envelope),
          };
        }
        this.stateByRoom.set(roomId, {
          nextSeq: Math.max(1, Math.floor(raw.nextSeq)),
          hostLastSeenAtMs: Number(raw.hostLastSeenAtMs) || 0,
          phoneLastSeenAtMs: Number(raw.phoneLastSeenAtMs) || 0,
          ackedByHostSeq: Math.max(0, Math.floor(Number(raw.ackedByHostSeq) || 0)),
          ackedByPhoneSeq: Math.max(0, Math.floor(Number(raw.ackedByPhoneSeq) || 0)),
          items: sanitizedItems,
          ackedClientMsgs,
          chiefSnapshot,
        });
      } catch {
        // Ignore corrupted room snapshot file
      }
    }
  }

  persistRoom(roomId) {
    assertValidRoomId(roomId);
    if (!this.storageDir) return;
    const st = this.stateByRoom.get(roomId);
    if (!st) return;
    const target = this.roomFilePath(roomId);
    const tmp = `${target}.tmp.${process.pid}.${++this.tmpSeq}`;
    fs.writeFileSync(tmp, JSON.stringify(st), { mode: 0o600 });
    try {
      fs.chmodSync(tmp, 0o600);
    } catch {}
    fs.renameSync(tmp, target);
  }

  evictStaleEmptyRoomIfNeeded() {
    if (this.stateByRoom.size < MAX_STORED_ROOMS) return;
    let candidateRoomId = null;
    let oldestTs = Infinity;
    for (const [rid, st] of this.stateByRoom.entries()) {
      if (st.items.length === 0) {
        const lastTs = Math.max(st.hostLastSeenAtMs || 0, st.phoneLastSeenAtMs || 0);
        if (lastTs < oldestTs) {
          oldestTs = lastTs;
          candidateRoomId = rid;
        }
      }
    }
    if (candidateRoomId) {
      this.stateByRoom.delete(candidateRoomId);
      if (this.storageDir) {
        try {
          fs.rmSync(this.roomFilePath(candidateRoomId), { force: true });
        } catch {}
      }
    }
  }

  ensureRoomState(roomId) {
    assertValidRoomId(roomId);
    let st = this.stateByRoom.get(roomId);
    if (!st) {
      this.evictStaleEmptyRoomIfNeeded();
      st = {
        nextSeq: 1,
        hostLastSeenAtMs: 0,
        phoneLastSeenAtMs: 0,
        ackedByHostSeq: 0,
        ackedByPhoneSeq: 0,
        items: [],
        ackedClientMsgs: [],
        chiefSnapshot: null,
      };
      this.stateByRoom.set(roomId, st);
    }
    return st;
  }

  getLatestSeq(roomId) {
    assertValidRoomId(roomId);
    const st = this.stateByRoom.get(roomId);
    return st ? st.nextSeq - 1 : 0;
  }

  getRoomMeta(roomId) {
    assertValidRoomId(roomId);
    const st = this.ensureRoomState(roomId);
    return {
      latestSeq: st.nextSeq - 1,
      hostLastSeenAtMs: st.hostLastSeenAtMs,
      phoneLastSeenAtMs: st.phoneLastSeenAtMs,
    };
  }

  touchPresence(roomId, role, nowMs = Date.now(), persist = false) {
    assertValidRoomId(roomId);
    const st = this.ensureRoomState(roomId);
    if (role === "host") st.hostLastSeenAtMs = nowMs;
    else if (role === "phone") st.phoneLastSeenAtMs = nowMs;
    if (persist) {
      this.persistRoom(roomId);
    }
  }

  pruneExpired(st, nowMs = Date.now()) {
    const beforeLen = st.items.length;
    st.items = st.items.filter((it) => nowMs - it.storedAtMs <= this.ttlMs);
    while (st.items.length > this.maxRoomItems) {
      const normalIdx = st.items.findIndex((it) => it.envelope.priority !== "urgent");
      st.items.splice(normalIdx >= 0 ? normalIdx : 0, 1);
    }
    return st.items.length !== beforeLen;
  }

  validateEnvelope(env, expectedRole) {
    if (!env || typeof env !== "object" || env.v !== 2 || env.senderRole !== expectedRole) {
      return false;
    }
    if (expectedRole !== "host" && expectedRole !== "phone") return false;
    if (
      typeof env.clientMsgId !== "string" ||
      env.clientMsgId.trim().length < 1 ||
      env.clientMsgId.length > 128
    ) {
      return false;
    }
    if (
      !VALID_MAILBOX_CATEGORIES.has(env.category) ||
      !VALID_MAILBOX_PRIORITIES.has(env.priority)
    ) {
      return false;
    }
    if (typeof env.nonceHex !== "string" || !/^[a-f0-9]{24}$/i.test(env.nonceHex)) {
      return false;
    }
    if (
      typeof env.ciphertextB64 !== "string" ||
      env.ciphertextB64.length < 24 ||
      env.ciphertextB64.length > MAX_ENVELOPE_CIPHERTEXT_B64
    ) {
      return false;
    }
    if (typeof env.createdAtMs !== "number" || !Number.isFinite(env.createdAtMs)) {
      return false;
    }
    return true;
  }

  sanitizeEnvelope(env) {
    return {
      v: 2,
      clientMsgId: env.clientMsgId,
      senderRole: env.senderRole,
      category: env.category,
      priority: env.priority,
      createdAtMs: env.createdAtMs,
      nonceHex: env.nonceHex.toLowerCase(),
      ciphertextB64: env.ciphertextB64,
    };
  }

  append(roomId, senderRole, envelope, nowMs = Date.now()) {
    assertValidRoomId(roomId);
    if (!this.validateEnvelope(envelope, senderRole)) {
      throw new Error("Invalid MailboxEnvelopeV2");
    }
    const cleanEnvelope = this.sanitizeEnvelope(envelope);
    const st = this.ensureRoomState(roomId);
    this.pruneExpired(st, nowMs);

    const dup = st.items.find(
      (it) =>
        it.envelope.senderRole === senderRole &&
        it.envelope.clientMsgId === cleanEnvelope.clientMsgId,
    );
    if (dup) return dup;

    const ackedDup = st.ackedClientMsgs.find(
      (m) => m.senderRole === senderRole && m.clientMsgId === cleanEnvelope.clientMsgId,
    );
    if (ackedDup) {
      return { seq: ackedDup.seq, storedAtMs: nowMs, envelope: cleanEnvelope };
    }

    const item = { seq: st.nextSeq++, storedAtMs: nowMs, envelope: cleanEnvelope };
    st.items.push(item);
    this.pruneExpired(st, nowMs);
    this.persistRoom(roomId);
    return item;
  }

  putChiefSnapshot(roomId, envelope, nowMs = Date.now()) {
    assertValidRoomId(roomId);
    if (!this.validateEnvelope(envelope, "host") || envelope.category !== "chief_snapshot") {
      throw new Error("Invalid chief_snapshot MailboxEnvelopeV2");
    }
    const cleanEnvelope = this.sanitizeEnvelope(envelope);
    const st = this.ensureRoomState(roomId);
    st.hostLastSeenAtMs = Math.max(st.hostLastSeenAtMs || 0, nowMs);
    st.chiefSnapshot = {
      storedAtMs: nowMs,
      envelope: cleanEnvelope,
    };
    this.persistRoom(roomId);
    return st.chiefSnapshot;
  }

  getChiefSnapshot(roomId, nowMs = Date.now()) {
    assertValidRoomId(roomId);
    const st = this.ensureRoomState(roomId);
    const snap = st.chiefSnapshot;
    if (snap && nowMs - snap.storedAtMs > this.ttlMs) {
      st.chiefSnapshot = null;
      this.persistRoom(roomId);
      return {
        updatedAtMs: 0,
        hostLastSeenAtMs: st.hostLastSeenAtMs,
        envelope: null,
      };
    }
    return {
      updatedAtMs: snap ? snap.storedAtMs : 0,
      hostLastSeenAtMs: st.hostLastSeenAtMs,
      envelope: snap ? snap.envelope : null,
    };
  }

  queryForRecipient(roomId, recipientRole, afterSeq = 0, nowMs = Date.now()) {
    assertValidRoomId(roomId);
    if (recipientRole !== "host" && recipientRole !== "phone") {
      throw new Error("Invalid recipientRole");
    }
    const st = this.ensureRoomState(roomId);
    const pruned = this.pruneExpired(st, nowMs);
    if (pruned) {
      this.persistRoom(roomId);
    }
    const ackedFloor = recipientRole === "host" ? st.ackedByHostSeq : st.ackedByPhoneSeq;
    const effectiveAfter = Math.max(0, Math.floor(Number(afterSeq) || 0), ackedFloor);
    const items = st.items.filter(
      (it) => it.envelope.senderRole !== recipientRole && it.seq > effectiveAfter,
    );
    return {
      latestSeq: st.nextSeq - 1,
      hostLastSeenAtMs: st.hostLastSeenAtMs,
      phoneLastSeenAtMs: st.phoneLastSeenAtMs,
      items: items.map(({ seq, envelope }) => ({ seq, envelope })),
    };
  }

  ackConsume(roomId, recipientRole, upToSeq) {
    assertValidRoomId(roomId);
    if (recipientRole !== "host" && recipientRole !== "phone") {
      throw new Error("Invalid recipientRole");
    }
    const seqNum = Math.max(0, Math.floor(Number(upToSeq) || 0));
    const st = this.ensureRoomState(roomId);
    if (recipientRole === "host") {
      st.ackedByHostSeq = Math.max(st.ackedByHostSeq, seqNum);
    } else {
      st.ackedByPhoneSeq = Math.max(st.ackedByPhoneSeq, seqNum);
    }
    const remaining = [];
    for (const it of st.items) {
      const keep =
        it.envelope.senderRole === "host"
          ? it.seq > st.ackedByPhoneSeq
          : it.seq > st.ackedByHostSeq;
      if (keep) {
        remaining.push(it);
      } else {
        st.ackedClientMsgs.push({
          senderRole: it.envelope.senderRole,
          clientMsgId: it.envelope.clientMsgId,
          seq: it.seq,
        });
      }
    }
    if (st.ackedClientMsgs.length > MAX_ACKED_MSG_ID_HISTORY) {
      st.ackedClientMsgs.splice(0, st.ackedClientMsgs.length - MAX_ACKED_MSG_ID_HISTORY);
    }
    st.items = remaining;
    this.persistRoom(roomId);
  }
}

function sanitizeOtaFilename(raw) {
  const name = String(raw || "").trim();
  if (!name || name.includes("..") || name.includes("/") || name.includes("\\")) return null;
  if (!OTA_FILENAME_RE.test(name)) return null;
  return name;
}

function extractOtaApkFilename(pathname) {
  let tail = null;
  if (pathname.startsWith("/oms-wan/ota/apk/")) {
    tail = pathname.slice("/oms-wan/ota/apk/".length);
  } else if (pathname.startsWith("/ota/apk/")) {
    tail = pathname.slice("/ota/apk/".length);
  }
  if (!tail || tail.includes("/")) return null;
  try {
    tail = decodeURIComponent(tail);
  } catch {
    return null;
  }
  return sanitizeOtaFilename(tail);
}

function parseOtaUploadMetadata(headers, url) {
  const getHeader = (name) => {
    if (typeof headers?.get === "function") {
      return headers.get(name) || "";
    }
    const val = headers?.[name.toLowerCase()];
    return Array.isArray(val) ? String(val[0] || "") : String(val || "");
  };
  const versionName = (
    getHeader("x-oms-version-name") ||
    url.searchParams.get("versionName") ||
    ""
  )
    .trim()
    .replace(/^v/i, "");
  if (!OTA_SEMVER_RE.test(versionName)) {
    return { ok: false, status: 400, error: "Invalid versionName (expected SemVer, e.g. 4.4.3)" };
  }
  const versionCodeRaw = (
    getHeader("x-oms-version-code") ||
    url.searchParams.get("versionCode") ||
    ""
  ).trim();
  if (!/^[1-9]\d{0,8}$/.test(versionCodeRaw)) {
    return { ok: false, status: 400, error: "Invalid versionCode (expected positive integer)" };
  }
  const versionCode = Number(versionCodeRaw);
  const sha256 = (getHeader("x-oms-sha256") || url.searchParams.get("sha256") || "")
    .trim()
    .toLowerCase();
  if (!OTA_SHA256_RE.test(sha256)) {
    return { ok: false, status: 400, error: "Invalid sha256 (expected 64 hex chars)" };
  }
  const channelRaw = (
    getHeader("x-oms-channel") ||
    url.searchParams.get("channel") ||
    "release"
  )
    .trim()
    .toLowerCase();
  const channel = OTA_CHANNELS.has(channelRaw) ? channelRaw : "release";

  const requestedFilename = (
    getHeader("x-oms-apk-filename") ||
    url.searchParams.get("filename") ||
    ""
  ).trim();
  const defaultFilename = `OneMoreStep-v${versionName}-${versionCode}-${sha256.slice(0, 8)}.apk`;
  const apkFilename = requestedFilename ? sanitizeOtaFilename(requestedFilename) : defaultFilename;
  if (!apkFilename) {
    return { ok: false, status: 400, error: "Invalid apkFilename" };
  }

  let releaseNotes = "";
  const notesB64 = getHeader("x-oms-release-notes-b64").trim();
  if (notesB64) {
    try {
      releaseNotes = Buffer.from(notesB64, "base64").toString("utf8");
    } catch {
      releaseNotes = "";
    }
  } else {
    releaseNotes = getHeader("x-oms-release-notes") || url.searchParams.get("releaseNotes") || "";
  }
  if (releaseNotes.length > MAX_OTA_RELEASE_NOTES_CHARS) {
    releaseNotes = releaseNotes.slice(0, MAX_OTA_RELEASE_NOTES_CHARS);
  }

  return {
    ok: true,
    meta: {
      versionName,
      versionCode,
      sha256,
      apkFilename,
      channel,
      releaseNotes: releaseNotes.trim(),
    },
  };
}

function parseByteRange(rangeHeader, fileSize) {
  if (!rangeHeader || typeof rangeHeader !== "string") return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!m) return { invalid: true };
  const startRaw = m[1];
  const endRaw = m[2];
  if (!startRaw && !endRaw) return { invalid: true };
  let start;
  let end;
  if (!startRaw) {
    const suffixLen = Number(endRaw);
    if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) return { invalid: true };
    start = Math.max(0, fileSize - suffixLen);
    end = fileSize - 1;
  } else {
    start = Number(startRaw);
    end = endRaw ? Number(endRaw) : fileSize - 1;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      start >= fileSize ||
      end < start
    ) {
      return { invalid: true };
    }
    end = Math.min(end, fileSize - 1);
  }
  return { invalid: false, start, end };
}

export class OtaReleaseStore {
  constructor({ storageDir = "" } = {}) {
    this.storageDir = storageDir ? path.resolve(String(storageDir)) : "";
    this.tmpSeq = 0;
    this.cachedManifest = null;
    if (this.storageDir) {
      fs.mkdirSync(this.storageDir, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(this.storageDir, 0o700);
      } catch {}
      this.loadLatestFromDisk();
    }
  }

  isConfigured() {
    return Boolean(this.storageDir);
  }

  latestJsonPath() {
    if (!this.storageDir) throw new Error("OTA storageDir is not configured");
    return path.join(this.storageDir, "latest.json");
  }

  apkFilePath(filename) {
    const safe = sanitizeOtaFilename(filename);
    if (!safe || !this.storageDir) return null;
    const target = path.resolve(this.storageDir, safe);
    if (path.dirname(target) !== this.storageDir || path.basename(target) !== safe) {
      return null;
    }
    return target;
  }

  loadLatestFromDisk() {
    this.cachedManifest = null;
    if (!this.storageDir) return null;
    const filePath = this.latestJsonPath();
    if (!fs.existsSync(filePath)) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (
        !raw ||
        typeof raw !== "object" ||
        !OTA_SEMVER_RE.test(String(raw.versionName || "")) ||
        !Number.isSafeInteger(raw.versionCode) ||
        raw.versionCode <= 0 ||
        !OTA_SHA256_RE.test(String(raw.sha256 || "")) ||
        !Number.isSafeInteger(raw.sizeBytes) ||
        raw.sizeBytes <= 0
      ) {
        return null;
      }
      const safeName = sanitizeOtaFilename(raw.apkFilename);
      if (!safeName) return null;
      const apkPath = this.apkFilePath(safeName);
      if (!apkPath || !fs.existsSync(apkPath)) return null;
      const stat = fs.statSync(apkPath);
      if (!stat.isFile() || stat.size !== raw.sizeBytes) return null;
      this.cachedManifest = {
        versionName: String(raw.versionName),
        versionCode: raw.versionCode,
        sha256: String(raw.sha256).toLowerCase(),
        sizeBytes: raw.sizeBytes,
        apkFilename: safeName,
        downloadPath: `/oms-wan/ota/apk/${encodeURIComponent(safeName)}`,
        releaseNotes: typeof raw.releaseNotes === "string" ? raw.releaseNotes : "",
        channel: OTA_CHANNELS.has(raw.channel) ? raw.channel : "release",
        updatedAtMs: Number(raw.updatedAtMs) || Math.floor(stat.mtimeMs),
        updatedAtIso:
          typeof raw.updatedAtIso === "string" && raw.updatedAtIso
            ? raw.updatedAtIso
            : new Date(stat.mtimeMs).toISOString(),
      };
      return this.cachedManifest;
    } catch {
      return null;
    }
  }

  getLatestManifest() {
    if (!this.storageDir) return null;
    if (!this.cachedManifest) {
      return this.loadLatestFromDisk();
    }
    const apkPath = this.apkFilePath(this.cachedManifest.apkFilename);
    if (!apkPath || !fs.existsSync(apkPath)) {
      this.cachedManifest = null;
      return null;
    }
    return this.cachedManifest;
  }

  resolveApkFile(filename) {
    const filePath = this.apkFilePath(filename);
    if (!filePath || !fs.existsSync(filePath)) return null;
    try {
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.size <= 0) return null;
      return { filePath, size: stat.size, filename: path.basename(filePath) };
    } catch {
      return null;
    }
  }

  createUploadTempPath() {
    if (!this.storageDir) throw new Error("OTA storageDir is not configured");
    this.tmpSeq += 1;
    return path.join(this.storageDir, `.upload-${process.pid}-${Date.now()}-${this.tmpSeq}.tmp`);
  }

  commitUploadedApk(tmpPath, meta, actualSize, actualSha256) {
    if (!this.storageDir) throw new Error("OTA storageDir is not configured");
    if (actualSize <= 0 || actualSize > MAX_OTA_APK_BYTES) {
      throw new Error("Uploaded APK size out of bounds");
    }
    if (actualSha256.toLowerCase() !== meta.sha256.toLowerCase()) {
      throw new Error("Uploaded APK SHA-256 mismatch");
    }
    const finalApkPath = this.apkFilePath(meta.apkFilename);
    if (!finalApkPath) throw new Error("Invalid target APK path");
    fs.renameSync(tmpPath, finalApkPath);

    const nowMs = Date.now();
    const manifest = {
      versionName: meta.versionName,
      versionCode: meta.versionCode,
      sha256: actualSha256.toLowerCase(),
      sizeBytes: actualSize,
      apkFilename: meta.apkFilename,
      downloadPath: `/oms-wan/ota/apk/${encodeURIComponent(meta.apkFilename)}`,
      releaseNotes: meta.releaseNotes || "",
      channel: meta.channel || "release",
      updatedAtMs: nowMs,
      updatedAtIso: new Date(nowMs).toISOString(),
    };

    const latestPath = this.latestJsonPath();
    this.tmpSeq += 1;
    const tmpManifestPath = `${latestPath}.${process.pid}.${this.tmpSeq}.tmp`;
    fs.writeFileSync(tmpManifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
    fs.renameSync(tmpManifestPath, latestPath);
    this.cachedManifest = manifest;
    this.pruneOldApks(meta.apkFilename);
    return manifest;
  }

  pruneOldApks(keepActiveFilename) {
    if (!this.storageDir) return;
    try {
      const apkEntries = [];
      for (const entry of fs.readdirSync(this.storageDir)) {
        if (!entry.endsWith(".apk")) continue;
        const p = this.apkFilePath(entry);
        if (!p) continue;
        try {
          const st = fs.lstatSync(p);
          if (st.isFile()) {
            apkEntries.push({ name: entry, path: p, mtimeMs: st.mtimeMs });
          }
        } catch {}
      }
      apkEntries.sort((a, b) => b.mtimeMs - a.mtimeMs);
      let kept = 0;
      for (const item of apkEntries) {
        if (item.name === keepActiveFilename || kept < OTA_KEEP_RECENT_FILES) {
          kept += 1;
          continue;
        }
        try {
          fs.unlinkSync(item.path);
        } catch {}
      }
    } catch {}
  }
}

export class OmsWanRelayCore {
  constructor(optionsOrToken) {
    const opts =
      typeof optionsOrToken === "string"
        ? { authToken: optionsOrToken }
        : optionsOrToken || {};
    this.authToken = String(opts.authToken || "").trim();
    if (this.authToken.length < 16) {
      throw new Error("oms-wan-relay requires an authToken of at least 16 characters");
    }
    this.startedAtMs = Date.now();
    this.rooms = new Map();
    this.otaPublishToken = String(opts.otaPublishToken || "").trim();
    this.mailbox = new RoomMailboxStore({
      storageDir: opts.storageDir || "",
      maxRoomItems: opts.maxRoomItems,
      ttlMs: opts.ttlMs,
    });
    this.otaStore = new OtaReleaseStore({
      storageDir: opts.storageDir ? path.join(path.resolve(String(opts.storageDir)), "ota") : "",
    });
  }

  getHealthSnapshot() {
    let pairedRooms = 0;
    for (const r of this.rooms.values()) {
      if (r.host && r.phone && r.pairId) pairedRooms++;
    }
    const latestOta = this.otaStore.getLatestManifest();
    return {
      ok: true,
      service: "oms-wan-relay",
      version: "2.2.0",
      protocolVersions: [1, 2],
      activeRooms: this.rooms.size,
      pairedRooms,
      otaAvailable: Boolean(latestOta),
      otaVersionName: latestOta?.versionName ?? null,
      otaVersionCode: latestOta?.versionCode ?? null,
      uptimeSec: Math.floor((Date.now() - this.startedAtMs) / 1000),
    };
  }

  isAuthorizedForOtaRead(authHeader) {
    if (verifyBearerToken(authHeader, this.authToken)) return true;
    if (this.otaPublishToken.length >= 16 && verifyBearerToken(authHeader, this.otaPublishToken)) {
      return true;
    }
    return false;
  }

  isAuthorizedForOtaPublish(authHeader) {
    return this.otaPublishToken.length >= 16 && verifyBearerToken(authHeader, this.otaPublishToken);
  }

  handleOtaLatestHttp(authHeader) {
    if (!this.isAuthorizedForOtaRead(authHeader)) {
      return { status: 401, body: { ok: false, error: "Unauthorized" } };
    }
    const manifest = this.otaStore.getLatestManifest();
    if (!manifest) {
      return { status: 200, body: { ok: true, available: false } };
    }
    return {
      status: 200,
      body: {
        ok: true,
        available: true,
        ...manifest,
      },
    };
  }

  validateUpgradeParams(pathname, authHeader, roomId, role, afterSeqRaw = null) {
    const isV1 = pathname === "/oms-wan/v1" || pathname === "/v1" || pathname === "/";
    const isV2 = pathname === "/oms-wan/v2" || pathname === "/v2";
    if (!isV1 && !isV2) {
      return { ok: false, status: 404, message: "Not Found" };
    }
    if (!verifyBearerToken(authHeader, this.authToken)) {
      return { ok: false, status: 401, message: "Unauthorized" };
    }
    const afterSeq = parseAfterSeq(afterSeqRaw);
    if (!ROOM_ID_RE.test(roomId) || (role !== "host" && role !== "phone") || afterSeq === null) {
      return { ok: false, status: 400, message: "Bad Request" };
    }
    if (!this.rooms.has(roomId) && this.rooms.size >= MAX_ROOMS) {
      return { ok: false, status: 503, message: "Service Unavailable" };
    }
    return { ok: true, protocolVersion: isV2 ? 2 : 1, afterSeq };
  }

  handlePollHttp(url, authHeader) {
    if (!verifyBearerToken(authHeader, this.authToken)) {
      return { status: 401, body: { ok: false, error: "Unauthorized" } };
    }
    const roomId = (url.searchParams.get("room") || "").trim();
    const role = (url.searchParams.get("role") || "").trim();
    const afterSeq = parseAfterSeq(url.searchParams.get("afterSeq"));
    if (!ROOM_ID_RE.test(roomId) || (role !== "host" && role !== "phone") || afterSeq === null) {
      return { status: 400, body: { ok: false, error: "Bad Request" } };
    }

    const nowMs = Date.now();
    this.mailbox.touchPresence(roomId, role, nowMs, true);
    const liveRoom = this.rooms.get(roomId);
    const hostOnline = Boolean(liveRoom?.host && !liveRoom.host.isClosed());
    const phoneOnline = Boolean(liveRoom?.phone && !liveRoom.phone.isClosed());
    if (hostOnline) this.mailbox.touchPresence(roomId, "host", nowMs, false);
    if (phoneOnline) this.mailbox.touchPresence(roomId, "phone", nowMs, false);

    const res = this.mailbox.queryForRecipient(roomId, role, afterSeq, nowMs);
    let urgentCount = 0;
    for (const it of res.items) {
      if (it.envelope.priority === "urgent") urgentCount++;
    }

    return {
      status: 200,
      body: {
        ok: true,
        hostOnline,
        phoneOnline,
        hostLastSeenAtMs: res.hostLastSeenAtMs,
        phoneLastSeenAtMs: res.phoneLastSeenAtMs,
        latestSeq: res.latestSeq,
        pendingCount: res.items.length,
        urgentCount,
        items: res.items,
      },
    };
  }

  handleSnapshotPutHttp(url, authHeader, bodyObj) {
    if (!verifyBearerToken(authHeader, this.authToken)) {
      return { status: 401, body: { ok: false, error: "Unauthorized" } };
    }
    const roomId = (url.searchParams.get("room") || "").trim();
    if (!ROOM_ID_RE.test(roomId)) {
      return { status: 400, body: { ok: false, error: "Invalid roomId" } };
    }
    const env = bodyObj && typeof bodyObj === "object" ? bodyObj.envelope : null;
    try {
      const saved = this.mailbox.putChiefSnapshot(roomId, env, Date.now());
      return {
        status: 200,
        body: {
          ok: true,
          roomId,
          updatedAtMs: saved.storedAtMs,
        },
      };
    } catch (err) {
      return { status: 400, body: { ok: false, error: err?.message || "Invalid snapshot envelope" } };
    }
  }

  handleSnapshotGetHttp(url, authHeader) {
    if (!verifyBearerToken(authHeader, this.authToken)) {
      return { status: 401, body: { ok: false, error: "Unauthorized" } };
    }
    const roomId = (url.searchParams.get("room") || "").trim();
    if (!ROOM_ID_RE.test(roomId)) {
      return { status: 400, body: { ok: false, error: "Invalid roomId" } };
    }
    const liveRoom = this.rooms.get(roomId);
    const hostOnline = Boolean(liveRoom?.host && !liveRoom.host.isClosed());
    const snap = this.mailbox.getChiefSnapshot(roomId, Date.now());
    return {
      status: 200,
      body: {
        ok: true,
        roomId,
        hostOnline,
        updatedAtMs: snap.updatedAtMs,
        hostLastSeenAtMs: snap.hostLastSeenAtMs,
        envelope: snap.envelope,
      },
    };
  }

  sendPeerLifecycleEvent(peer, baseFields) {
    if (!peer || peer.isClosed()) return;
    if (peer.protocolVersion === 2) {
      const meta = this.mailbox.getRoomMeta(peer.roomId);
      peer.sendJsonControl({
        omsRelay: 2,
        ...baseFields,
        hostLastSeenAtMs: meta.hostLastSeenAtMs,
        phoneLastSeenAtMs: meta.phoneLastSeenAtMs,
        latestSeq: meta.latestSeq,
      });
    } else {
      peer.sendJsonControl({
        omsRelay: 1,
        ...baseFields,
      });
    }
  }

  detachPeer(room, peer, notifyOther = true) {
    if (!room || room[peer.role] !== peer) return;
    const oldPairId = room.pairId;
    room[peer.role] = null;
    room.pairId = null;
    this.mailbox.touchPresence(peer.roomId, peer.role, Date.now(), true);
    const otherRole = peer.role === "host" ? "phone" : "host";
    const other = room[otherRole];
    if (notifyOther && other && !other.isClosed()) {
      this.sendPeerLifecycleEvent(other, {
        event: "peer_left",
        pairId: oldPairId,
        hostOnline: Boolean(room.host),
        phoneOnline: Boolean(room.phone),
      });
    }
    if (!room.host && !room.phone) {
      this.rooms.delete(peer.roomId);
    }
  }

  attachPeer(peer) {
    const nowMs = Date.now();
    this.mailbox.touchPresence(peer.roomId, peer.role, nowMs, true);

    let room = this.rooms.get(peer.roomId);
    if (!room) {
      room = { host: null, phone: null, pairId: null };
      this.rooms.set(peer.roomId, room);
    }
    const previousSameRole = room[peer.role];
    if (previousSameRole && previousSameRole !== peer) {
      this.detachPeer(room, previousSameRole, true);
      previousSameRole.close(4009, "Replaced by newer session");
      if (!this.rooms.has(peer.roomId)) {
        room = { host: null, phone: null, pairId: null };
        this.rooms.set(peer.roomId, room);
      }
    }
    room[peer.role] = peer;
    if (!peer.isClosed()) {
      if (room.host && room.phone) {
        const pairId = crypto.randomUUID();
        room.pairId = pairId;
        const pairedFields = {
          event: "peer_paired",
          pairId,
          hostOnline: true,
          phoneOnline: true,
        };
        this.sendPeerLifecycleEvent(room.host, pairedFields);
        this.sendPeerLifecycleEvent(room.phone, pairedFields);
      } else {
        room.pairId = null;
        this.sendPeerLifecycleEvent(peer, {
          event: "waiting_for_peer",
          hostOnline: Boolean(room.host),
          phoneOnline: Boolean(room.phone),
        });
      }

      if (peer.protocolVersion === 2 && !peer.isClosed()) {
        const replay = this.mailbox.queryForRecipient(
          peer.roomId,
          peer.role,
          peer.afterSeq ?? 0,
          nowMs,
        );
        for (const { seq, envelope } of replay.items) {
          if (peer.isClosed()) break;
          peer.sendJsonControl({
            omsRelay: 2,
            event: "mailbox_deliver",
            seq,
            envelope,
          });
        }
      }
    }
  }

  handleBinary(peer, payload) {
    const currentRoom = this.rooms.get(peer.roomId);
    if (!currentRoom || currentRoom[peer.role] !== peer || !currentRoom.pairId) return;
    const target = peer.role === "host" ? currentRoom.phone : currentRoom.host;
    if (target && !target.isClosed()) {
      target.sendBinary(payload);
    }
  }

  handleText(peer, rawText) {
    const currentRoom = this.rooms.get(peer.roomId);
    if (!currentRoom || currentRoom[peer.role] !== peer) return;
    const nowMs = Date.now();
    this.mailbox.touchPresence(peer.roomId, peer.role, nowMs, false);

    try {
      const msg = JSON.parse(rawText);
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "ping") {
        this.sendPeerLifecycleEvent(peer, {
          event: "pong",
          ts: msg.ts ?? nowMs,
          hostOnline: Boolean(currentRoom.host),
          phoneOnline: Boolean(currentRoom.phone),
        });
        return;
      }

      if (msg.type === "mailbox_post") {
        const prevLatestSeq = this.mailbox.getLatestSeq(peer.roomId);
        const item = this.mailbox.append(peer.roomId, peer.role, msg.envelope, nowMs);
        const isNewlyAppended = item.seq > prevLatestSeq;
        peer.sendJsonControl({
          omsRelay: 2,
          event: "mailbox_ack_post",
          clientMsgId: item.envelope.clientMsgId,
          seq: item.seq,
        });
        if (isNewlyAppended) {
          const target = peer.role === "host" ? currentRoom.phone : currentRoom.host;
          if (target && !target.isClosed() && target.protocolVersion === 2) {
            target.sendJsonControl({
              omsRelay: 2,
              event: "mailbox_deliver",
              seq: item.seq,
              envelope: item.envelope,
            });
          }
        }
        return;
      }

      if (msg.type === "mailbox_ack_consume") {
        this.mailbox.ackConsume(peer.roomId, peer.role, msg.upToSeq);
      }
    } catch {
      // Ignore malformed client control JSON or invalid envelope
    }
  }

  handleClose(peer) {
    const currentRoom = this.rooms.get(peer.roomId);
    if (currentRoom) {
      this.detachPeer(currentRoom, peer, true);
    }
  }
}

export function encodeWsFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf);
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return len === 0 ? header : Buffer.concat([header, payload]);
}

function encodeClosePayload(code, reason = "") {
  const reasonBuf = Buffer.from(String(reason).slice(0, 90), "utf8");
  const buf = Buffer.allocUnsafe(2 + reasonBuf.length);
  buf.writeUInt16BE(code, 0);
  reasonBuf.copy(buf, 2);
  return buf;
}

class WsPeerConnection {
  constructor(socket, roomId, role, core, protocolVersion = 1, afterSeq = 0) {
    this.socket = socket;
    this.roomId = roomId;
    this.role = role;
    this.core = core;
    this.protocolVersion = protocolVersion;
    this.afterSeq = afterSeq;
    this.closed = false;
    this.lastSeenMs = Date.now();
    this.rxBuf = Buffer.alloc(0);
    this.fragOpcode = 0;
    this.fragChunks = [];
    this.fragBytes = 0;

    socket.setNoDelay(true);
    socket.setKeepAlive(true, 15_000);

    socket.on("data", (chunk) => this.onData(chunk));
    socket.on("close", () => this.cleanup());
    socket.on("end", () => this.cleanup());
    socket.on("error", () => this.cleanup());
  }

  isClosed() {
    return this.closed || this.socket.destroyed;
  }

  sendJsonControl(obj) {
    if (this.isClosed()) return false;
    const data = Buffer.from(JSON.stringify(obj), "utf8");
    return this.writeRawFrame(0x1, data);
  }

  sendBinary(payload) {
    if (this.isClosed()) return false;
    if (this.socket.writableLength > MAX_SOCKET_BUFFER_BYTES) {
      this.close(1008, "Backpressure overflow");
      return false;
    }
    return this.writeRawFrame(0x2, payload);
  }

  sendPing() {
    if (this.isClosed()) return;
    const buf = Buffer.allocUnsafe(8);
    buf.writeBigUInt64BE(BigInt(Date.now()), 0);
    this.writeRawFrame(0x9, buf);
  }

  writeRawFrame(opcode, payload) {
    try {
      this.socket.write(encodeWsFrame(opcode, payload));
      return true;
    } catch {
      this.cleanup();
      return false;
    }
  }

  close(code = 1000, reason = "") {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.write(encodeWsFrame(0x8, encodeClosePayload(code, reason)));
      this.socket.end();
      setTimeout(() => {
        if (!this.socket.destroyed) this.socket.destroy();
      }, 1500).unref?.();
    } catch {
      try {
        this.socket.destroy();
      } catch {}
    }
    this.core.handleClose(this);
  }

  cleanup() {
    if (this.closed) return;
    this.closed = true;
    this.fragChunks = [];
    this.rxBuf = Buffer.alloc(0);
    try {
      if (!this.socket.destroyed) this.socket.destroy();
    } catch {}
    this.core.handleClose(this);
  }

  onData(chunk) {
    if (this.closed) return;
    this.lastSeenMs = Date.now();
    this.rxBuf = this.rxBuf.length === 0 ? chunk : Buffer.concat([this.rxBuf, chunk]);

    while (!this.closed && this.rxBuf.length >= 2) {
      const b0 = this.rxBuf[0];
      const b1 = this.rxBuf[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (rsv !== 0) {
        this.close(1002, "RSV bits not supported");
        return;
      }

      if (payloadLen === 126) {
        if (this.rxBuf.length < 4) return;
        payloadLen = this.rxBuf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.rxBuf.length < 10) return;
        const bigLen = this.rxBuf.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_MESSAGE_BYTES)) {
          this.close(1009, "Frame exceeds maximum size");
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_MESSAGE_BYTES) {
        this.close(1009, "Frame exceeds maximum size");
        return;
      }

      const maskBytes = masked ? 4 : 0;
      const totalFrameBytes = offset + maskBytes + payloadLen;
      if (this.rxBuf.length < totalFrameBytes) {
        return;
      }

      let payload = Buffer.from(this.rxBuf.subarray(offset + maskBytes, totalFrameBytes));
      if (masked) {
        const maskKey = this.rxBuf.subarray(offset, offset + 4);
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i & 3];
        }
      }
      this.rxBuf =
        this.rxBuf.length === totalFrameBytes
          ? Buffer.alloc(0)
          : Buffer.from(this.rxBuf.subarray(totalFrameBytes));

      if (opcode >= 0x8) {
        if (!fin || payload.length > 125) {
          this.close(1002, "Invalid control frame");
          return;
        }
        if (opcode === 0x8) {
          this.close(1000, "Normal closure");
          return;
        } else if (opcode === 0x9) {
          this.writeRawFrame(0x0a, payload);
        } else if (opcode === 0x0a) {
          // Pong handled via lastSeenMs
        } else {
          this.close(1002, "Unknown control opcode");
          return;
        }
        continue;
      }

      if (opcode === 0x0) {
        if (this.fragOpcode === 0) {
          this.close(1002, "Unexpected continuation frame");
          return;
        }
        this.fragBytes += payload.length;
        if (this.fragBytes > MAX_MESSAGE_BYTES) {
          this.close(1009, "Fragmented message exceeds maximum size");
          return;
        }
        this.fragChunks.push(payload);
        if (fin) {
          const fullMsg = Buffer.concat(this.fragChunks, this.fragBytes);
          const finishedOpcode = this.fragOpcode;
          this.fragOpcode = 0;
          this.fragChunks = [];
          this.fragBytes = 0;
          this.dispatchMessage(finishedOpcode, fullMsg);
        }
      } else if (opcode === 0x1 || opcode === 0x2) {
        if (this.fragOpcode !== 0) {
          this.close(1002, "Interleaved data frame during fragmentation");
          return;
        }
        if (fin) {
          this.dispatchMessage(opcode, payload);
        } else {
          this.fragOpcode = opcode;
          this.fragChunks = [payload];
          this.fragBytes = payload.length;
        }
      } else {
        this.close(1003, "Unsupported opcode");
        return;
      }
    }
  }

  dispatchMessage(opcode, payload) {
    if (opcode === 0x2) {
      this.core.handleBinary(this, payload);
    } else if (opcode === 0x1) {
      this.core.handleText(this, payload.toString("utf8"));
    }
  }
}

export function startBunWanRelayServer(options) {
  const core = new OmsWanRelayCore(options);
  const bunServer = globalThis.Bun.serve({
    hostname: options?.host || "127.0.0.1",
    port: options?.port ?? 0,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (
        req.method === "GET" &&
        (url.pathname === "/oms-wan/health" || url.pathname === "/health")
      ) {
        return new Response(JSON.stringify(core.getHealthSnapshot()), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      }
      if (
        req.method === "GET" &&
        (url.pathname === "/oms-wan/v2/poll" || url.pathname === "/v2/poll")
      ) {
        const poll = core.handlePollHttp(url, req.headers.get("authorization"));
        return new Response(JSON.stringify(poll.body), {
          status: poll.status,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      }
      if (
        req.method === "GET" &&
        (url.pathname === "/oms-wan/v2/snapshot" || url.pathname === "/v2/snapshot")
      ) {
        const snap = core.handleSnapshotGetHttp(url, req.headers.get("authorization"));
        return new Response(JSON.stringify(snap.body), {
          status: snap.status,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      }
      if (
        req.method === "PUT" &&
        (url.pathname === "/oms-wan/v2/snapshot" || url.pathname === "/v2/snapshot")
      ) {
        let parsedBody = null;
        try {
          const text = await req.text();
          if (text.length <= MAX_ENVELOPE_CIPHERTEXT_B64 + 8192) {
            parsedBody = JSON.parse(text);
          }
        } catch {}
        const snap = core.handleSnapshotPutHttp(url, req.headers.get("authorization"), parsedBody);
        return new Response(JSON.stringify(snap.body), {
          status: snap.status,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      }
      if (
        req.method === "GET" &&
        (url.pathname === "/oms-wan/ota/latest.json" || url.pathname === "/ota/latest.json")
      ) {
        const latest = core.handleOtaLatestHttp(req.headers.get("authorization"));
        return new Response(JSON.stringify(latest.body), {
          status: latest.status,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      }
      if (
        (req.method === "GET" || req.method === "HEAD") &&
        (url.pathname.startsWith("/oms-wan/ota/apk/") || url.pathname.startsWith("/ota/apk/"))
      ) {
        if (!core.isAuthorizedForOtaRead(req.headers.get("authorization"))) {
          return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        }
        const filename = extractOtaApkFilename(url.pathname);
        if (!filename) {
          return new Response(JSON.stringify({ ok: false, error: "Invalid filename" }), {
            status: 400,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        }
        const found = core.otaStore.resolveApkFile(filename);
        if (!found) {
          return new Response(JSON.stringify({ ok: false, error: "APK not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        }
        const range = parseByteRange(req.headers.get("range"), found.size);
        if (range?.invalid) {
          return new Response(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${found.size}` },
          });
        }
        const commonHeaders = {
          "Content-Type": "application/vnd.android.package-archive",
          "Content-Disposition": `attachment; filename="${found.filename}"`,
          "Accept-Ranges": "bytes",
          "Cache-Control": "public, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
        };
        const bunFile = globalThis.Bun.file(found.filePath);
        if (range) {
          const partLen = range.end - range.start + 1;
          const headers = {
            ...commonHeaders,
            "Content-Range": `bytes ${range.start}-${range.end}/${found.size}`,
            "Content-Length": String(partLen),
          };
          return new Response(
            req.method === "HEAD" ? null : bunFile.slice(range.start, range.end + 1),
            { status: 206, headers },
          );
        }
        const headers = { ...commonHeaders, "Content-Length": String(found.size) };
        return new Response(req.method === "HEAD" ? null : bunFile, { status: 200, headers });
      }
      if (
        req.method === "PUT" &&
        (url.pathname === "/oms-wan/ota/upload" || url.pathname === "/ota/upload")
      ) {
        if (!core.otaStore.isConfigured() || core.otaPublishToken.length < 16) {
          return new Response(JSON.stringify({ ok: false, error: "OTA publish not configured" }), {
            status: 503,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        }
        if (!core.isAuthorizedForOtaPublish(req.headers.get("authorization"))) {
          return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        }
        const parsed = parseOtaUploadMetadata(req.headers, url);
        if (!parsed.ok) {
          return new Response(JSON.stringify({ ok: false, error: parsed.error }), {
            status: parsed.status,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        }
        const tmpPath = core.otaStore.createUploadTempPath();
        let committed = false;
        try {
          const body = req.body;
          if (!body) {
            return new Response(JSON.stringify({ ok: false, error: "Empty request body" }), {
              status: 400,
              headers: { "Content-Type": "application/json; charset=utf-8" },
            });
          }
          const reader = body.getReader();
          const hash = crypto.createHash("sha256");
          const out = fs.createWriteStream(tmpPath, { mode: 0o600 });
          let totalBytes = 0;
          let headerBytes = Buffer.alloc(0);
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              const buf = Buffer.from(value);
              totalBytes += buf.length;
              if (totalBytes > MAX_OTA_APK_BYTES) {
                throw Object.assign(new Error("APK exceeds 128 MiB limit"), { statusCode: 413 });
              }
              if (headerBytes.length < 4) {
                headerBytes = Buffer.concat([headerBytes, buf.subarray(0, 4 - headerBytes.length)]);
              }
              hash.update(buf);
              if (!out.write(buf)) {
                await new Promise((resolve, reject) => {
                  out.once("drain", resolve);
                  out.once("error", reject);
                });
              }
            }
            await new Promise((resolve, reject) => {
              out.end((err) => (err ? reject(err) : resolve()));
            });
          } finally {
            out.destroy();
          }
          if (
            totalBytes < 4 ||
            headerBytes[0] !== 0x50 ||
            headerBytes[1] !== 0x4b ||
            headerBytes[2] !== 0x03 ||
            headerBytes[3] !== 0x04
          ) {
            return new Response(
              JSON.stringify({ ok: false, error: "Uploaded file is not a valid APK/ZIP archive" }),
              { status: 400, headers: { "Content-Type": "application/json; charset=utf-8" } },
            );
          }
          const actualSha = hash.digest("hex");
          if (actualSha !== parsed.meta.sha256) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: "SHA-256 mismatch",
                expected: parsed.meta.sha256,
                actual: actualSha,
              }),
              { status: 400, headers: { "Content-Type": "application/json; charset=utf-8" } },
            );
          }
          const manifest = core.otaStore.commitUploadedApk(tmpPath, parsed.meta, totalBytes, actualSha);
          committed = true;
          return new Response(JSON.stringify({ ok: true, manifest }), {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
            },
          });
        } catch (err) {
          const status = err?.statusCode || 500;
          return new Response(
            JSON.stringify({ ok: false, error: err?.message || "Upload failed" }),
            { status, headers: { "Content-Type": "application/json; charset=utf-8" } },
          );
        } finally {
          if (!committed) {
            try {
              fs.unlinkSync(tmpPath);
            } catch {}
          }
        }
      }
      if ((req.headers.get("upgrade") || "").toLowerCase() === "websocket") {
        const roomId = (url.searchParams.get("room") || "").trim();
        const role = (url.searchParams.get("role") || "").trim();
        const afterSeqRaw = url.searchParams.get("afterSeq");
        const check = core.validateUpgradeParams(
          url.pathname,
          req.headers.get("authorization"),
          roomId,
          role,
          afterSeqRaw,
        );
        if (!check.ok) {
          return new Response(check.message, { status: check.status });
        }
        if (
          srv.upgrade(req, {
            data: {
              roomId,
              role,
              protocolVersion: check.protocolVersion,
              afterSeq: check.afterSeq,
              peer: null,
            },
          })
        ) {
          return undefined;
        }
        return new Response("Upgrade failed", { status: 400 });
      }
      return new Response(JSON.stringify({ ok: false, error: "Not Found" }), { status: 404 });
    },
    websocket: {
      open(ws) {
        let closed = false;
        const peer = {
          roomId: ws.data.roomId,
          role: ws.data.role,
          protocolVersion: ws.data.protocolVersion,
          afterSeq: ws.data.afterSeq,
          lastSeenMs: Date.now(),
          isClosed: () => closed,
          sendJsonControl: (obj) => {
            if (closed) return false;
            ws.send(JSON.stringify(obj));
            return true;
          },
          sendBinary: (payload) => {
            if (closed) return false;
            ws.send(payload instanceof Uint8Array ? payload : new Uint8Array(payload));
            return true;
          },
          close: (code = 1000, reason = "") => {
            if (closed) return;
            closed = true;
            try {
              ws.close(code, reason);
            } catch {}
            core.handleClose(peer);
          },
        };
        ws.data.peer = peer;
        core.attachPeer(peer);
      },
      message(ws, msg) {
        const peer = ws.data?.peer;
        if (!peer) return;
        peer.lastSeenMs = Date.now();
        if (typeof msg === "string") {
          core.handleText(peer, msg);
        } else {
          core.handleBinary(peer, msg instanceof Uint8Array ? msg : new Uint8Array(msg));
        }
      },
      close(ws) {
        const peer = ws.data?.peer;
        if (peer && !peer.isClosed()) {
          peer.close(1000, "Closed");
        }
      },
    },
  });
  return {
    server: bunServer,
    core,
    port: bunServer.port,
    stop: (closeActiveConnections = true) => bunServer.stop(closeActiveConnections),
  };
}

export function createOmsWanRelayServer(options) {
  const core = new OmsWanRelayCore(options);
  const rooms = core.rooms;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (
      req.method === "GET" &&
      (url.pathname === "/oms-wan/health" || url.pathname === "/health")
    ) {
      const body = JSON.stringify(core.getHealthSnapshot());
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(body);
      return;
    }

    if (
      req.method === "GET" &&
      (url.pathname === "/oms-wan/v2/poll" || url.pathname === "/v2/poll")
    ) {
      const poll = core.handlePollHttp(url, req.headers["authorization"]);
      res.writeHead(poll.status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(poll.body));
      return;
    }

    if (
      req.method === "GET" &&
      (url.pathname === "/oms-wan/v2/snapshot" || url.pathname === "/v2/snapshot")
    ) {
      const snap = core.handleSnapshotGetHttp(url, req.headers["authorization"]);
      res.writeHead(snap.status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(snap.body));
      return;
    }

    if (
      req.method === "PUT" &&
      (url.pathname === "/oms-wan/v2/snapshot" || url.pathname === "/v2/snapshot")
    ) {
      const chunks = [];
      let total = 0;
      const limit = MAX_ENVELOPE_CIPHERTEXT_B64 + 8192;
      let aborted = false;
      req.on("data", (chunk) => {
        total += chunk.length;
        if (total > limit) {
          aborted = true;
          res.writeHead(413, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, error: "Snapshot payload too large" }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (aborted) return;
        let parsedBody = null;
        try {
          parsedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {}
        const snap = core.handleSnapshotPutHttp(url, req.headers["authorization"], parsedBody);
        res.writeHead(snap.status, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(JSON.stringify(snap.body));
      });
      return;
    }

    if (
      req.method === "GET" &&
      (url.pathname === "/oms-wan/ota/latest.json" || url.pathname === "/ota/latest.json")
    ) {
      const latest = core.handleOtaLatestHttp(req.headers["authorization"]);
      res.writeHead(latest.status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(latest.body));
      return;
    }

    if (
      (req.method === "GET" || req.method === "HEAD") &&
      (url.pathname.startsWith("/oms-wan/ota/apk/") || url.pathname.startsWith("/ota/apk/"))
    ) {
      if (!core.isAuthorizedForOtaRead(req.headers["authorization"])) {
        res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
        return;
      }
      const filename = extractOtaApkFilename(url.pathname);
      if (!filename) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Invalid filename" }));
        return;
      }
      const found = core.otaStore.resolveApkFile(filename);
      if (!found) {
        res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "APK not found" }));
        return;
      }
      const range = parseByteRange(req.headers["range"], found.size);
      if (range?.invalid) {
        res.writeHead(416, { "Content-Range": `bytes */${found.size}` });
        res.end();
        return;
      }
      const commonHeaders = {
        "Content-Type": "application/vnd.android.package-archive",
        "Content-Disposition": `attachment; filename="${found.filename}"`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      };
      if (range) {
        const partLen = range.end - range.start + 1;
        res.writeHead(206, {
          ...commonHeaders,
          "Content-Range": `bytes ${range.start}-${range.end}/${found.size}`,
          "Content-Length": String(partLen),
        });
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        const stream = fs.createReadStream(found.filePath, { start: range.start, end: range.end });
        stream.on("error", () => {
          try {
            res.destroy();
          } catch {}
        });
        stream.pipe(res);
        return;
      }
      res.writeHead(200, {
        ...commonHeaders,
        "Content-Length": String(found.size),
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      const stream = fs.createReadStream(found.filePath);
      stream.on("error", () => {
        try {
          res.destroy();
        } catch {}
      });
      stream.pipe(res);
      return;
    }

    if (
      req.method === "PUT" &&
      (url.pathname === "/oms-wan/ota/upload" || url.pathname === "/ota/upload")
    ) {
      if (!core.otaStore.isConfigured() || core.otaPublishToken.length < 16) {
        res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "OTA publish not configured" }));
        return;
      }
      if (!core.isAuthorizedForOtaPublish(req.headers["authorization"])) {
        res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
        return;
      }
      const parsed = parseOtaUploadMetadata(req.headers, url);
      if (!parsed.ok) {
        res.writeHead(parsed.status, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: parsed.error }));
        return;
      }
      const tmpPath = core.otaStore.createUploadTempPath();
      const out = fs.createWriteStream(tmpPath, { mode: 0o600 });
      const hash = crypto.createHash("sha256");
      let totalBytes = 0;
      let headerBytes = Buffer.alloc(0);
      let settled = false;
      let committed = false;

      const cleanupTmp = () => {
        if (committed) return;
        try {
          out.destroy();
        } catch {}
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {}
      };
      const fail = (status, bodyObj) => {
        if (settled) return;
        settled = true;
        cleanupTmp();
        if (!res.writableEnded) {
          res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify(bodyObj));
        }
      };

      out.on("error", (err) => fail(500, { ok: false, error: err?.message || "Write failed" }));
      req.on("aborted", () => {
        settled = true;
        cleanupTmp();
      });
      req.on("error", (err) => fail(400, { ok: false, error: err?.message || "Upload interrupted" }));

      req.on("data", (chunk) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > MAX_OTA_APK_BYTES) {
          req.pause();
          fail(413, { ok: false, error: "APK exceeds 128 MiB limit" });
          return;
        }
        if (headerBytes.length < 4) {
          headerBytes = Buffer.concat([headerBytes, buf.subarray(0, 4 - headerBytes.length)]);
        }
        hash.update(buf);
        if (!out.write(buf)) {
          req.pause();
          out.once("drain", () => {
            if (!settled) req.resume();
          });
        }
      });

      req.on("end", () => {
        if (settled) return;
        out.end(() => {
          if (settled) return;
          if (
            totalBytes < 4 ||
            headerBytes[0] !== 0x50 ||
            headerBytes[1] !== 0x4b ||
            headerBytes[2] !== 0x03 ||
            headerBytes[3] !== 0x04
          ) {
            fail(400, { ok: false, error: "Uploaded file is not a valid APK/ZIP archive" });
            return;
          }
          const actualSha = hash.digest("hex");
          if (actualSha !== parsed.meta.sha256) {
            fail(400, {
              ok: false,
              error: "SHA-256 mismatch",
              expected: parsed.meta.sha256,
              actual: actualSha,
            });
            return;
          }
          try {
            const manifest = core.otaStore.commitUploadedApk(
              tmpPath,
              parsed.meta,
              totalBytes,
              actualSha,
            );
            committed = true;
            settled = true;
            res.writeHead(200, {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
            });
            res.end(JSON.stringify({ ok: true, manifest }));
          } catch (err) {
            fail(500, { ok: false, error: err?.message || "Commit failed" });
          }
        });
      });
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "Not Found" }));
  });

  server.on("upgrade", (req, socket, head) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      const roomId = (url.searchParams.get("room") || "").trim();
      const role = (url.searchParams.get("role") || "").trim();
      const afterSeqRaw = url.searchParams.get("afterSeq");
      const check = core.validateUpgradeParams(
        url.pathname,
        req.headers["authorization"],
        roomId,
        role,
        afterSeqRaw,
      );
      if (!check.ok) {
        socket.write(
          `HTTP/1.1 ${check.status} ${check.message}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
        );
        socket.destroy();
        return;
      }

      const wsKey = req.headers["sec-websocket-key"];
      const upgradeHeader = String(req.headers["upgrade"] || "").toLowerCase();
      if (typeof wsKey !== "string" || !wsKey.trim() || upgradeHeader !== "websocket") {
        socket.write("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }

      const acceptKey = crypto
        .createHash("sha1")
        .update(wsKey.trim() + WS_GUID, "utf8")
        .digest("base64");

      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`,
      );

      const peer = new WsPeerConnection(
        socket,
        roomId,
        role,
        core,
        check.protocolVersion,
        check.afterSeq,
      );
      core.attachPeer(peer);
      if (head && head.length > 0) {
        peer.onData(head);
      }
    } catch {
      try {
        socket.destroy();
      } catch {}
    }
  });

  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      for (const peer of [room.host, room.phone]) {
        if (!peer || peer.isClosed()) continue;
        if (now - peer.lastSeenMs > IDLE_TIMEOUT_MS) {
          peer.close(4008, "Heartbeat timeout");
        } else {
          peer.sendPing();
        }
      }
    }
  }, PING_INTERVAL_MS);
  sweepTimer.unref?.();

  const shutdown = () => {
    clearInterval(sweepTimer);
    for (const room of rooms.values()) {
      room.host?.close(1001, "Server shutting down");
      room.phone?.close(1001, "Server shutting down");
    }
    rooms.clear();
  };

  server.on("close", shutdown);

  const stop = () => {
    shutdown();
    server.closeAllConnections?.();
    return new Promise((resolve) => {
      server.close(() => resolve());
    });
  };

  return { server, rooms, core, stop };
}

export const createWanRelayHttpServer = createOmsWanRelayServer;

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return import.meta.url === `file://${process.argv[1]}`;
  }
}

if (isExecutedDirectly()) {
  const port = Number(process.env.OMS_RELAY_PORT ?? process.env.PORT ?? 8788);
  const host = process.env.OMS_RELAY_HOST || "0.0.0.0";
  const authToken = process.env.OMS_RELAY_AUTH_TOKEN || "";
  const otaPublishToken = process.env.OMS_OTA_PUBLISH_TOKEN || "";
  const storageDir = process.env.OMS_RELAY_STORAGE_DIR || "";
  const maxRoomItems = process.env.OMS_RELAY_MAX_ROOM_ITEMS
    ? Number(process.env.OMS_RELAY_MAX_ROOM_ITEMS)
    : undefined;
  const ttlMs = process.env.OMS_RELAY_TTL_MS ? Number(process.env.OMS_RELAY_TTL_MS) : undefined;
  const { server, stop } = createOmsWanRelayServer({
    authToken,
    otaPublishToken,
    storageDir,
    maxRoomItems,
    ttlMs,
  });
  server.listen(port, host, () => {
    const addr = server.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : port;
    console.log(`[oms-wan-relay] listening on ${host}:${actualPort}`);
  });
  process.once("SIGTERM", () => {
    stop().finally(() => process.exit(0));
  });
  process.once("SIGINT", () => {
    stop().finally(() => process.exit(0));
  });
}
