import fs from "node:fs";
import path from "node:path";

export interface WakePulseConfig {
  enabled: boolean;
  provider: "ntfy" | "webhook";
  endpointUrl: string; // e.g. "https://ntfy.sh/oms-wake-private-xxxx" or self-hosted ntfy/UnifiedPush URL
  authToken?: string;
  onlyWhenDisconnected: boolean;
  urgentOnly: boolean;
}

export interface WakePulseSendResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  statusCode?: number;
}

const DEFAULT_WAKE_PULSE_CONFIG: WakePulseConfig = {
  enabled: false,
  provider: "ntfy",
  endpointUrl: "",
  onlyWhenDisconnected: true,
  urgentOnly: false,
};

/**
 * v5.6 Zero-Plaintext Wake-Only Pulse Notifier (`~/.one_more_step/chief/wake-pulse.json`).
 * When the phone is asleep in cellular Doze (disconnected from LAN/WS), sends an opaque,
 * zero-plaintext wake pulse via user-configured ntfy / UnifiedPush / webhook so the phone wakes up
 * and pulls the real E2EE payload from `oms_wan_mailbox_v2` without ever leaking message content.
 */
export class WakePulseNotifier {
  public readonly configPath: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onLog?: (msg: string) => void;

  constructor(
    homeDir: string,
    opts?: {
      fetchImpl?: typeof fetch;
      onLog?: (msg: string) => void;
    }
  ) {
    const chiefDir = path.join(path.resolve(homeDir), "chief");
    fs.mkdirSync(chiefDir, { recursive: true, mode: 0o700 });
    this.configPath = path.join(chiefDir, "wake-pulse.json");
    this.fetchImpl = opts?.fetchImpl || fetch;
    this.onLog = opts?.onLog;
  }

  public getConfig(): WakePulseConfig {
    try {
      if (fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, "utf8"));
        return {
          enabled: Boolean(parsed?.enabled),
          provider: parsed?.provider === "webhook" ? "webhook" : "ntfy",
          endpointUrl: typeof parsed?.endpointUrl === "string" ? parsed.endpointUrl.trim() : "",
          authToken: typeof parsed?.authToken === "string" && parsed.authToken.trim() ? parsed.authToken.trim() : undefined,
          onlyWhenDisconnected: parsed?.onlyWhenDisconnected !== false,
          urgentOnly: Boolean(parsed?.urgentOnly),
        };
      }
    } catch {}
    return { ...DEFAULT_WAKE_PULSE_CONFIG };
  }

  public getPublicConfig(): Omit<WakePulseConfig, "authToken"> & { hasAuthToken: boolean } {
    const cfg = this.getConfig();
    return {
      enabled: cfg.enabled,
      provider: cfg.provider,
      endpointUrl: cfg.endpointUrl,
      onlyWhenDisconnected: cfg.onlyWhenDisconnected,
      urgentOnly: cfg.urgentOnly,
      hasAuthToken: Boolean(cfg.authToken),
    };
  }

  public updateConfig(patch: Partial<WakePulseConfig>): WakePulseConfig {
    const prev = this.getConfig();
    const nextUrl = patch.endpointUrl !== undefined ? String(patch.endpointUrl || "").trim() : prev.endpointUrl;
    if (nextUrl) {
      let parsed: URL;
      try {
        parsed = new URL(nextUrl);
      } catch {
        throw new Error("唤醒脉冲 endpointUrl 格式无效");
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("唤醒脉冲 endpointUrl 仅支持 http/https");
      }
    }
    const next: WakePulseConfig = {
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled,
      provider: patch.provider === "webhook" ? "webhook" : patch.provider === "ntfy" ? "ntfy" : prev.provider,
      endpointUrl: nextUrl,
      authToken:
        patch.authToken !== undefined
          ? String(patch.authToken || "").trim() || undefined
          : prev.authToken,
      onlyWhenDisconnected:
        patch.onlyWhenDisconnected !== undefined ? Boolean(patch.onlyWhenDisconnected) : prev.onlyWhenDisconnected,
      urgentOnly: patch.urgentOnly !== undefined ? Boolean(patch.urgentOnly) : prev.urgentOnly,
    };
    const tmp = `${this.configPath}.oms_${process.pid}_${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.configPath);
    return next;
  }

  /**
   * Sends a strictly zero-plaintext wake signal. NEVER includes card title, email content, or user data.
   */
  public async sendWakePulse(opts: {
    priority: "urgent" | "normal";
    phoneConnected: boolean;
    force?: boolean;
  }): Promise<WakePulseSendResult> {
    const cfg = this.getConfig();
    if (!opts.force && !cfg.enabled) {
      return { ok: false, skipped: true, reason: "disabled" };
    }
    if (!cfg.endpointUrl) {
      return { ok: false, skipped: true, reason: "missing_endpoint" };
    }
    if (!opts.force && cfg.onlyWhenDisconnected && opts.phoneConnected) {
      return { ok: false, skipped: true, reason: "phone_connected" };
    }
    if (!opts.force && cfg.urgentOnly && opts.priority !== "urgent") {
      return { ok: false, skipped: true, reason: "urgent_only" };
    }

    const opaquePayload = JSON.stringify({
      type: "oms_wake",
      priority: opts.priority,
      ts: Date.now(),
    });
    const headers: Record<string, string> = {};
    if (cfg.authToken) {
      headers.Authorization = cfg.authToken.startsWith("Bearer ") ? cfg.authToken : `Bearer ${cfg.authToken}`;
    }
    if (cfg.provider === "ntfy") {
      headers["Content-Type"] = "text/plain; charset=utf-8";
      headers["X-Title"] = "OneMoreStep Sync";
      headers["X-Priority"] = opts.priority === "urgent" ? "4" : "3";
      headers["X-Tags"] = "bell";
    } else {
      headers["Content-Type"] = "application/json; charset=utf-8";
    }

    try {
      const resp = await this.fetchImpl(cfg.endpointUrl, {
        method: "POST",
        headers,
        body: opaquePayload,
        signal: AbortSignal.timeout(8_000),
      });
      if (!resp.ok) {
        return { ok: false, statusCode: resp.status, reason: `HTTP ${resp.status}` };
      }
      return { ok: true, statusCode: resp.status };
    } catch (err: any) {
      const msg = err?.message || String(err);
      this.onLog?.(`[wake-pulse] failed: ${msg}`);
      return { ok: false, reason: msg };
    }
  }
}
