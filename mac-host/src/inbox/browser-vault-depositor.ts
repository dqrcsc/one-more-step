import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import type { StoredInboxFile } from "./inbox-manager.js";

export interface BrowserVaultManifestV1 {
  schema: "oms_browser_vault_v1";
  approvedByUser: boolean;
  captureId: string;
  sourceKind: "ARTICLE" | "PAPER" | "VIDEO";
  canonicalUrl: string;
  title: string;
  author?: string;
  datePrefix: string; // YYYY_MM_DD
  createdDateIso: string; // YYYY-MM-DD
  englishSlug: string; // lowercase_underscore
  triage: "keep_raw" | "reference" | "process_later" | "process_now";
  processLevel: "raw" | "light";
  rawSourceFileName: string;
  companionNoteFileName?: string;
  personalThoughtSeedFileName?: string;
}

export interface BrowserVaultDepositResult {
  deposited: boolean;
  depositedRelativePaths: string[];
  skippedReason?: string;
}

const SAFE_DATE_PREFIX = /^\d{4}_\d{2}_\d{2}$/;
const SAFE_SLUG = /^[a-z0-9][a-z0-9_]{1,64}$/;

function sha256OfBuffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sanitizeSlug(raw: string): string {
  const cleaned = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 56);
  if (SAFE_SLUG.test(cleaned)) return cleaned;
  return "browser_capture_" + crypto.randomBytes(3).toString("hex");
}

function atomicWriteVaultFile(absPath: string, content: Buffer | string): void {
  const dir = path.dirname(absPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${absPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content);
  const fd = fs.openSync(tmpPath, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, absPath);
}

/**
 * Safely deposits user-approved browser captures (`oms_browser_vault_v1.json`) into the local
 * Personal Knowledge Base (`/Users/dqrcsc/entropy/thoughts` by default), strictly obeying `AGENTS.md`
 * and `01_inputs/{articles,papers,video}/instruction.md`:
 * - Never overwrites existing files with different content (auto-disambiguates `_2`, `_3`, ...);
 * - Idempotent on exact SHA-256 replay;
 * - Keeps raw material unmodified in `01_inputs/`;
 * - Places AI companion notes in `_note.md` with accurate `source_path` & `source_url`;
 * - Places personal thoughts in `03_ideas/seeds/` linked back to the source material.
 */
export function tryDepositApprovedBrowserVaultItem(
  files: StoredInboxFile[],
  vaultRootOverride?: string
): BrowserVaultDepositResult {
  const manifestFile = files.find(
    (f) => f.fileName.toLowerCase() === "oms_browser_vault_v1.json" && fs.existsSync(f.absPath)
  );
  if (!manifestFile) {
    return { deposited: false, depositedRelativePaths: [], skippedReason: "NOT_BROWSER_VAULT_PACKAGE" };
  }

  let manifest: BrowserVaultManifestV1;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile.absPath, "utf8")) as BrowserVaultManifestV1;
  } catch {
    return { deposited: false, depositedRelativePaths: [], skippedReason: "INVALID_MANIFEST_JSON" };
  }

  if (manifest.schema !== "oms_browser_vault_v1" || manifest.approvedByUser !== true) {
    return { deposited: false, depositedRelativePaths: [], skippedReason: "UNAPPROVED_OR_UNKNOWN_SCHEMA" };
  }

  const vaultRoot = path.resolve(
    vaultRootOverride || process.env.OMS_VAULT_ROOT || path.join(os.homedir(), "entropy", "thoughts")
  );
  if (!fs.existsSync(vaultRoot) || !fs.statSync(vaultRoot).isDirectory()) {
    return { deposited: false, depositedRelativePaths: [], skippedReason: "VAULT_ROOT_NOT_FOUND" };
  }

  const rawFileEntry = files.find(
    (f) => f.fileName === manifest.rawSourceFileName && fs.existsSync(f.absPath)
  );
  if (!rawFileEntry) {
    return { deposited: false, depositedRelativePaths: [], skippedReason: "RAW_SOURCE_ATTACHMENT_MISSING" };
  }

  const datePrefix = SAFE_DATE_PREFIX.test(manifest.datePrefix)
    ? manifest.datePrefix
    : new Date().toISOString().slice(0, 10).replace(/-/g, "_");
  const baseSlug = sanitizeSlug(manifest.englishSlug);

  const kind = manifest.sourceKind;
  const rawRelDir =
    kind === "PAPER"
      ? "01_inputs/papers"
      : kind === "VIDEO"
        ? "01_inputs/video"
        : "01_inputs/articles/web";
  const noteRelDir =
    kind === "PAPER"
      ? "01_inputs/papers/ai_readings"
      : kind === "VIDEO"
        ? "01_inputs/video"
        : "01_inputs/articles/web";

  const rawBuf = fs.readFileSync(rawFileEntry.absPath);
  const rawSha = sha256OfBuffer(rawBuf);

  // Resolve non-colliding stem (idempotent if exact same SHA-256 already deposited!)
  let chosenStem = `${datePrefix}_${baseSlug}`;
  let suffix = 2;
  while (true) {
    const candidateRawAbs = path.join(vaultRoot, rawRelDir, `${chosenStem}.md`);
    if (!fs.existsSync(candidateRawAbs)) {
      break;
    }
    const existingSha = sha256OfBuffer(fs.readFileSync(candidateRawAbs));
    if (existingSha === rawSha) {
      break;
    }
    chosenStem = `${datePrefix}_${baseSlug}_${suffix++}`;
  }

  const depositedRel: string[] = [];
  const finalRawRelPath = `${rawRelDir}/${chosenStem}.md`;
  const finalRawAbsPath = path.join(vaultRoot, finalRawRelPath);
  if (!fs.existsSync(finalRawAbsPath)) {
    atomicWriteVaultFile(finalRawAbsPath, rawBuf);
  }
  depositedRel.push(finalRawRelPath);

  // Deposit companion `_note.md` when requested (`triage !== "keep_raw"`)
  if (manifest.triage !== "keep_raw" && manifest.companionNoteFileName) {
    const noteEntry = files.find(
      (f) => f.fileName === manifest.companionNoteFileName && fs.existsSync(f.absPath)
    );
    if (noteEntry) {
      let noteText = fs.readFileSync(noteEntry.absPath, "utf8");
      // Ensure `source_path` in frontmatter points to the exact resolved relative raw path
      noteText = noteText.replace(
        /^source_path:\s*".*"$/m,
        `source_path: "${finalRawRelPath}"`
      );
      const finalNoteRelPath = `${noteRelDir}/${chosenStem}_note.md`;
      const finalNoteAbsPath = path.join(vaultRoot, finalNoteRelPath);
      if (!fs.existsSync(finalNoteAbsPath)) {
        atomicWriteVaultFile(finalNoteAbsPath, noteText);
      }
      depositedRel.push(finalNoteRelPath);
    }
  }

  // Deposit personal thought seed in `03_ideas/seeds/` (never mixed into raw source!)
  if (manifest.personalThoughtSeedFileName) {
    const seedEntry = files.find(
      (f) => f.fileName === manifest.personalThoughtSeedFileName && fs.existsSync(f.absPath)
    );
    if (seedEntry) {
      let seedText = fs.readFileSync(seedEntry.absPath, "utf8");
      seedText = seedText.replace(
        /^source_path:\s*".*"$/m,
        `source_path: "${finalRawRelPath}"`
      );
      const seedRelDir = "03_ideas/seeds";
      let seedStem = `${chosenStem}_seed`;
      let seedIdx = 2;
      const seedSha = sha256OfBuffer(Buffer.from(seedText, "utf8"));
      while (true) {
        const candAbs = path.join(vaultRoot, seedRelDir, `${seedStem}.md`);
        if (!fs.existsSync(candAbs)) break;
        if (sha256OfBuffer(fs.readFileSync(candAbs)) === seedSha) break;
        seedStem = `${chosenStem}_seed_${seedIdx++}`;
      }
      const finalSeedRelPath = `${seedRelDir}/${seedStem}.md`;
      const finalSeedAbsPath = path.join(vaultRoot, finalSeedRelPath);
      if (!fs.existsSync(finalSeedAbsPath)) {
        atomicWriteVaultFile(finalSeedAbsPath, seedText);
      }
      depositedRel.push(finalSeedRelPath);
    }
  }

  return {
    deposited: true,
    depositedRelativePaths: depositedRel,
  };
}

export interface BrowserVaultRpcDepositPayload {
  approvedByUser: boolean;
  captureId?: string;
  sourceKind: "ARTICLE" | "PAPER" | "VIDEO";
  canonicalUrl?: string;
  title?: string;
  author?: string;
  datePrefix?: string; // YYYY_MM_DD
  createdDateIso?: string; // YYYY-MM-DD
  englishSlug: string; // lowercase_underscore
  triage?: "keep_raw" | "reference" | "process_later" | "process_now";
  processLevel?: "raw" | "light";
  rawSourceMarkdown: string;
  companionNoteMarkdown?: string;
  personalThoughtSeedMarkdown?: string;
}

export interface VaultSearchRelatedParams {
  title?: string;
  url?: string;
  keywords?: string[];
  limit?: number;
}

export interface VaultRelatedNoteHit {
  relativePath: string;
  title: string;
  kind: "input" | "note" | "idea";
  excerpt: string;
  score: number;
}

function resolveVaultRoot(vaultRootOverride?: string): string {
  return path.resolve(
    vaultRootOverride || process.env.OMS_VAULT_ROOT || path.join(os.homedir(), "entropy", "thoughts")
  );
}

function patchFrontmatterSourcePath(markdown: string, resolvedRawRelPath: string): string {
  return markdown.replace(
    /^source_path:\s*(?:".*"|'.*'|PLACEHOLDER)\s*$/m,
    `source_path: "${resolvedRawRelPath}"`
  );
}

function resolveNonCollidingPath(
  vaultRoot: string,
  relDir: string,
  baseStem: string,
  contentSha: string
): { stem: string; relPath: string; absPath: string } {
  let stem = baseStem;
  let suffix = 2;
  while (true) {
    const relPath = `${relDir}/${stem}.md`;
    const absPath = path.join(vaultRoot, relPath);
    if (!fs.existsSync(absPath)) {
      return { stem, relPath, absPath };
    }
    const existingSha = sha256OfBuffer(fs.readFileSync(absPath));
    if (existingSha === contentSha) {
      return { stem, relPath, absPath };
    }
    stem = `${baseStem}_${suffix++}`;
  }
}

/**
 * Direct JSON RPC Vault depositor (`mac.vault.deposit`) for silent phone-to-Mac deposition
 * without temp inbox attachments or foreground Activity handoff.
 * Strictly preserves Vault invariants:
 * - Requires explicit `approvedByUser === true` and non-empty `rawSourceMarkdown`;
 * - Routes ARTICLE -> `01_inputs/articles/web/`, PAPER -> `01_inputs/papers/` (+ `ai_readings/`),
 *   VIDEO -> `01_inputs/video/`;
 * - Patches `source_path: "PLACEHOLDER"` in companion `_note.md` and `03_ideas/seeds/*_seed.md`;
 * - Idempotent on exact SHA-256 replay, auto-disambiguates `_2`, `_3`, ... on content collision.
 */
export function depositBrowserVaultPayload(
  payload: BrowserVaultRpcDepositPayload,
  vaultRootOverride?: string
): BrowserVaultDepositResult {
  if (!payload || payload.approvedByUser !== true) {
    return { deposited: false, depositedRelativePaths: [], skippedReason: "UNAPPROVED_OR_UNKNOWN_SCHEMA" };
  }
  if (typeof payload.rawSourceMarkdown !== "string" || payload.rawSourceMarkdown.trim().length === 0) {
    return { deposited: false, depositedRelativePaths: [], skippedReason: "RAW_SOURCE_MISSING" };
  }

  const vaultRoot = resolveVaultRoot(vaultRootOverride);
  if (!fs.existsSync(vaultRoot) || !fs.statSync(vaultRoot).isDirectory()) {
    return { deposited: false, depositedRelativePaths: [], skippedReason: "VAULT_ROOT_NOT_FOUND" };
  }

  const datePrefix =
    typeof payload.datePrefix === "string" && SAFE_DATE_PREFIX.test(payload.datePrefix)
      ? payload.datePrefix
      : new Date().toISOString().slice(0, 10).replace(/-/g, "_");
  const baseSlug = sanitizeSlug(payload.englishSlug || payload.title || "");

  const normalizedKind = String(payload.sourceKind || "ARTICLE").toUpperCase();
  const rawRelDir =
    normalizedKind === "PAPER"
      ? "01_inputs/papers"
      : normalizedKind === "VIDEO"
        ? "01_inputs/video"
        : "01_inputs/articles/web";
  const noteRelDir =
    normalizedKind === "PAPER"
      ? "01_inputs/papers/ai_readings"
      : normalizedKind === "VIDEO"
        ? "01_inputs/video"
        : "01_inputs/articles/web";

  const rawBuf = Buffer.from(payload.rawSourceMarkdown, "utf8");
  const rawSha = sha256OfBuffer(rawBuf);
  const resolvedRaw = resolveNonCollidingPath(vaultRoot, rawRelDir, `${datePrefix}_${baseSlug}`, rawSha);

  const depositedRel: string[] = [];
  if (!fs.existsSync(resolvedRaw.absPath)) {
    atomicWriteVaultFile(resolvedRaw.absPath, rawBuf);
  }
  depositedRel.push(resolvedRaw.relPath);

  if (
    payload.triage !== "keep_raw" &&
    typeof payload.companionNoteMarkdown === "string" &&
    payload.companionNoteMarkdown.trim().length > 0
  ) {
    const noteText = patchFrontmatterSourcePath(payload.companionNoteMarkdown, resolvedRaw.relPath);
    const noteBuf = Buffer.from(noteText, "utf8");
    const noteSha = sha256OfBuffer(noteBuf);
    const resolvedNote = resolveNonCollidingPath(
      vaultRoot,
      noteRelDir,
      `${resolvedRaw.stem}_note`,
      noteSha
    );
    if (!fs.existsSync(resolvedNote.absPath)) {
      atomicWriteVaultFile(resolvedNote.absPath, noteBuf);
    }
    depositedRel.push(resolvedNote.relPath);
  }

  if (
    typeof payload.personalThoughtSeedMarkdown === "string" &&
    payload.personalThoughtSeedMarkdown.trim().length > 0
  ) {
    const seedText = patchFrontmatterSourcePath(payload.personalThoughtSeedMarkdown, resolvedRaw.relPath);
    const seedBuf = Buffer.from(seedText, "utf8");
    const seedSha = sha256OfBuffer(seedBuf);
    const resolvedSeed = resolveNonCollidingPath(
      vaultRoot,
      "03_ideas/seeds",
      `${resolvedRaw.stem}_seed`,
      seedSha
    );
    if (!fs.existsSync(resolvedSeed.absPath)) {
      atomicWriteVaultFile(resolvedSeed.absPath, seedBuf);
    }
    depositedRel.push(resolvedSeed.relPath);
  }

  return {
    deposited: true,
    depositedRelativePaths: depositedRel,
  };
}

const IGNORED_VAULT_DIRS = new Set([
  "_system",
  ".git",
  "node_modules",
  ".obsidian",
  ".trash",
]);

const IGNORED_VAULT_FILES = new Set([
  "instruction.md",
  "agents.md",
]);

const EN_STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "about", "what",
  "how", "why", "are", "was", "were", "your", "our", "not", "but", "can", "will",
  "all", "has", "have", "been", "more", "using", "via", "http", "https", "www",
  "com", "org", "net", "html", "pdf", "new", "you", "its", "their", "they", "over",
]);

const ZH_SPLIT_RE = /[的了与和在是中对从到为及或之把被让将用于一个这那：:，,。！？!?\s（）()【】\[\]《》<>“”"'—\-·/|]+/;
const MAX_VAULT_SCAN_BYTES = 16 * 1024;
const MAX_VAULT_SCAN_FILES = 4000;

function normalizeUrlForSearch(rawUrl?: string): { full: string; base: string; arxivId: string | null } | null {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return null;
  let cleaned = trimmed;
  let arxivId: string | null = null;
  const arxivMatch = cleaned.match(/arxiv\.org\/(?:abs|pdf|html)\/(\d{4}\.\d{4,5})(?:v\d+)?/i);
  if (arxivMatch) {
    arxivId = arxivMatch[1].toLowerCase();
  }
  try {
    const parsed = new URL(cleaned);
    for (const key of Array.from(parsed.searchParams.keys())) {
      const lowerKey = key.toLowerCase();
      if (
        lowerKey.startsWith("utm_") ||
        lowerKey === "fbclid" ||
        lowerKey === "gclid" ||
        lowerKey === "spm" ||
        lowerKey === "vd_source" ||
        lowerKey === "ref"
      ) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.hash = "";
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const pathname = parsed.pathname.replace(/\/+$/, "");
    const search = parsed.searchParams.toString();
    const base = `${host}${pathname}`;
    const full = search ? `${base}?${search}` : base;
    return { full, base, arxivId };
  } catch {
    cleaned = cleaned
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("#")[0]
      .replace(/\/+$/, "");
    if (!cleaned) return null;
    const base = cleaned.split("?")[0];
    return { full: cleaned, base, arxivId };
  }
}

function extractQueryTerms(params: VaultSearchRelatedParams): {
  primary: string[];
  secondary: string[];
} {
  const primarySet = new Set<string>();
  const secondarySet = new Set<string>();

  const ingestText = (text: string, isExplicitKeyword: boolean): void => {
    const raw = String(text || "").trim();
    if (!raw) return;

    // Explicit keyword added directly if meaningful
    if (isExplicitKeyword) {
      const lower = raw.toLowerCase();
      if (lower.length >= 2 && !EN_STOP_WORDS.has(lower)) {
        primarySet.add(lower);
      }
    }

    // ASCII / English tokens
    const asciiTokens = raw.toLowerCase().match(/[a-z0-9][a-z0-9_+-]{1,}/g) || [];
    for (const tok of asciiTokens) {
      if (tok.length >= 2 && !EN_STOP_WORDS.has(tok) && !/^\d+$/.test(tok)) {
        primarySet.add(tok);
      }
    }

    // Chinese / CJK runs
    const cjkRuns = raw.match(/[\u4e00-\u9fff]+/g) || [];
    for (const run of cjkRuns) {
      const chunks = run.split(ZH_SPLIT_RE).filter((c) => c.length >= 2);
      for (const chunk of chunks) {
        if (chunk.length <= 8) {
          primarySet.add(chunk);
        }
        // Generate 2-char bigrams for resilient Chinese phrase recall
        if (chunk.length >= 3) {
          for (let i = 0; i <= chunk.length - 2 && secondarySet.size < 40; i++) {
            const bg = chunk.slice(i, i + 2);
            if (!primarySet.has(bg)) {
              secondarySet.add(bg);
            }
          }
        }
      }
    }
  };

  if (typeof params.title === "string") {
    ingestText(params.title, false);
  }
  if (Array.isArray(params.keywords)) {
    for (const kw of params.keywords) {
      if (typeof kw === "string") {
        ingestText(kw, true);
      }
    }
  }

  for (const p of primarySet) {
    secondarySet.delete(p);
  }

  return {
    primary: Array.from(primarySet).slice(0, 24),
    secondary: Array.from(secondarySet).slice(0, 24),
  };
}

function readFilePrefixUtf8(absPath: string, maxBytes: number): string {
  let fd: number | null = null;
  try {
    fd = fs.openSync(absPath, "r");
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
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

interface ParsedVaultNoteMeta {
  title: string;
  frontmatterUrls: string[];
  frontmatterTags: string;
  headings: string[];
  body: string;
  excerpt: string;
}

function parseVaultNoteMeta(content: string, fallbackFileName: string): ParsedVaultNoteMeta {
  let frontmatter = "";
  let body = content;

  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (fmMatch) {
    frontmatter = fmMatch[1];
    body = content.slice(fmMatch[0].length);
  }

  const frontmatterUrls: string[] = [];
  let frontmatterTitle = "";
  let frontmatterTags = "";

  if (frontmatter) {
    for (const line of frontmatter.split(/\r?\n/)) {
      const mUrl = line.match(/^(?:source_url|url|pdf_url)\s*:\s*["']?([^"'\s]+)["']?/i);
      if (mUrl?.[1]) frontmatterUrls.push(mUrl[1]);

      const mTitle = line.match(/^title\s*:\s*["']?(.+?)["']?\s*$/i);
      if (mTitle?.[1] && !frontmatterTitle) frontmatterTitle = mTitle[1].trim();

      const mTags = line.match(/^tags\s*:\s*(.+)$/i);
      if (mTags?.[1]) frontmatterTags += " " + mTags[1];
    }
  }

  const headings: string[] = [];
  let h1Title = "";
  for (const line of body.split(/\r?\n/)) {
    const mH = line.match(/^(#{1,3})\s+(.+?)\s*$/);
    if (mH) {
      const headingText = mH[2].replace(/[#*`]/g, "").trim();
      if (headingText) {
        headings.push(headingText);
        if (mH[1] === "#" && !h1Title) {
          h1Title = headingText;
        }
      }
    }
  }

  const title = h1Title || frontmatterTitle || fallbackFileName.replace(/\.md$/i, "");

  // Build concise plain-text excerpt from body (excluding H1)
  const excerptLines: string[] = [];
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("# ") || line === "---") continue;
    const cleaned = line
      .replace(/^#{2,6}\s+/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*_`>]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length >= 4) {
      excerptLines.push(cleaned);
      if (excerptLines.join(" ").length >= 180) break;
    }
  }
  const excerpt = excerptLines.join(" ").slice(0, 180).trim() || title;

  return {
    title,
    frontmatterUrls,
    frontmatterTags,
    headings,
    body,
    excerpt,
  };
}

/**
 * Fast local Vault related-notes search (`mac.vault.search_related`).
 * Scans `01_inputs`, `02_notes`, and `03_ideas` (ignoring `_system`, `.git`, `node_modules`,
 * `instruction.md`, `AGENTS.md`), scoring URL matches, English/Chinese title keywords, and headings.
 */
export function searchRelatedVaultNotes(
  params: VaultSearchRelatedParams,
  vaultRootOverride?: string
): VaultRelatedNoteHit[] {
  const vaultRoot = resolveVaultRoot(vaultRootOverride);
  if (!fs.existsSync(vaultRoot) || !fs.statSync(vaultRoot).isDirectory()) {
    return [];
  }

  const requestedLimit = typeof params?.limit === "number" && Number.isFinite(params.limit)
    ? Math.floor(params.limit)
    : 3;
  if (requestedLimit <= 0) {
    return [];
  }
  const limit = Math.min(20, requestedLimit);

  const normalizedQueryUrl = normalizeUrlForSearch(params?.url);
  const { primary, secondary } = extractQueryTerms(params || {});
  if (!normalizedQueryUrl && primary.length === 0 && secondary.length === 0) {
    return [];
  }

  const scanRoots: Array<{ dir: string; kind: "input" | "note" | "idea" }> = [
    { dir: "01_inputs", kind: "input" },
    { dir: "02_notes", kind: "note" },
    { dir: "03_ideas", kind: "idea" },
  ];

  const hits: VaultRelatedNoteHit[] = [];
  let scannedFiles = 0;

  const walkDir = (absDir: string, kind: "input" | "note" | "idea"): void => {
    if (scannedFiles >= MAX_VAULT_SCAN_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (scannedFiles >= MAX_VAULT_SCAN_FILES) return;
      const name = entry.name;
      const lowerName = name.toLowerCase();

      if (entry.isDirectory()) {
        if (IGNORED_VAULT_DIRS.has(lowerName) || name.startsWith(".") || name.startsWith("_")) {
          continue;
        }
        walkDir(path.join(absDir, name), kind);
        continue;
      }

      if (!entry.isFile()) continue;
      if (!lowerName.endsWith(".md") || IGNORED_VAULT_FILES.has(lowerName)) {
        continue;
      }

      scannedFiles++;
      const absPath = path.join(absDir, name);
      const relativePath = path.relative(vaultRoot, absPath).split(path.sep).join("/");
      const rawContent = readFilePrefixUtf8(absPath, MAX_VAULT_SCAN_BYTES);
      if (!rawContent) continue;

      const meta = parseVaultNoteMeta(rawContent, name);
      const titleLower = meta.title.toLowerCase();
      const headingsLower = meta.headings.join(" \n ").toLowerCase();
      const tagsAndPathLower = `${meta.frontmatterTags} ${relativePath}`.toLowerCase();
      const bodyLower = meta.body.toLowerCase();
      const fullLower = rawContent.toLowerCase();

      let score = 0;

      // 1. URL matching (strongest signal)
      if (normalizedQueryUrl) {
        let matchedUrl = false;
        for (const fmUrl of meta.frontmatterUrls) {
          const normFm = normalizeUrlForSearch(fmUrl);
          if (!normFm) continue;
          if (normFm.full === normalizedQueryUrl.full) {
            score += 120;
            matchedUrl = true;
            break;
          }
          if (normFm.base === normalizedQueryUrl.base) {
            score += 100;
            matchedUrl = true;
            break;
          }
        }
        if (!matchedUrl) {
          if (fullLower.includes(normalizedQueryUrl.full)) {
            score += 90;
            matchedUrl = true;
          } else if (
            normalizedQueryUrl.base.length >= 12 &&
            fullLower.includes(normalizedQueryUrl.base)
          ) {
            score += 75;
            matchedUrl = true;
          }
        }
        if (!matchedUrl && normalizedQueryUrl.arxivId && fullLower.includes(normalizedQueryUrl.arxivId)) {
          score += 80;
        }
      }

      // 2. Primary keyword & title-term matching
      let matchedPrimaryTerms = 0;
      for (const term of primary) {
        let termScore = 0;
        if (titleLower.includes(term)) termScore += 18;
        if (headingsLower.includes(term)) termScore += 12;
        if (tagsAndPathLower.includes(term)) termScore += 10;
        if (bodyLower.includes(term)) termScore += 4;
        if (termScore > 0) {
          matchedPrimaryTerms++;
          score += termScore;
        }
      }
      if (matchedPrimaryTerms >= 2) {
        score += (matchedPrimaryTerms - 1) * 6;
      }

      // 3. Secondary CJK bigrams for partial Chinese overlap
      for (const bg of secondary) {
        if (titleLower.includes(bg)) score += 5;
        else if (headingsLower.includes(bg)) score += 3.5;
        else if (tagsAndPathLower.includes(bg)) score += 3;
        else if (bodyLower.includes(bg)) score += 1.5;
      }

      if (score > 0) {
        hits.push({
          relativePath,
          title: meta.title,
          kind,
          excerpt: meta.excerpt,
          score: Math.round(score * 100) / 100,
        });
      }
    }
  };

  for (const root of scanRoots) {
    const absRoot = path.join(vaultRoot, root.dir);
    if (fs.existsSync(absRoot) && fs.statSync(absRoot).isDirectory()) {
      walkDir(absRoot, root.kind);
    }
  }

  hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.relativePath.localeCompare(b.relativePath);
  });

  return hits.slice(0, limit);
}
