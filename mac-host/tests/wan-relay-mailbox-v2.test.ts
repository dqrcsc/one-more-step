import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { openMailboxEnvelope, sealMailboxEnvelope } from "@oms/shared-protocol";
import {
  createOmsWanRelayServer,
  RoomMailboxStore,
  startBunWanRelayServer,
} from "../../wan-relay/server.mjs";

function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error("Timed out waiting for condition"));
        return;
      }
      setTimeout(tick, 15);
    };
    tick();
  });
}

function connectRelayWs(
  url: string,
  authToken: string,
): Promise<{
  ws: WebSocket;
  controlMessages: any[];
  binaryMessages: Uint8Array[];
}> {
  const controlMessages: any[] = [];
  const binaryMessages: Uint8Array[] = [];
  const ws = new WebSocket(url, {
    headers: { Authorization: `Bearer ${authToken}` },
  } as any);
  ws.binaryType = "arraybuffer";
  ws.onmessage = (ev) => {
    if (typeof ev.data === "string") {
      controlMessages.push(JSON.parse(ev.data));
    } else {
      binaryMessages.push(new Uint8Array(ev.data as ArrayBuffer));
    }
  };
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve({ ws, controlMessages, binaryMessages });
    ws.onerror = (err) => reject(err);
  });
}

test("wan-relay v2 buffers encrypted envelopes while phone is offline, persists across restart, and supports HTTP poll + WS replay + consume ACK", async () => {
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-relay-v2-persist-"));
  const authToken = crypto.randomBytes(24).toString("hex");
  const pairSecretHex = crypto.randomBytes(32).toString("hex");
  const roomId = "room_v2_offline_mailbox_0001";

  let relay = startBunWanRelayServer({ authToken, storageDir, maxRoomItems: 8 });
  let port = relay.port;

  try {
    // 1. Host connects alone while phone is offline
    const hostConn = await connectRelayWs(
      `ws://127.0.0.1:${port}/oms-wan/v2?room=${roomId}&role=host&afterSeq=0`,
      authToken,
    );
    await waitFor(() =>
      hostConn.controlMessages.some((m) => m.omsRelay === 2 && m.event === "waiting_for_peer"),
    );

    const env1 = sealMailboxEnvelope({
      pairSecretHex,
      wanRoomId: roomId,
      senderRole: "host",
      clientMsgId: "evt_codex_done_1",
      category: "agent_event",
      priority: "urgent",
      payload: { sessionId: "s1", summary: "Tests passed" },
    });
    const env2 = sealMailboxEnvelope({
      pairSecretHex,
      wanRoomId: roomId,
      senderRole: "host",
      clientMsgId: "evt_codex_note_2",
      category: "agent_event",
      priority: "normal",
      payload: { sessionId: "s1", summary: "Clean lint" },
    });

    hostConn.ws.send(JSON.stringify({ omsRelay: 2, type: "mailbox_post", envelope: env1 }));
    hostConn.ws.send(JSON.stringify({ omsRelay: 2, type: "mailbox_post", envelope: env2 }));

    await waitFor(
      () =>
        hostConn.controlMessages.some(
          (m) => m.omsRelay === 2 && m.event === "mailbox_ack_post" && m.clientMsgId === "evt_codex_done_1",
        ) &&
        hostConn.controlMessages.some(
          (m) => m.omsRelay === 2 && m.event === "mailbox_ack_post" && m.clientMsgId === "evt_codex_note_2",
        ),
    );
    const ack1 = hostConn.controlMessages.find(
      (m) => m.event === "mailbox_ack_post" && m.clientMsgId === "evt_codex_done_1",
    );
    const ack2 = hostConn.controlMessages.find(
      (m) => m.event === "mailbox_ack_post" && m.clientMsgId === "evt_codex_note_2",
    );
    expect(ack1.seq).toBe(1);
    expect(ack2.seq).toBe(2);

    // 2. Restart relay server using the same storageDir — buffered ciphertext must survive
    hostConn.ws.close();
    relay.stop(true);

    relay = startBunWanRelayServer({ authToken, storageDir, maxRoomItems: 8 });
    port = relay.port;

    // 3. Unauthorized poll must fail with 401; invalid room must fail with 400
    const unauthPoll = await fetch(
      `http://127.0.0.1:${port}/oms-wan/v2/poll?room=${roomId}&role=phone&afterSeq=0`,
      { headers: { Authorization: "Bearer wrong-token" } },
    );
    expect(unauthPoll.status).toBe(401);

    const badRoomPoll = await fetch(
      `http://127.0.0.1:${port}/oms-wan/v2/poll?room=../bad&role=phone&afterSeq=0`,
      { headers: { Authorization: `Bearer ${authToken}` } },
    );
    expect(badRoomPoll.status).toBe(400);

    // 4. Phone polls via low-power HTTP GET while backgrounded
    const pollRes = await fetch(
      `http://127.0.0.1:${port}/oms-wan/v2/poll?room=${roomId}&role=phone&afterSeq=0`,
      { headers: { Authorization: `Bearer ${authToken}` } },
    );
    expect(pollRes.status).toBe(200);
    const pollJson = (await pollRes.json()) as any;
    expect(pollJson.ok).toBe(true);
    expect(pollJson.hostOnline).toBe(false);
    expect(pollJson.phoneOnline).toBe(false);
    expect(pollJson.hostLastSeenAtMs).toBeGreaterThan(0);
    expect(pollJson.phoneLastSeenAtMs).toBeGreaterThan(0);
    expect(pollJson.latestSeq).toBe(2);
    expect(pollJson.pendingCount).toBe(2);
    expect(pollJson.urgentCount).toBe(1);
    expect(pollJson.items).toHaveLength(2);

    const openedFromPoll = openMailboxEnvelope({
      pairSecretHex,
      wanRoomId: roomId,
      expectedSenderRole: "host",
      envelope: pollJson.items[0].envelope,
    });
    expect(openedFromPoll.summary).toBe("Tests passed");

    // 5. Phone opens WebSocket with afterSeq=0, immediately receives replay, and ACKs seq 1
    const phoneConn = await connectRelayWs(
      `ws://127.0.0.1:${port}/oms-wan/v2?room=${roomId}&role=phone&afterSeq=0`,
      authToken,
    );
    await waitFor(
      () => phoneConn.controlMessages.filter((m) => m.event === "mailbox_deliver").length === 2,
    );
    const deliveredSeqs = phoneConn.controlMessages
      .filter((m) => m.event === "mailbox_deliver")
      .map((m) => m.seq);
    expect(deliveredSeqs).toEqual([1, 2]);

    // Partial ACK upToSeq: 1 advances floor so even afterSeq=0 only sees seq 2
    phoneConn.ws.send(JSON.stringify({ omsRelay: 2, type: "mailbox_ack_consume", upToSeq: 1 }));
    await waitFor(() => {
      return true;
    });
    await new Promise((r) => setTimeout(r, 50));

    const pollAfterPartialAck = (await (
      await fetch(`http://127.0.0.1:${port}/oms-wan/v2/poll?room=${roomId}&role=phone&afterSeq=0`, {
        headers: { Authorization: `Bearer ${authToken}` },
      })
    ).json()) as any;
    expect(pollAfterPartialAck.phoneOnline).toBe(true);
    expect(pollAfterPartialAck.pendingCount).toBe(1);
    expect(pollAfterPartialAck.urgentCount).toBe(0);
    expect(pollAfterPartialAck.items.map((it: any) => it.seq)).toEqual([2]);

    // Full ACK upToSeq: 2 clears remaining item across reconnect & restart
    phoneConn.ws.send(JSON.stringify({ omsRelay: 2, type: "mailbox_ack_consume", upToSeq: 2 }));
    await new Promise((r) => setTimeout(r, 50));
    phoneConn.ws.close();
    relay.stop(true);

    relay = startBunWanRelayServer({ authToken, storageDir, maxRoomItems: 8 });
    port = relay.port;

    const phoneReconnect = await connectRelayWs(
      `ws://127.0.0.1:${port}/oms-wan/v2?room=${roomId}&role=phone&afterSeq=0`,
      authToken,
    );
    await waitFor(() =>
      phoneReconnect.controlMessages.some((m) => m.omsRelay === 2 && m.event === "waiting_for_peer"),
    );
    await new Promise((r) => setTimeout(r, 60));
    expect(phoneReconnect.controlMessages.filter((m) => m.event === "mailbox_deliver")).toHaveLength(0);
    phoneReconnect.ws.close();
  } finally {
    relay.stop(true);
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
});

test("wan-relay v2 supports live bidirectional delivery, clientMsgId deduplication, and urgent-preserving ring eviction", async () => {
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-relay-v2-ring-"));
  const authToken = crypto.randomBytes(24).toString("hex");
  const pairSecretHex = crypto.randomBytes(32).toString("hex");
  const roomId = "room_v2_ring_dedup_live_0002";

  const relay = startBunWanRelayServer({ authToken, storageDir, maxRoomItems: 3 });

  try {
    // 1. Live delivery + deduplication when both host and phone are online
    const hostConn = await connectRelayWs(
      `ws://127.0.0.1:${relay.port}/oms-wan/v2?room=${roomId}&role=host&afterSeq=0`,
      authToken,
    );
    const phoneConn = await connectRelayWs(
      `ws://127.0.0.1:${relay.port}/oms-wan/v2?room=${roomId}&role=phone&afterSeq=0`,
      authToken,
    );

    await waitFor(
      () =>
        hostConn.controlMessages.some((m) => m.omsRelay === 2 && m.event === "peer_paired") &&
        phoneConn.controlMessages.some((m) => m.omsRelay === 2 && m.event === "peer_paired"),
    );

    // Verify binary frames also flow when paired on /oms-wan/v2
    hostConn.ws.send(new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
    await waitFor(() => phoneConn.binaryMessages.length === 1);
    expect(Array.from(phoneConn.binaryMessages[0])).toEqual([0xde, 0xad, 0xbe, 0xef]);

    const phoneCmd = sealMailboxEnvelope({
      pairSecretHex,
      wanRoomId: roomId,
      senderRole: "phone",
      clientMsgId: "cmd_dispatch_retry_1",
      category: "agent_cmd",
      priority: "urgent",
      payload: { backend: "codex", prompt: "Fix flaky test" },
    });

    // Send duplicate clientMsgId twice — must assign same seq and deliver live only once
    phoneConn.ws.send(JSON.stringify({ omsRelay: 2, type: "mailbox_post", envelope: phoneCmd }));
    phoneConn.ws.send(JSON.stringify({ omsRelay: 2, type: "mailbox_post", envelope: phoneCmd }));

    await waitFor(
      () =>
        phoneConn.controlMessages.filter(
          (m) => m.event === "mailbox_ack_post" && m.clientMsgId === "cmd_dispatch_retry_1",
        ).length === 2,
    );
    const acks = phoneConn.controlMessages.filter(
      (m) => m.event === "mailbox_ack_post" && m.clientMsgId === "cmd_dispatch_retry_1",
    );
    expect(acks[0].seq).toBe(1);
    expect(acks[1].seq).toBe(1);

    await waitFor(
      () => hostConn.controlMessages.filter((m) => m.event === "mailbox_deliver").length >= 1,
    );
    await new Promise((r) => setTimeout(r, 50));
    const hostDeliveries = hostConn.controlMessages.filter((m) => m.event === "mailbox_deliver");
    expect(hostDeliveries).toHaveLength(1);
    expect(
      openMailboxEnvelope({
        pairSecretHex,
        wanRoomId: roomId,
        expectedSenderRole: "phone",
        envelope: hostDeliveries[0].envelope,
      }),
    ).toEqual({ backend: "codex", prompt: "Fix flaky test" });

    // Host ACKs consumption of seq 1, and phone retries the same clientMsgId again -> still idempotent, not re-queued!
    hostConn.ws.send(JSON.stringify({ omsRelay: 2, type: "mailbox_ack_consume", upToSeq: 1 }));
    await new Promise((r) => setTimeout(r, 40));
    phoneConn.ws.send(JSON.stringify({ omsRelay: 2, type: "mailbox_post", envelope: phoneCmd }));
    await waitFor(
      () =>
        phoneConn.controlMessages.filter(
          (m) => m.event === "mailbox_ack_post" && m.clientMsgId === "cmd_dispatch_retry_1",
        ).length === 3,
    );
    const thirdAck = phoneConn.controlMessages.filter(
      (m) => m.event === "mailbox_ack_post" && m.clientMsgId === "cmd_dispatch_retry_1",
    )[2];
    expect(thirdAck.seq).toBe(1);

    // 2. Disconnect phone and push 4 items into maxRoomItems=3 ring:
    //    seq 2 (urgent), seq 3 (normal), seq 4 (urgent), seq 5 (normal)
    //    Expected eviction: seq 3 (oldest normal) is evicted, keeping seq 2 (urgent), seq 4 (urgent), seq 5 (normal)!
    phoneConn.ws.close();
    await waitFor(() => hostConn.controlMessages.some((m) => m.event === "peer_left"));

    const batchSpecs: Array<{ id: string; priority: "normal" | "urgent" }> = [
      { id: "ring_u_2", priority: "urgent" },
      { id: "ring_n_3", priority: "normal" },
      { id: "ring_u_4", priority: "urgent" },
      { id: "ring_n_5", priority: "normal" },
    ];
    for (const spec of batchSpecs) {
      const env = sealMailboxEnvelope({
        pairSecretHex,
        wanRoomId: roomId,
        senderRole: "host",
        clientMsgId: spec.id,
        category: "agent_event",
        priority: spec.priority,
        payload: { id: spec.id },
      });
      hostConn.ws.send(JSON.stringify({ omsRelay: 2, type: "mailbox_post", envelope: env }));
    }

    await waitFor(
      () =>
        hostConn.controlMessages.some(
          (m) => m.event === "mailbox_ack_post" && m.clientMsgId === "ring_n_5",
        ),
    );

    const pollRing = (await (
      await fetch(
        `http://127.0.0.1:${relay.port}/oms-wan/v2/poll?room=${roomId}&role=phone&afterSeq=0`,
        { headers: { Authorization: `Bearer ${authToken}` } },
      )
    ).json()) as any;

    expect(pollRing.hostOnline).toBe(true);
    expect(pollRing.pendingCount).toBe(3);
    expect(pollRing.urgentCount).toBe(2);
    expect(pollRing.items.map((it: any) => it.envelope.clientMsgId)).toEqual([
      "ring_u_2",
      "ring_u_4",
      "ring_n_5",
    ]);

    hostConn.ws.close();
  } finally {
    relay.stop(true);
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
});

test("RoomMailboxStore enforces strict ROOM_ID_RE validation before touching disk and Node HTTP/WS server path matches v2 contract", async () => {
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-relay-v2-node-"));
  const authToken = crypto.randomBytes(24).toString("hex");
  const pairSecretHex = crypto.randomBytes(32).toString("hex");
  const roomId = "room_v2_node_server_path_0003";

  const startNodeRelayProcess = async () => {
    const serverMjsPath = path.resolve(import.meta.dir, "../../wan-relay/server.mjs");
    const proc = spawn("node", [serverMjsPath], {
      env: {
        ...process.env,
        OMS_RELAY_HOST: "127.0.0.1",
        OMS_RELAY_PORT: "0",
        OMS_RELAY_AUTH_TOKEN: authToken,
        OMS_RELAY_STORAGE_DIR: storageDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const boundPort = await new Promise<number>((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(
        () => reject(new Error(`Timed out starting node server.mjs: ${stdout} ${stderr}`)),
        4000,
      );
      proc.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
        const m = stdout.match(/listening on 127\.0\.0\.1:(\d+)/);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      proc.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });
      proc.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    const stopProc = async () => {
      proc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        proc.once("exit", () => resolve());
        setTimeout(resolve, 1000);
      });
    };
    return { port: boundPort, stopProc };
  };

  try {
    // 1. Direct RoomMailboxStore path traversal rejection, file permissions, and TTL pruning
    const store = new RoomMailboxStore({ storageDir, maxRoomItems: 4, ttlMs: 100 });
    expect(fs.statSync(storageDir).mode & 0o777).toBe(0o700);
    expect(() => store.roomFilePath("../escaped_room_id_12345")).toThrow(/roomId/i);
    expect(() => store.ensureRoomState("../../etc/passwd_padding")).toThrow(/roomId/i);
    expect(() =>
      store.queryForRecipient("room/with/slashes_123456", "phone", 0),
    ).toThrow(/roomId/i);
    expect(() => store.ackConsume("short_room", "phone", 1)).toThrow(/roomId/i);

    const ttlRoom = "room_v2_ttl_perm_check_0004";
    const ttlEnv = sealMailboxEnvelope({
      pairSecretHex,
      wanRoomId: ttlRoom,
      senderRole: "host",
      clientMsgId: "ttl_msg_1",
      category: "agent_event",
      priority: "urgent",
      createdAtMs: 1_700_000_000_000,
      payload: { ok: true },
    });
    store.append(ttlRoom, "host", ttlEnv, 1_700_000_000_000);
    expect(fs.statSync(store.roomFilePath(ttlRoom)).mode & 0o777).toBe(0o600);
    expect(() => store.append(ttlRoom, "phone", ttlEnv, 1_700_000_000_010)).toThrow(
      /Invalid MailboxEnvelopeV2/i,
    );
    expect(store.queryForRecipient(ttlRoom, "phone", 0, 1_700_000_000_050).items).toHaveLength(1);
    expect(store.queryForRecipient(ttlRoom, "phone", 0, 1_700_000_000_200).items).toHaveLength(0);

    // 2. Verify createOmsWanRelayServer HTTP endpoints directly
    const inProcNode = createOmsWanRelayServer({ authToken, storageDir, maxRoomItems: 4 });
    await new Promise<void>((resolve) =>
      inProcNode.server.listen(0, "127.0.0.1", () => resolve()),
    );
    const inProcPort = (inProcNode.server.address() as AddressInfo).port;
    try {
      const healthRes = await fetch(`http://127.0.0.1:${inProcPort}/oms-wan/health`);
      expect(healthRes.status).toBe(200);
      const pollEmpty = await fetch(
        `http://127.0.0.1:${inProcPort}/oms-wan/v2/poll?room=${roomId}&role=phone&afterSeq=0`,
        { headers: { Authorization: `Bearer ${authToken}` } },
      );
      expect(pollEmpty.status).toBe(200);
      const pollEmptyJson = (await pollEmpty.json()) as any;
      expect(pollEmptyJson.ok).toBe(true);
      expect(pollEmptyJson.pendingCount).toBe(0);
    } finally {
      await inProcNode.stop();
    }

    // 3. Verify full Node.js HTTP + raw RFC6455 WS v2 server path across restart
    let nodeSrv = await startNodeRelayProcess();
    try {
      const hostConn = await connectRelayWs(
        `ws://127.0.0.1:${nodeSrv.port}/oms-wan/v2?room=${roomId}&role=host&afterSeq=0`,
        authToken,
      );
      await waitFor(() =>
        hostConn.controlMessages.some((m) => m.omsRelay === 2 && m.event === "waiting_for_peer"),
      );

      const env = sealMailboxEnvelope({
        pairSecretHex,
        wanRoomId: roomId,
        senderRole: "host",
        clientMsgId: "node_srv_msg_0001",
        category: "approval_req",
        priority: "urgent",
        payload: { approvalId: "ap_99", command: "git push" },
      });
      hostConn.ws.send(JSON.stringify({ omsRelay: 2, type: "mailbox_post", envelope: env }));
      await waitFor(() =>
        hostConn.controlMessages.some(
          (m) => m.event === "mailbox_ack_post" && m.clientMsgId === "node_srv_msg_0001" && m.seq === 1,
        ),
      );

      const pollRes = await fetch(
        `http://127.0.0.1:${nodeSrv.port}/oms-wan/v2/poll?room=${roomId}&role=phone&afterSeq=0`,
        { headers: { Authorization: `Bearer ${authToken}` } },
      );
      expect(pollRes.status).toBe(200);
      const pollJson = (await pollRes.json()) as any;
      expect(pollJson.ok).toBe(true);
      expect(pollJson.hostOnline).toBe(true);
      expect(pollJson.pendingCount).toBe(1);
      expect(pollJson.urgentCount).toBe(1);

      const phoneConn = await connectRelayWs(
        `ws://127.0.0.1:${nodeSrv.port}/oms-wan/v2?room=${roomId}&role=phone&afterSeq=0`,
        authToken,
      );
      await waitFor(() =>
        phoneConn.controlMessages.some((m) => m.event === "mailbox_deliver" && m.seq === 1),
      );

      // Binary relay frame forwarding over Node RFC6455 WS server
      hostConn.ws.send(new Uint8Array([1, 2, 3, 4]));
      await waitFor(() => phoneConn.binaryMessages.length === 1);
      expect(Array.from(phoneConn.binaryMessages[0])).toEqual([1, 2, 3, 4]);

      phoneConn.ws.send(JSON.stringify({ omsRelay: 2, type: "mailbox_ack_consume", upToSeq: 1 }));
      await new Promise((r) => setTimeout(r, 50));

      hostConn.ws.close();
      phoneConn.ws.close();
    } finally {
      await nodeSrv.stopProc();
    }

    // Restart Node process and confirm persisted latestSeq + consumed floor
    nodeSrv = await startNodeRelayProcess();
    try {
      const pollAfterNodeRestart = (await (
        await fetch(
          `http://127.0.0.1:${nodeSrv.port}/oms-wan/v2/poll?room=${roomId}&role=phone&afterSeq=0`,
          { headers: { Authorization: `Bearer ${authToken}` } },
        )
      ).json()) as any;
      expect(pollAfterNodeRestart.ok).toBe(true);
      expect(pollAfterNodeRestart.latestSeq).toBe(1);
      expect(pollAfterNodeRestart.pendingCount).toBe(0);
    } finally {
      await nodeSrv.stopProc();
    }
  } finally {
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
});
