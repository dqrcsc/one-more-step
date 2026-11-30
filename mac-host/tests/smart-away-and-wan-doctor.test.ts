import { describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { evaluateSmartAwayDecision } from "../src/daemon/smart-away-guard.js";
import { runWanDoctor } from "../src/cli/wan-doctor.js";
import { OmsDaemon } from "../src/daemon/oms-daemon.js";
import { startBunWanRelayServer } from "../../wan-relay/server.mjs";

describe("SmartAwayGuard decision state machine", () => {
  test("holds caffeinate across auto_away, always, off, AC vs battery hysteresis, and AT_DESK release", () => {
    // 1. auto_away + AWAY + AC power -> holds assertion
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

    // 2. auto_away + AWAY + battery >= 35% -> enters assertion
    expect(
      evaluateSmartAwayDecision({
        policy: "auto_away",
        presenceState: "AWAY",
        power: { onAcPower: false, batteryPct: 35 },
        currentlyHoldingAssertion: false,
      }),
    ).toEqual({
      shouldHoldCaffeinate: true,
      reason: "auto_away_battery_healthy",
      emitLowBatteryWarning: false,
    });

    // 3. Hysteresis: does NOT enter at 30% when not already holding
    expect(
      evaluateSmartAwayDecision({
        policy: "auto_away",
        presenceState: "AWAY",
        power: { onAcPower: false, batteryPct: 30 },
        currentlyHoldingAssertion: false,
      }),
    ).toEqual({
      shouldHoldCaffeinate: false,
      reason: "battery_below_entry_35pct",
      emitLowBatteryWarning: false,
    });

    // 4. Hysteresis: stays awake at 30% if already holding
    expect(
      evaluateSmartAwayDecision({
        policy: "auto_away",
        presenceState: "AWAY",
        power: { onAcPower: false, batteryPct: 30 },
        currentlyHoldingAssertion: true,
      }),
    ).toEqual({
      shouldHoldCaffeinate: true,
      reason: "auto_away_battery_healthy",
      emitLowBatteryWarning: false,
    });

    // 5. Drops below 25% floor with low-battery warning when previously holding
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

    // No duplicate warning when not currently holding below 25%
    expect(
      evaluateSmartAwayDecision({
        policy: "auto_away",
        presenceState: "AWAY",
        power: { onAcPower: false, batteryPct: 20 },
        currentlyHoldingAssertion: false,
      }),
    ).toEqual({
      shouldHoldCaffeinate: false,
      reason: "battery_below_floor_25pct",
      emitLowBatteryWarning: false,
    });

    // 6. Releases automatically when back AT_DESK in auto_away mode
    expect(
      evaluateSmartAwayDecision({
        policy: "auto_away",
        presenceState: "AT_DESK",
        power: { onAcPower: true, batteryPct: 100 },
        currentlyHoldingAssertion: true,
      }),
    ).toEqual({
      shouldHoldCaffeinate: false,
      reason: "user_at_desk",
      emitLowBatteryWarning: false,
    });

    // 7. Explicit "always" holds even AT_DESK; explicit "off" releases even when AWAY on AC
    expect(
      evaluateSmartAwayDecision({
        policy: "always",
        presenceState: "AT_DESK",
        power: { onAcPower: false, batteryPct: 15 },
        currentlyHoldingAssertion: false,
      }),
    ).toEqual({
      shouldHoldCaffeinate: true,
      reason: "policy_always",
      emitLowBatteryWarning: false,
    });

    expect(
      evaluateSmartAwayDecision({
        policy: "off",
        presenceState: "AWAY",
        power: { onAcPower: true, batteryPct: 100 },
        currentlyHoldingAssertion: true,
      }),
    ).toEqual({
      shouldHoldCaffeinate: false,
      reason: "policy_off",
      emitLowBatteryWarning: false,
    });

    // 8. System sleeping / DarkWake suspends caffeinate even under auto_away or always
    expect(
      evaluateSmartAwayDecision({
        policy: "auto_away",
        presenceState: "AWAY",
        power: { onAcPower: true, batteryPct: 100 },
        currentlyHoldingAssertion: true,
        systemSleeping: true,
      }),
    ).toEqual({
      shouldHoldCaffeinate: false,
      reason: "system_sleeping",
      emitLowBatteryWarning: false,
    });

    expect(
      evaluateSmartAwayDecision({
        policy: "always",
        presenceState: "AWAY",
        power: { onAcPower: true, batteryPct: 100 },
        currentlyHoldingAssertion: true,
        systemSleeping: true,
      }),
    ).toEqual({
      shouldHoldCaffeinate: false,
      reason: "system_sleeping",
      emitLowBatteryWarning: false,
    });
  });
});

describe("runWanDoctor cloud relay diagnostics", () => {
  test("detects missing config, HTTP health failure, HTTP 200 without 101 WS Upgrade, and full green v2 pass", async () => {
    // 1. Missing config
    const diagMissing = await runWanDoctor({ wssUrl: "", authToken: "" });
    expect(diagMissing.ok).toBe(false);
    expect(diagMissing.checks[0]?.step).toBe("config");
    expect(diagMissing.checks[0]?.ok).toBe(false);
    expect(diagMissing.remediationHint).toContain("oms wan set");

    // 2. Unreachable / HTTP health failure
    const closedPort = await new Promise<number>((resolve) => {
      const srv = net.createServer();
      srv.listen(0, "127.0.0.1", () => {
        const port = (srv.address() as net.AddressInfo).port;
        srv.close(() => resolve(port));
      });
    });
    const diagUnreachable = await runWanDoctor({
      wssUrl: `ws://127.0.0.1:${closedPort}/oms-wan/v2`,
      authToken: "t".repeat(32),
    });
    expect(diagUnreachable.ok).toBe(false);
    expect(diagUnreachable.checks.find((c) => c.step === "http_health")?.ok).toBe(false);
    expect(diagUnreachable.remediationHint).toBeTruthy();

    // Non-200 HTTP health (e.g. 502 Bad Gateway)
    const badHealthServer = http.createServer((_req, res) => {
      res.writeHead(502, { "Content-Type": "text/plain" });
      res.end("Bad Gateway");
    });
    await new Promise<void>((r) => badHealthServer.listen(0, "127.0.0.1", () => r()));
    const badHealthPort = (badHealthServer.address() as net.AddressInfo).port;
    try {
      const diag502 = await runWanDoctor({
        wssUrl: `ws://127.0.0.1:${badHealthPort}/oms-wan/v2`,
        authToken: "t".repeat(32),
      });
      expect(diag502.ok).toBe(false);
      expect(diag502.checks.find((c) => c.step === "http_health")?.ok).toBe(false);
    } finally {
      badHealthServer.close();
    }

    // 3. Reverse proxy misconfiguration: HTTP 200 without WebSocket 101 Upgrade (1002 root cause)
    const brokenProxy = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "oms-wan-relay", version: "1.0.0" }));
    });
    brokenProxy.on("upgrade", (_req, socket) => {
      const body = JSON.stringify({ ok: true, error: "Upgrade stripped by proxy" });
      socket.write(
        `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
      );
      socket.end();
    });
    await new Promise<void>((r) => brokenProxy.listen(0, "127.0.0.1", () => r()));
    const brokenPort = (brokenProxy.address() as net.AddressInfo).port;

    try {
      const diagBroken = await runWanDoctor({
        wssUrl: `ws://127.0.0.1:${brokenPort}/oms-wan/v2`,
        authToken: "t".repeat(32),
      });
      expect(diagBroken.ok).toBe(false);
      expect(diagBroken.checks.find((c) => c.step === "http_health")?.ok).toBe(true);
      const wsStep = diagBroken.checks.find((c) => c.step === "ws_upgrade");
      expect(wsStep?.ok).toBe(false);
      expect(wsStep?.detail).toMatch(/1002|101|upgrade|Closed/i);
      expect(diagBroken.remediationHint).toContain("Upgrade");
      expect(diagBroken.remediationHint).toContain("Connection");
    } finally {
      brokenProxy.close();
    }

    // 4. Full green pass (HTTP health + 101 WS upgrade + /oms-wan/v2/poll check) against healthy v2 relay
    const token = crypto.randomBytes(20).toString("hex");
    const healthy = startBunWanRelayServer({ authToken: token });
    try {
      const diagOk = await runWanDoctor({
        wssUrl: `ws://127.0.0.1:${healthy.port}/oms-wan/v2`,
        authToken: token,
      });
      expect(diagOk.ok).toBe(true);
      expect(diagOk.checks.every((c) => c.ok)).toBe(true);
      expect(diagOk.checks.map((c) => c.step)).toEqual([
        "http_health",
        "ws_upgrade",
        "v2_mailbox_poll",
      ]);
    } finally {
      healthy.stop(true);
    }
  });
});

describe("OmsDaemon stayAwakePolicy & wan.doctor IPC integration", () => {
  test("wires setStayAwakePolicy, legacy setStayAwakeEnabled compatibility, presence transitions, and wan.doctor without spawning caffeinate", async () => {
    const prevIsolation = process.env.OMS_TEST_ISOLATION;
    process.env.OMS_TEST_ISOLATION = "1";
    process.env.OMS_DISABLE_OSASCRIPT = "1";
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oms-smart-away-test-"));

    fs.writeFileSync(
      path.join(tmpHome, "config.json"),
      JSON.stringify({
        lanPort: 0,
        enableBluetoothBridge: false,
        enableWeChatBridge: false,
        dingtalk: { enabled: false },
      }),
      "utf8",
    );

    const daemon = new OmsDaemon(tmpHome);
    const token = crypto.randomBytes(20).toString("hex");
    const relay = startBunWanRelayServer({ authToken: token });

    try {
      // Initial presence is AWAY; setting auto_away on AC holds logical assertion without spawning caffeinate
      const autoAwayStatus = daemon.setStayAwakePolicy("auto_away");
      expect(autoAwayStatus.policy).toBe("auto_away");
      expect(autoAwayStatus.enabled).toBe(true);
      expect(autoAwayStatus.holdingAssertion).toBe(true);
      expect(autoAwayStatus.reason).toBe("auto_away_ac_power");
      expect(autoAwayStatus.running).toBe(false);
      expect(autoAwayStatus.pid).toBeNull();

      // Simulate user arriving AT_DESK via low-latency LAN presence -> auto_away automatically releases assertion
      daemon.session.presence.onLanDirectActive(1);
      expect(daemon.session.presence.getSnapshot().state).toBe("AT_DESK");
      const atDeskStatus = daemon.getStayAwakeStatus();
      expect(atDeskStatus.policy).toBe("auto_away");
      expect(atDeskStatus.holdingAssertion).toBe(false);
      expect(atDeskStatus.reason).toBe("user_at_desk");

      // Simulate user leaving desk (all transports disconnected) -> auto_away re-acquires assertion
      daemon.session.presence.onAllTransportsDisconnected();
      expect(daemon.session.presence.getSnapshot().state).toBe("AWAY");
      expect(daemon.getStayAwakeStatus().holdingAssertion).toBe(true);

      // Explicit system sleep & DarkWake must suspend stayAwake until real user wake
      daemon.session.emit("systemPower", { event: "will_sleep", displayAsleep: false });
      expect(daemon.getStayAwakeStatus().holdingAssertion).toBe(false);
      expect(daemon.getStayAwakeStatus().reason).toBe("system_sleeping");

      // DarkWake (display still asleep) keeps stayAwake suspended
      daemon.session.emit("systemPower", { event: "did_wake", displayAsleep: true });
      expect(daemon.getStayAwakeStatus().holdingAssertion).toBe(false);
      expect(daemon.getStayAwakeStatus().reason).toBe("system_sleeping");

      // Real user wake (screens_did_wake) resumes policy evaluation
      daemon.session.emit("systemPower", { event: "screens_did_wake", displayAsleep: false });
      expect(daemon.getStayAwakeStatus().holdingAssertion).toBe(true);
      expect(daemon.getStayAwakeStatus().reason).toBe("auto_away_ac_power");

      // Backward compatibility: setStayAwakeEnabled(true) -> "always", setStayAwakeEnabled(false) -> "off"
      daemon.session.presence.onLanDirectActive(1); // back AT_DESK
      const legacyOn = daemon.setStayAwakeEnabled(true);
      expect(legacyOn.policy).toBe("always");
      expect(legacyOn.enabled).toBe(true);
      expect(legacyOn.holdingAssertion).toBe(true);

      const legacyOff = daemon.setStayAwakeEnabled(false);
      expect(legacyOff.policy).toBe("off");
      expect(legacyOff.enabled).toBe(false);
      expect(legacyOff.holdingAssertion).toBe(false);

      // IPC roundtrip for host.stay_awake policy & enabled
      const ipcAuto = await daemon.handleIpcAction("host.stay_awake", { policy: "auto_away" });
      expect(ipcAuto.policy).toBe("auto_away");
      const ipcOff = await daemon.handleIpcAction("host.stay_awake", { enabled: false });
      expect(ipcOff.policy).toBe("off");
      expect(ipcOff.enabled).toBe(false);

      // IPC wan.doctor before configuration -> fails config check
      const docBefore = await daemon.handleIpcAction("wan.doctor", {});
      expect(docBefore.ok).toBe(false);

      // Configure relay and run wan.doctor via IPC -> full green pass
      await daemon.handleIpcAction("wan.configure", {
        enabled: true,
        wssUrl: `ws://127.0.0.1:${relay.port}/oms-wan/v2`,
        authToken: token,
      });
      const docAfter = await daemon.handleIpcAction("wan.doctor", {});
      expect(docAfter.ok).toBe(true);
      expect(docAfter.checks.every((c: { ok: boolean }) => c.ok)).toBe(true);
    } finally {
      relay.stop(true);
      await daemon.stop();
      fs.rmSync(tmpHome, { recursive: true, force: true });
      if (prevIsolation === undefined) {
        delete process.env.OMS_TEST_ISOLATION;
      } else {
        process.env.OMS_TEST_ISOLATION = prevIsolation;
      }
    }
  });
});
