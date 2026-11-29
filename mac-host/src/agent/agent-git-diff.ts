import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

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
