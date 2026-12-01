import { escapeHtml } from "../api.js";

export function renderGitDiff(gitDiff) {
  if (!gitDiff || !gitDiff.isGitRepo) {
    return `<div class="empty-state">当前工作区未检测到 Git 仓库</div>`;
  }
  if (!gitDiff.files || gitDiff.files.length === 0) {
    return `<div class="empty-state">工作区干净（分支 <span class="mono">${escapeHtml(gitDiff.branch || "HEAD")}</span> 无未提交变更）</div>`;
  }

  const summary = `
    <div class="btn-group" style="margin-bottom:10px;">
      <span class="chip chip-blue mono">${escapeHtml(gitDiff.branch || "HEAD")}</span>
      <span class="chip tabular">${gitDiff.totalFiles} 个文件</span>
      <span class="chip chip-green tabular">+${gitDiff.totalAdditions}</span>
      <span class="chip chip-red tabular">-${gitDiff.totalDeletions}</span>
      ${gitDiff.truncated ? `<span class="chip chip-amber">已截断展示</span>` : ""}
    </div>
  `;

  const filesHtml = gitDiff.files
    .map((f) => {
      const lines = String(f.patchExcerpt || "")
        .split("\n")
        .map((line) => {
          let cls = "diff-line";
          if (line.startsWith("+") && !line.startsWith("+++")) cls += " add";
          else if (line.startsWith("-") && !line.startsWith("---")) cls += " del";
          else if (line.startsWith("@@")) cls += " hunk";
          return `<div class="${cls}">${escapeHtml(line)}</div>`;
        })
        .join("");
      return `
        <div class="diff-file">
          <div class="diff-file-header">
            <span><strong>[${escapeHtml(f.status)}]</strong> ${escapeHtml(f.path)}</span>
            <span class="tabular"><span style="color:var(--green)">+${f.additions}</span> <span style="color:var(--red)">-${f.deletions}</span></span>
          </div>
          <div class="diff-code">${lines || `<div class="diff-line muted">(无文本补丁)</div>`}</div>
        </div>
      `;
    })
    .join("");

  return summary + filesHtml;
}
