# OMS v4.0 Phase 4.1: Cloud Encrypted Mailbox v2 & Outdoor Remote Agent Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade `wan-relay`, `@oms/shared-protocol`, `mac-host`, and `android-app` with a zero-trust persistent encrypted stream mailbox (`wan-relay v2`), automatic Mac away-from-desk sleep prevention (`SmartAwayGuard`), `oms wan doctor` upgrade diagnostics, and structured `agent.session.diff` mobile code review so the user can reliably control home Mac agents (`Codex` / `Antigravity` / `WorkBuddy` / `OpenCode`) outdoors over 5G even across screen-locks and network drops—without re-pairing.

**Architecture:** Derive directional `AES-256-GCM` mailbox keys (`mac-to-phone` and `phone-to-mac`) via `HKDF-SHA256` from the existing paired `pairSecretHex` and `wanRoomId`, sealing asynchronous control/event envelopes with authenticated metadata (AAD). Extend `wan-relay/server.mjs` with a bounded, persistent JSONL/SQLite-backed ring mailbox (`RoomMailboxStore`, 256 items / 72h TTL) supporting `afterSeq` WebSocket replay and `GET /oms-wan/v2/poll` low-power wakeup, while adding `SmartAwayGuard` and read-only `git diff` hunk extraction on `mac-host` plus `MailboxEnvelopeCrypto` parity on Android.

**Tech Stack:** Bun >= 1.1, Node 22+ (`wan-relay` zero-npm-dependency runtime), TypeScript, Node/Java `AES-256-GCM` + `HKDF-SHA256`, Kotlin + JUnit4 (`android-app`).

**Spec:** `docs/plans/2026-11-29-oms-v4-assistant-studio-cloud-design.md` (Section 3 / Subsystem 1 — Phase 4.1 of the 3-part v4.0 plan series; Phase 4.2 covers `AssistantAgentLoop` & Rich Cards, Phase 4.3 covers `OmsVideoStudio` & `OmsSongStudio`).

## Global Constraints

- Zero re-pairing: all cryptographic derivations MUST use existing `pairSecretHex` (64-char hex) and `wanRoomId` already stored on Mac and Android.
- Zero plaintext on cloud: `wan-relay` MUST never receive or persist `pairSecretHex`, API keys, or unencrypted task/diff payloads.
- Zero external npm dependencies in `wan-relay/`: `wan-relay/server.mjs` MUST run cleanly on stock Node 22+ and Bun >= 1.1 using built-in modules only.
- Test isolation (`bunfig.toml`): every test MUST run in a temporary directory on `127.0.0.1` ephemeral ports (`port: 0`) with `OMS_TEST_ISOLATION=1`, never touching `~/.one_more_step`, live `caffeinate`, or real devices.

---

### Task 1: Zero-Trust Directional Mailbox AEAD Envelope in `@oms/shared-protocol`

**Files:**
- Create: `shared-protocol/src/mailbox-crypto.ts`
- Modify: `shared-protocol/src/index.ts`
- Test: `shared-protocol/tests/mailbox-crypto.test.ts`

**Interfaces:**
- Consumes: `hkdfSha256(ikm, salt, info, size)` from `shared-protocol/src/secure-session.ts`
- Produces:
  - `export type MailboxSenderRole = "host" | "phone"`
  - `export type MailboxCategory = "agent_event" | "agent_cmd" | "approval_req" | "approval_resp" | "creative_job"`
  - `export type MailboxPriority = "normal" | "urgent"`
  - `export interface MailboxEnvelopeV2 { v: 2; clientMsgId: string; senderRole: MailboxSenderRole; category: MailboxCategory; priority: MailboxPriority; createdAtMs: number; nonceHex: string; ciphertextB64: string }`
  - `export function deriveMailboxKey(pairSecretHex: string, wanRoomId: string, senderRole: MailboxSenderRole): Buffer`
  - `export function sealMailboxEnvelope(params: { pairSecretHex: string; wanRoomId: string; senderRole: MailboxSenderRole; clientMsgId: string; category: MailboxCategory; priority?: MailboxPriority; createdAtMs?: number; payload: Record<string, unknown>; nonceHex?: string }): MailboxEnvelopeV2`
  - `export function openMailboxEnvelope(params: { pairSecretHex: string; wanRoomId: string; expectedSenderRole: MailboxSenderRole; envelope: MailboxEnvelopeV2; nowMs?: number; maxAgeMs?: number }): Record<string, unknown>`

- [ ] **Step 1: Write the failing test in `shared-protocol/tests/mailbox-crypto.test.ts`**

```typescript
import { expect, test } from "bun:test";
import crypto from "node:crypto";
import {
  deriveMailboxKey,
  openMailboxEnvelope,
  sealMailboxEnvelope,
} from "../src/mailbox-crypto.js";

test("MailboxEnvelopeV2 seals and opens directional payloads and rejects tampered AAD or expired envelopes", () => {
  const pairSecretHex = "a1".repeat(32);
  const wanRoomId = "room_438db8b08b81_test_0001";
  const nowMs = 1_795_938_000_000;

  const hostKey = deriveMailboxKey(pairSecretHex, wanRoomId, "host");
  const phoneKey = deriveMailboxKey(pairSecretHex, wanRoomId, "phone");
  expect(hostKey.equals(phoneKey)).toBe(false);

  const env = sealMailboxEnvelope({
    pairSecretHex,
    wanRoomId,
    senderRole: "host",
    clientMsgId: "msg_019374a0_test",
    category: "agent_event",
    priority: "urgent",
    createdAtMs: nowMs,
    payload: { backend: "codex", sessionId: "thr_123", status: "COMPLETED", filesChanged: 3 },
  });

  expect(env.v).toBe(2);
  expect(env.nonceHex.length).toBe(24);
  expect(env.ciphertextB64.includes("thr_123")).toBe(false);

  const opened = openMailboxEnvelope({
    pairSecretHex,
    wanRoomId,
    expectedSenderRole: "host",
    envelope: env,
    nowMs: nowMs + 5_000,
  });
  expect(opened).toEqual({
    backend: "codex",
    sessionId: "thr_123",
    status: "COMPLETED",
    filesChanged: 3,
  });

  // Reject priority tampering (AAD mismatch)
  expect(() =>
    openMailboxEnvelope({
      pairSecretHex,
      wanRoomId,
      expectedSenderRole: "host",
      envelope: { ...env, priority: "normal" },
      nowMs: nowMs + 5_000,
    }),
  ).toThrow(/Unsupported state or unable to authenticate data|authentication/i);

  // Reject cross-room replay
  expect(() =>
    openMailboxEnvelope({
      pairSecretHex,
      wanRoomId: "room_other_0000000000000000",
      expectedSenderRole: "host",
      envelope: env,
      nowMs: nowMs + 5_000,
    }),
  ).toThrow();

  // Reject expired TTL (> 72h)
  expect(() =>
    openMailboxEnvelope({
      pairSecretHex,
      wanRoomId,
      expectedSenderRole: "host",
      envelope: env,
      nowMs: nowMs + 73 * 3600 * 1000,
    }),
  ).toThrow(/expired/i);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test shared-protocol/tests/mailbox-crypto.test.ts`
Expected: FAIL with module `../src/mailbox-crypto.js` not found.

- [ ] **Step 3: Implement `shared-protocol/src/mailbox-crypto.ts` and export from `shared-protocol/src/index.ts`**

Create `shared-protocol/src/mailbox-crypto.ts`:
```typescript
import crypto from "node:crypto";
import { hkdfSha256 } from "./secure-session.js";

export type MailboxSenderRole = "host" | "phone";
export type MailboxCategory =
  | "agent_event"
  | "agent_cmd"
  | "approval_req"
  | "approval_resp"
  | "creative_job";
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
  if (!wanRoomId || wanRoomId.length < 16) {
    throw new Error("Invalid wanRoomId for mailbox key derivation");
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
  const createdAtMs = params.createdAtMs ?? Date.now();
  const nonce = params.nonceHex
    ? Buffer.from(params.nonceHex, "hex")
    : crypto.randomBytes(12);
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
  const nowMs = params.nowMs ?? Date.now();
  const maxAgeMs = params.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  if (env.createdAtMs > nowMs + FUTURE_SKEW_MS || nowMs - env.createdAtMs > maxAgeMs) {
    throw new Error("Mailbox envelope expired or outside valid clock window");
  }
  const nonce = Buffer.from(env.nonceHex, "hex");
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
```

Append to `shared-protocol/src/index.ts`:
```typescript
export * from "./mailbox-crypto.js";
```

- [ ] **Step 4: Run test and typecheck to verify it passes**

Run: `bun test shared-protocol/tests/mailbox-crypto.test.ts && bun run typecheck`
Expected: PASS (0 failures, clean typecheck).

- [ ] **Step 5: Commit**

```bash
git add shared-protocol/src/mailbox-crypto.ts shared-protocol/src/index.ts shared-protocol/tests/mailbox-crypto.test.ts
git commit -m "feat(protocol): add zero-trust directional MailboxEnvelopeV2 AEAD crypto"
```

---

### Task 2: `wan-relay v2` Persistent Ring Mailbox, `afterSeq` Replay & `/oms-wan/v2/poll`

**Files:**
- Modify: `wan-relay/server.mjs`
- Modify: `wan-relay/server.d.mts`
- Modify: `wan-relay/docker-compose.yml`
- Test: `mac-host/tests/wan-relay-mailbox-v2.test.ts`

**Interfaces:**
- Consumes: `MailboxEnvelopeV2` wire JSON structure (`v: 2, clientMsgId, senderRole, category, priority, createdAtMs, nonceHex, ciphertextB64`)
- Produces:
  - `OmsWanRelayCore` options `{ authToken: string, storageDir?: string, maxRoomItems?: number, ttlMs?: number }`
  - WebSocket route `/oms-wan/v2` (plus backward compatibility on `/oms-wan/v1`) accepting `?room=<id>&role=<host|phone>&afterSeq=<n>`
  - Control messages: `mailbox_post` ➔ `mailbox_ack_post` (`{ omsRelay: 2, event: "mailbox_ack_post", clientMsgId, seq }`), `mailbox_deliver` (`{ omsRelay: 2, event: "mailbox_deliver", seq, envelope }`), `mailbox_ack_consume` (`{ omsRelay: 2, type: "mailbox_ack_consume", upToSeq }`)
  - HTTP `GET /oms-wan/v2/poll?room=<id>&role=<host|phone>&afterSeq=<n>` with `Authorization: Bearer <token>` returning `{ ok: true, hostOnline, phoneOnline, hostLastSeenAtMs, phoneLastSeenAtMs, latestSeq, pendingCount, urgentCount, items: [{ seq, envelope }] }`

- [ ] **Step 1: Write the failing test in `mac-host/tests/wan-relay-mailbox-v2.test.ts`**

```typescript
import { expect, test } from "bun:test";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openMailboxEnvelope, sealMailboxEnvelope } from "@oms/shared-protocol";
import { startBunWanRelayServer } from "../../wan-relay/server.mjs";

test("wan-relay v2 buffers encrypted envelopes while phone is offline, supports HTTP poll and WS afterSeq replay across restart", async () => {
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-relay-v2-"));
  const authToken = crypto.randomBytes(24).toString("hex");
  const pairSecretHex = crypto.randomBytes(32).toString("hex");
  const roomId = "room_v2_offline_mailbox_0001";

  let relay = startBunWanRelayServer({ authToken, storageDir, maxRoomItems: 4 });
  let port = relay.port;

  try {
    // 1. Connect host alone (phone is offline playing outdoors)
    const hostMessages: any[] = [];
    const hostWs = new WebSocket(`ws://127.0.0.1:${port}/oms-wan/v2?room=${roomId}&role=host&afterSeq=0`, {
      headers: { Authorization: `Bearer ${authToken}` },
    } as any);
    await new Promise<void>((resolve, reject) => {
      hostWs.onopen = () => resolve();
      hostWs.onerror = (e) => reject(e);
    });
    hostWs.onmessage = (ev) => {
      if (typeof ev.data === "string") hostMessages.push(JSON.parse(ev.data));
    };

    const env1 = sealMailboxEnvelope({
      pairSecretHex,
      wanRoomId: roomId,
      senderRole: "host",
      clientMsgId: "evt_codex_done_1",
      category: "agent_event",
      priority: "urgent",
      payload: { sessionId: "s1", summary: "Tests passed" },
    });

    hostWs.send(JSON.stringify({ omsRelay: 2, type: "mailbox_post", envelope: env1 }));
    await new Promise((r) => setTimeout(r, 80));
    const postAck = hostMessages.find((m) => m.event === "mailbox_ack_post" && m.clientMsgId === "evt_codex_done_1");
    expect(postAck?.seq).toBe(1);

    // 2. Simulate cloud container restart — persisted mailbox must survive!
    hostWs.close();
    relay.stop(true);

    relay = startBunWanRelayServer({ authToken, storageDir, maxRoomItems: 4 });
    port = relay.port;

    // 3. Phone polls via low-power HTTP GET while still backgrounded
    const pollRes = await fetch(
      `http://127.0.0.1:${port}/oms-wan/v2/poll?room=${roomId}&role=phone&afterSeq=0`,
      { headers: { Authorization: `Bearer ${authToken}` } },
    );
    expect(pollRes.status).toBe(200);
    const pollJson = (await pollRes.json()) as any;
    expect(pollJson.ok).toBe(true);
    expect(pollJson.pendingCount).toBe(1);
    expect(pollJson.urgentCount).toBe(1);
    const openedFromPoll = openMailboxEnvelope({
      pairSecretHex,
      wanRoomId: roomId,
      expectedSenderRole: "host",
      envelope: pollJson.items[0].envelope,
    });
    expect(openedFromPoll.summary).toBe("Tests passed");

    // 4. Phone opens WebSocket with afterSeq=0, receives replay, and ACKs consume
    const phoneInbox: any[] = [];
    const phoneWs = new WebSocket(`ws://127.0.0.1:${port}/oms-wan/v2?room=${roomId}&role=phone&afterSeq=0`, {
      headers: { Authorization: `Bearer ${authToken}` },
    } as any);
    phoneWs.onmessage = (ev) => {
      if (typeof ev.data === "string") phoneInbox.push(JSON.parse(ev.data));
    };
    await new Promise((r) => setTimeout(r, 100));
    const delivered = phoneInbox.find((m) => m.event === "mailbox_deliver" && m.seq === 1);
    expect(delivered).toBeTruthy();

    phoneWs.send(JSON.stringify({ omsRelay: 2, type: "mailbox_ack_consume", upToSeq: 1 }));
    await new Promise((r) => setTimeout(r, 60));

    const pollAfterAck = await (
      await fetch(`http://127.0.0.1:${port}/oms-wan/v2/poll?room=${roomId}&role=phone&afterSeq=1`, {
        headers: { Authorization: `Bearer ${authToken}` },
      })
    ).json() as any;
    expect(pollAfterAck.pendingCount).toBe(0);
    phoneWs.close();
  } finally {
    relay.stop(true);
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test mac-host/tests/wan-relay-mailbox-v2.test.ts`
Expected: FAIL (`/oms-wan/v2` returns 404).

- [ ] **Step 3: Implement `RoomMailboxStore` and v2 routes in `wan-relay/server.mjs`, `wan-relay/server.d.mts`, and `wan-relay/docker-compose.yml`**

In `wan-relay/server.mjs`, add `RoomMailboxStore` (using atomic per-room JSON snapshot files under `storageDir` with `0700` dir / `0600` file permissions so it runs identically on Node 22 and Bun with zero dependencies), accept `/oms-wan/v2` in `validateUpgradeParams`, handle `afterSeq` replay in `attachPeer`, handle `mailbox_post` / `mailbox_ack_consume` in `handleText`, and expose `GET /oms-wan/v2/poll` in both Node HTTP server and `startBunWanRelayServer`:

```javascript
import fs from "node:fs";
import path from "node:path";

const DEFAULT_MAX_ROOM_ITEMS = 256;
const DEFAULT_TTL_MS = 72 * 3600 * 1000;
const MAX_ENVELOPE_CIPHERTEXT_B64 = 262_144; // ~192 KB per mailbox control/diff envelope

export class RoomMailboxStore {
  constructor({ storageDir = "", maxRoomItems = DEFAULT_MAX_ROOM_ITEMS, ttlMs = DEFAULT_TTL_MS } = {}) {
    this.storageDir = storageDir ? path.resolve(storageDir) : "";
    this.maxRoomItems = maxRoomItems;
    this.ttlMs = ttlMs;
    this.stateByRoom = new Map();
    if (this.storageDir) {
      fs.mkdirSync(this.storageDir, { recursive: true, mode: 0o700 });
      this.loadAllFromDisk();
    }
  }

  roomFilePath(roomId) {
    return path.join(this.storageDir, `${roomId}.json`);
  }

  loadAllFromDisk() {
    for (const entry of fs.readdirSync(this.storageDir)) {
      if (!entry.endsWith(".json")) continue;
      const roomId = entry.slice(0, -5);
      if (!ROOM_ID_RE.test(roomId)) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(this.storageDir, entry), "utf8"));
        if (raw && typeof raw.nextSeq === "number" && Array.isArray(raw.items)) {
          this.stateByRoom.set(roomId, raw);
        }
      } catch {}
    }
  }

  persistRoom(roomId) {
    if (!this.storageDir) return;
    const st = this.stateByRoom.get(roomId);
    if (!st) return;
    const target = this.roomFilePath(roomId);
    const tmp = `${target}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(st), { mode: 0o600 });
    fs.renameSync(tmp, target);
  }

  ensureRoomState(roomId) {
    let st = this.stateByRoom.get(roomId);
    if (!st) {
      st = {
        nextSeq: 1,
        hostLastSeenAtMs: 0,
        phoneLastSeenAtMs: 0,
        ackedByHostSeq: 0,
        ackedByPhoneSeq: 0,
        items: [],
      };
      this.stateByRoom.set(roomId, st);
    }
    return st;
  }

  touchPresence(roomId, role, nowMs = Date.now()) {
    const st = this.ensureRoomState(roomId);
    if (role === "host") st.hostLastSeenAtMs = nowMs;
    if (role === "phone") st.phoneLastSeenAtMs = nowMs;
  }

  pruneExpired(st, nowMs = Date.now()) {
    st.items = st.items.filter((it) => nowMs - it.storedAtMs <= this.ttlMs);
    while (st.items.length > this.maxRoomItems) {
      const normalIdx = st.items.findIndex((it) => it.envelope.priority !== "urgent");
      st.items.splice(normalIdx >= 0 ? normalIdx : 0, 1);
    }
  }

  validateEnvelope(env, expectedRole) {
    if (!env || env.v !== 2 || env.senderRole !== expectedRole) return false;
    if (typeof env.clientMsgId !== "string" || env.clientMsgId.length < 4 || env.clientMsgId.length > 128) return false;
    if (typeof env.nonceHex !== "string" || !/^[a-f0-9]{24}$/i.test(env.nonceHex)) return false;
    if (typeof env.ciphertextB64 !== "string" || env.ciphertextB64.length < 24 || env.ciphertextB64.length > MAX_ENVELOPE_CIPHERTEXT_B64) return false;
    if (typeof env.createdAtMs !== "number" || !Number.isFinite(env.createdAtMs)) return false;
    return true;
  }

  append(roomId, senderRole, envelope, nowMs = Date.now()) {
    if (!this.validateEnvelope(envelope, senderRole)) {
      throw new Error("Invalid MailboxEnvelopeV2");
    }
    const st = this.ensureRoomState(roomId);
    this.pruneExpired(st, nowMs);
    const dup = st.items.find((it) => it.envelope.clientMsgId === envelope.clientMsgId);
    if (dup) return dup;
    const item = { seq: st.nextSeq++, storedAtMs: nowMs, envelope };
    st.items.push(item);
    this.pruneExpired(st, nowMs);
    this.persistRoom(roomId);
    return item;
  }

  queryForRecipient(roomId, recipientRole, afterSeq = 0, nowMs = Date.now()) {
    const st = this.ensureRoomState(roomId);
    this.pruneExpired(st, nowMs);
    const ackedFloor = recipientRole === "host" ? st.ackedByHostSeq : st.ackedByPhoneSeq;
    const effectiveAfter = Math.max(Number(afterSeq) || 0, ackedFloor);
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
    const seqNum = Math.max(0, Math.floor(Number(upToSeq) || 0));
    const st = this.ensureRoomState(roomId);
    if (recipientRole === "host") {
      st.ackedByHostSeq = Math.max(st.ackedByHostSeq, seqNum);
    } else {
      st.ackedByPhoneSeq = Math.max(st.ackedByPhoneSeq, seqNum);
    }
    st.items = st.items.filter((it) => {
      if (it.envelope.senderRole === "host") return it.seq > st.ackedByPhoneSeq;
      return it.seq > st.ackedByHostSeq;
    });
    this.persistRoom(roomId);
  }
}
```

Wire `RoomMailboxStore` into `OmsWanRelayCore`:
- Accept `/oms-wan/v2` and `/v2` alongside `/oms-wan/v1` in `validateUpgradeParams`.
- In `attachPeer(peer)`: call `this.mailbox.touchPresence(peer.roomId, peer.role)`, emit `peer_paired` / `waiting_for_peer` (including `omsRelay: 2, latestSeq`), then replay `queryForRecipient(peer.roomId, peer.role, peer.afterSeq ?? 0).items` as `{ omsRelay: 2, event: "mailbox_deliver", seq, envelope }`.
- In `handleText(peer, rawText)`:
  - `msg.type === "mailbox_post"`: store via `this.mailbox.append(peer.roomId, peer.role, msg.envelope)`, send `{ omsRelay: 2, event: "mailbox_ack_post", clientMsgId: msg.envelope.clientMsgId, seq: item.seq }` to sender, and if target peer is connected, immediately push `{ omsRelay: 2, event: "mailbox_deliver", seq: item.seq, envelope: item.envelope }`.
  - `msg.type === "mailbox_ack_consume"`: call `this.mailbox.ackConsume(peer.roomId, peer.role, msg.upToSeq)`.
- Add `core.handlePollHttp(url, authHeader)` serving `GET /oms-wan/v2/poll` in both Node `createWanRelayHttpServer` and `startBunWanRelayServer`, mounting `/data` volume (`OMS_RELAY_STORAGE_DIR=/data`) in `wan-relay/docker-compose.yml` and updating `wan-relay/server.d.mts`.

- [ ] **Step 4: Run tests to verify both v1 and v2 relay suites pass**

Run: `bun test mac-host/tests/wan-relay.test.ts mac-host/tests/wan-relay-mailbox-v2.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add wan-relay/server.mjs wan-relay/server.d.mts wan-relay/docker-compose.yml mac-host/tests/wan-relay-mailbox-v2.test.ts
git commit -m "feat(wan-relay): add v2 persistent encrypted ring mailbox, afterSeq replay & poll endpoint"
```

---

### Task 3: `SmartAwayGuard` Auto-Sleep Prevention & `oms wan doctor` Diagnostics on Mac

**Files:**
- Create: `mac-host/src/daemon/smart-away-guard.ts`
- Create: `mac-host/src/cli/wan-doctor.ts`
- Modify: `mac-host/src/daemon/oms-daemon.ts`
- Modify: `mac-host/src/cli/index.ts`
- Test: `mac-host/tests/smart-away-and-wan-doctor.test.ts`

**Interfaces:**
- Produces:
  - `export type StayAwakePolicy = "auto_away" | "always" | "off"`
  - `export interface PowerSourceSample { onAcPower: boolean; batteryPct: number }`
  - `export function evaluateSmartAwayDecision(input: { policy: StayAwakePolicy; presenceState: "AT_DESK" | "AWAY" | "UNKNOWN"; power: PowerSourceSample; currentlyHoldingAssertion: boolean }): { shouldHoldCaffeinate: boolean; reason: string; emitLowBatteryWarning: boolean }`
  - `export async function runWanDoctor(params: { wssUrl: string; authToken: string; caCertPem?: string }): Promise<{ ok: boolean; checks: Array<{ step: string; ok: boolean; detail: string }>; remediationHint?: string }>`

- [ ] **Step 1: Write the failing test in `mac-host/tests/smart-away-and-wan-doctor.test.ts`**

```typescript
import { expect, test } from "bun:test";
import crypto from "node:crypto";
import http from "node:http";
import { evaluateSmartAwayDecision } from "../src/daemon/smart-away-guard.js";
import { runWanDoctor } from "../src/cli/wan-doctor.js";
import { startBunWanRelayServer } from "../../wan-relay/server.mjs";

test("evaluateSmartAwayDecision holds caffeinate when AWAY on AC or healthy battery and releases below 25%", () => {
  expect(
    evaluateSmartAwayDecision({
      policy: "auto_away",
      presenceState: "AWAY",
      power: { onAcPower: true, batteryPct: 80 },
      currentlyHoldingAssertion: false,
    }),
  ).toEqual({
    shouldHoldCaffeinate: true,
    reason: "auto_away_ac_power",
    emitLowBatteryWarning: false,
  });

  // Hysteresis: stays awake at 30% if already holding, drops at 24% with warning
  expect(
    evaluateSmartAwayDecision({
      policy: "auto_away",
      presenceState: "AWAY",
      power: { onAcPower: false, batteryPct: 30 },
      currentlyHoldingAssertion: true,
    }).shouldHoldCaffeinate,
  ).toBe(true);

  expect(
    evaluateSmartAwayDecision({
      policy: "auto_away",
      presenceState: "AWAY",
      power: { onAcPower: false, batteryPct: 24 },
      currentlyHoldingAssertion: true,
    }),
  ).toEqual({
    shouldHoldCaffeinate: false,
    reason: "battery_below_floor_25pct",
    emitLowBatteryWarning: true,
  });

  // Releases automatically when back AT_DESK in auto_away mode
  expect(
    evaluateSmartAwayDecision({
      policy: "auto_away",
      presenceState: "AT_DESK",
      power: { onAcPower: true, batteryPct: 100 },
      currentlyHoldingAssertion: true,
    }).shouldHoldCaffeinate,
  ).toBe(false);
});

test("runWanDoctor pinpoints HTTP 200 without WebSocket Upgrade (1002 root cause) and passes on healthy v2 relay", async () => {
  // Simulate misconfigured reverse proxy returning 200 instead of 101 on Upgrade
  const brokenProxy = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "oms-wan-relay", version: "1.0.0" }));
  });
  await new Promise<void>((r) => brokenProxy.listen(0, "127.0.0.1", () => r()));
  const brokenPort = (brokenProxy.address() as any).port;

  try {
    const diagBroken = await runWanDoctor({
      wssUrl: `ws://127.0.0.1:${brokenPort}/oms-wan/v2`,
      authToken: "t".repeat(32),
    });
    expect(diagBroken.ok).toBe(false);
    expect(diagBroken.remediationHint).toContain("Upgrade");
  } finally {
    brokenProxy.close();
  }

  const token = crypto.randomBytes(20).toString("hex");
  const healthy = startBunWanRelayServer({ authToken: token });
  try {
    const diagOk = await runWanDoctor({
      wssUrl: `ws://127.0.0.1:${healthy.port}/oms-wan/v2`,
      authToken: token,
    });
    expect(diagOk.ok).toBe(true);
    expect(diagOk.checks.every((c) => c.ok)).toBe(true);
  } finally {
    healthy.stop(true);
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test mac-host/tests/smart-away-and-wan-doctor.test.ts`
Expected: FAIL with missing modules `smart-away-guard.js` and `wan-doctor.js`.

- [ ] **Step 3: Implement `smart-away-guard.ts`, `wan-doctor.ts`, and wire into `oms-daemon.ts` & `cli/index.ts`**

Create `mac-host/src/daemon/smart-away-guard.ts`:
```typescript
import { execFileSync } from "node:child_process";

export type StayAwakePolicy = "auto_away" | "always" | "off";

export interface PowerSourceSample {
  onAcPower: boolean;
  batteryPct: number;
}

export function evaluateSmartAwayDecision(input: {
  policy: StayAwakePolicy;
  presenceState: "AT_DESK" | "AWAY" | "UNKNOWN";
  power: PowerSourceSample;
  currentlyHoldingAssertion: boolean;
}): {
  shouldHoldCaffeinate: boolean;
  reason: string;
  emitLowBatteryWarning: boolean;
} {
  if (input.policy === "off") {
    return { shouldHoldCaffeinate: false, reason: "policy_off", emitLowBatteryWarning: false };
  }
  if (input.policy === "always") {
    return { shouldHoldCaffeinate: true, reason: "policy_always", emitLowBatteryWarning: false };
  }
  if (input.presenceState === "AT_DESK") {
    return { shouldHoldCaffeinate: false, reason: "user_at_desk", emitLowBatteryWarning: false };
  }
  if (input.power.onAcPower) {
    return { shouldHoldCaffeinate: true, reason: "auto_away_ac_power", emitLowBatteryWarning: false };
  }
  if (input.power.batteryPct < 25) {
    return {
      shouldHoldCaffeinate: false,
      reason: "battery_below_floor_25pct",
      emitLowBatteryWarning: input.currentlyHoldingAssertion,
    };
  }
  if (input.currentlyHoldingAssertion || input.power.batteryPct >= 35) {
    return {
      shouldHoldCaffeinate: true,
      reason: "auto_away_battery_healthy",
      emitLowBatteryWarning: false,
    };
  }
  return { shouldHoldCaffeinate: false, reason: "battery_below_entry_35pct", emitLowBatteryWarning: false };
}

export function sampleMacPowerSource(): PowerSourceSample {
  if (process.platform !== "darwin" || process.env.OMS_TEST_ISOLATION === "1") {
    return { onAcPower: true, batteryPct: 100 };
  }
  try {
    const out = execFileSync("/usr/bin/pmset", ["-g", "batt"], { encoding: "utf8", timeout: 1500 });
    const onAcPower = out.includes("AC Power");
    const pctMatch = out.match(/(\d{1,3})%/);
    const batteryPct = pctMatch ? Math.min(100, Math.max(0, Number(pctMatch[1]))) : 100;
    return { onAcPower, batteryPct };
  } catch {
    return { onAcPower: true, batteryPct: 100 };
  }
}
```

Create `mac-host/src/cli/wan-doctor.ts`:
```typescript
import crypto from "node:crypto";

export async function runWanDoctor(params: {
  wssUrl: string;
  authToken: string;
  caCertPem?: string;
}): Promise<{
  ok: boolean;
  checks: Array<{ step: string; ok: boolean; detail: string }>;
  remediationHint?: string;
}> {
  const checks: Array<{ step: string; ok: boolean; detail: string }> = [];
  if (!params.wssUrl || !params.authToken) {
    return {
      ok: false,
      checks: [{ step: "config", ok: false, detail: "Missing wssUrl or authToken" }],
      remediationHint: 'Run: oms wan set --url "wss://<host>/oms-wan/v2" --token "<token>"',
    };
  }

  const healthUrl = new URL(params.wssUrl);
  healthUrl.protocol = healthUrl.protocol === "wss:" ? "https:" : "http:";
  healthUrl.pathname = healthUrl.pathname.replace(/\/v[12]\/?$/, "/health");
  healthUrl.search = "";

  const tlsOpts = params.caCertPem ? { tls: { ca: params.caCertPem } } : {};

  try {
    const t0 = performance.now();
    const res = await fetch(healthUrl.toString(), {
      method: "GET",
      signal: AbortSignal.timeout(6000),
      ...(tlsOpts as any),
    });
    const rttMs = Math.round(performance.now() - t0);
    checks.push({
      step: "http_health",
      ok: res.status === 200,
      detail: `HTTP ${res.status} (${rttMs}ms) ${healthUrl.toString()}`,
    });
    if (res.status !== 200) {
      return { ok: false, checks, remediationHint: "Verify wan-relay container is running on cloud server." };
    }
  } catch (err: any) {
    checks.push({ step: "http_health", ok: false, detail: String(err?.message || err) });
    return { ok: false, checks, remediationHint: "Cannot reach cloud server HTTPS port 443." };
  }

  const probeRoom = `diag_${crypto.randomBytes(12).toString("hex")}`;
  const wsUrl = new URL(params.wssUrl);
  wsUrl.searchParams.set("room", probeRoom);
  wsUrl.searchParams.set("role", "host");
  wsUrl.searchParams.set("afterSeq", "0");

  const wsOutcome = await new Promise<{ ok: boolean; detail: string }>((resolve) => {
    let settled = false;
    const finish = (ok: boolean, detail: string) => {
      if (settled) return;
      settled = true;
      resolve({ ok, detail });
    };
    const timer = setTimeout(() => finish(false, "WebSocket handshake timed out (6s)"), 6000);
    try {
      const ws = new WebSocket(wsUrl.toString(), {
        headers: { Authorization: `Bearer ${params.authToken}` },
        ...(tlsOpts as any),
      } as any);
      ws.onmessage = (ev) => {
        clearTimeout(timer);
        ws.close();
        finish(true, `101 Switching Protocols + relay control frame: ${String(ev.data).slice(0, 100)}`);
      };
      ws.onerror = (e: any) => {
        clearTimeout(timer);
        finish(false, `WebSocket upgrade failed (${e?.message || "non-101 response"})`);
      };
      ws.onclose = (ev) => {
        clearTimeout(timer);
        if (!settled) {
          finish(false, `Closed before control frame (${ev.code}: ${ev.reason || "Expected 101 status code"})`);
        }
      };
    } catch (e: any) {
      clearTimeout(timer);
      finish(false, String(e?.message || e));
    }
  });

  checks.push({ step: "ws_upgrade", ok: wsOutcome.ok, detail: wsOutcome.detail });
  if (!wsOutcome.ok) {
    return {
      ok: false,
      checks,
      remediationHint:
        "Reverse proxy (Nginx/Caddy) did not forward WebSocket Upgrade headers (`proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection \"upgrade\";`) or token mismatched.",
    };
  }
  return { ok: true, checks };
}
```

Wire `stayAwakePolicy` (`auto_away` | `always` | `off`) into `oms-daemon.ts` presence listener and expose `oms wan doctor` + `oms stay-awake auto` in `mac-host/src/cli/index.ts`.

- [ ] **Step 4: Run test and typecheck to verify it passes**

Run: `bun test mac-host/tests/smart-away-and-wan-doctor.test.ts && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add mac-host/src/daemon/smart-away-guard.ts mac-host/src/cli/wan-doctor.ts mac-host/src/daemon/oms-daemon.ts mac-host/src/cli/index.ts mac-host/tests/smart-away-and-wan-doctor.test.ts
git commit -m "feat(mac-host): add SmartAwayGuard auto-caffeinate policy and oms wan doctor diagnostics"
```

---

### Task 4: Structured Workspace Git Diff RPC (`agent.session.diff`) & Mailbox Event Delivery

**Files:**
- Create: `mac-host/src/agent/agent-git-diff.ts`
- Modify: `mac-host/src/daemon/oms-daemon.ts`
- Modify: `mac-host/src/transport/session-manager.ts`
- Test: `mac-host/tests/agent-git-diff.test.ts`

**Interfaces:**
- Produces:
  - `export interface WorkspaceFileDiff { path: string; status: "M" | "A" | "D" | "U"; additions: number; deletions: number; patchExcerpt: string }`
  - `export interface WorkspaceDiffSummary { isGitRepo: boolean; branch: string; totalFiles: number; totalAdditions: number; totalDeletions: number; truncated: boolean; files: WorkspaceFileDiff[] }`
  - `export function inspectWorkspaceGitDiff(workspacePath: string, maxTotalChars?: number): WorkspaceDiffSummary`
  - Host JSON-RPC method `agent.session.diff` accepting `{ workspacePath?: string, backend?: string, sessionId?: string }` and returning `WorkspaceDiffSummary`
  - `PhoneSessionManager.postMailboxEnvelope(...)` queuing urgent `agent_event` / `approval_req` envelopes to `wan-relay v2` whenever `activeTier !== "LAN_WS"`

- [ ] **Step 1: Write the failing test in `mac-host/tests/agent-git-diff.test.ts`**

```typescript
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspectWorkspaceGitDiff } from "../src/agent/agent-git-diff.js";

test("inspectWorkspaceGitDiff extracts modified and untracked files with bounded patch excerpts", () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-git-diff-test-"));
  try {
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "test@oms.local"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "OMS Test"], { cwd: repoDir });

    fs.writeFileSync(path.join(repoDir, "app.ts"), "export const timeout = 5000;\n", "utf8");
    execFileSync("git", ["add", "app.ts"], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });

    fs.writeFileSync(
      path.join(repoDir, "app.ts"),
      "export const timeout = 15000;\nexport const retry = true;\n",
      "utf8",
    );
    fs.writeFileSync(path.join(repoDir, "notes.txt"), "new helper note\n", "utf8");

    const summary = inspectWorkspaceGitDiff(repoDir, 16_000);
    expect(summary.isGitRepo).toBe(true);
    expect(summary.branch).toBe("main");
    expect(summary.totalFiles).toBe(2);
    expect(summary.totalAdditions).toBeGreaterThanOrEqual(2);

    const modFile = summary.files.find((f) => f.path === "app.ts");
    expect(modFile?.status).toBe("M");
    expect(modFile?.patchExcerpt).toContain("+export const timeout = 15000;");

    const untracked = summary.files.find((f) => f.path === "notes.txt");
    expect(untracked?.status).toBe("U");
    expect(untracked?.patchExcerpt).toContain("+new helper note");
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test mac-host/tests/agent-git-diff.test.ts`
Expected: FAIL (`agent-git-diff.js` not found).

- [ ] **Step 3: Implement `mac-host/src/agent/agent-git-diff.ts` and wire `agent.session.diff` + mailbox push**

Create `mac-host/src/agent/agent-git-diff.ts`:
```typescript
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface WorkspaceFileDiff {
  path: string;
  status: "M" | "A" | "D" | "U";
  additions: number;
  deletions: number;
  patchExcerpt: string;
}

export interface WorkspaceDiffSummary {
  isGitRepo: boolean;
  branch: string;
  totalFiles: number;
  totalAdditions: number;
  totalDeletions: number;
  truncated: boolean;
  files: WorkspaceFileDiff[];
}

const MAX_PER_FILE_CHARS = 4_000;

export function inspectWorkspaceGitDiff(
  workspacePath: string,
  maxTotalChars = 48_000,
): WorkspaceDiffSummary {
  if (!workspacePath || !fs.existsSync(workspacePath)) {
    return {
      isGitRepo: false,
      branch: "",
      totalFiles: 0,
      totalAdditions: 0,
      totalDeletions: 0,
      truncated: false,
      files: [],
    };
  }

  let branch = "";
  try {
    branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: workspacePath,
      encoding: "utf8",
      timeout: 3000,
    }).trim();
  } catch {
    return {
      isGitRepo: false,
      branch: "",
      totalFiles: 0,
      totalAdditions: 0,
      totalDeletions: 0,
      truncated: false,
      files: [],
    };
  }

  const porcelain = execFileSync("git", ["status", "--porcelain", "-uall"], {
    cwd: workspacePath,
    encoding: "utf8",
    timeout: 4000,
  });

  const files: WorkspaceFileDiff[] = [];
  let usedChars = 0;
  let totalAdditions = 0;
  let totalDeletions = 0;
  let truncated = false;

  for (const rawLine of porcelain.split("\n")) {
    if (!rawLine.trim()) continue;
    const xy = rawLine.slice(0, 2);
    const relPath = rawLine.slice(3).trim().replace(/^"(.*)"$/, "$1");
    if (!relPath || relPath.includes("..")) continue;

    const status: "M" | "A" | "D" | "U" =
      xy === "??" ? "U" : xy.includes("D") ? "D" : xy.includes("A") ? "A" : "M";

    let patch = "";
    let add = 0;
    let del = 0;

    if (status === "U") {
      try {
        const abs = path.resolve(workspacePath, relPath);
        const stat = fs.statSync(abs);
        if (stat.isFile() && stat.size <= 64 * 1024) {
          const lines = fs.readFileSync(abs, "utf8").split("\n").slice(0, 80);
          add = lines.length;
          patch = lines.map((l) => `+${l}`).join("\n");
        }
      } catch {}
    } else {
      try {
        const rawPatch = execFileSync("git", ["diff", "HEAD", "--unified=3", "--", relPath], {
          cwd: workspacePath,
          encoding: "utf8",
          timeout: 3000,
          maxBuffer: 512 * 1024,
        });
        for (const pl of rawPatch.split("\n")) {
          if (pl.startsWith("+") && !pl.startsWith("+++")) add++;
          else if (pl.startsWith("-") && !pl.startsWith("---")) del++;
        }
        patch = rawPatch;
      } catch {}
    }

    totalAdditions += add;
    totalDeletions += del;

    const remaining = maxTotalChars - usedChars;
    let excerpt = patch.slice(0, Math.min(MAX_PER_FILE_CHARS, Math.max(0, remaining)));
    if (patch.length > excerpt.length) {
      truncated = true;
      excerpt += "\n... (diff truncated)";
    }
    usedChars += excerpt.length;
    files.push({ path: relPath, status, additions: add, deletions: del, patchExcerpt: excerpt });
    if (files.length >= 40) {
      truncated = true;
      break;
    }
  }

  return {
    isGitRepo: true,
    branch,
    totalFiles: files.length,
    totalAdditions,
    totalDeletions,
    truncated,
    files,
  };
}
```

Register `req.method === "agent.session.diff"` in `mac-host/src/daemon/oms-daemon.ts` (resolving `workspacePath` directly or from `this.agentHub.getSessionDetail(backend, sessionId)`), and in `PhoneSessionManager` switch WAN path default upgrade compatibility to `/oms-wan/v2` (falling back cleanly to `/oms-wan/v1`) and post urgent `agent_event` envelopes via `sealMailboxEnvelope` when the phone is not actively paired on `LAN_WS`.

- [ ] **Step 4: Run test suite and typecheck**

Run: `bun test mac-host/tests/agent-git-diff.test.ts && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add mac-host/src/agent/agent-git-diff.ts mac-host/src/daemon/oms-daemon.ts mac-host/src/transport/session-manager.ts mac-host/tests/agent-git-diff.test.ts
git commit -m "feat(agent): add structured agent.session.diff RPC and WAN v2 mailbox event buffering"
```

---

### Task 5: Android `MailboxEnvelopeCrypto` Cross-Language Parity, `afterSeq` Sync & Mobile Diff Sheet

**Files:**
- Create: `android-app/app/src/main/java/com/oms/client/transport/MailboxEnvelopeCrypto.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/transport/OmsTransportClient.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/CockpitRuntimeCoordinator.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/ChisuAndMissionWorkspaces.kt`
- Test: `android-app/app/src/test/java/com/oms/client/transport/MailboxEnvelopeCryptoTest.kt`

**Interfaces:**
- Produces:
  - `object MailboxEnvelopeCrypto` in `com.oms.client.transport` with bit-exact `HKDF-SHA256` + `AES/GCM/NoPadding` + AAD parity against `@oms/shared-protocol` `MailboxEnvelopeV2`
  - `OmsTransportClient` persisting `lastAckedMailboxSeq` per Mac ID, appending `&afterSeq=<seq>` on WAN WebSocket connect, handling `mailbox_deliver` + `mailbox_ack_consume`, and exposing `pollWanMailboxOnce()`
  - `CockpitRuntimeCoordinator.loadAgentWorkspaceDiff(backend, sessionId, workspacePath)` calling `agent.session.diff` and rendering collapsible syntax-tinted diff hunks in `AgentSessionDetailScreen`

- [ ] **Step 1: Write the failing JUnit test in `android-app/app/src/test/java/com/oms/client/transport/MailboxEnvelopeCryptoTest.kt`**

```kotlin
package com.oms.client.transport

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class MailboxEnvelopeCryptoTest {
    @Test
    fun sealsAndOpensDirectionalEnvelopesAndDetectsTampering() {
        val pairSecretHex = "a1".repeat(32)
        val roomId = "room_438db8b08b81_test_0001"
        val nowMs = 1_795_938_000_000L

        val sealedJson = MailboxEnvelopeCrypto.seal(
            pairSecretHex = pairSecretHex,
            wanRoomId = roomId,
            senderRole = "phone",
            clientMsgId = "cmd_start_codex_01",
            category = "agent_cmd",
            priority = "urgent",
            createdAtMs = nowMs,
            payload = JSONObject().put("backend", "codex").put("prompt", "Run unit tests")
        )

        val opened = MailboxEnvelopeCrypto.open(
            pairSecretHex = pairSecretHex,
            wanRoomId = roomId,
            expectedSenderRole = "phone",
            envelope = sealedJson,
            nowMs = nowMs + 1_000L
        )
        assertEquals("codex", opened.getString("backend"))
        assertEquals("Run unit tests", opened.getString("prompt"))

        val tampered = JSONObject(sealedJson.toString()).put("priority", "normal")
        assertThrows(Exception::class.java) {
            MailboxEnvelopeCrypto.open(
                pairSecretHex = pairSecretHex,
                wanRoomId = roomId,
                expectedSenderRole = "phone",
                envelope = tampered,
                nowMs = nowMs + 1_000L
            )
        }
    }
}
```

- [ ] **Step 2: Run Android unit test to verify it fails**

Run: `cd android-app && ./gradlew :app:testDebugUnitTest --tests "com.oms.client.transport.MailboxEnvelopeCryptoTest"`
Expected: FAIL (Unresolved reference `MailboxEnvelopeCrypto`).

- [ ] **Step 3: Implement `MailboxEnvelopeCrypto.kt`, wire WAN v2 `afterSeq` in `OmsTransportClient.kt`, and add `[查看变更 Diff]` sheet in `ChisuAndMissionWorkspaces.kt`**

Create `android-app/app/src/main/java/com/oms/client/transport/MailboxEnvelopeCrypto.kt`:
```kotlin
package com.oms.client.transport

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

object MailboxEnvelopeCrypto {
    private const val DEFAULT_MAX_AGE_MS = 72L * 3600L * 1000L
    private const val FUTURE_SKEW_MS = 5L * 60L * 1000L
    private val rng = SecureRandom()

    private fun encodeFields(vararg values: String): ByteArray {
        val out = ByteArrayOutputStream()
        for (v in values) {
            val b = v.toByteArray(StandardCharsets.UTF_8)
            out.write(ByteBuffer.allocate(4).putInt(b.size).array())
            out.write(b)
        }
        return out.toByteArray()
    }

    private fun hexToBytes(hex: String): ByteArray {
        require(hex.length % 2 == 0) { "Odd hex length" }
        return ByteArray(hex.length / 2) { i ->
            hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
    }

    private fun bytesToHex(bytes: ByteArray): String =
        bytes.joinToString("") { "%02x".format(it) }

    private fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: ByteArray, len: Int): ByteArray {
        val macExtract = Mac.getInstance("HmacSHA256")
        macExtract.init(SecretKeySpec(if (salt.isEmpty()) ByteArray(32) else salt, "HmacSHA256"))
        val prk = macExtract.doFinal(ikm)

        val macExpand = Mac.getInstance("HmacSHA256")
        macExpand.init(SecretKeySpec(prk, "HmacSHA256"))
        val okm = ByteArray(len)
        var t = ByteArray(0)
        var offset = 0
        var counter = 1
        while (offset < len) {
            macExpand.reset()
            macExpand.update(t)
            macExpand.update(info)
            macExpand.update(counter.toByte())
            t = macExpand.doFinal()
            val copyLen = minOf(t.size, len - offset)
            System.arraycopy(t, 0, okm, offset, copyLen)
            offset += copyLen
            counter++
        }
        return okm
    }

    fun deriveKey(pairSecretHex: String, wanRoomId: String, senderRole: String): ByteArray {
        require(pairSecretHex.length == 64) { "Invalid pairSecretHex" }
        val direction = if (senderRole == "host") "mac-to-phone" else "phone-to-mac"
        return hkdfSha256(
            ikm = hexToBytes(pairSecretHex.lowercase()),
            salt = wanRoomId.toByteArray(StandardCharsets.UTF_8),
            info = encodeFields("oms-v4-mailbox", direction),
            len = 32
        )
    }

    private fun buildAad(
        wanRoomId: String,
        senderRole: String,
        clientMsgId: String,
        category: String,
        priority: String,
        createdAtMs: Long
    ): ByteArray = encodeFields(
        "oms-mailbox-v2",
        wanRoomId,
        senderRole,
        clientMsgId,
        category,
        priority,
        createdAtMs.toString()
    )

    fun seal(
        pairSecretHex: String,
        wanRoomId: String,
        senderRole: String,
        clientMsgId: String,
        category: String,
        priority: String = "normal",
        createdAtMs: Long = System.currentTimeMillis(),
        payload: JSONObject
    ): JSONObject {
        val nonce = ByteArray(12).also { rng.nextBytes(it) }
        val key = deriveKey(pairSecretHex, wanRoomId, senderRole)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        cipher.updateAAD(buildAad(wanRoomId, senderRole, clientMsgId, category, priority, createdAtMs))
        val sealed = cipher.doFinal(payload.toString().toByteArray(StandardCharsets.UTF_8))
        return JSONObject()
            .put("v", 2)
            .put("clientMsgId", clientMsgId)
            .put("senderRole", senderRole)
            .put("category", category)
            .put("priority", priority)
            .put("createdAtMs", createdAtMs)
            .put("nonceHex", bytesToHex(nonce))
            .put("ciphertextB64", Base64.getEncoder().encodeToString(sealed))
    }

    fun open(
        pairSecretHex: String,
        wanRoomId: String,
        expectedSenderRole: String,
        envelope: JSONObject,
        nowMs: Long = System.currentTimeMillis(),
        maxAgeMs: Long = DEFAULT_MAX_AGE_MS
    ): JSONObject {
        require(envelope.optInt("v") == 2 && envelope.optString("senderRole") == expectedSenderRole) {
            "Invalid mailbox envelope header"
        }
        val createdAtMs = envelope.getLong("createdAtMs")
        require(createdAtMs <= nowMs + FUTURE_SKEW_MS && nowMs - createdAtMs <= maxAgeMs) {
            "Mailbox envelope expired"
        }
        val nonce = hexToBytes(envelope.getString("nonceHex"))
        val raw = Base64.getDecoder().decode(envelope.getString("ciphertextB64"))
        val key = deriveKey(pairSecretHex, wanRoomId, expectedSenderRole)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        cipher.updateAAD(
            buildAad(
                wanRoomId = wanRoomId,
                senderRole = expectedSenderRole,
                clientMsgId = envelope.getString("clientMsgId"),
                category = envelope.getString("category"),
                priority = envelope.getString("priority"),
                createdAtMs = createdAtMs
            )
        )
        val plain = cipher.doFinal(raw)
        return JSONObject(String(plain, StandardCharsets.UTF_8))
    }
}
```

Wire `afterSeq` tracking + `mailbox_deliver` / `mailbox_ack_consume` handling in `OmsTransportClient.kt`, add `loadAgentWorkspaceDiff(...)` in `CockpitRuntimeCoordinator.kt`, and add a `[查看变更 Diff]` expandable sheet inside `AgentSessionDetailScreen` (`ChisuAndMissionWorkspaces.kt`).

- [ ] **Step 4: Run full cross-platform test suites**

Run: `bun run typecheck && bun run test && bun run test:android`
Expected: ALL PASS (0 failures across TypeScript, `wan-relay`, and Android JVM unit suites).

- [ ] **Step 5: Commit**

```bash
git add android-app/app/src/main/java/com/oms/client/transport/MailboxEnvelopeCrypto.kt android-app/app/src/main/java/com/oms/client/transport/OmsTransportClient.kt android-app/app/src/main/java/com/oms/client/cockpit/CockpitRuntimeCoordinator.kt android-app/app/src/main/java/com/oms/client/ui/cockpit/ChisuAndMissionWorkspaces.kt android-app/app/src/test/java/com/oms/client/transport/MailboxEnvelopeCryptoTest.kt
git commit -m "feat(android): add MailboxEnvelopeCrypto v2 replay sync and mobile Git Diff viewer"
```
