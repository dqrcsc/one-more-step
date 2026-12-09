import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDefaultMailLlmInvoker, type MailLlmInvoker } from "../mail/mail-triage.js";

export interface DriveRadarConfig {
  enabled: boolean;
  scheduleTime: string; // HH:MM local time, default "09:00"
  watchPaths: string[]; // Absolute paths; empty => auto-discover GoogleDrive-*/我的云端硬盘/小君协作
  recentHours: number; // Default 24
  maxNewItemsPerPush: number; // Default 4
  ignoreDirNames: string[];
}

export const DEFAULT_DRIVE_RADAR_CONFIG: DriveRadarConfig = {
  enabled: true,
  scheduleTime: "09:00",
  watchPaths: [],
  recentHours: 24,
  maxNewItemsPerPush: 4,
  ignoreDirNames: [".git", ".Trash", "node_modules", "90_试跑归档", ".Encrypted"],
};

export interface DriveDocEntry {
  key: string; // relPath
  absPath: string;
  relPath: string;
  folderName: string;
  fileName: string;
  ext: string;
  sizeBytes: number;
  mtimeMs: number;
  title: string;
  excerpt: string;
  isPdfMetaOnly?: boolean;
}

export interface DriveIndexPaperEntry {
  key: string; // index:<relPath>#<id>
  indexRelPath: string;
  collectionTitle: string;
  paperId: string;
  title: string;
  sectionTitleZh: string;
  authors: string;
  readingLevel: string;
  theme: string;
  arxivId: string;
  officialUrl: string;
  readingOrderRank: number;
  deepReadSnippet: string;
  mtimeMs: number;
}

export interface DriveScanInventory {
  rootPaths: string[];
  docs: DriveDocEntry[];
  indexPapers: DriveIndexPaperEntry[];
  scannedAtMs: number;
}

export interface DriveRadarItem {
  key: string;
  kind: "new_doc" | "evergreen_paper" | "evergreen_doc";
  title: string;
  folder: string;
  relPath: string;
  summary: string;
  whyWatch: string;
  url?: string;
  mtimeMs: number;
}

export interface DriveDailyDigest {
  ok: boolean;
  dateKey: string;
  mode: "new_updates" | "evergreen_pick" | "empty";
  title: string;
  subtitle: string;
  items: DriveRadarItem[];
  markdown: string;
  spokenSummary: string;
  curatedBy: "llm" | "heuristic";
  rootPaths: string[];
  error?: string;
}

export interface DriveSearchHit {
  key: string;
  kind: "doc" | "index_paper";
  title: string;
  folder: string;
  relPath: string;
  snippet: string;
  url?: string;
  score: number;
}

interface DriveRadarState {
  pushedFiles: Record<string, number>; // relPath -> mtimeMs
  pushedPaperKeys: Record<string, number>; // paperKey -> pushedAtMs
  pushedDocKeys: Record<string, number>; // docKey -> pushedAtMs
  lastDailyDateKey: string | null;
  lastDailyTitle: string | null;
}

const MAX_TEXT_READ_BYTES = 24 * 1024;
const MAX_JSON_READ_BYTES = 256 * 1024;
const MAX_WALK_DEPTH = 5;

function localDateKey(nowMs = Date.now()): string {
  const d = new Date(nowMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function readFilePrefixUtf8(filePath: string, maxBytes: number): string {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    if (bytesRead <= 0) return "";
    return buf.subarray(0, bytesRead).toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

function extractMarkdownTitleAndSnippet(raw: string, fallbackName: string): { title: string; snippet: string } {
  const lines = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim());
  let title = "";
  const bodyLines: string[] = [];
  for (const line of lines) {
    if (!line) continue;
    if (!title && line.startsWith("#")) {
      title = line.replace(/^#+\s*/, "").trim();
      continue;
    }
    if (line.startsWith("---") || line.startsWith("```")) continue;
    bodyLines.push(line);
    if (bodyLines.join("\n").length >= 900) break;
  }
  return {
    title: title || fallbackName.replace(/\.[^.]+$/, ""),
    snippet: bodyLines.join("\n").slice(0, 900),
  };
}

function extractMarkdownHighlights(raw: string, maxLines = 6): string[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#{2,3}\s+/.test(line)) {
      const clean = line.replace(/^#+\s*/, "").trim();
      if (clean && !/扫描范围|归档|目录/.test(clean)) {
        out.push(clean);
      }
    }
    if (out.length >= maxLines) break;
  }
  return out;
}

function findDeepReadSection(deepReadText: string, paperId: string, sectionZh: string, titleEn: string): string {
  if (!deepReadText) return "";
  const lines = deepReadText.replace(/\r\n/g, "\n").split("\n");
  const normalizedId = paperId.replace(/^0+/, "");
  const needles = [
    sectionZh.trim(),
    titleEn.slice(0, 32).trim(),
    `${paperId}.`,
    `${paperId} `,
    `${normalizedId}.`,
  ].filter((n) => n.length >= 2);

  let startIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!/^#{1,4}\s+/.test(line)) continue;
    if (needles.some((needle) => line.toLowerCase().includes(needle.toLowerCase()))) {
      startIdx = i + 1;
      break;
    }
  }
  if (startIdx < 0) return "";
  const collected: string[] = [];
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (/^#{1,3}\s+/.test(line) && collected.length > 0) break;
    if (!line) continue;
    collected.push(line);
    if (collected.join("\n").length >= 420) break;
  }
  return collected.join("\n").slice(0, 420);
}

export function discoverDefaultGoogleDriveWatchPaths(userHome = os.homedir()): string[] {
  const cloudStorageDir = path.join(userHome, "Library", "CloudStorage");
  if (!fs.existsSync(cloudStorageDir)) return [];
  const discovered: string[] = [];
  try {
    const entries = fs.readdirSync(cloudStorageDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith("GoogleDrive-")) continue;
      const base = path.join(cloudStorageDir, entry.name);
      const candidates = [
        path.join(base, "我的云端硬盘", "小君协作"),
        path.join(base, "My Drive", "小君协作"),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          discovered.push(candidate);
          break;
        }
      }
    }
  } catch {}
  return discovered;
}

export class GoogleDriveRadarService {
  private readonly homeDir: string;
  private readonly radarDir: string;
  private readonly configPath: string;
  private readonly statePath: string;
  private readonly llmInvoker: MailLlmInvoker;
  private readonly overrideWatchPaths?: string[];

  constructor(opts: {
    homeDir: string;
    watchPaths?: string[];
    llmInvoker?: MailLlmInvoker;
  }) {
    this.homeDir = path.resolve(opts.homeDir);
    this.radarDir = path.join(this.homeDir, "radar");
    fs.mkdirSync(this.radarDir, { recursive: true, mode: 0o700 });
    this.configPath = path.join(this.radarDir, "drive-radar-config.json");
    this.statePath = path.join(this.radarDir, "drive-radar-state.json");
    this.llmInvoker = opts.llmInvoker || createDefaultMailLlmInvoker(this.homeDir);
    this.overrideWatchPaths = opts.watchPaths;
  }

  public getConfig(): DriveRadarConfig {
    let saved: Partial<DriveRadarConfig> = {};
    try {
      if (fs.existsSync(this.configPath)) {
        saved = JSON.parse(fs.readFileSync(this.configPath, "utf8"));
      }
    } catch {}
    const watchPaths =
      this.overrideWatchPaths && this.overrideWatchPaths.length > 0
        ? this.overrideWatchPaths
        : Array.isArray(saved.watchPaths) && saved.watchPaths.length > 0
          ? saved.watchPaths.map(String)
          : discoverDefaultGoogleDriveWatchPaths();

    return {
      ...DEFAULT_DRIVE_RADAR_CONFIG,
      ...saved,
      watchPaths,
      ignoreDirNames: Array.isArray(saved.ignoreDirNames)
        ? saved.ignoreDirNames.map(String)
        : DEFAULT_DRIVE_RADAR_CONFIG.ignoreDirNames,
    };
  }

  public updateConfig(patch: Partial<DriveRadarConfig>): DriveRadarConfig {
    const current = this.getConfig();
    const next: DriveRadarConfig = {
      ...current,
      ...patch,
      watchPaths: patch.watchPaths ? patch.watchPaths.map(String) : current.watchPaths,
      ignoreDirNames: patch.ignoreDirNames ? patch.ignoreDirNames.map(String) : current.ignoreDirNames,
    };
    fs.writeFileSync(this.configPath, JSON.stringify(next, null, 2), { mode: 0o600 });
    return next;
  }

  private loadState(): DriveRadarState {
    try {
      if (fs.existsSync(this.statePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.statePath, "utf8"));
        return {
          pushedFiles: parsed?.pushedFiles && typeof parsed.pushedFiles === "object" ? parsed.pushedFiles : {},
          pushedPaperKeys:
            parsed?.pushedPaperKeys && typeof parsed.pushedPaperKeys === "object" ? parsed.pushedPaperKeys : {},
          pushedDocKeys: parsed?.pushedDocKeys && typeof parsed.pushedDocKeys === "object" ? parsed.pushedDocKeys : {},
          lastDailyDateKey: typeof parsed?.lastDailyDateKey === "string" ? parsed.lastDailyDateKey : null,
          lastDailyTitle: typeof parsed?.lastDailyTitle === "string" ? parsed.lastDailyTitle : null,
        };
      }
    } catch {}
    return {
      pushedFiles: {},
      pushedPaperKeys: {},
      pushedDocKeys: {},
      lastDailyDateKey: null,
      lastDailyTitle: null,
    };
  }

  private saveState(state: DriveRadarState): void {
    fs.writeFileSync(this.statePath, JSON.stringify(state, null, 2), { mode: 0o600 });
  }

  public scanInventory(nowMs = Date.now()): DriveScanInventory {
    const cfg = this.getConfig();
    const existingRoots = cfg.watchPaths.filter((p) => {
      try {
        return fs.existsSync(p) && fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    });

    const docs: DriveDocEntry[] = [];
    const indexPapers: DriveIndexPaperEntry[] = [];
    const ignoreSet = new Set(cfg.ignoreDirNames);

    const walk = (rootDir: string, rootLabel: string, currentDir: string, depth: number) => {
      if (depth > MAX_WALK_DEPTH) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(currentDir, { withFileTypes: true });
      } catch {
        return;
      }

      const mdNamesInDir = new Set(
        entries
          .filter((e) => e.isFile() && /\.(md|txt)$/i.test(e.name))
          .map((e) => e.name.replace(/\.[^.]+$/, "").toLowerCase())
      );

      // Load sibling deep-read markdown if present in this directory (for enriching JSON indices)
      let siblingDeepRead = "";
      const deepReadCandidate = entries.find(
        (e) => e.isFile() && /\.md$/i.test(e.name) && /(深读|逐篇|精读|notes|summary)/i.test(e.name)
      );
      if (deepReadCandidate) {
        siblingDeepRead = readFilePrefixUtf8(path.join(currentDir, deepReadCandidate.name), 48 * 1024);
      }

      for (const entry of entries) {
        if (entry.name.startsWith(".") || ignoreSet.has(entry.name)) continue;
        const absPath = path.join(currentDir, entry.name);
        if (entry.isDirectory()) {
          walk(rootDir, rootLabel, absPath, depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;

        let stat: fs.Stats;
        try {
          stat = fs.statSync(absPath);
        } catch {
          continue;
        }

        const relInsideRoot = path.relative(rootDir, absPath);
        const relPath = `${rootLabel}/${relInsideRoot}`;
        const ext = path.extname(entry.name).toLowerCase();
        const folderName = path.basename(currentDir);

        if (ext === ".md" || ext === ".txt") {
          // Skip tiny scratch test files
          if (stat.size < 40 && /测试|test/i.test(entry.name)) continue;
          const raw = readFilePrefixUtf8(absPath, MAX_TEXT_READ_BYTES);
          const { title, snippet } = extractMarkdownTitleAndSnippet(raw, entry.name);
          docs.push({
            key: relPath,
            absPath,
            relPath,
            folderName,
            fileName: entry.name,
            ext,
            sizeBytes: stat.size,
            mtimeMs: stat.mtimeMs,
            title,
            excerpt: snippet,
          });
        } else if (ext === ".json") {
          const rawJson = readFilePrefixUtf8(absPath, MAX_JSON_READ_BYTES);
          try {
            const parsed = JSON.parse(rawJson);
            const papers = Array.isArray(parsed?.papers) ? parsed.papers : [];
            if (papers.length > 0) {
              const orderList: string[] = Array.isArray(parsed?.reading_order)
                ? parsed.reading_order.map((x: unknown) => String(x))
                : [];
              const collectionTitle = String(parsed?.title || folderName);
              papers.forEach((p: any, idx: number) => {
                const paperId = String(p?.id || idx + 1);
                const title = String(p?.title || "").trim();
                const sectionTitleZh = String(p?.section_title_zh || p?.title_zh || title).trim();
                if (!title && !sectionTitleZh) return;
                const orderIdx = orderList.indexOf(paperId);
                const rank = orderIdx >= 0 ? orderIdx : 1000 + idx;
                const deepSnippet = findDeepReadSection(siblingDeepRead, paperId, sectionTitleZh, title);
                indexPapers.push({
                  key: `index:${relPath}#${paperId}`,
                  indexRelPath: relPath,
                  collectionTitle,
                  paperId,
                  title: title || sectionTitleZh,
                  sectionTitleZh: sectionTitleZh || title,
                  authors: String(p?.authors || ""),
                  readingLevel: String(p?.reading_level || ""),
                  theme: String(p?.theme || ""),
                  arxivId: String(p?.arxiv_id || ""),
                  officialUrl: String(p?.official_url || p?.url || ""),
                  readingOrderRank: rank,
                  deepReadSnippet: deepSnippet,
                  mtimeMs: stat.mtimeMs,
                });
              });
            }
          } catch {}
        } else if (ext === ".pdf") {
          // NEVER read PDF bytes to avoid macOS CloudStorage hydration stalls.
          const stem = entry.name.replace(/\.pdf$/i, "").toLowerCase();
          if (mdNamesInDir.has(stem)) continue;
          docs.push({
            key: relPath,
            absPath,
            relPath,
            folderName,
            fileName: entry.name,
            ext,
            sizeBytes: stat.size,
            mtimeMs: stat.mtimeMs,
            title: entry.name.replace(/\.pdf$/i, ""),
            excerpt: `位于「${folderName}」目录下的 PDF 文献（未自动下载全文，可在对话中要求进一步检索或解读）。`,
            isPdfMetaOnly: true,
          });
        }
      }
    };

    for (const root of existingRoots) {
      walk(root, path.basename(root), root, 0);
    }

    docs.sort((a, b) => b.mtimeMs - a.mtimeMs);
    indexPapers.sort((a, b) => a.readingOrderRank - b.readingOrderRank);

    return {
      rootPaths: existingRoots,
      docs,
      indexPapers,
      scannedAtMs: nowMs,
    };
  }

  public search(query: string, limit = 6): DriveSearchHit[] {
    const clean = String(query || "").trim();
    if (!clean) return [];
    const tokens = clean
      .toLowerCase()
      .split(/[\s,，、；;:/|]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);
    const terms = tokens.length > 0 ? tokens : [clean.toLowerCase()];

    const inv = this.scanInventory();
    const hits: DriveSearchHit[] = [];

    for (const paper of inv.indexPapers) {
      const hay = `${paper.sectionTitleZh} ${paper.title} ${paper.theme} ${paper.authors} ${paper.collectionTitle} ${paper.deepReadSnippet}`.toLowerCase();
      let score = 0;
      for (const t of terms) {
        if (paper.sectionTitleZh.toLowerCase().includes(t) || paper.title.toLowerCase().includes(t)) score += 4;
        else if (hay.includes(t)) score += 2;
      }
      if (score > 0) {
        hits.push({
          key: paper.key,
          kind: "index_paper",
          title: `${paper.sectionTitleZh}${paper.title && paper.title !== paper.sectionTitleZh ? ` (${paper.title})` : ""}`,
          folder: paper.collectionTitle,
          relPath: paper.indexRelPath,
          snippet:
            paper.deepReadSnippet ||
            `${paper.theme ? `[${paper.theme}] ` : ""}${paper.authors ? `作者：${paper.authors}` : ""}`.trim(),
          url: paper.officialUrl || undefined,
          score,
        });
      }
    }

    for (const doc of inv.docs) {
      const hay = `${doc.title} ${doc.folderName} ${doc.relPath} ${doc.excerpt}`.toLowerCase();
      let score = 0;
      for (const t of terms) {
        if (doc.title.toLowerCase().includes(t)) score += 4;
        else if (doc.folderName.toLowerCase().includes(t)) score += 2;
        else if (hay.includes(t)) score += 1;
      }
      if (score > 0) {
        hits.push({
          key: doc.key,
          kind: "doc",
          title: doc.title,
          folder: doc.folderName,
          relPath: doc.relPath,
          snippet: doc.excerpt.slice(0, 260),
          score,
        });
      }
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, Math.max(1, limit));
  }

  public getSnapshotSummary(): {
    ok: boolean;
    rootPaths: string[];
    totalDocs: number;
    totalIndexPapers: number;
    lastDailyDateKey: string | null;
    recentTitles: string[];
  } {
    const inv = this.scanInventory();
    const state = this.loadState();
    const recentTitles = [
      ...inv.docs.filter((d) => !d.isPdfMetaOnly).slice(0, 5).map((d) => `${d.folderName}: ${d.title}`),
      ...inv.indexPapers.slice(0, 4).map((p) => `${p.collectionTitle}: ${p.sectionTitleZh}`),
    ].slice(0, 8);
    return {
      ok: inv.rootPaths.length > 0,
      rootPaths: inv.rootPaths,
      totalDocs: inv.docs.length,
      totalIndexPapers: inv.indexPapers.length,
      lastDailyDateKey: state.lastDailyDateKey,
      recentTitles,
    };
  }

  public async buildDailyPush(opts?: {
    nowMs?: number;
    forceEvergreenNext?: boolean;
    dryRun?: boolean;
  }): Promise<DriveDailyDigest> {
    const nowMs = opts?.nowMs ?? Date.now();
    const dateKey = localDateKey(nowMs);
    const cfg = this.getConfig();
    const inv = this.scanInventory(nowMs);

    if (inv.rootPaths.length === 0) {
      return {
        ok: false,
        dateKey,
        mode: "empty",
        title: "Google Drive 知识库未就绪",
        subtitle: "未检测到本地云端硬盘目录",
        items: [],
        markdown: "当前未检测到本机挂载的 Google Drive 目录（默认监听 `我的云端硬盘/小君协作`）。请确认 Google Drive 桌面端已登录同步，或在配置中指定监控路径。",
        spokenSummary: "暂时没有检测到你电脑上的 Google Drive 同步目录，确认登录同步后我就可以每天帮你整理推送。",
        curatedBy: "heuristic",
        rootPaths: [],
        error: "drive_root_not_found",
      };
    }

    const state = this.loadState();
    const cutoffMs = nowMs - cfg.recentHours * 3600 * 1000;

    // Mode A: Prioritize newly added or modified non-PDF docs within recentHours that haven't been pushed at this mtime
    const freshDocs = opts?.forceEvergreenNext
      ? []
      : inv.docs
          .filter((d) => !d.isPdfMetaOnly)
          .filter((d) => d.mtimeMs >= cutoffMs)
          .filter((d) => (state.pushedFiles[d.relPath] || 0) < Math.floor(d.mtimeMs))
          .slice(0, cfg.maxNewItemsPerPush);

    if (freshDocs.length > 0) {
      const items: DriveRadarItem[] = freshDocs.map((doc) => {
        const highlights = extractMarkdownHighlights(doc.excerpt, 4);
        const summary =
          highlights.length > 0
            ? `包含要点：${highlights.join("；")}`
            : doc.excerpt.replace(/\s+/g, " ").slice(0, 180);
        return {
          key: doc.key,
          kind: "new_doc",
          title: doc.title,
          folder: doc.folderName,
          relPath: doc.relPath,
          summary,
          whyWatch: `过去 ${cfg.recentHours} 小时内新增/更新于「${doc.folderName}」`,
          mtimeMs: doc.mtimeMs,
        };
      });

      const polished = await this.synthesizeDigestWithLlm("new_updates", dateKey, items, freshDocs.map((d) => d.excerpt));
      if (!opts?.dryRun) {
        for (const doc of freshDocs) {
          state.pushedFiles[doc.relPath] = Math.floor(doc.mtimeMs);
          state.pushedDocKeys[doc.key] = nowMs;
        }
        state.lastDailyDateKey = dateKey;
        state.lastDailyTitle = polished.title;
        this.saveState(state);
      }
      return {
        ok: true,
        dateKey,
        mode: "new_updates",
        title: polished.title,
        subtitle: `今日新增 ${items.length} 份调研 · Google Drive`,
        items,
        markdown: polished.markdown,
        spokenSummary: polished.spokenSummary,
        curatedBy: polished.curatedBy,
        rootPaths: inv.rootPaths,
      };
    }

    // Mode B: Evergreen fallback (unpushed JSON index paper in reading_order first, then unpushed markdown doc)
    let pickedPaper = inv.indexPapers.find((p) => !state.pushedPaperKeys[p.key]);
    let pickedDoc = !pickedPaper
      ? inv.docs.find((d) => !d.isPdfMetaOnly && !state.pushedDocKeys[d.key])
      : undefined;

    // If everything was pushed once, wrap around cleanly using oldest pushed timestamp
    if (!pickedPaper && !pickedDoc) {
      if (inv.indexPapers.length > 0) {
        pickedPaper = [...inv.indexPapers].sort(
          (a, b) => (state.pushedPaperKeys[a.key] || 0) - (state.pushedPaperKeys[b.key] || 0)
        )[0];
      } else if (inv.docs.length > 0) {
        pickedDoc = inv.docs.find((d) => !d.isPdfMetaOnly) || inv.docs[0];
      }
    }

    if (pickedPaper) {
      const item: DriveRadarItem = {
        key: pickedPaper.key,
        kind: "evergreen_paper",
        title: `${pickedPaper.sectionTitleZh}${pickedPaper.title && pickedPaper.title !== pickedPaper.sectionTitleZh ? ` — ${pickedPaper.title}` : ""}`,
        folder: pickedPaper.collectionTitle,
        relPath: pickedPaper.indexRelPath,
        summary:
          pickedPaper.deepReadSnippet ||
          `${pickedPaper.theme ? `主题：${pickedPaper.theme}；` : ""}${pickedPaper.readingLevel ? `难度：${pickedPaper.readingLevel}；` : ""}${pickedPaper.authors ? `作者：${pickedPaper.authors}` : ""}`,
        whyWatch: `来自「${pickedPaper.collectionTitle}」推荐阅读序（#${pickedPaper.paperId}，${pickedPaper.readingLevel || "专题精读"}）`,
        url: pickedPaper.officialUrl || undefined,
        mtimeMs: pickedPaper.mtimeMs,
      };
      const polished = await this.synthesizeDigestWithLlm("evergreen_pick", dateKey, [item], [pickedPaper.deepReadSnippet || item.summary]);
      if (!opts?.dryRun) {
        state.pushedPaperKeys[pickedPaper.key] = nowMs;
        state.lastDailyDateKey = dateKey;
        state.lastDailyTitle = polished.title;
        this.saveState(state);
      }
      return {
        ok: true,
        dateKey,
        mode: "evergreen_pick",
        title: polished.title,
        subtitle: `每日专题精读 · ${pickedPaper.collectionTitle}`,
        items: [item],
        markdown: polished.markdown,
        spokenSummary: polished.spokenSummary,
        curatedBy: polished.curatedBy,
        rootPaths: inv.rootPaths,
      };
    }

    if (pickedDoc) {
      const item: DriveRadarItem = {
        key: pickedDoc.key,
        kind: "evergreen_doc",
        title: pickedDoc.title,
        folder: pickedDoc.folderName,
        relPath: pickedDoc.relPath,
        summary: pickedDoc.excerpt.replace(/\s+/g, " ").slice(0, 260),
        whyWatch: `来自「${pickedDoc.folderName}」的存量调研笔记，今天适合抽 5 分钟消化`,
        mtimeMs: pickedDoc.mtimeMs,
      };
      const polished = await this.synthesizeDigestWithLlm("evergreen_pick", dateKey, [item], [pickedDoc.excerpt]);
      if (!opts?.dryRun) {
        state.pushedDocKeys[pickedDoc.key] = nowMs;
        state.lastDailyDateKey = dateKey;
        state.lastDailyTitle = polished.title;
        this.saveState(state);
      }
      return {
        ok: true,
        dateKey,
        mode: "evergreen_pick",
        title: polished.title,
        subtitle: `每日存量精读 · ${pickedDoc.folderName}`,
        items: [item],
        markdown: polished.markdown,
        spokenSummary: polished.spokenSummary,
        curatedBy: polished.curatedBy,
        rootPaths: inv.rootPaths,
      };
    }

    return {
      ok: true,
      dateKey,
      mode: "empty",
      title: "Google Drive 暂无可推送内容",
      subtitle: "监控目录下暂无文档",
      items: [],
      markdown: "监控的 Google Drive 目录下目前还没有可读的 Markdown/索引文件。",
      spokenSummary: "监控的 Google Drive 目录下目前还没有可推送的调研文档。",
      curatedBy: "heuristic",
      rootPaths: inv.rootPaths,
    };
  }

  private async synthesizeDigestWithLlm(
    mode: "new_updates" | "evergreen_pick",
    dateKey: string,
    items: DriveRadarItem[],
    rawExcerpts: string[]
  ): Promise<{ title: string; markdown: string; spokenSummary: string; curatedBy: "llm" | "heuristic" }> {
    const fallbackTitle =
      mode === "new_updates"
        ? `📚 Drive 今日新增调研（${items.length} 份）`
        : `📖 每日精读：${items[0]!.title.slice(0, 32)}`;

    const fallbackMarkdown =
      mode === "new_updates"
        ? [
            `我刚巡检了你的 Google Drive，过去 24 小时有 **${items.length} 份新调研/简报** 值得一看：`,
            "",
            ...items.map(
              (it, idx) =>
                `**${idx + 1}. ${it.title}**（${it.folder}）\n- ${it.summary}\n- 路径：\`${it.relPath}\``
            ),
            "",
            "想先深聊哪一篇？点下方按钮，或直接回复我。",
          ].join("\n")
        : [
            `今天 Google Drive 暂无新增文件，我从你的存量专题里挑了一篇还没看过的精读给你：`,
            "",
            `**${items[0]!.title}**`,
            `- 来源：${items[0]!.whyWatch}`,
            `- 核心要点：${items[0]!.summary}`,
            items[0]!.url ? `- 原文链接：${items[0]!.url}` : `- 文件位置：\`${items[0]!.relPath}\``,
            "",
            "需要我展开讲核心思路、拆解实操启发，还是换一篇？",
          ].join("\n");

    const fallbackSpoken =
      mode === "new_updates"
        ? `你的 Google Drive 过去一天更新了${items.length}份调研，重点是${items[0]!.title}。`
        : `今天为你挑了一篇 Drive 存量精读：${items[0]!.title}，来自${items[0]!.folder}。`;

    try {
      const prompt = [
        `你是用户的随身首席参谋，正在把 Google Drive 中的研究素材整理成一条精简、有洞察的中文对话推送（日期 ${dateKey}，模式 ${mode}）。`,
        "请只输出严格 JSON：{\"title\":\"不超过24字标题\",\"markdown\":\"180-320字自然对话风格Markdown摘要，突出核心结论与为什么值得关注，结尾带一句自然提问\",\"spokenSummary\":\"不超过70字口语摘要\"}",
        "素材：",
        JSON.stringify(
          items.map((it, idx) => ({
            title: it.title,
            folder: it.folder,
            relPath: it.relPath,
            whyWatch: it.whyWatch,
            url: it.url || "",
            excerpt: (rawExcerpts[idx] || it.summary).slice(0, 1400),
          }))
        ),
      ].join("\n");

      const raw = await this.llmInvoker(prompt);
      if (raw) {
        const jsonMatch = /\{[\s\S]*\}/.exec(raw);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          if (typeof parsed?.markdown === "string" && parsed.markdown.trim().length >= 30) {
            return {
              title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : fallbackTitle,
              markdown: parsed.markdown.trim(),
              spokenSummary:
                typeof parsed.spokenSummary === "string" && parsed.spokenSummary.trim()
                  ? parsed.spokenSummary.trim()
                  : fallbackSpoken,
              curatedBy: "llm",
            };
          }
        }
      }
    } catch {}

    return {
      title: fallbackTitle,
      markdown: fallbackMarkdown,
      spokenSummary: fallbackSpoken,
      curatedBy: "heuristic",
    };
  }
}
