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

import { handleDashboardHttpRequest } from "../src/inbox/inbox-web-dashboard.ts";
import { renderOverviewView } from "../src/workbench/ui/scripts/views/overview.js";
import { renderInboxView } from "../src/workbench/ui/scripts/views/inbox.js";

test("23 workbench controls dispatch exactly once through the production dashboard", async () => {
  const calls = [];
  const errors = [];
  const item = { itemId: "demo", files: [{ mimeType: "audio/mp4", fileName: "a.m4a" }] };
  const daemon = {
    getDiagnosticsSnapshot: () => ({ activeTier: "LAN_WS" }),
    getWorkbenchSettingsSnapshot: () => ({ contacts: { example: { number: "000", sim: "2" } } }),
    inbox: { queryLatest: () => [item] }, getHostPreferences: () => ({}), getMirrorStatus: () => ({}),
    switchAirpodsToMac() { calls.push(["mac"]); return {ok:true}; },
    switchAirpodsToPhone() { calls.push(["phone"]); return {ok:true}; },
    copyTextToMacClipboard() {},
    handleIpcAction(action, params) {
      if (action === "phone_presence_status") return {};
      calls.push([action, params]);
      return {ok:true, text:"sample", inboxItemId:"demo"};
    },
  };
  globalThis.fetch = (path, init) => {
    const url = new URL(path, "http://127.0.0.1/");
    return handleDashboardHttpRequest(daemon, new Request(url, init), url);
  };
  let click, html;
  const ctx = {
    setContent(s) { html = s; }, bindClickHandler(fn) { click = fn; },
    toast(msg, error) { if (error) errors.push(msg); }, refresh() {}, isCurrent: () => true,
  };
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  globalThis.document = { getElementById: id => id === "ovPushText" ? {value:"sample"} : null };
  globalThis.window = { prompt: () => "https://example.org", confirm: () => true };
  try {
    await renderOverviewView(ctx);
    const ctrl = params => ["phone_device_control", params];
    const actions = [
      ctrl({action:"refresh"}),
      ...["home","back","recents","lock_screen"].map(target => ctrl({action:"system_action",target})),
      ...["down","up","mute"].map(direction => ctrl({action:"set_volume",stream:"music",direction})),
      ...["wechat","lark","camera","settings"].map(packageOrAlias => ctrl({action:"launch_app",packageOrAlias})),
    ];
    for (const [match] of html.matchAll(/<button [^>]*data-ov="ctrl"[^>]*>/g)) {
      const dataset = Object.fromEntries([...match.matchAll(/data-([a-z-]+)="([^"]+)"/g)]
        .map(([,key,value]) => [key.replace(/-(.)/g, (_, c) => c.toUpperCase()), value]));
      await click({dataset});
    }
    expect(calls).toEqual(actions);
    for (const ov of ["airpods-mac","airpods-phone","screenshot","find-phone","pull-clip","push-clip","ota","speak","open-url","dial"]) {
      expect(html).toContain(`data-ov="${ov}"`);
      await click({dataset:{ov,number:"000",sim:"2"}});
    }
    await renderInboxView(ctx);
    expect(html).toContain('data-item-action="transcribe"');
    await click({dataset:{itemAction:"transcribe",itemId:"demo"}});
    expect(errors).toEqual([]);
    expect(calls.slice(12)).toEqual([
      ["mac"], ["phone"], ctrl({action:"take_screenshot",saveToInbox:true}), ctrl({action:"find_phone"}),
      ["phone_clipboard_sync",{action:"get_phone_clipboard",includeRecentOtp:true}],
      ["phone_clipboard_sync",{action:"set_phone_clipboard",textToSet:"sample"}],
      ["phone_ota_update",{}], ctrl({action:"tts_speak",text:"https://example.org"}),
      ctrl({action:"open_url",url:"https://example.org"}), ctrl({action:"dial",dialOnly:true,number:"000",sim:"2"}),
      ["inbox.transcribe_item",{itemId:"demo"}],
    ]);
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});
