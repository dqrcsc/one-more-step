import crypto from "node:crypto";

export async function runWanDoctor(params: {
  wssUrl: string;
  authToken: string;
  caCertPem?: string;
}): Promise<{
  ok: boolean;
  checks: Array<{ step: string; ok: boolean; detail: string }>;
  remediationHint?: string;
}> {
  const checks: Array<{ step: string; ok: boolean; detail: string }> = [];
  const rawWssUrl = String(params.wssUrl || "").trim();
  const rawToken = String(params.authToken || "").trim();

  if (!rawWssUrl || !rawToken) {
    return {
      ok: false,
      checks: [{ step: "config", ok: false, detail: "Missing wssUrl or authToken" }],
      remediationHint: 'Run: oms wan set --url "wss://<host>/oms-wan/v2" --token "<token>"',
    };
  }

  let healthUrl: URL;
  try {
    healthUrl = new URL(rawWssUrl);
  } catch {
    return {
      ok: false,
      checks: [{ step: "config", ok: false, detail: `Invalid wssUrl: ${rawWssUrl}` }],
      remediationHint: 'Run: oms wan set --url "wss://<host>/oms-wan/v2" --token "<token>"',
    };
  }

  healthUrl.protocol = healthUrl.protocol === "wss:" ? "https:" : "http:";
  if (/\/v[12]\/?$/.test(healthUrl.pathname)) {
    healthUrl.pathname = healthUrl.pathname.replace(/\/v[12]\/?$/, "/health");
  } else if (!healthUrl.pathname.endsWith("/health")) {
    healthUrl.pathname = healthUrl.pathname.replace(/\/+$/, "") + "/health";
  }
  healthUrl.search = "";

  const tlsOpts = params.caCertPem ? { tls: { ca: params.caCertPem } } : {};

  try {
    const t0 = performance.now();
    const res = await fetch(healthUrl.toString(), {
      method: "GET",
      signal: AbortSignal.timeout(6000),
      ...(tlsOpts as any),
    });
    const rttMs = Math.round(performance.now() - t0);
    checks.push({
      step: "http_health",
      ok: res.status === 200,
      detail: `HTTP ${res.status} (${rttMs}ms) ${healthUrl.toString()}`,
    });
    if (res.status !== 200) {
      return {
        ok: false,
        checks,
        remediationHint: "Verify wan-relay container is running on cloud server and /oms-wan/health returns 200.",
      };
    }
  } catch (err: any) {
    checks.push({ step: "http_health", ok: false, detail: String(err?.message || err) });
    return {
      ok: false,
      checks,
      remediationHint: "Cannot reach cloud server HTTP/HTTPS endpoint. Check DNS, firewall, and TLS port 443.",
    };
  }

  const probeRoom = `diag_${crypto.randomBytes(12).toString("hex")}`;
  const wsUrl = new URL(rawWssUrl);
  wsUrl.searchParams.set("room", probeRoom);
  wsUrl.searchParams.set("role", "host");
  wsUrl.searchParams.set("afterSeq", "0");

  const wsOutcome = await new Promise<{ ok: boolean; detail: string }>((resolve) => {
    let settled = false;
    let lastError = "";
    let errorFallbackTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (ok: boolean, detail: string) => {
      if (settled) return;
      settled = true;
      if (errorFallbackTimer) clearTimeout(errorFallbackTimer);
      resolve({ ok, detail });
    };
    const timer = setTimeout(() => finish(false, "WebSocket handshake timed out (4s)"), 4000);
    try {
      const ws = new WebSocket(wsUrl.toString(), {
        headers: { Authorization: `Bearer ${rawToken}` },
        ...(tlsOpts as any),
      } as any);
      ws.onmessage = (ev) => {
        clearTimeout(timer);
        finish(true, `101 Switching Protocols + relay control frame: ${String(ev.data).slice(0, 100)}`);
        try {
          ws.close();
        } catch {}
      };
      ws.onerror = (e: any) => {
        lastError = String(e?.message || e?.error?.message || "").trim();
        errorFallbackTimer = setTimeout(() => {
          clearTimeout(timer);
          finish(
            false,
            `WebSocket upgrade failed (${lastError || "1002: Expected 101 status code"})`,
          );
        }, 25);
      };
      ws.onclose = (ev) => {
        clearTimeout(timer);
        if (!settled) {
          const reason = ev.reason || lastError || "Expected 101 status code";
          finish(false, `Closed before control frame (${ev.code || 1002}: ${reason})`);
        }
      };
    } catch (e: any) {
      clearTimeout(timer);
      finish(false, String(e?.message || e));
    }
  });

  checks.push({ step: "ws_upgrade", ok: wsOutcome.ok, detail: wsOutcome.detail });
  if (!wsOutcome.ok) {
    return {
      ok: false,
      checks,
      remediationHint:
        'Reverse proxy (Nginx/Caddy) did not forward WebSocket Upgrade headers (`proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`) or token mismatched.',
    };
  }

  const pollUrl = new URL(rawWssUrl);
  pollUrl.protocol = pollUrl.protocol === "wss:" ? "https:" : "http:";
  if (/\/oms-wan(?:\/v[12])?\/?$/.test(pollUrl.pathname)) {
    pollUrl.pathname = pollUrl.pathname.replace(/\/oms-wan(?:\/v[12])?\/?$/, "/oms-wan/v2/poll");
  } else if (/\/v[12]\/?$/.test(pollUrl.pathname)) {
    pollUrl.pathname = pollUrl.pathname.replace(/\/v[12]\/?$/, "/v2/poll");
  } else {
    pollUrl.pathname = pollUrl.pathname.replace(/\/+$/, "") + "/oms-wan/v2/poll";
  }
  pollUrl.search = "";
  pollUrl.searchParams.set("room", probeRoom);
  pollUrl.searchParams.set("role", "phone");
  pollUrl.searchParams.set("afterSeq", "0");

  try {
    const pollRes = await fetch(pollUrl.toString(), {
      method: "GET",
      headers: { Authorization: `Bearer ${rawToken}` },
      signal: AbortSignal.timeout(6000),
      ...(tlsOpts as any),
    });
    const pollBody = (await pollRes.json().catch(() => ({}))) as Record<string, unknown>;
    const pollOk = pollRes.status === 200 && pollBody.ok === true;
    checks.push({
      step: "v2_mailbox_poll",
      ok: pollOk,
      detail: pollOk
        ? `HTTP 200 v2 mailbox poll ok (latestSeq=${pollBody.latestSeq ?? 0}, pending=${pollBody.pendingCount ?? 0})`
        : `HTTP ${pollRes.status} on ${pollUrl.pathname}`,
    });
    if (!pollOk) {
      return {
        ok: false,
        checks,
        remediationHint:
          pollRes.status === 404
            ? "Cloud wan-relay is running v1 without /oms-wan/v2/poll support. Redeploy latest wan-relay/server.mjs (v2.0.0+)."
            : "Verify Authorization Bearer token and /oms-wan/v2/poll routing on reverse proxy.",
      };
    }
  } catch (err: any) {
    checks.push({ step: "v2_mailbox_poll", ok: false, detail: String(err?.message || err) });
    return {
      ok: false,
      checks,
      remediationHint: "Failed to query /oms-wan/v2/poll over HTTP/HTTPS.",
    };
  }

  return { ok: true, checks };
}
