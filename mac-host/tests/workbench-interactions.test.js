import { afterEach, expect, test } from "bun:test";
import { apiGet, apiPost, deviceStatus } from "../src/workbench/ui/scripts/api.js";
import { renderSettingsView } from "../src/workbench/ui/scripts/views/settings.js";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("valid tiers, nested presence and unknown state stay distinct", () => {
  for (const [tier, label] of [["LAN_WS", "局域网直连"], ["BT_RFCOMM", "蓝牙近场"], ["WAN_WEBRTC", "跨网在线"], ["DISCONNECTED", "手机未连接"]]) {
    const state = deviceStatus({ status: { activeTransportTier: tier, phoneStatus: { batteryPct: 0 } } });
    expect(state.label).toBe(label);
    expect(state.battery).toBe(tier === "DISCONNECTED" ? "--" : "0%");
  }
  expect(deviceStatus().label).toBe("状态未知");
  expect(deviceStatus({}, { activeTier: "LAN_WS", airpods: { activeOwner: "PHONE" } }).owner).toBe("手机接管");
});

test("HTTP and nested business failures cannot produce success feedback", async () => {
  for (const [status, body] of [[500, {ok: true}], [200, {ok:false}], [200, {ok:true,result:{ok:false,error:"拒绝"}}], [200, {}]]) {
    globalThis.fetch = async () => Response.json(body, {status});
    await expect(apiPost("/mock")).rejects.toThrow();
  }
  globalThis.fetch = async () => Response.json({ok:false,error:"读取失败"});
  await expect(apiGet("/mock")).rejects.toThrow("读取失败");
});

test("unavailable settings never render a writable default form", async () => {
  globalThis.fetch = async () => Response.json({ok:false,error:"读取失败"}, {status:500});
  let html = "";
  await expect(renderSettingsView({setContent(s) { html = s; }, bindClickHandler() {}})).rejects.toThrow();
  expect(html).not.toContain("save-audio");
});
