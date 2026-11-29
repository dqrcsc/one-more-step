import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface ChromeOpenUrlParams {
  requestId: string;
  url: string;
  title?: string;
  openInBackground?: boolean;
  createdAtMs?: number;
}

export interface PendingChromeLink {
  requestId: string;
  url: string;
  title: string;
  openInBackground: boolean;
  createdAtMs: number;
  receivedAtMs: number;
}

export interface ChromeOpenUrlResult {
  ok: boolean;
  status?: "OPENED_IN_CHROME" | "OPENED_IN_CHROME_BACKGROUND" | "OPENED_FALLBACK_BROWSER" | "ALREADY_HANDLED";
  code?: string;
  message?: string;
  fallbackBrowser?: boolean;
}

export interface ChromeEnqueueResult {
  ok: boolean;
  status?: "QUEUED_FOR_USER" | "ALREADY_HANDLED";
  code?: string;
  pendingCount?: number;
}

export interface ChromeOpenPendingResult {
  ok: boolean;
  openedCount: number;
  remainingCount: number;
}

export type ChromeCommandRunner = (
  cmd: string,
  args: string[]
) => { ok: boolean; stdout: string; stderr?: string };

interface PersistedChromeHandoffState {
  handledIds: Record<string, number>;
  pending: PendingChromeLink[];
}

const DEDUP_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_PENDING_LINKS = 50;

function defaultRunCommand(cmd: string, args: string[]): { ok: boolean; stdout: string; stderr?: string } {
  const res = spawnSync(cmd, args, { encoding: "utf8", timeout: 5000 });
  return {
    ok: res.status === 0 && !res.error,
    stdout: String(res.stdout || "").trim(),
    stderr: String(res.stderr || res.error?.message || "").trim(),
  };
}

export function validateHttpUrl(rawUrl: string): string | null {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed || trimmed.length > 4096) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export class MacChromeHandoffController {
  private readonly storePath: string;
  private readonly runCommand: ChromeCommandRunner;
  private readonly notify: (title: string, body: string) => void;
  private readonly nowMs: () => number;
  private state: PersistedChromeHandoffState;

  constructor(opts: {
    stateDir: string;
    runCommand?: ChromeCommandRunner;
    notify: (title: string, body: string) => void;
    nowMs?: () => number;
  }) {
    this.storePath = path.join(opts.stateDir, "chrome-handoff-queue.json");
    this.runCommand = opts.runCommand || defaultRunCommand;
    this.notify = opts.notify;
    this.nowMs = opts.nowMs || (() => Date.now());
    this.state = this.loadState();
  }

  openUrl(params: ChromeOpenUrlParams): ChromeOpenUrlResult {
    const url = validateHttpUrl(params.url);
    if (!url) {
      return { ok: false, code: "INVALID_URL_SCHEME", message: "仅允许打开 http:// 或 https:// 链接" };
    }
    const reqId = String(params.requestId || "").trim() || `req_${this.nowMs()}`;
    this.pruneExpired();
    if (this.state.handledIds[reqId]) {
      return { ok: true, status: "ALREADY_HANDLED" };
    }

    const opened = this.launchInChrome(url, Boolean(params.openInBackground));
    if (!opened.ok) {
      return { ok: false, code: "LAUNCH_FAILED", message: opened.message || "无法在 Mac 浏览器打开链接" };
    }
    this.state.handledIds[reqId] = this.nowMs();
    this.saveState();
    return {
      ok: true,
      status: opened.status,
      fallbackBrowser: opened.fallbackBrowser,
    };
  }

  enqueueOffline(params: ChromeOpenUrlParams): ChromeEnqueueResult {
    const url = validateHttpUrl(params.url);
    if (!url) {
      return { ok: false, code: "INVALID_URL_SCHEME" };
    }
    const reqId = String(params.requestId || "").trim() || `off_${this.nowMs()}`;
    this.pruneExpired();
    if (this.state.handledIds[reqId] || this.state.pending.some((p) => p.requestId === reqId)) {
      return { ok: true, status: "ALREADY_HANDLED", pendingCount: this.state.pending.length };
    }
    const item: PendingChromeLink = {
      requestId: reqId,
      url,
      title: String(params.title || url).trim().slice(0, 140),
      openInBackground: Boolean(params.openInBackground),
      createdAtMs: Number(params.createdAtMs) || this.nowMs(),
      receivedAtMs: this.nowMs(),
    };
    this.state.pending.unshift(item);
    if (this.state.pending.length > MAX_PENDING_LINKS) {
      this.state.pending.length = MAX_PENDING_LINKS;
    }
    this.saveState();
    this.notify(
      "青简浏览器 · 待打开链接",
      `${item.title}（共 ${this.state.pending.length} 条待在 Chrome 打开）`
    );
    return { ok: true, status: "QUEUED_FOR_USER", pendingCount: this.state.pending.length };
  }

  listPending(): PendingChromeLink[] {
    this.pruneExpired();
    return [...this.state.pending];
  }

  openPending(requestId?: string): ChromeOpenPendingResult {
    this.pruneExpired();
    const trimmedId = typeof requestId === "string" ? requestId.trim() : "";
    const targets = trimmedId
      ? this.state.pending.filter((item) => item.requestId === trimmedId)
      : [...this.state.pending];
    let openedCount = 0;
    const openedIds = new Set<string>();
    for (const item of targets) {
      const res = this.launchInChrome(item.url, item.openInBackground);
      if (res.ok) {
        openedCount++;
        openedIds.add(item.requestId);
        this.state.handledIds[item.requestId] = this.nowMs();
      }
    }
    if (openedIds.size > 0) {
      this.state.pending = this.state.pending.filter((item) => !openedIds.has(item.requestId));
      this.saveState();
    }
    return {
      ok: openedCount > 0 || targets.length === 0,
      openedCount,
      remainingCount: this.state.pending.length,
    };
  }

  dismissPending(requestId: string): boolean {
    const before = this.state.pending.length;
    this.state.pending = this.state.pending.filter((item) => item.requestId !== requestId);
    if (this.state.pending.length !== before) {
      this.state.handledIds[requestId] = this.nowMs();
      this.saveState();
      return true;
    }
    return false;
  }

  private launchInChrome(url: string, background: boolean): {
    ok: boolean;
    status?: "OPENED_IN_CHROME" | "OPENED_IN_CHROME_BACKGROUND" | "OPENED_FALLBACK_BROWSER";
    fallbackBrowser?: boolean;
    message?: string;
  } {
    if (background) {
      const bgOpen = this.runCommand("/usr/bin/open", ["-g", "-a", "Google Chrome", url]);
      if (bgOpen.ok) {
        return { ok: true, status: "OPENED_IN_CHROME_BACKGROUND", fallbackBrowser: false };
      }
    } else {
      const fgOpen = this.runCommand("/usr/bin/open", ["-a", "Google Chrome", url]);
      if (fgOpen.ok) {
        return { ok: true, status: "OPENED_IN_CHROME", fallbackBrowser: false };
      }
    }
    const fallbackArgs = background ? ["-g", url] : [url];
    const fallback = this.runCommand("/usr/bin/open", fallbackArgs);
    if (fallback.ok) {
      return { ok: true, status: "OPENED_FALLBACK_BROWSER", fallbackBrowser: true };
    }
    return { ok: false, message: fallback.stderr || "open command failed" };
  }

  private pruneExpired(): void {
    const cutoff = this.nowMs() - DEDUP_TTL_MS;
    let changed = false;
    for (const [id, ts] of Object.entries(this.state.handledIds)) {
      if (ts < cutoff) {
        delete this.state.handledIds[id];
        changed = true;
      }
    }
    const nextPending = this.state.pending.filter((item) => item.receivedAtMs >= cutoff);
    if (nextPending.length !== this.state.pending.length) {
      this.state.pending = nextPending;
      changed = true;
    }
    if (changed) this.saveState();
  }

  private loadState(): PersistedChromeHandoffState {
    try {
      if (fs.existsSync(this.storePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.storePath, "utf8"));
        return {
          handledIds: parsed.handledIds && typeof parsed.handledIds === "object" ? parsed.handledIds : {},
          pending: Array.isArray(parsed.pending) ? parsed.pending : [],
        };
      }
    } catch {
      // ignore corrupted file
    }
    return { handledIds: {}, pending: [] };
  }

  private saveState(): void {
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    const tmp = `${this.storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), "utf8");
    fs.renameSync(tmp, this.storePath);
  }
}
