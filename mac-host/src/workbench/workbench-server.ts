import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { OmsDaemon } from "../daemon/oms-daemon.js";

const WORKBENCH_BOOT_ID = crypto.randomBytes(6).toString("hex");
import { PhoneSessionManager } from "../transport/session-manager.js";
import { handleWorkbenchAgentsRequest } from "./api-agents.js";
import { handleWorkbenchFlowRequest } from "./api-flow.js";
import { handleWorkbenchKnowledgeRequest } from "./api-knowledge.js";
import { handleWorkbenchMailRequest } from "./api-mail.js";
import { handleWorkbenchSettingsRequest } from "./api-settings.js";
import { handleWorkbenchSecretsRequest } from "./api-secrets.js";
import { handleWorkbenchCalendarRequest } from "./api-calendar.js";
import { handleWorkbenchChiefRequest } from "./api-chief.js";

const UI_ROOT = path.resolve(import.meta.dir, "ui");
let cachedUiRootReal: string | null = null;
function getUiRootReal(): string | null {
  if (cachedUiRootReal) return cachedUiRootReal;
  try {
    cachedUiRootReal = fs.realpathSync(UI_ROOT);
    return cachedUiRootReal;
  } catch {
    return null;
  }
}

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const WORKBENCH_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'";

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

function resolveContainedAsset(relPath: string): string | null {
  if (!relPath || relPath.includes("\0") || relPath.startsWith("/") || relPath.startsWith("\\")) {
    return null;
  }
  const normalized = path.posix.normalize(relPath.replace(/\\/g, "/"));
  if (normalized === ".." || normalized.startsWith("../") || normalized.includes("/../")) {
    return null;
  }
  const rootReal = getUiRootReal();
  if (!rootReal) return null;
  const candidate = path.resolve(rootReal, normalized);
  if (candidate !== rootReal && !candidate.startsWith(rootReal + path.sep)) {
    return null;
  }
  if (!fs.existsSync(candidate)) return null;
  try {
    const real = fs.realpathSync(candidate);
    if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
      return null;
    }
    const stat = fs.statSync(real);
    if (!stat.isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

export async function handleWorkbenchHttpRequest(
  daemon: OmsDaemon,
  req: Request,
  url: URL,
  clientIp = "127.0.0.1"
): Promise<Response | null> {
  const isWorkbenchRoute =
    url.pathname === "/dashboard" ||
    url.pathname === "/inbox" ||
    url.pathname === "/workbench" ||
    url.pathname.startsWith("/workbench/") ||
    url.pathname.startsWith("/api/workbench/");

  if (!isWorkbenchRoute) return null;

  const requestHost = req.headers.get("host");
  let validHost = isLoopbackHost(url.hostname);
  if (requestHost) {
    try {
      validHost = validHost && isLoopbackHost(new URL(`http://${requestHost}`).hostname);
    } catch {
      validHost = false;
    }
  }
  if (!PhoneSessionManager.isLoopbackAddress(clientIp) || !validHost) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "Forbidden: Mac OMS Workbench and API are strictly restricted to localhost (127.0.0.1 / ::1).",
      }),
      {
        status: 403,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        },
      }
    );
  }

  const fetchSite = req.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "Forbidden cross-site request to localhost workbench.",
      }),
      {
        status: 403,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        },
      }
    );
  }

  if (url.pathname === "/api/workbench/events" && req.method === "GET") {
    const encoder = new TextEncoder();
    let unsubscribe: (() => void) | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (unsubscribe) {
        try { unsubscribe(); } catch {}
        unsubscribe = null;
      }
    };

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const safeEnqueue = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            cleanup();
          }
        };
        safeEnqueue(`event: ready\ndata: ${JSON.stringify({ ok: true, bootId: WORKBENCH_BOOT_ID })}\n\n`);
        unsubscribe =
          daemon.subscribeWorkbenchEvents?.((evt) => {
            safeEnqueue(`event: workbench\ndata: ${JSON.stringify(evt)}\n\n`);
          }) ?? null;
        pingTimer = setInterval(() => {
          safeEnqueue(`: ping ${Date.now()}\n\n`);
        }, 25_000);
        (pingTimer as any).unref?.();
        req.signal?.addEventListener("abort", () => {
          cleanup();
          try { controller.close(); } catch {}
        });
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-store",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  }

  if (url.pathname.startsWith("/api/workbench/agents") || url.pathname === "/api/workbench/routing") {
    return handleWorkbenchAgentsRequest(daemon, req, url);
  }
  if (url.pathname.startsWith("/api/workbench/flow")) {
    return handleWorkbenchFlowRequest(daemon, req, url);
  }
  if (url.pathname.startsWith("/api/workbench/knowledge")) {
    return handleWorkbenchKnowledgeRequest(daemon, req, url);
  }
  if (url.pathname.startsWith("/api/workbench/mail")) {
    return handleWorkbenchMailRequest(daemon, req, url);
  }
  if (url.pathname.startsWith("/api/workbench/secrets")) {
    return handleWorkbenchSecretsRequest(daemon, req, url);
  }
  if (url.pathname.startsWith("/api/workbench/calendar")) {
    return handleWorkbenchCalendarRequest(daemon, req, url);
  }
  if (url.pathname.startsWith("/api/workbench/chief")) {
    return handleWorkbenchChiefRequest(daemon, req, url);
  }
  if (url.pathname.startsWith("/api/workbench/settings") || url.pathname.startsWith("/api/workbench/diagnostics")) {
    return handleWorkbenchSettingsRequest(daemon, req, url);
  }

  if (url.pathname === "/dashboard" || url.pathname === "/inbox" || url.pathname === "/workbench") {
    const indexPath = resolveContainedAsset("index.html");
    if (!indexPath) {
      return new Response("Workbench UI not found", { status: 500 });
    }
    const html = fs.readFileSync(indexPath, "utf8");
    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": WORKBENCH_CSP,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  }

  if (url.pathname.startsWith("/workbench/assets/") && req.method === "GET") {
    const rawRel = url.pathname.slice("/workbench/assets/".length);
    let decodedRel = "";
    try {
      decodedRel = decodeURIComponent(rawRel);
    } catch {
      return new Response("Bad asset path", { status: 400 });
    }
    if (decodedRel.includes("..")) {
      return new Response("Forbidden asset path", { status: 403 });
    }
    const filePath = resolveContainedAsset(decodedRel);
    if (!filePath) {
      return new Response("Asset not found", { status: 404 });
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_BY_EXT[ext] || "application/octet-stream";
    let etag = "";
    try {
      const st = fs.statSync(filePath);
      etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
      if (req.headers.get("if-none-match") === etag) {
        return new Response(null, {
          status: 304,
          headers: {
            ETag: etag,
            "Cache-Control": "no-cache",
          },
        });
      }
    } catch {}
    return new Response(Bun.file(filePath), {
      status: 200,
      headers: {
        "Content-Type": mime,
        ...(etag ? { ETag: etag } : {}),
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  return new Response(JSON.stringify({ ok: false, error: "Not found" }), {
    status: 404,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
