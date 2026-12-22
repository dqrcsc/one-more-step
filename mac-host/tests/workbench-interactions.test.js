import { afterEach, expect, test } from "bun:test";
import { apiGet, apiPost, deviceStatus, getWorkbenchSummary } from "../src/workbench/ui/scripts/api.js";
import { renderSettingsView } from "../src/workbench/ui/scripts/views/settings.js";
import {
  buildMonthGridDays,
  createMonthSwipeController,
  shiftDateYmd,
  shiftMonth,
} from "../src/workbench/ui/scripts/views/calendar.js";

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
import { cancelScreenWait, renderOverviewView } from "../src/workbench/ui/scripts/views/overview.js";
import { renderInboxView } from "../src/workbench/ui/scripts/views/inbox.js";

test("23 workbench controls dispatch exactly once through the production dashboard", async () => {
  const calls = [];
  const errors = [];
  const item = { itemId: "demo", files: [{ mimeType: "audio/mp4", fileName: "a.m4a" }] };
  let probes = 0;
  const daemon = {
    getWorkbenchSummary: () => ({ diagnostics: { activeTier: "LAN_WS" }, contacts: { example: { number: "000", sim: "2" } }, unread: 0 }),
    session: {
      getActivePhoneRoute: () => "demo",
      bindPhoneSession: () => Object.assign(async (method, params) => {
        expect(method).toBe("sys.getStatus");
        expect(params).toEqual({screenOnly:true});
        probes++;
        return {screenLocked:false, screenInteractive:true};
      }, {assertCurrent() {}}),
    },
    getDiagnosticsSnapshot: () => ({ activeTier: "LAN_WS" }),
    getWorkbenchSettingsSnapshot: () => ({ contacts: { example: { number: "000", sim: "2" } } }),
    inbox: { queryLatest: () => [item] }, getHostPreferences: () => ({}), getMirrorStatus: () => ({}),
    switchAirpodsToMac() { calls.push(["mac"]); return {ok:true}; },
    switchAirpodsToPhone() { calls.push(["phone"]); return {ok:true}; },
    copyTextToMacClipboard() { return true; },
    handleIpcAction(action, params) {
      if (action === "phone_presence_status") throw Error("list requested live presence");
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
    expect(probes).toBe(13);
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

test("clipboard success requires the Mac write to complete", async () => {
  const url = new URL("http://127.0.0.1/api/inbox/action");
  for (const action of ["copy_mac_clipboard", "get_phone_clipboard"]) {
    const request = new Request(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, text: "sample" }),
    });
    const response = await handleDashboardHttpRequest({
      handleIpcAction: async () => ({ text: "sample" }),
      copyTextToMacClipboard: async () => false,
    }, request, url);
    expect((await response.json()).ok).toBe(false);
  }
});

test("knowledge uses actual brief, commitment and mixed vault hit shapes", async () => {
  const { renderKnowledgeView } = await import("../src/workbench/ui/scripts/views/knowledge.js");
  const fired = [];
  let html, click, drawer;
  const ctx = {
    isCurrent: () => true,
    setContent(s) { html = s; },
    bindClickHandler(handler) { click = handler; },
    openDrawer(_title, _path, body) { drawer = body; return () => true; },
    navigate(...args) { fired.push(args); },
  };
  globalThis.fetch = async path => {
    const url = new URL(path, "http://127.0.0.1");
    if (url.pathname.endsWith("/overview")) return Response.json({
      ok:true, brief:{nudges:[{title:"阅读提醒"}]}, commitments:[{id:"a",status:"done",title:"完成"}],
    });
    if (url.pathname.endsWith("/search")) return Response.json({ok:true,result:{hits:[
      {source:"vault",pathOrRef:"demo.md",title:"文档"},
      {source:"chisu",pathOrRef:"chisu:article:5",articleId:5,title:"文章"},
      {source:"mobile_chat",pathOrRef:"thread:7",title:"对话"},
    ]}});
    if (url.searchParams.get("path") === "demo.md") return Response.json({ok:true,doc:{markdown:"正文内容"}});
    throw new Error("Unexpected request");
  };
  await renderKnowledgeView(ctx);
  expect(html).toContain("阅读提醒");
  expect(html).toContain("0 待完成");
  expect(html).toContain('checked data-kn="toggle-todo"');
  await renderKnowledgeView(ctx, {search:"demo"});
  expect(html).toContain('data-path="demo.md"');
  expect(html).not.toContain('data-path="thread:7"');
  expect(html).toContain('data-kn="open-article"');
  await click({dataset:{kn:"open-vault-doc",path:"demo.md"}});
  expect(drawer).toContain("正文内容");
  await click({dataset:{kn:"open-article",id:"5"}});
  expect(fired).toEqual([["wechat",{article:"5"}]]);
});

test("sidebar and overview share only the in-flight summary, never cache phone command checks", async () => {
  const requests = [];
  globalThis.fetch = async path => {
    requests.push(path);
    return Response.json({ok:true, unread:2});
  };
  await Promise.all([getWorkbenchSummary(), getWorkbenchSummary()]);
  expect(requests).toEqual(["/api/workbench/diagnostics/summary"]);
  await getWorkbenchSummary();
  expect(requests.length).toBe(2);
});

test("live screen probe rejects stale, missing and changed routes before dispatch", async () => {
  let live = {};
  let current = true;
  let sent = 0;
  const daemon = {
    session: {
      getPhoneStatus: () => ({screenLocked:false, screenInteractive:true}),
      getActivePhoneRoute: () => "second",
      bindPhoneSession: () => Object.assign(async () => live, {
        assertCurrent() { if (!current) throw Error("changed"); },
      }),
    },
    handleIpcAction() { sent++; },
  };
  const probe = async () => {
    const url = new URL("http://127.0.0.1/api/workbench/diagnostics/phone-screen");
    return (await handleDashboardHttpRequest(daemon, new Request(url), url)).json();
  };
  expect((await probe()).ok).toBe(false);
  live = {screenLocked:true, screenInteractive:false};
  expect(await probe()).toEqual({ok:true, route:"second", locked:true, interactive:false});
  current = false;
  expect((await probe()).ok).toBe(false);
  const url = new URL("http://127.0.0.1/api/inbox/action");
  const req = new Request(url, {method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({action:"phone_control", params:{action:"launch_app"}, screenRoute:"first"})});
  expect((await handleDashboardHttpRequest(daemon, req, url)).status).toBe(409);
  expect(sent).toBe(0);
});

test("locked or screen-off phone automatically wakes/unlocks first and then executes the business action without manual prompt", async () => {
  const originalDocument = globalThis.document;
  const errors = [];
  const notices = [];
  const actions = [];
  let click, notice;
  let phoneUnlocked = false;
  globalThis.document = {
    getElementById: id => id === "toastHost" ? {appendChild(el) { notice = el; }} : null,
    createElement: () => ({
      setAttribute() {},
      appendChild(el) { this.button = el; },
      remove() { notice = null; },
      set textContent(v) { this._t = v; notices.push(v); },
      get textContent() { return this._t || ""; },
    }),
  };
  globalThis.fetch = async (path, options) => {
    if (path.endsWith("/summary")) return Response.json({ok:true, contacts:{老婆:{number:"18356106150",sim:"2"}}});
    if (path.endsWith("/phone-screen")) {
      return Response.json({ok:true, route:"lan", locked:!phoneUnlocked, interactive:phoneUnlocked});
    }
    const body = JSON.parse(options.body);
    expect(body.screenRoute).toBe("lan");
    actions.push(body);
    if (body.params?.action === "unlock_screen") {
      phoneUnlocked = true;
      return Response.json({ok:true, result:{ok:true, action:"unlock_screen", unlocked:true, screenLocked:false, screenInteractive:true}});
    }
    return Response.json({ok:true, result:{ok:true, action:"call_phone", dialedOnly:true}});
  };
  try {
    await renderOverviewView({isCurrent:()=>true, setContent(){}, bindClickHandler(fn){click=fn;},
      toast(message, error){if (error) errors.push(message);}});
    await click({dataset:{ov:"dial", number:"18356106150", sim:"2"}, textContent:"打开拨号盘"});
    expect(errors).toEqual([]);
    expect(actions.map(a => a.params?.action)).toEqual(["unlock_screen", "dial"]);
    expect(notices.some(t => t.includes("正在自动亮屏解锁"))).toBe(true);
    expect(notices.some(t => t.includes("请在手机上亮屏并解锁"))).toBe(false);
    expect(notice).toBeNull();
  } finally {
    cancelScreenWait();
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});

test("when auto-unlock does not finish, falls back once to manual unlock wait and never replays after cancel, timeout or route change", async () => {
  const originalDocument = globalThis.document;
  const now = Date.now;
  const errors = [];
  let click, notice, businessSent = 0, unlockSent = 0, checks = 0;
  let mode = "resume";
  globalThis.document = {
    getElementById: id => id === "toastHost" ? {appendChild(el) { notice = el; }} : null,
    createElement: () => ({setAttribute() {}, appendChild(el) { this.button = el; }, remove() { notice = null; }}),
  };
  globalThis.fetch = async (path, options) => {
    if (path.endsWith("/summary")) return Response.json({ok:true});
    if (path.endsWith("/phone-screen")) {
      checks++;
      if (mode === "timeout") Date.now = () => now() + 31000;
      const first = checks === 1;
      return Response.json({ok:true, route:!first && mode === "changed" ? "new" : "old",
        locked:first && mode !== "changed", interactive:!first});
    }
    const body = JSON.parse(options.body);
    expect(body.screenRoute).toBe("old");
    if (body.params?.action === "unlock_screen") {
      unlockSent++;
      return Response.json({ok:true, result:{ok:false, unlocked:false, error:"未配置解锁图案"}});
    }
    businessSent++;
    return Response.json({ok:true, result:{ok:true, screenLocked:mode === "relocked"}});
  };
  try {
    await renderOverviewView({isCurrent:()=>true, setContent(){}, bindClickHandler(fn){click=fn;},
      toast(message, error){if (error) errors.push(message);}});
    const launch = () => click({dataset:{ov:"ctrl",ctrlAction:"launch_app",app:"wechat"}});
    const first = launch();
    await Bun.sleep(20);
    expect(unlockSent).toBe(1);
    expect(businessSent).toBe(0);
    expect(notice.textContent).toContain("请在手机上亮屏并解锁");
    await first;
    expect(unlockSent).toBe(1);
    expect(businessSent).toBe(1);
    expect(notice).toBeNull();
    checks = 0;
    const cancelled = launch();
    await Bun.sleep(20);
    notice.button.onclick();
    await cancelled;
    expect(businessSent).toBe(1);
    mode = "changed";
    checks = 0;
    await launch();
    expect(errors.at(-1)).toContain("连接已变化");
    mode = "timeout";
    await launch();
    Date.now = now;
    expect(errors.at(-1)).toContain("超时");
    expect(businessSent).toBe(1);
    mode = "relocked";
    await launch();
    expect(errors.at(-1)).toContain("无法确认");
    expect(businessSent).toBe(2);
  } finally {
    cancelScreenWait();
    Date.now = now;
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
}, 10000);

test("calendar helpers and swipe gesture controller switch months once per flick or drag", async () => {
  expect(shiftMonth("2026-12", 1)).toBe("2027-01");
  expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  expect(shiftDateYmd("2026-12-31", 1)).toBe("2027-01-01");
  expect(shiftDateYmd("2024-02-28", 1)).toBe("2024-02-29");

  const grid = buildMonthGridDays("2026-12");
  expect(grid.length).toBe(42);
  expect(grid[0]?.ymd).toBe("2026-11-30");
  expect(grid[0]?.inMonth).toBe(false);
  expect(grid.find((c) => c.ymd === "2026-12-05")?.isWeekend).toBe(true);
  expect(grid.find((c) => c.ymd === "2026-12-06")?.isWeekend).toBe(true);
  expect(grid.find((c) => c.ymd === "2026-12-07")?.isWeekend).toBe(false);

  const deltas = [];
  const ctrl = createMonthSwipeController((d) => deltas.push(d), {
    wheelThreshold: 40,
    dragThreshold: 50,
    cooldownMs: 30,
    idleResetMs: 25,
  });

  try {
    let prevented = false;
    expect(ctrl.handleWheel({ deltaX: 4, deltaY: 32, preventDefault: () => { prevented = true; } })).toBe(false);
    expect(prevented).toBe(false);
    expect(deltas).toEqual([]);

    // Horizontal trackpad flick + inertia tail triggers exactly ONCE
    for (const dx of [18, 28, 22, 16, 12, 8]) {
      expect(ctrl.handleWheel({ deltaX: dx, deltaY: 2, preventDefault: () => { prevented = true; } })).toBe(true);
    }
    expect(prevented).toBe(true);
    expect(deltas).toEqual([1]);

    // After idle reset + cooldown, swiping right switches to previous month (-1)
    await Bun.sleep(45);
    ctrl.handleWheel({ deltaX: -50, deltaY: 0, preventDefault: () => {} });
    expect(deltas).toEqual([1, -1]);

    // Pointer drag left -> next month (+1) and suppresses trailing click
    const fakePreview = { style: { transform: "", transition: "" } };
    ctrl.handlePointerDown({ pointerId: 1, pointerType: "mouse", button: 0, clientX: 200, clientY: 100 });
    ctrl.handlePointerMove({ pointerId: 1, clientX: 120, clientY: 104 }, fakePreview);
    expect(fakePreview.style.transform).toContain("translateX(");
    expect(ctrl.handlePointerEnd({ pointerId: 1 }, fakePreview)).toBe(true);
    expect(fakePreview.style.transform).toBe("");
    expect(deltas).toEqual([1, -1, 1]);
    expect(ctrl.shouldSuppressClick()).toBe(true);

    // Short tap does not swipe
    ctrl.handlePointerDown({ pointerId: 2, pointerType: "mouse", button: 0, clientX: 100, clientY: 100 });
    ctrl.handlePointerMove({ pointerId: 2, clientX: 104, clientY: 101 }, fakePreview);
    expect(ctrl.handlePointerEnd({ pointerId: 2 }, fakePreview)).toBe(false);
    expect(deltas).toEqual([1, -1, 1]);
  } finally {
    ctrl.dispose();
  }
});
