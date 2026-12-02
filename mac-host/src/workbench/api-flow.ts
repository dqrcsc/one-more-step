import path from "node:path";
import type { OmsDaemon } from "../daemon/oms-daemon.js";

const ASSET_MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function readJsonBody(req: Request): Promise<Record<string, any> | null> {
  try {
    const raw = await req.text();
    if (!raw.trim()) return {};
    return JSON.parse(raw) as Record<string, any>;
  } catch {
    return null;
  }
}

export async function handleWorkbenchFlowRequest(
  daemon: OmsDaemon,
  req: Request,
  url: URL
): Promise<Response | null> {
  if (url.pathname === "/api/workbench/flow" && req.method === "GET") {
    return jsonResponse({
      ok: true,
      phoneOnline: daemon.session.getActiveTier() !== "DISCONNECTED",
      flow: daemon.flowBridge.getStatus(),
    });
  }

  if (url.pathname === "/api/workbench/flow/open" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    const result = daemon.flowBridge.openFlow({
      prompt: typeof body.prompt === "string" ? body.prompt : undefined,
      title: typeof body.title === "string" ? body.title : undefined,
      aspectRatio: body.aspectRatio === "9:16" ? "9:16" : "16:9",
      mode: body.mode === "image" ? "image" : "video",
      windowMode: body.windowMode === "tab" ? "tab" : "app",
      autoWatchMinutes: typeof body.autoWatchMinutes === "number" ? body.autoWatchMinutes : 30,
      source: "mac",
    });
    return jsonResponse({
      ...result,
      flow: daemon.flowBridge.getStatus(),
    });
  }

  if (url.pathname === "/api/workbench/flow/watch" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    const active = body.active !== false;
    const flow = active
      ? daemon.flowBridge.startWatch(typeof body.minutes === "number" ? body.minutes : 30)
      : daemon.flowBridge.stopWatch();
    return jsonResponse({
      ok: true,
      flow,
      message: active ? "已开启 Flow 下载目录自动回流监听" : "已停止 Flow 下载回流监听",
    });
  }

  if (url.pathname === "/api/workbench/flow/import" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    const sinceMinutes = typeof body.sinceMinutes === "number" ? body.sinceMinutes : 60;
    const res = daemon.flowBridge.importRecentDownloads(sinceMinutes);
    return jsonResponse({
      ok: true,
      importedCount: res.imported.length,
      imported: res.imported,
      flow: res.status,
      message: res.imported.length > 0 ? `已从 Downloads 回流 ${res.imported.length} 个素材` : "最近下载目录暂无新的 Flow 媒体文件",
    });
  }

  if (url.pathname === "/api/workbench/flow/reveal" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body || typeof body.assetId !== "string") {
      return jsonResponse({ ok: false, error: "assetId required" }, 400);
    }
    return jsonResponse(daemon.flowBridge.revealAsset(body.assetId));
  }

  if (url.pathname === "/api/workbench/flow/delete" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body || typeof body.assetId !== "string") {
      return jsonResponse({ ok: false, error: "assetId required" }, 400);
    }
    const res = daemon.flowBridge.deleteAsset(body.assetId);
    return jsonResponse({ ok: res.ok, flow: res.status });
  }

  if (url.pathname === "/api/workbench/flow/push-phone" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body || typeof body.assetId !== "string") {
      return jsonResponse({ ok: false, error: "assetId required" }, 400);
    }
    try {
      const res = await daemon.pushGoogleFlowAssetToPhone(body.assetId);
      return jsonResponse(res, res.ok ? 200 : 400);
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "推送到手机失败" }, 500);
    }
  }

  if (url.pathname === "/api/workbench/flow/assemble" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body || !Array.isArray(body.assetIds)) {
      return jsonResponse({ ok: false, error: "assetIds array required" }, 400);
    }
    try {
      const res = await daemon.flowBridge.assembleAssets({
        assetIds: body.assetIds.map((x: unknown) => String(x)),
        aspectRatio: body.aspectRatio === "9:16" ? "9:16" : "16:9",
        transitionStyle:
          body.transitionStyle === "cut" || body.transitionStyle === "fade_black"
            ? body.transitionStyle
            : "crossfade",
        title: typeof body.title === "string" ? body.title : undefined,
      });
      return jsonResponse({
        ...res,
        flow: daemon.flowBridge.getStatus(),
      }, res.ok ? 200 : 400);
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "视频拼接失败" }, 500);
    }
  }

  if (url.pathname.startsWith("/api/workbench/flow/asset/") && req.method === "GET") {
    const rawId = url.pathname.slice("/api/workbench/flow/asset/".length);
    const assetId = decodeURIComponent(rawId);
    if (!assetId || assetId.includes("/") || assetId.includes("..")) {
      return jsonResponse({ ok: false, error: "Invalid asset id" }, 400);
    }
    const asset = daemon.flowBridge.getAssetById(assetId);
    if (!asset) return jsonResponse({ ok: false, error: "Asset not found" }, 404);
    const ext = path.extname(asset.localPath).toLowerCase();
    const mime = ASSET_MIME[ext] || "application/octet-stream";
    return new Response(Bun.file(asset.localPath), {
      status: 200,
      headers: {
        "Content-Type": mime,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  return null;
}
