import { describe, expect, test } from "bun:test";
import {
  deriveMailboxKey,
  openMailboxEnvelope,
  sealMailboxEnvelope,
  type MailboxEnvelopeV2,
} from "../src/index.js";

describe("MailboxEnvelopeV2 zero-trust directional AEAD crypto", () => {
  const pairSecretHex = "a1".repeat(32);
  const wanRoomId = "room_438db8b08b81_test_0001";
  const baseCreatedAtMs = 1_795_938_000_000;

  test("derives distinct directional 256-bit keys for host vs phone and normalizes hex case", () => {
    const hostKey = deriveMailboxKey(pairSecretHex, wanRoomId, "host");
    const phoneKey = deriveMailboxKey(pairSecretHex, wanRoomId, "phone");
    const hostKeyUpper = deriveMailboxKey(pairSecretHex.toUpperCase(), wanRoomId, "host");
    const otherRoomHostKey = deriveMailboxKey(pairSecretHex, "room_other_0000000000000000", "host");

    expect(hostKey.length).toBe(32);
    expect(phoneKey.length).toBe(32);
    expect(hostKey.equals(phoneKey)).toBe(false);
    expect(hostKey.equals(hostKeyUpper)).toBe(true);
    expect(hostKey.equals(otherRoomHostKey)).toBe(false);

    expect(() => deriveMailboxKey("badhex", wanRoomId, "host")).toThrow(/pairSecretHex/i);
    expect(() => deriveMailboxKey(pairSecretHex, "short_room", "host")).toThrow(/wanRoomId/i);
  });

  test("seals and opens host and phone directional payloads without leaking plaintext", () => {
    const hostEnv = sealMailboxEnvelope({
      pairSecretHex,
      wanRoomId,
      senderRole: "host",
      clientMsgId: "msg_019374a0_test",
      category: "agent_event",
      priority: "urgent",
      createdAtMs: baseCreatedAtMs,
      payload: {
        backend: "codex",
        sessionId: "thr_123",
        status: "COMPLETED",
        filesChanged: 3,
      },
    });

    expect(hostEnv.v).toBe(2);
    expect(hostEnv.senderRole).toBe("host");
    expect(hostEnv.category).toBe("agent_event");
    expect(hostEnv.priority).toBe("urgent");
    expect(hostEnv.createdAtMs).toBe(baseCreatedAtMs);
    expect(hostEnv.nonceHex).toMatch(/^[a-f0-9]{24}$/);
    expect(hostEnv.ciphertextB64.includes("thr_123")).toBe(false);

    const openedHost = openMailboxEnvelope({
      pairSecretHex,
      wanRoomId,
      expectedSenderRole: "host",
      envelope: hostEnv,
      nowMs: baseCreatedAtMs + 5_000,
    });
    expect(openedHost).toEqual({
      backend: "codex",
      sessionId: "thr_123",
      status: "COMPLETED",
      filesChanged: 3,
    });

    const phoneEnv = sealMailboxEnvelope({
      pairSecretHex,
      wanRoomId,
      senderRole: "phone",
      clientMsgId: "cmd_019374a1_test",
      category: "agent_cmd",
      createdAtMs: baseCreatedAtMs,
      payload: {
        backend: "antigravity",
        prompt: "Run unit tests",
      },
    });
    expect(phoneEnv.priority).toBe("normal");

    const openedPhone = openMailboxEnvelope({
      pairSecretHex,
      wanRoomId,
      expectedSenderRole: "phone",
      envelope: phoneEnv,
      nowMs: baseCreatedAtMs + 5_000,
    });
    expect(openedPhone).toEqual({
      backend: "antigravity",
      prompt: "Run unit tests",
    });
  });

  test("rejects AAD tampering across priority, category, senderRole, clientMsgId, createdAtMs, and ciphertext", () => {
    const env = sealMailboxEnvelope({
      pairSecretHex,
      wanRoomId,
      senderRole: "host",
      clientMsgId: "msg_aad_check_001",
      category: "agent_event",
      priority: "urgent",
      createdAtMs: baseCreatedAtMs,
      payload: { backend: "codex", sessionId: "thr_aad", ok: true },
    });

    const nowMs = baseCreatedAtMs + 5_000;

    // 1. Tamper priority
    expect(() =>
      openMailboxEnvelope({
        pairSecretHex,
        wanRoomId,
        expectedSenderRole: "host",
        envelope: { ...env, priority: "normal" },
        nowMs,
      }),
    ).toThrow(/Unsupported state or unable to authenticate data|authentication/i);

    // 2. Tamper category
    expect(() =>
      openMailboxEnvelope({
        pairSecretHex,
        wanRoomId,
        expectedSenderRole: "host",
        envelope: { ...env, category: "agent_cmd" },
        nowMs,
      }),
    ).toThrow(/Unsupported state or unable to authenticate data|authentication/i);

    // 3a. Tamper senderRole against expectedSenderRole="host" (header guard)
    expect(() =>
      openMailboxEnvelope({
        pairSecretHex,
        wanRoomId,
        expectedSenderRole: "host",
        envelope: { ...env, senderRole: "phone" },
        nowMs,
      }),
    ).toThrow(/senderRole/i);

    // 3b. Tamper senderRole AND expectedSenderRole="phone" (directional key + AAD guard)
    expect(() =>
      openMailboxEnvelope({
        pairSecretHex,
        wanRoomId,
        expectedSenderRole: "phone",
        envelope: { ...env, senderRole: "phone" },
        nowMs,
      }),
    ).toThrow(/Unsupported state or unable to authenticate data|authentication/i);

    // 4. Tamper clientMsgId
    expect(() =>
      openMailboxEnvelope({
        pairSecretHex,
        wanRoomId,
        expectedSenderRole: "host",
        envelope: { ...env, clientMsgId: "msg_aad_check_002" },
        nowMs,
      }),
    ).toThrow(/Unsupported state or unable to authenticate data|authentication/i);

    // 5. Tamper createdAtMs (still within clock window)
    expect(() =>
      openMailboxEnvelope({
        pairSecretHex,
        wanRoomId,
        expectedSenderRole: "host",
        envelope: { ...env, createdAtMs: baseCreatedAtMs + 1 },
        nowMs,
      }),
    ).toThrow(/Unsupported state or unable to authenticate data|authentication/i);

    // 6. Tamper ciphertext / GCM tag bytes
    const raw = Buffer.from(env.ciphertextB64, "base64");
    raw[raw.length - 1]! ^= 0x01;
    expect(() =>
      openMailboxEnvelope({
        pairSecretHex,
        wanRoomId,
        expectedSenderRole: "host",
        envelope: { ...env, ciphertextB64: raw.toString("base64") },
        nowMs,
      }),
    ).toThrow(/Unsupported state or unable to authenticate data|authentication/i);
  });

  test("rejects cross-room replay, future clock skew (>5m), and 72h TTL expiration", () => {
    const env = sealMailboxEnvelope({
      pairSecretHex,
      wanRoomId,
      senderRole: "host",
      clientMsgId: "msg_replay_ttl_001",
      category: "approval_req",
      priority: "urgent",
      createdAtMs: baseCreatedAtMs,
      payload: { requestId: "req_99", tool: "git push" },
    });

    // Cross-room replay rejected
    expect(() =>
      openMailboxEnvelope({
        pairSecretHex,
        wanRoomId: "room_other_0000000000000000",
        expectedSenderRole: "host",
        envelope: env,
        nowMs: baseCreatedAtMs + 1_000,
      }),
    ).toThrow();

    // Small clock skew within 5 minutes is tolerated
    expect(
      openMailboxEnvelope({
        pairSecretHex,
        wanRoomId,
        expectedSenderRole: "host",
        envelope: env,
        nowMs: baseCreatedAtMs - 4 * 60 * 1000,
      }),
    ).toEqual({ requestId: "req_99", tool: "git push" });

    // Future clock skew > 5 minutes is rejected
    expect(() =>
      openMailboxEnvelope({
        pairSecretHex,
        wanRoomId,
        expectedSenderRole: "host",
        envelope: env,
        nowMs: baseCreatedAtMs - (5 * 60 * 1000 + 1),
      }),
    ).toThrow(/expired|clock window/i);

    // Exact 72h boundary is still valid, >72h is rejected
    expect(
      openMailboxEnvelope({
        pairSecretHex,
        wanRoomId,
        expectedSenderRole: "host",
        envelope: env,
        nowMs: baseCreatedAtMs + 72 * 3600 * 1000,
      }),
    ).toEqual({ requestId: "req_99", tool: "git push" });

    expect(() =>
      openMailboxEnvelope({
        pairSecretHex,
        wanRoomId,
        expectedSenderRole: "host",
        envelope: env,
        nowMs: baseCreatedAtMs + 72 * 3600 * 1000 + 1,
      }),
    ).toThrow(/expired/i);

    expect(() =>
      openMailboxEnvelope({
        pairSecretHex,
        wanRoomId,
        expectedSenderRole: "host",
        envelope: env,
        nowMs: baseCreatedAtMs + 73 * 3600 * 1000,
      }),
    ).toThrow(/expired/i);
  });

  test("matches frozen deterministic vector for cross-language Kotlin verification", () => {
    const vectorPairSecretHex =
      "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20";
    const vectorRoomId = "room_438db8b08b81_vec_0001";
    const vectorCreatedAtMs = 1_795_938_000_000;
    const vectorNonceHex = "000102030405060708090a0b";
    const vectorClientMsgId = "msg_vec_host_0001";
    const vectorPayload = {
      backend: "codex",
      sessionId: "thr_vec_01",
      status: "COMPLETED",
      filesChanged: 2,
    };

    expect(deriveMailboxKey(vectorPairSecretHex, vectorRoomId, "host").toString("hex")).toBe(
      "69011fe1b5cc030cc1cac33a81a33cc5635e3b0f3c6bc91082147aed559cf2e7",
    );
    expect(deriveMailboxKey(vectorPairSecretHex, vectorRoomId, "phone").toString("hex")).toBe(
      "d4aabb1f143d54ee710bfa5220a41a4e36d967b9fffe7d08f9da339c042f7702",
    );

    const expectedEnvelope: MailboxEnvelopeV2 = {
      v: 2,
      clientMsgId: vectorClientMsgId,
      senderRole: "host",
      category: "agent_event",
      priority: "urgent",
      createdAtMs: vectorCreatedAtMs,
      nonceHex: vectorNonceHex,
      ciphertextB64:
        "IpnUY4vW79yz/aPtJNOV3VDbD+ypG8XoLTYiM94C7KoSLQvAj/I2e+1HHYyQfImx/zxmaNvQ7eunTvOO2V07nJeWtGVfIzqvfNzgQ/6xJij1qXAX80IIhTz80JWw+cvyCkk=",
    };

    const sealed = sealMailboxEnvelope({
      pairSecretHex: vectorPairSecretHex,
      wanRoomId: vectorRoomId,
      senderRole: "host",
      clientMsgId: vectorClientMsgId,
      category: "agent_event",
      priority: "urgent",
      createdAtMs: vectorCreatedAtMs,
      nonceHex: vectorNonceHex,
      payload: vectorPayload,
    });

    expect(sealed).toEqual(expectedEnvelope);

    const opened = openMailboxEnvelope({
      pairSecretHex: vectorPairSecretHex,
      wanRoomId: vectorRoomId,
      expectedSenderRole: "host",
      envelope: expectedEnvelope,
      nowMs: vectorCreatedAtMs + 10_000,
    });
    expect(opened).toEqual(vectorPayload);
  });
});
