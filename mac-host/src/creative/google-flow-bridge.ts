import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assembleMultiShotVideo, type VideoAssembleResult } from "./video-assembler.js";

export const GOOGLE_FLOW_URL = "https://labs.google/fx/tools/flow";

const FLOW_MEDIA_EXTS = new Set([".mp4", ".mov", ".webm", ".png", ".jpg", ".jpeg", ".webp"]);
const VIDEO_EXTS = new Set([".mp4", ".mov", ".webm"]);
const TEMP_DOWNLOAD_SUFFIXES = [".crdownload", ".part", ".tmp", ".download"];

export interface FlowPromptEntry {
  id: string;
  title: string;
  prompt: string;
  aspectRatio: string;
  mode: "video" | "image";
  source: "mac" | "phone";
  sentAtMs: number;
}

export interface FlowHarvestedAsset {
  id: string;
  fileName: string;
  kind: "video" | "image";
  localPath: string;
  sourcePath: string;
  sizeBytes: number;
  importedAtMs: number;
  promptTitle?: string;
  prompt?: string;
}

export interface FlowOpenOptions {
  prompt?: string;
  title?: string;
  aspectRatio?: string;
  mode?: "video" | "image";
  windowMode?: "app" | "tab";
  autoWatchMinutes?: number;
  source?: "mac" | "phone";
}

export interface FlowOpenResult {
  ok: boolean;
  flowUrl: string;
  windowMode: "app" | "tab";
  copiedPrompt: boolean;
  watchActive: boolean;
  watchRemainingSec: number;
  message: string;
}

export interface FlowStatusSnapshot {
  flowUrl: string;
  watchActive: boolean;
  watchExpiresAtMs: number;
  watchRemainingSec: number;
  assetsDir: string;
  downloadsDir: string;
  lastPrompt: FlowPromptEntry | null;
  recentPrompts: FlowPromptEntry[];
  assets: FlowHarvestedAsset[];
}

export interface FlowBridgeRunners {
  copyClipboard?: (text: string) => boolean;
  launchFlowWindow?: (url: string, windowMode: "app" | "tab") => { ok: boolean; detail: string };
  revealInFinder?: (filePath: string) => boolean;
}

interface PersistedFlowState {
  recentPrompts: FlowPromptEntry[];
  assets: FlowHarvestedAsset[];
}

const CHROME_BINARY = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function defaultCopyClipboard(text: string): boolean {
  try {
    const res = spawnSync("/usr/bin/pbcopy", [], {
      input: text,
      encoding: "utf8",
      timeout: 3000,
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

function defaultLaunchFlowWindow(url: string, windowMode: "app" | "tab"): { ok: boolean; detail: string } {
  try {
    if (windowMode === "app" && fs.existsSync(CHROME_BINARY)) {
      const child = spawn(CHROME_BINARY, [`--app=${url}`], {
        detached: true,
        stdio: "ignore",
      });
      child.unref();
      return { ok: true, detail: "Chrome 独立应用窗口" };
    }
    if (fs.existsSync("/Applications/Google Chrome.app")) {
      const res = spawnSync("/usr/bin/open", ["-a", "Google Chrome", url], {
        encoding: "utf8",
        timeout: 4000,
      });
      if (res.status === 0) return { ok: true, detail: "Google Chrome 标签页" };
    }
    const fallback = spawnSync("/usr/bin/open", [url], {
      encoding: "utf8",
      timeout: 4000,
    });
    return {
      ok: fallback.status === 0,
      detail: fallback.status === 0 ? "系统默认浏览器" : fallback.stderr?.trim() || "无法打开浏览器",
    };
  } catch (err: any) {
    return { ok: false, detail: err?.message || String(err) };
  }
}

function defaultRevealInFinder(filePath: string): boolean {
  try {
    const res = spawnSync("/usr/bin/open", ["-R", filePath], { timeout: 3000 });
    return res.status === 0;
  } catch {
    return false;
  }
}

export class GoogleFlowBridge {
  private readonly studioDir: string;
  private readonly assetsDir: string;
  private readonly statePath: string;
  private readonly downloadsDir: string;
  private readonly runners: Required<FlowBridgeRunners>;
  private readonly onAssetHarvested?: (asset: FlowHarvestedAsset) => void;

  private recentPrompts: FlowPromptEntry[] = [];
  private assets: FlowHarvestedAsset[] = [];
  private watchTimer: ReturnType<typeof setInterval> | null = null;
  private watchStartedAtMs = 0;
  private watchExpiresAtMs = 0;
  private pendingSizes = new Map<string, { size: number; seenAtMs: number }>();

  constructor(options: {
    homeDir: string;
    downloadsDir?: string;
    runners?: FlowBridgeRunners;
    onAssetHarvested?: (asset: FlowHarvestedAsset) => void;
  }) {
    this.studioDir = path.join(options.homeDir, "flow_studio");
    this.assetsDir = path.join(this.studioDir, "assets");
    this.statePath = path.join(this.studioDir, "state.json");
    this.downloadsDir = options.downloadsDir || path.join(os.homedir(), "Downloads");
    this.onAssetHarvested = options.onAssetHarvested;
    this.runners = {
      copyClipboard: options.runners?.copyClipboard || defaultCopyClipboard,
      launchFlowWindow: options.runners?.launchFlowWindow || defaultLaunchFlowWindow,
      revealInFinder: options.runners?.revealInFinder || defaultRevealInFinder,
    };
    fs.mkdirSync(this.assetsDir, { recursive: true });
    this.loadState();
  }

  private loadState(): void {
    try {
      if (!fs.existsSync(this.statePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.statePath, "utf8")) as Partial<PersistedFlowState>;
      if (Array.isArray(parsed.recentPrompts)) {
        this.recentPrompts = parsed.recentPrompts.slice(0, 30);
      }
      if (Array.isArray(parsed.assets)) {
        this.assets = parsed.assets.filter((a) => a && typeof a.localPath === "string" && fs.existsSync(a.localPath)).slice(0, 80);
      }
    } catch {
      // Corrupt state starts clean without disrupting daemon boot
    }
  }

  private saveState(): void {
    try {
      fs.mkdirSync(this.studioDir, { recursive: true });
      const payload: PersistedFlowState = {
        recentPrompts: this.recentPrompts.slice(0, 30),
        assets: this.assets.slice(0, 80),
      };
      const tmp = `${this.statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.statePath);
    } catch {
      // Best-effort persistence
    }
  }

  public getStatus(): FlowStatusSnapshot {
    const now = Date.now();
    const active = this.watchTimer !== null && now < this.watchExpiresAtMs;
    if (!active && this.watchTimer !== null) {
      this.stopWatch();
    }
    // Prune assets deleted externally
    const alive = this.assets.filter((a) => fs.existsSync(a.localPath));
    if (alive.length !== this.assets.length) {
      this.assets = alive;
      this.saveState();
    }
    return {
      flowUrl: GOOGLE_FLOW_URL,
      watchActive: active,
      watchExpiresAtMs: active ? this.watchExpiresAtMs : 0,
      watchRemainingSec: active ? Math.max(0, Math.ceil((this.watchExpiresAtMs - now) / 1000)) : 0,
      assetsDir: this.assetsDir,
      downloadsDir: this.downloadsDir,
      lastPrompt: this.recentPrompts[0] || null,
      recentPrompts: this.recentPrompts.slice(0, 20),
      assets: this.assets.slice(0, 60),
    };
  }

  public openFlow(options: FlowOpenOptions = {}): FlowOpenResult {
    const windowMode: "app" | "tab" = options.windowMode === "tab" ? "tab" : "app";
    const prompt = String(options.prompt || "").trim();
    const title = String(options.title || "").trim() || (prompt ? prompt.slice(0, 36) : "Google Flow 创作");
    const aspectRatio = options.aspectRatio === "9:16" ? "9:16" : "16:9";
    const mode: "video" | "image" = options.mode === "image" ? "image" : "video";
    const source: "mac" | "phone" = options.source === "phone" ? "phone" : "mac";

    let copiedPrompt = false;
    if (prompt) {
      copiedPrompt = this.runners.copyClipboard(prompt);
      const entry: FlowPromptEntry = {
        id: `fp_${crypto.randomBytes(5).toString("hex")}`,
        title,
        prompt,
        aspectRatio,
        mode,
        source,
        sentAtMs: Date.now(),
      };
      this.recentPrompts = [entry, ...this.recentPrompts.filter((p) => p.prompt !== prompt)].slice(0, 30);
      this.saveState();
    }

    const launched = this.runners.launchFlowWindow(GOOGLE_FLOW_URL, windowMode);
    const watchMinutes = typeof options.autoWatchMinutes === "number" ? options.autoWatchMinutes : 30;
    if (watchMinutes > 0) {
      this.startWatch(watchMinutes);
    }

    const st = this.getStatus();
    const msgParts = [
      launched.ok ? `已通过${launched.detail}打开 Google Flow` : `打开 Google Flow 失败: ${launched.detail}`,
    ];
    if (copiedPrompt) msgParts.push("提示词已复制到 Mac 剪贴板（直接 ⌘V 粘贴即可）");
    if (st.watchActive) msgParts.push("已开启下载目录自动回流监听");

    return {
      ok: launched.ok,
      flowUrl: GOOGLE_FLOW_URL,
      windowMode,
      copiedPrompt,
      watchActive: st.watchActive,
      watchRemainingSec: st.watchRemainingSec,
      message: msgParts.join(" · "),
    };
  }

  public startWatch(minutes = 30): FlowStatusSnapshot {
    const clampedMin = Math.max(1, Math.min(180, Math.floor(minutes)));
    const now = Date.now();
    if (this.watchTimer === null) {
      this.watchStartedAtMs = now - 5_000;
      this.pendingSizes.clear();
      this.watchTimer = setInterval(() => {
        if (Date.now() >= this.watchExpiresAtMs) {
          this.stopWatch();
          return;
        }
        this.scanDownloads({ sinceMs: this.watchStartedAtMs, requireStableSize: true });
      }, 2500);
      (this.watchTimer as any).unref?.();
    }
    this.watchExpiresAtMs = Math.max(this.watchExpiresAtMs, now + clampedMin * 60_000);
    return this.getStatus();
  }

  public stopWatch(): FlowStatusSnapshot {
    if (this.watchTimer !== null) {
      clearInterval(this.watchTimer);
      this.watchTimer = null;
    }
    this.watchExpiresAtMs = 0;
    this.pendingSizes.clear();
    return this.getStatus();
  }

  public importRecentDownloads(sinceMinutes = 30): { ok: boolean; imported: FlowHarvestedAsset[]; status: FlowStatusSnapshot } {
    const clampedMin = Math.max(1, Math.min(1440, Math.floor(sinceMinutes)));
    const imported = this.scanDownloads({
      sinceMs: Date.now() - clampedMin * 60_000,
      requireStableSize: false,
    });
    return {
      ok: true,
      imported,
      status: this.getStatus(),
    };
  }

  public scanDownloads(opts: { sinceMs: number; requireStableSize: boolean }): FlowHarvestedAsset[] {
    if (!fs.existsSync(this.downloadsDir)) return [];
    const importedNow: FlowHarvestedAsset[] = [];
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(this.downloadsDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const alreadyImportedSources = new Set(this.assets.map((a) => `${a.sourcePath}|${a.sizeBytes}`));
    const now = Date.now();

    for (const dirent of entries) {
      if (!dirent.isFile()) continue;
      const name = dirent.name;
      if (name.startsWith(".")) continue;
      const lower = name.toLowerCase();
      if (TEMP_DOWNLOAD_SUFFIXES.some((s) => lower.endsWith(s))) continue;
      const ext = path.extname(lower);
      if (!FLOW_MEDIA_EXTS.has(ext)) continue;

      const fullPath = path.join(this.downloadsDir, name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (stat.size < 4096) continue;
      if (stat.mtimeMs < opts.sinceMs) continue;

      const dedupKey = `${fullPath}|${stat.size}`;
      if (alreadyImportedSources.has(dedupKey)) continue;

      if (opts.requireStableSize) {
        const prev = this.pendingSizes.get(fullPath);
        if (!prev || prev.size !== stat.size) {
          this.pendingSizes.set(fullPath, { size: stat.size, seenAtMs: now });
          continue;
        }
        this.pendingSizes.delete(fullPath);
      }

      const id = `fa_${crypto.randomBytes(5).toString("hex")}`;
      const safeBase = name.replace(/[^\w.\-\u4e00-\u9fff]+/g, "_").slice(0, 96);
      const destPath = path.join(this.assetsDir, `${Date.now()}_${safeBase}`);
      try {
        fs.copyFileSync(fullPath, destPath);
      } catch {
        continue;
      }

      const latestPrompt = this.recentPrompts[0];
      const asset: FlowHarvestedAsset = {
        id,
        fileName: name,
        kind: VIDEO_EXTS.has(ext) ? "video" : "image",
        localPath: destPath,
        sourcePath: fullPath,
        sizeBytes: stat.size,
        importedAtMs: Date.now(),
        promptTitle: latestPrompt?.title,
        prompt: latestPrompt?.prompt,
      };
      this.assets.unshift(asset);
      alreadyImportedSources.add(dedupKey);
      importedNow.push(asset);
      try {
        this.onAssetHarvested?.(asset);
      } catch {
        // Non-fatal callback
      }
    }

    if (importedNow.length > 0) {
      this.assets = this.assets.slice(0, 80);
      this.saveState();
    }
    return importedNow;
  }

  public getAssetById(assetId: string): FlowHarvestedAsset | null {
    const found = this.assets.find((a) => a.id === assetId);
    if (!found || !fs.existsSync(found.localPath)) return null;
    try {
      const rootReal = fs.realpathSync(this.assetsDir);
      const fileReal = fs.realpathSync(found.localPath);
      if (fileReal !== rootReal && !fileReal.startsWith(rootReal + path.sep)) return null;
      return found;
    } catch {
      return null;
    }
  }

  public revealAsset(assetId: string): { ok: boolean; message: string } {
    const asset = this.getAssetById(assetId);
    if (!asset) return { ok: false, message: "素材不存在或已被移除" };
    const ok = this.runners.revealInFinder(asset.localPath);
    return { ok, message: ok ? "已在访达中定位素材" : "访达定位失败" };
  }

  public deleteAsset(assetId: string): { ok: boolean; status: FlowStatusSnapshot } {
    const idx = this.assets.findIndex((a) => a.id === assetId);
    if (idx >= 0) {
      const [removed] = this.assets.splice(idx, 1);
      try {
        const rootReal = fs.realpathSync(this.assetsDir);
        const fileReal = fs.realpathSync(removed.localPath);
        if (fileReal.startsWith(rootReal + path.sep)) {
          fs.unlinkSync(fileReal);
        }
      } catch {
        // Ignore missing file
      }
      this.saveState();
    }
    return { ok: true, status: this.getStatus() };
  }

  public async assembleAssets(options: {
    assetIds: string[];
    aspectRatio?: "16:9" | "9:16";
    transitionStyle?: "crossfade" | "fade_black" | "cut";
    title?: string;
  }): Promise<{ ok: boolean; asset?: FlowHarvestedAsset; result?: VideoAssembleResult; message: string }> {
    const selected = options.assetIds
      .map((id) => this.getAssetById(id))
      .filter((a): a is FlowHarvestedAsset => Boolean(a && a.kind === "video"));
    if (selected.length < 1) {
      return { ok: false, message: "请至少选择一个视频片段进行拼接" };
    }
    const outputFileName = `flow_assembled_${Date.now()}.mp4`;
    const outputFilePath = path.join(this.assetsDir, outputFileName);
    const result = await assembleMultiShotVideo({
      outputDir: this.assetsDir,
      outputFilePath,
      aspectRatio: options.aspectRatio === "9:16" ? "9:16" : "16:9",
      transitionStyle: options.transitionStyle || "crossfade",
      burnSubtitles: false,
      shots: selected.map((a) => ({ clipPath: a.localPath })),
    });
    const asset: FlowHarvestedAsset = {
      id: `fa_${crypto.randomBytes(5).toString("hex")}`,
      fileName: outputFileName,
      kind: "video",
      localPath: result.outputPath,
      sourcePath: result.outputPath,
      sizeBytes: result.sizeBytes,
      importedAtMs: Date.now(),
      promptTitle: options.title || `Flow 拼片 (${selected.length} 镜 · ${result.durationSec.toFixed(1)}s)`,
    };
    this.assets.unshift(asset);
    this.assets = this.assets.slice(0, 80);
    this.saveState();
    return {
      ok: true,
      asset,
      result,
      message: `已完成 ${selected.length} 镜拼接 (${result.durationSec.toFixed(1)}s)`,
    };
  }

  public dispose(): void {
    this.stopWatch();
  }
}
