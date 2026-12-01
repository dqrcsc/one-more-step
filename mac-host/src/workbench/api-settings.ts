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
