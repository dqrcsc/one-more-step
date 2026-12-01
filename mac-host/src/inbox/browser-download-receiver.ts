import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CompletedFileTransfer } from "../transport/session-manager.js";

export const MAX_BROWSER_DOWNLOAD_BYTES = 25 * 1024 * 1024; // 25 MB

export interface BrowserDownloadPushPayload {
  fileName?: string;
  filename?: string;
  contentBase64?: string;
  sourceUrl?: string;
  mimeType?: string;
}

export interface BrowserDownloadSaveResult {
  ok: boolean;
  savedPath?: string;
  fileName?: string;
  sizeBytes?: number;
  sourceUrl?: string;
  mimeType?: string;
  code?:
    | "INVALID_FILENAME"
    | "EMPTY_CONTENT"
    | "INVALID_BASE64"
    | "FILE_TOO_LARGE"
    | "INVALID_STREAM"
    | "WRITE_FAILED";
  message?: string;
}

function sanitizeDownloadFileName(rawName: unknown): string | null {
  if (typeof rawName !== "string") return null;
  const trimmed = rawName.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") return null;
  // Strictly reject path traversal, path separators, and NUL bytes
  if (
    trimmed.includes("..") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\u0000")
  ) {
    return null;
  }

  // Replace filesystem-unsafe punctuation & control chars with underscore
  const cleaned = trimmed.replace(/[:*?"<>|\u0000-\u001f\u007f]/g, "_").trim();
  if (!cleaned || cleaned === "." || cleaned === ".." || cleaned.includes("..")) {
    return null;
  }

  // Keep total filename bounded while preserving extension
  if (cleaned.length <= 180) return cleaned;
  const ext = path.extname(cleaned);
  if (ext && ext.length <= 24 && ext !== cleaned) {
    const stem = cleaned.slice(0, 180 - ext.length);
    return `${stem}${ext}`;
  }
  return cleaned.slice(0, 180);
}

function atomicWriteBuffer(absPath: string, content: Buffer): void {
  const dir = path.dirname(absPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${absPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString("hex")}.tmp`;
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
 * Safely saves a file pushed from phone OmsBrowser (`mac.inbox.push_file`)
 * into `<homeDir>/inbox/browser_downloads/` (or explicit `baseDir`):
 * - Rejects path traversal / path separator filenames
 * - Rejects empty or malformed base64 payloads
 * - Enforces a strict 25 MB limit
 * - Writes atomically with collision-safe `_2`, `_3`, ... suffixes
 */
export function saveBrowserDownloadToMacInbox(
  payload: BrowserDownloadPushPayload,
  baseDir?: string
): BrowserDownloadSaveResult {
  const rawName = payload?.fileName ?? payload?.filename;
  const safeName = sanitizeDownloadFileName(rawName);
  if (!safeName) {
    return {
      ok: false,
      code: "INVALID_FILENAME",
      message: "Invalid or unsafe download filename (path traversal and separators are rejected).",
    };
  }

  const rawBase64 = typeof payload?.contentBase64 === "string" ? payload.contentBase64 : "";
  const cleanedBase64 = rawBase64.replace(/\s+/g, "");
  if (!cleanedBase64) {
    return {
      ok: false,
      code: "EMPTY_CONTENT",
      message: "contentBase64 must be non-empty.",
    };
  }

  const maxBase64Chars = Math.ceil((MAX_BROWSER_DOWNLOAD_BYTES * 4) / 3) + 64;
  if (cleanedBase64.length > maxBase64Chars) {
    return {
      ok: false,
      code: "FILE_TOO_LARGE",
      message: `Download exceeds maximum allowed size of ${MAX_BROWSER_DOWNLOAD_BYTES} bytes.`,
    };
  }

  if (cleanedBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanedBase64)) {
    return {
      ok: false,
      code: "INVALID_BASE64",
      message: "contentBase64 is not valid base64.",
    };
  }

  const buf = Buffer.from(cleanedBase64, "base64");
  if (buf.byteLength === 0) {
    return {
      ok: false,
      code: "EMPTY_CONTENT",
      message: "Decoded download payload is empty.",
    };
  }

  if (buf.byteLength > MAX_BROWSER_DOWNLOAD_BYTES) {
    return {
      ok: false,
      code: "FILE_TOO_LARGE",
      message: `Download size (${buf.byteLength} bytes) exceeds 25 MB limit.`,
    };
  }

  const targetDir = path.resolve(
    baseDir || path.join(os.homedir(), ".one_more_step", "inbox", "browser_downloads")
  );
  fs.mkdirSync(targetDir, { recursive: true });

  const extRaw = path.extname(safeName);
  const ext = extRaw && extRaw !== safeName ? extRaw : "";
  const stem = ext ? safeName.slice(0, safeName.length - ext.length) : safeName;

  let finalName = safeName;
  let finalPath = path.resolve(targetDir, finalName);
  let suffix = 2;
  while (fs.existsSync(finalPath)) {
    finalName = `${stem}_${suffix}${ext}`;
    finalPath = path.resolve(targetDir, finalName);
    suffix += 1;
  }

  if (!finalPath.startsWith(targetDir + path.sep)) {
    return {
      ok: false,
      code: "INVALID_FILENAME",
      message: "Resolved destination path escaped download directory.",
    };
  }

  try {
    atomicWriteBuffer(finalPath, buf);
  } catch (err: any) {
    return {
      ok: false,
      code: "WRITE_FAILED",
      message: err?.message || "Failed to write downloaded file.",
    };
  }

  return {
    ok: true,
    savedPath: finalPath,
    fileName: finalName,
    sizeBytes: buf.byteLength,
    ...(typeof payload?.sourceUrl === "string" && payload.sourceUrl.trim()
      ? { sourceUrl: payload.sourceUrl.trim() }
      : {}),
    ...(typeof payload?.mimeType === "string" && payload.mimeType.trim()
      ? { mimeType: payload.mimeType.trim() }
      : {}),
  };
}

/** Publish a verified stream by linking the immutable staged file into the Inbox on the same volume. */
export function commitBrowserDownloadStream(
  stream: CompletedFileTransfer | undefined,
  phoneId: string | undefined,
  sourceUrl: unknown,
  downloadsDir: string
): BrowserDownloadSaveResult & { sha256?: string; alreadySaved?: boolean } {
  if (!phoneId || !stream || stream.phoneId !== phoneId || stream.header.intentTag !== "browser_download") {
    return { ok: false, code: "INVALID_STREAM" };
  }
  const { header, sha256Actual, savedAbsPath } = stream;
  const name = sanitizeDownloadFileName(header.fileName);
  if (!name) return { ok: false, code: "INVALID_FILENAME" };
  if (header.totalBytes <= 0 || header.totalBytes > MAX_BROWSER_DOWNLOAD_BYTES) {
    return { ok: false, code: "INVALID_STREAM" };
  }
  try {
    const src = fs.statSync(savedAbsPath);
    if (src.size !== header.totalBytes) return { ok: false, code: "INVALID_STREAM" };
    fs.mkdirSync(downloadsDir, { recursive: true, mode: 0o700 });
    const ext = path.extname(name);
    const stem = ext ? name.slice(0, -ext.length) : name;
    for (let n = 1; ; n++) {
      const fileName = n === 1 ? name : `${stem}_${n}${ext}`;
      const savedPath = path.join(downloadsDir, fileName);
      let alreadySaved = false;
      try {
        fs.linkSync(savedAbsPath, savedPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        const existing = fs.lstatSync(savedPath);
        if (existing.ino !== src.ino || existing.dev !== src.dev) continue;
        alreadySaved = true;
      }
      if (savedAbsPath !== savedPath) {
        // The verified source and Inbox are under the same OMS home. Keep just the published name.
        fs.unlinkSync(savedAbsPath);
        stream.savedAbsPath = savedPath;
      }
      return { ok: true, savedPath, fileName, sizeBytes: src.size, sha256: sha256Actual,
        mimeType: header.mimeType, ...(typeof sourceUrl === "string" && sourceUrl ? { sourceUrl } : {}), alreadySaved };
    }
  } catch (err) {
    return { ok: false, code: "WRITE_FAILED", message: String(err) };
  }
}
