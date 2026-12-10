import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const gitDiffCache = new Map<string, { atMs: number; summary: WorkspaceDiffSummary }>();
const GIT_DIFF_CACHE_TTL_MS = 5_000;

export interface WorkspaceFileDiff {
  path: string;
  status: "M" | "A" | "D" | "U";
  additions: number;
  deletions: number;
  patchExcerpt: string;
}

export interface WorkspaceDiffSummary {
  isGitRepo: boolean;
  branch: string;
  totalFiles: number;
  totalAdditions: number;
  totalDeletions: number;
  truncated: boolean;
  files: WorkspaceFileDiff[];
}

const MAX_PER_FILE_CHARS = 4_000;

export function inspectWorkspaceGitDiff(
  workspacePath: string,
  maxTotalChars = 48_000,
): WorkspaceDiffSummary {
  if (!workspacePath || !fs.existsSync(workspacePath)) {
    return {
      isGitRepo: false,
      branch: "",
      totalFiles: 0,
      totalAdditions: 0,
      totalDeletions: 0,
      truncated: false,
      files: [],
    };
  }

  let branch = "";
  try {
    branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: workspacePath,
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return {
      isGitRepo: false,
      branch: "",
      totalFiles: 0,
      totalAdditions: 0,
      totalDeletions: 0,
      truncated: false,
      files: [],
    };
  }

  let porcelain = "";
  try {
    porcelain = execFileSync("git", ["status", "--porcelain", "-uall"], {
      cwd: workspacePath,
      encoding: "utf8",
      timeout: 4000,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return {
      isGitRepo: true,
      branch,
      totalFiles: 0,
      totalAdditions: 0,
      totalDeletions: 0,
      truncated: false,
      files: [],
    };
  }

  const files: WorkspaceFileDiff[] = [];
  let usedChars = 0;
  let totalAdditions = 0;
  let totalDeletions = 0;
  let truncated = false;

  for (const rawLine of porcelain.split("\n")) {
    if (!rawLine.trim()) continue;
    const xy = rawLine.slice(0, 2);
    const relPath = rawLine
      .slice(3)
      .trim()
      .replace(/^"(.*)"$/, "$1");
    if (!relPath || relPath.includes("..")) continue;

    const status: "M" | "A" | "D" | "U" =
      xy === "??" ? "U" : xy.includes("D") ? "D" : xy.includes("A") ? "A" : "M";

    let patch = "";
    let add = 0;
    let del = 0;

    if (status === "U") {
      try {
        const abs = path.resolve(workspacePath, relPath);
        if (abs.startsWith(path.resolve(workspacePath) + path.sep)) {
          const stat = fs.lstatSync(abs);
          if (stat.isFile() && stat.size <= 64 * 1024) {
            const rawContent = fs.readFileSync(abs, "utf8");
            const lines = rawContent.replace(/\n$/, "").split("\n").slice(0, 80);
            add = rawContent.length === 0 ? 0 : lines.length;
            patch = rawContent.length === 0 ? "" : lines.map((l) => `+${l}`).join("\n");
          }
        }
      } catch {}
    } else {
      try {
        const rawPatch = execFileSync("git", ["diff", "HEAD", "--unified=3", "--", relPath], {
          cwd: workspacePath,
          encoding: "utf8",
          timeout: 3000,
          maxBuffer: 512 * 1024,
          stdio: ["ignore", "pipe", "ignore"],
        });
        for (const pl of rawPatch.split("\n")) {
          if (pl.startsWith("+") && !pl.startsWith("+++")) add++;
          else if (pl.startsWith("-") && !pl.startsWith("---")) del++;
        }
        patch = rawPatch;
      } catch {}
    }

    totalAdditions += add;
    totalDeletions += del;

    const remaining = maxTotalChars - usedChars;
    let excerpt = patch.slice(0, Math.min(MAX_PER_FILE_CHARS, Math.max(0, remaining)));
    if (patch.length > excerpt.length) {
      truncated = true;
      excerpt += "\n... (diff truncated)";
    }
    usedChars += excerpt.length;
    files.push({ path: relPath, status, additions: add, deletions: del, patchExcerpt: excerpt });
    if (files.length >= 40) {
      truncated = true;
      break;
    }
  }

  return {
    isGitRepo: true,
    branch,
    totalFiles: files.length,
    totalAdditions,
    totalDeletions,
    truncated,
    files,
  };
}

export async function inspectWorkspaceGitDiffAsync(
  workspacePath: string,
  maxTotalChars = 48_000,
): Promise<WorkspaceDiffSummary> {
  if (!workspacePath || !fs.existsSync(workspacePath)) {
    return {
      isGitRepo: false,
      branch: "",
      totalFiles: 0,
      totalAdditions: 0,
      totalDeletions: 0,
      truncated: false,
      files: [],
    };
  }
  const cacheKey = `${workspacePath}|${maxTotalChars}`;
  const cached = gitDiffCache.get(cacheKey);
  if (cached && Date.now() - cached.atMs < GIT_DIFF_CACHE_TTL_MS) {
    return cached.summary;
  }

  let branch = "";
  try {
    const res = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: workspacePath,
      encoding: "utf8",
      timeout: 3000,
    });
    branch = String(res.stdout || "").trim();
  } catch {
    const empty: WorkspaceDiffSummary = {
      isGitRepo: false,
      branch: "",
      totalFiles: 0,
      totalAdditions: 0,
      totalDeletions: 0,
      truncated: false,
      files: [],
    };
    gitDiffCache.set(cacheKey, { atMs: Date.now(), summary: empty });
    return empty;
  }

  let porcelain = "";
  try {
    const res = await execFileAsync("git", ["status", "--porcelain", "-uall"], {
      cwd: workspacePath,
      encoding: "utf8",
      timeout: 4000,
    });
    porcelain = String(res.stdout || "");
  } catch {
    return {
      isGitRepo: true,
      branch,
      totalFiles: 0,
      totalAdditions: 0,
      totalDeletions: 0,
      truncated: false,
      files: [],
    };
  }

  const files: WorkspaceFileDiff[] = [];
  let usedChars = 0;
  let totalAdditions = 0;
  let totalDeletions = 0;
  let truncated = false;

  const entries = porcelain
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .slice(0, 60);

  for (const rawLine of entries) {
    const xy = rawLine.slice(0, 2);
    const relPath = rawLine
      .slice(3)
      .trim()
      .replace(/^"(.*)"$/, "$1");
    if (!relPath || relPath.includes("..")) continue;

    const status: "M" | "A" | "D" | "U" =
      xy === "??" ? "U" : xy.includes("D") ? "D" : xy.includes("A") ? "A" : "M";

    let patch = "";
    let add = 0;
    let del = 0;

    if (status === "U") {
      try {
        const abs = path.resolve(workspacePath, relPath);
        if (abs.startsWith(path.resolve(workspacePath) + path.sep)) {
          const stat = await fs.promises.lstat(abs);
          if (stat.isFile() && stat.size <= 64 * 1024) {
            const rawContent = await fs.promises.readFile(abs, "utf8");
            const lines = rawContent.replace(/\n$/, "").split("\n").slice(0, 80);
            add = rawContent.length === 0 ? 0 : lines.length;
            patch = rawContent.length === 0 ? "" : lines.map((l) => `+${l}`).join("\n");
          }
        }
      } catch {}
    } else if (!truncated) {
      try {
        const res = await execFileAsync("git", ["diff", "HEAD", "--unified=3", "--", relPath], {
          cwd: workspacePath,
          encoding: "utf8",
          timeout: 3000,
          maxBuffer: 512 * 1024,
        });
        const rawPatch = String(res.stdout || "");
        for (const pl of rawPatch.split("\n")) {
          if (pl.startsWith("+") && !pl.startsWith("+++")) add++;
          else if (pl.startsWith("-") && !pl.startsWith("---")) del++;
        }
        patch = rawPatch;
      } catch {}
    }

    totalAdditions += add;
    totalDeletions += del;

    let excerpt = patch;
    if (excerpt.length > MAX_PER_FILE_CHARS) {
      excerpt = excerpt.slice(0, MAX_PER_FILE_CHARS) + "\n... (file diff truncated)";
      truncated = true;
    }
    if (usedChars + excerpt.length > maxTotalChars) {
      const remaining = Math.max(0, maxTotalChars - usedChars);
      excerpt = remaining > 120 ? excerpt.slice(0, remaining) + "\n... (total diff truncated)" : "";
      truncated = true;
    }
    usedChars += excerpt.length;
    files.push({ path: relPath, status, additions: add, deletions: del, patchExcerpt: excerpt });
  }

  const summary: WorkspaceDiffSummary = {
    isGitRepo: true,
    branch,
    totalFiles: files.length,
    totalAdditions,
    totalDeletions,
    truncated,
    files,
  };
  gitDiffCache.set(cacheKey, { atMs: Date.now(), summary });
  if (gitDiffCache.size > 32) {
    const firstKey = gitDiffCache.keys().next().value;
    if (firstKey) gitDiffCache.delete(firstKey);
  }
  return summary;
}
