import type { OmsDaemon } from "../daemon/oms-daemon.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function handleWorkbenchSettingsRequest(
  daemon: OmsDaemon,
  req: Request,
  url: URL
): Promise<Response | null> {
  if (url.pathname === "/api/workbench/diagnostics/phone-screen" && req.method === "GET") {
    const route = daemon.session.getActivePhoneRoute();
    if (!route) return jsonResponse({ ok: false, error: "手机未连接，未发送指令" }, 409);
    try {
      // Older Android clients return the full snapshot. Never fall back to a cached reading.
      const call = daemon.session.bindPhoneSession();
      const state = await call("sys.getStatus", { screenOnly: true }, 4000);
      call.assertCurrent();
      if (state?.ok === false || typeof state?.screenLocked !== "boolean" || typeof state?.screenInteractive !== "boolean") {
        return jsonResponse({ ok: false, error: "手机未返回完整屏幕状态，未发送指令" }, 409);
      }
      return jsonResponse({ ok: true, route, locked: state.screenLocked, interactive: state.screenInteractive });
    } catch {
      return jsonResponse({ ok: false, error: "无法实时确认手机屏幕状态，未发送指令" }, 409);
    }
  }

  if (url.pathname === "/api/workbench/diagnostics/summary" && req.method === "GET") {
    return jsonResponse({ ok: true, ...daemon.getWorkbenchSummary() });
  }

  if (url.pathname === "/api/workbench/settings" && req.method === "GET") {
    return jsonResponse({
      ok: true,
      settings: daemon.getWorkbenchSettingsSnapshot(),
    });
  }

  if (url.pathname === "/api/workbench/settings" && (req.method === "POST" || req.method === "PUT")) {
    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    try {
      const settings = await daemon.updateWorkbenchSettings(body);
      return jsonResponse({ ok: true, settings });
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "Failed to save settings" }, 400);
    }
  }

  if (url.pathname === "/api/workbench/diagnostics" && req.method === "GET") {
    return jsonResponse({
      ok: true,
      diagnostics: daemon.getDiagnosticsSnapshot(),
    });
  }

  if (url.pathname === "/api/workbench/diagnostics/wan-doctor" && req.method === "POST") {
    let body: Record<string, any> = {};
    try {
      const raw = await req.text();
      if (raw.trim()) body = JSON.parse(raw) as Record<string, any>;
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    try {
      const result = await daemon.runWanRelayDoctor({
        ...(typeof body.wssUrl === "string" && body.wssUrl.trim() ? { wssUrl: body.wssUrl.trim() } : {}),
        ...(typeof body.authToken === "string" && body.authToken.trim() ? { authToken: body.authToken.trim() } : {}),
      });
      return jsonResponse({ ok: true, doctor: result });
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "WAN doctor failed" }, 500);
    }
  }

  return null;
}
