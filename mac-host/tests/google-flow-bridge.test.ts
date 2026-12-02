import { test, expect } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GOOGLE_FLOW_URL, GoogleFlowBridge } from "../src/creative/google-flow-bridge.js";
import { handleWorkbenchFlowRequest } from "../src/workbench/api-flow.js";

test("GoogleFlowBridge copies prompt, opens standalone app window, and harvests Downloads without duplicates", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oms-flow-home-"));
  const tmpDownloads = fs.mkdtempSync(path.join(os.tmpdir(), "oms-flow-dl-"));
  const copied: string[] = [];
  const launched: Array<{ url: string; mode: string }> = [];
  const harvestedNames: string[] = [];

  const bridge = new GoogleFlowBridge({
    homeDir: tmpHome,
    downloadsDir: tmpDownloads,
    runners: {
      copyClipboard: (text) => {
        copied.push(text);
        return true;
      },
      launchFlowWindow: (url, mode) => {
        launched.push({ url, mode });
        return { ok: true, detail: "mock-chrome-app" };
      },
      revealInFinder: () => true,
    },
    onAssetHarvested: (asset) => harvestedNames.push(asset.fileName),
  });

  try {
    const opened = bridge.openFlow({
      title: "雨夜霓虹街景",
      prompt: "cinematic slow dolly-in through rain-soaked cyberpunk alley at night",
      aspectRatio: "16:9",
      mode: "video",
      windowMode: "app",
      autoWatchMinutes: 15,
      source: "phone",
    });

    expect(opened.ok).toBe(true);
    expect(opened.copiedPrompt).toBe(true);
    expect(opened.watchActive).toBe(true);
    expect(copied).toEqual(["cinematic slow dolly-in through rain-soaked cyberpunk alley at night"]);
    expect(launched).toEqual([{ url: GOOGLE_FLOW_URL, mode: "app" }]);

    // Write valid mp4, valid png, incomplete .crdownload, and tiny file
    fs.writeFileSync(path.join(tmpDownloads, "flow_shot_01.mp4"), Buffer.alloc(16384, 1));
    fs.writeFileSync(path.join(tmpDownloads, "flow_frame.png"), Buffer.alloc(8192, 2));
    fs.writeFileSync(path.join(tmpDownloads, "downloading.mp4.crdownload"), Buffer.alloc(16384, 3));
    fs.writeFileSync(path.join(tmpDownloads, "tiny.png"), Buffer.alloc(100, 4));

    const firstImport = bridge.importRecentDownloads(30);
    expect(firstImport.imported.length).toBe(2);
    expect(harvestedNames.sort()).toEqual(["flow_frame.png", "flow_shot_01.mp4"]);

    // Second scan deduplicates identical files
    const secondImport = bridge.importRecentDownloads(30);
    expect(secondImport.imported.length).toBe(0);

    const status = bridge.getStatus();
    expect(status.assets.length).toBe(2);
    expect(status.lastPrompt?.title).toBe("雨夜霓虹街景");
    expect(status.assets[0].promptTitle).toBe("雨夜霓虹街景");

    // Delete removes record and copied file inside assetsDir
    const targetId = status.assets[0].id;
    const targetLocal = status.assets[0].localPath;
    expect(fs.existsSync(targetLocal)).toBe(true);
    bridge.deleteAsset(targetId);
    expect(fs.existsSync(targetLocal)).toBe(false);
    expect(bridge.getStatus().assets.length).toBe(1);
  } finally {
    bridge.dispose();
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpDownloads, { recursive: true, force: true });
  }
});

test("Workbench Flow API exposes status, open, import, and contained asset streaming", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oms-flow-api-home-"));
  const tmpDownloads = fs.mkdtempSync(path.join(os.tmpdir(), "oms-flow-api-dl-"));
  const bridge = new GoogleFlowBridge({
    homeDir: tmpHome,
    downloadsDir: tmpDownloads,
    runners: {
      copyClipboard: () => true,
      launchFlowWindow: () => ({ ok: true, detail: "mock" }),
      revealInFinder: () => true,
    },
  });
  const fakeDaemon = {
    flowBridge: bridge,
    session: { getActiveTier: () => "LAN_WS" },
    pushGoogleFlowAssetToPhone: async () => ({ ok: true, message: "pushed" }),
  } as any;

  try {
    const res1 = await handleWorkbenchFlowRequest(
      fakeDaemon,
      new Request("http://127.0.0.1:19527/api/workbench/flow/open", {
        method: "POST",
        body: JSON.stringify({ title: "日落海浪", prompt: "golden hour ocean waves", windowMode: "app" }),
      }),
      new URL("http://127.0.0.1:19527/api/workbench/flow/open")
    );
    expect(res1?.status).toBe(200);
    const body1 = (await res1!.json()) as any;
    expect(body1.ok).toBe(true);
    expect(body1.copiedPrompt).toBe(true);

    fs.writeFileSync(path.join(tmpDownloads, "sunset.mp4"), Buffer.alloc(12000, 7));
    const res2 = await handleWorkbenchFlowRequest(
      fakeDaemon,
      new Request("http://127.0.0.1:19527/api/workbench/flow/import", {
        method: "POST",
        body: JSON.stringify({ sinceMinutes: 30 }),
      }),
      new URL("http://127.0.0.1:19527/api/workbench/flow/import")
    );
    const body2 = (await res2!.json()) as any;
    expect(body2.importedCount).toBe(1);
    const assetId = body2.imported[0].id;

    // Stream imported video
    const streamRes = await handleWorkbenchFlowRequest(
      fakeDaemon,
      new Request(`http://127.0.0.1:19527/api/workbench/flow/asset/${assetId}`),
      new URL(`http://127.0.0.1:19527/api/workbench/flow/asset/${assetId}`)
    );
    expect(streamRes?.status).toBe(200);
    expect(streamRes?.headers.get("content-type")).toBe("video/mp4");

    // Reject path traversal
    const badRes = await handleWorkbenchFlowRequest(
      fakeDaemon,
      new Request("http://127.0.0.1:19527/api/workbench/flow/asset/..%2Fstate.json"),
      new URL("http://127.0.0.1:19527/api/workbench/flow/asset/..%2Fstate.json")
    );
    expect(badRes?.status).toBe(400);
  } finally {
    bridge.dispose();
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpDownloads, { recursive: true, force: true });
  }
});

test("Workbench Flow UI script matches app.js ctx & event delegation contract", () => {
  const uiRoot = path.resolve(import.meta.dir, "../src/workbench/ui/scripts");
  const appJs = fs.readFileSync(path.join(uiRoot, "app.js"), "utf8");
  const flowJs = fs.readFileSync(path.join(uiRoot, "views/flow.js"), "utf8");
  expect(appJs).toContain("[data-flow]");
  expect(appJs).toContain("container,");
  expect(flowJs).toContain("ctx.bindClickHandler(");
  expect(flowJs).not.toContain("ctx.onViewClick(");
});
