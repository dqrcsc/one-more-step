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
  systemSleeping?: boolean;
}): {
  shouldHoldCaffeinate: boolean;
  reason: string;
  emitLowBatteryWarning: boolean;
} {
  if (input.policy === "off") {
    return { shouldHoldCaffeinate: false, reason: "policy_off", emitLowBatteryWarning: false };
  }
  if (input.systemSleeping) {
    return { shouldHoldCaffeinate: false, reason: "system_sleeping", emitLowBatteryWarning: false };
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
  if (
    process.platform !== "darwin" ||
    process.env.OMS_TEST_ISOLATION === "1" ||
    process.env.OMS_DISABLE_OSASCRIPT === "1"
  ) {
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
