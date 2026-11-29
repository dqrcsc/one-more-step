import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  deriveWanRoomId,
  generateEd25519Identity,
  openMailboxEnvelope,
  sealMailboxEnvelope,
} from "@oms/shared-protocol";
import { inspectWorkspaceGitDiff } from "../src/agent/agent-git-diff.js";
import { PhoneSessionManager } from "../src/transport/session-manager.js";
import { startBunWanRelayServer } from "../../wan-relay/server.mjs";

describe("inspectWorkspaceGitDiff & PhoneSessionManager WAN v2 mailbox integration", () => {
  test("extracts modified, staged, deleted, and untracked files with bounded patch excerpts", () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-git-diff-test-"));
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
      execFileSync("git", ["config", "user.email", "test@oms.local"], { cwd: repoDir });
      execFileSync("git", ["config", "user.name", "OMS Test"], { cwd: repoDir });

      fs.writeFileSync(path.join(repoDir, "app.ts"), "export const timeout = 5000;\n", "utf8");
      fs.writeFileSync(path.join(repoDir, "obsolete.ts"), "export const legacy = true;\n", "utf8");
      execFileSync("git", ["add", "."], { cwd: repoDir });
      execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });

      fs.writeFileSync(
        path.join(repoDir, "app.ts"),
        "export const timeout = 15000;\nexport const retry = true;\n",
        "utf8",
      );
      fs.unlinkSync(path.join(repoDir, "obsolete.ts"));
      fs.writeFileSync(path.join(repoDir, "notes.txt"), "new helper note\n", "utf8");

      const summary = inspectWorkspaceGitDiff(repoDir, 16_000);
      expect(summary.isGitRepo).toBe(true);
      expect(summary.branch).toBe("main");
      expect(summary.totalFiles).toBe(3);
      expect(summary.totalAdditions).toBeGreaterThanOrEqual(2);
      expect(summary.totalDeletions).toBeGreaterThanOrEqual(1);

      const modFile = summary.files.find((f) => f.path === "app.ts");
      expect(modFile?.status).toBe("M");
      expect(modFile?.patchExcerpt).toContain("+export const timeout = 15000;");

      const delFile = summary.files.find((f) => f.path === "obsolete.ts");
      expect(delFile?.status).toBe("D");

      const untracked = summary.files.find((f) => f.path === "notes.txt");
      expect(untracked?.status).toBe("U");
      expect(untracked?.patchExcerpt).toContain("+new helper note");

      // Non-git directory returns safe empty result without throwing
      const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-non-git-"));
      try {
        const emptySummary = inspectWorkspaceGitDiff(nonGitDir);
        expect(emptySummary.isGitRepo).toBe(false);
        expect(emptySummary.totalFiles).toBe(0);
      } finally {
        fs.rmSync(nonGitDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  test("PhoneSessionManager connects to /oms-wan/v2, posts encrypted offline events, and consumes phone commands", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-session-wanv2-"));
    const authToken = crypto.randomBytes(20).toString("hex");
    const relay = startBunWanRelayServer({ authToken, storageDir: tmpDir });

    const hostIdentity = generateEd25519Identity("mac");
    const phoneId = "phone_v2_mailbox_test_01";
    const pairSecretHex = crypto.randomBytes(32).toString("hex");
    const wanRoomId = deriveWanRoomId(hostIdentity.publicKeyBase64Url, phoneId);

    const manager = new PhoneSessionManager({
      hostIdentity,
      lanPort: 0,
      streamDownloadDir: tmpDir,
      trustedDevices: [
        {
          phoneId,
          phoneName: "Xiaomi 15",
          phoneModel: "24129PN74C",
          phonePubKeyBase64Url: "",
          wanRoomId,
          pairingVersion: 2,
          pairSecretHex,
          pairedAtMs: Date.now() - 10_000,
          lastSeenMs: Date.now() - 5_000,
          lastKnownLanIps: [],
        },
      ],
    });

    try {
      const receivedPhoneEnvelopes: Array<Record<string, unknown>> = [];
      manager.on("wanMailboxMessage", (msg: any) => {
        receivedPhoneEnvelopes.push(msg);
      });

      manager.configureWanRelay({
        enabled: true,
        wssUrl: `ws://127.0.0.1:${relay.port}/oms-wan/v2`,
        authToken,
      });

      // Wait until standbyConnected
      const deadline = Date.now() + 3000;
      while (!manager.getWanRelayStatus().standbyConnected && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(manager.getWanRelayStatus().standbyConnected).toBe(true);

      // Host posts urgent agent_event while phone is completely offline
      const posted = manager.postWanMailboxEnvelope("agent_event", "urgent", {
        backend: "codex",
        sessionId: "thr_outdoor_01",
        status: "COMPLETED",
      });
      expect(posted).toBe(true);
      await new Promise((r) => setTimeout(r, 80));

      // Phone polls /oms-wan/v2/poll and decrypts host's buffered event
      const pollRes = await fetch(
        `http://127.0.0.1:${relay.port}/oms-wan/v2/poll?room=${wanRoomId}&role=phone&afterSeq=0`,
        { headers: { Authorization: `Bearer ${authToken}` } },
      );
      const pollJson = (await pollRes.json()) as any;
      expect(pollJson.pendingCount).toBe(1);
      const decrypted = openMailboxEnvelope({
        pairSecretHex,
        wanRoomId,
        expectedSenderRole: "host",
        envelope: pollJson.items[0].envelope,
      });
      expect(decrypted.sessionId).toBe("thr_outdoor_01");

      // Phone posts an agent_cmd into the room mailbox -> Host receives, decrypts, and emits wanMailboxMessage
      const phoneWs = new WebSocket(
        `ws://127.0.0.1:${relay.port}/oms-wan/v2?room=${wanRoomId}&role=phone&afterSeq=1`,
        { headers: { Authorization: `Bearer ${authToken}` } } as any,
      );
      await new Promise<void>((res, rej) => {
        phoneWs.onopen = () => res();
        phoneWs.onerror = (e) => rej(e);
      });
      const cmdEnv = sealMailboxEnvelope({
        pairSecretHex,
        wanRoomId,
        senderRole: "phone",
        clientMsgId: "cmd_outdoor_dispatch_01",
        category: "agent_cmd",
        priority: "urgent",
        payload: { action: "start", backend: "codex", prompt: "Fix timeout" },
      });
      phoneWs.send(JSON.stringify({ omsRelay: 2, type: "mailbox_post", envelope: cmdEnv }));
      await new Promise((r) => setTimeout(r, 100));
      phoneWs.close();

      expect(receivedPhoneEnvelopes.length).toBe(1);
      expect(receivedPhoneEnvelopes[0]?.payload).toEqual({
        action: "start",
        backend: "codex",
        prompt: "Fix timeout",
      });
    } finally {
      await manager.stop();
      relay.stop(true);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
