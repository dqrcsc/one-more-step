import { describe, expect, test } from "bun:test";
import { handleDashboardHttpRequest } from "../src/inbox/inbox-web-dashboard.js";
import type { OmsDaemon } from "../src/daemon/oms-daemon.js";

const stubDaemon = {
  getWorkbenchSettingsSnapshot: () => ({ lanPort: 19527 }),
  getDiagnosticsSnapshot: () => ({ activeTier: "DISCONNECTED" }),
} as unknown as OmsDaemon;

describe("Workbench HTTP Server & Security Boundaries", () => {
  test("rejects non-loopback clients for workbench UI, assets, and API", async () => {
    for (const targetUrl of [
      "http://127.0.0.1:19527/dashboard",
      "http://127.0.0.1:19527/workbench/assets/scripts/app.js",
      "http://127.0.0.1:19527/api/workbench/settings",
    ]) {
      const req = new Request(targetUrl);
      const res = (await handleDashboardHttpRequest(stubDaemon, req, new URL(req.url), "192.168.1.42"))!;
      expect(res.status).toBe(403);
    }
  });

  test("rejects cross-site sec-fetch-site requests", async () => {
    const req = new Request("http://127.0.0.1:19527/api/workbench/settings", {
      headers: { "sec-fetch-site": "cross-site" },
    });
    const res = (await handleDashboardHttpRequest(stubDaemon, req, new URL(req.url), "127.0.0.1"))!;
    expect(res.status).toBe(403);
  });

  test("blocks path traversal on /workbench/assets/*", async () => {
    for (const badPath of [
      "http://127.0.0.1:19527/workbench/assets/../../daemon/oms-daemon.ts",
      "http://127.0.0.1:19527/workbench/assets/%2e%2e/%2e%2e/package.json",
    ]) {
      const req = new Request(badPath);
      const res = await handleDashboardHttpRequest(stubDaemon, req, new URL(req.url), "127.0.0.1");
      expect(res === null || res.status === 403 || res.status === 404).toBe(true);
    }
  });

  test("serves /dashboard and /inbox with strict CSP and nosniff headers", async () => {
    for (const route of ["/dashboard", "/inbox"]) {
      const req = new Request(`http://127.0.0.1:19527${route}`);
      const res = (await handleDashboardHttpRequest(stubDaemon, req, new URL(req.url), "127.0.0.1"))!;
      expect(res.status).toBe(200);
      const csp = res.headers.get("Content-Security-Policy") || "";
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self'");
      expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
      const html = await res.text();
      expect(html).toContain("/workbench/assets/scripts/app.js");
    }
  });

  test("serves CSS and JS static assets with proper MIME types", async () => {
    const cssReq = new Request("http://127.0.0.1:19527/workbench/assets/styles/tokens.css");
    const cssRes = (await handleDashboardHttpRequest(stubDaemon, cssReq, new URL(cssReq.url), "127.0.0.1"))!;
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get("Content-Type")).toContain("text/css");

    const jsReq = new Request("http://127.0.0.1:19527/workbench/assets/scripts/app.js");
    const jsRes = (await handleDashboardHttpRequest(stubDaemon, jsReq, new URL(jsReq.url), "127.0.0.1"))!;
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("Content-Type")).toContain("application/javascript");
  });
});
