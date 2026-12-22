import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

const SAFE_RASTER_IMAGE_MIMES: Record<string, string> = {
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".avif": "image/avif",
};

export interface ResolvedRelativeAsset {
  normalizedRelPath: string;
  realAbsPath: string;
  mimeType: string;
}

export function escapeReaderHtml(raw: string): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeRelativeAssetInput(rawPath: string): string | null {
  let cleaned = String(rawPath || "").trim();
  if (!cleaned) return null;
  if (cleaned.startsWith("<") && cleaned.endsWith(">")) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  const spaceTitleIdx = cleaned.search(/\s+["']/);
  if (spaceTitleIdx > 0) {
    cleaned = cleaned.slice(0, spaceTitleIdx).trim();
  }
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    // keep raw if not URI-encoded
  }
  if (
    !cleaned ||
    cleaned.includes("\0") ||
    cleaned.includes("\\") ||
    cleaned.startsWith("/") ||
    cleaned.startsWith("~") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned)
  ) {
    return null;
  }
  const normalized = path.posix.normalize(cleaned);
  if (
    !normalized ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    return null;
  }
  return normalized;
}

/**
 * Strictly resolves a relative raster image path (`assets/...`) against the parent directory
 * of a Markdown file in the Vault, rejecting path traversal, symlinks escaping `baseDir`,
 * and active content formats (e.g. `.svg`, `.html`).
 */
export function resolveMarkdownRelativeAsset(
  docPath: string | null | undefined,
  rawRelPath: string
): ResolvedRelativeAsset | null {
  if (!docPath || !existsSync(docPath)) return null;
  const normalizedRelPath = normalizeRelativeAssetInput(rawRelPath);
  if (!normalizedRelPath) return null;

  const ext = path.extname(normalizedRelPath).toLowerCase();
  const mimeType = SAFE_RASTER_IMAGE_MIMES[ext];
  if (!mimeType) return null;

  try {
    const baseDir = realpathSync(path.dirname(docPath));
    const candidate = path.resolve(baseDir, normalizedRelPath);
    if (!existsSync(candidate)) return null;
    const st = statSync(candidate);
    if (!st.isFile() || st.size <= 0 || st.size > 35 * 1024 * 1024) return null;
    const realAbsPath = realpathSync(candidate);
    const prefix = baseDir.endsWith(path.sep) ? baseDir : baseDir + path.sep;
    if (!realAbsPath.startsWith(prefix)) return null;
    return {
      normalizedRelPath,
      realAbsPath,
      mimeType,
    };
  } catch {
    return null;
  }
}

export interface ReaderRenderOptions {
  markdown: string;
  docPath?: string | null;
  articleId?: number;
  turnId?: number;
  docKind: "note" | "source" | "summary" | "turn";
  assetUrlPrefix?: string;
  stripHeaderBlock?: boolean;
}

export interface ReaderRenderOutput {
  html: string;
  resolvedImages: Record<string, string>;
}

function sanitizeSafeHttpUrl(rawUrl: string): string | null {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

function stripYamlFrontmatter(markdown: string): {
  body: string;
  frontmatter: Record<string, string>;
} {
  const normalized = String(markdown || "").replace(/\r\n/g, "\n");
  const frontmatter: Record<string, string> = {};
  if (!normalized.startsWith("---\n")) {
    return { body: normalized, frontmatter };
  }
  const endMatch = normalized.slice(4).match(/\n---(?:\n|$)/);
  if (!endMatch || endMatch.index === undefined) {
    return { body: normalized, frontmatter };
  }
  const yamlBlock = normalized.slice(4, 4 + endMatch.index);
  for (const line of yamlBlock.split("\n")) {
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.+)$/);
    if (kv) {
      frontmatter[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, "");
    }
  }
  const afterIdx = 4 + endMatch.index + endMatch[0].length;
  return {
    body: normalized.slice(afterIdx).replace(/^\n+/, ""),
    frontmatter,
  };
}

interface ExtractedTopHeader {
  body: string;
  chipsHtml: string;
}

/**
 * Compacts the verbose auto-generated top `# Title` + `- **Key**: Value` + `---` metadata block
 * in `_source.md` and `_note.md` so 300-char WeChat URLs and duplicate titles don't clutter reading.
 */
function compactVerboseTopHeader(body: string): ExtractedTopHeader {
  const lines = body.split("\n");
  let idx = 0;
  while (idx < lines.length && !lines[idx].trim()) idx++;

  if (idx >= lines.length || !/^#\s+.+$/.test(lines[idx].trim())) {
    return { body, chipsHtml: "" };
  }
  let scan = idx + 1;
  while (scan < lines.length && !lines[scan].trim()) scan++;

  const bulletLines: string[] = [];
  while (scan < lines.length) {
    const t = lines[scan].trim();
    if (/^-\s+\*\*[^*]+\*\*\s*[：:]/.test(t)) {
      bulletLines.push(t);
      scan++;
    } else if (!t && bulletLines.length > 0) {
      scan++;
      break;
    } else {
      break;
    }
  }

  while (scan < lines.length && !lines[scan].trim()) scan++;
  if (bulletLines.length === 0 || scan >= lines.length || !/^(-{3,}|\*{3,})$/.test(lines[scan].trim())) {
    return { body, chipsHtml: "" };
  }

  const chips: string[] = [];
  for (const b of bulletLines) {
    const m = b.match(/^-\s+\*\*([^*]+)\*\*\s*[：:]\s*(.+)$/);
    if (!m) continue;
    const key = m[1].trim();
    const val = m[2].trim();
    // Author & user annotation are already shown in the HUD/Web header bar
    if (key.includes("公众号") || key.includes("转发时批注")) {
      continue;
    }
    const mdLinkMatch = val.match(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/);
    if (key.includes("原始链接") || key.includes("原始材料")) {
      const safeHref = mdLinkMatch ? sanitizeSafeHttpUrl(mdLinkMatch[2]) : sanitizeSafeHttpUrl(val);
      if (safeHref) {
        chips.push(
          `<a class="wx-meta-chip wx-meta-link" href="${escapeReaderHtml(safeHref)}" target="_blank" rel="noopener noreferrer">🔗 查看微信原网页</a>`
        );
      }
      continue;
    }
    if (key.includes("发布时间")) {
      if (val && !val.includes("未知")) {
        chips.push(`<span class="wx-meta-chip">📅 发布 ${escapeReaderHtml(val)}</span>`);
      }
      continue;
    }
    if (key.includes("捕获时间")) {
      chips.push(`<span class="wx-meta-chip">📥 归档 ${escapeReaderHtml(val)}</span>`);
      continue;
    }
    if (key.includes("建议分诊")) {
      const cleanVal = val.replace(/`/g, "").trim();
      chips.push(`<span class="wx-meta-chip">🏷️ 分诊 ${escapeReaderHtml(cleanVal)}</span>`);
      continue;
    }
  }

  const remaining = lines.slice(scan + 1).join("\n").replace(/^\n+/, "");
  const chipsHtml =
    chips.length > 0 ? `<div class="wx-meta-strip">${chips.join("")}</div>` : "";
  return { body: remaining, chipsHtml };
}

export function renderWeChatMarkdownReaderHtml(opts: ReaderRenderOptions): ReaderRenderOutput {
  const resolvedImages: Record<string, string> = {};
  const assetPrefix = opts.assetUrlPrefix || "/api/wechat/asset";
  const { body: withoutFm } = stripYamlFrontmatter(opts.markdown || "");
  const { body, chipsHtml } =
    opts.stripHeaderBlock !== false && (opts.docKind === "source" || opts.docKind === "note")
      ? compactVerboseTopHeader(withoutFm)
      : { body: withoutFm, chipsHtml: "" };

  const buildImageTag = (altRaw: string, srcRaw: string, isBlockFigure: boolean): string => {
    const resolved = resolveMarkdownRelativeAsset(opts.docPath, srcRaw);
    const cleanAlt = altRaw.trim();
    const meaningfulCaption =
      cleanAlt && !/^(image|img|pic|photo|截图|图片|\d+)$/i.test(cleanAlt) ? cleanAlt : "";

    if (resolved) {
      const imgKey = `${opts.docKind}:${resolved.normalizedRelPath}`;
      resolvedImages[imgKey] = resolved.realAbsPath;
      resolvedImages[resolved.normalizedRelPath] = resolved.realAbsPath;

      const params = new URLSearchParams();
      if (opts.articleId && opts.articleId > 0) {
        params.set("articleId", String(opts.articleId));
        params.set("doc", opts.docKind === "note" ? "note" : "source");
      } else if (opts.turnId && opts.turnId > 0) {
        params.set("turnId", String(opts.turnId));
      }
      params.set("path", resolved.normalizedRelPath);
      const assetHref = `${assetPrefix}?${params.toString()}`;

      const imgHtml = `<img class="wx-inline-img" src="${escapeReaderHtml(assetHref)}" data-action="lightbox" data-src="${escapeReaderHtml(assetHref)}" data-rel-path="${escapeReaderHtml(resolved.normalizedRelPath)}" data-img-key="${escapeReaderHtml(imgKey)}" alt="${escapeReaderHtml(cleanAlt || "文章配图")}" loading="lazy" decoding="async" title="点击放大查看高清原图" />`;
      if (!isBlockFigure) return imgHtml;
      return `<figure class="wx-figure">${imgHtml}${
        meaningfulCaption ? `<figcaption class="wx-figcaption">${escapeReaderHtml(meaningfulCaption)}</figcaption>` : ""
      }</figure>`;
    }

    const extUrl = sanitizeSafeHttpUrl(srcRaw);
    if (extUrl) {
      return `<a class="wx-ext-img-pill" href="${escapeReaderHtml(extUrl)}" target="_blank" rel="noopener noreferrer">🖼️ 查看外部原图${
        meaningfulCaption ? `：${escapeReaderHtml(meaningfulCaption)}` : ""
      }</a>`;
    }
    return `<span class="wx-missing-img">🖼️ 本地配图未找到 (${escapeReaderHtml(srcRaw.slice(0, 80))})</span>`;
  };

  const splitTableRow = (rowStr: string): string[] => {
    let s = String(rowStr || "").trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
    const cells: string[] = [];
    let cur = "";
    let inCodeTicks = 0;
    for (let k = 0; k < s.length; k++) {
      const ch = s[k];
      if (ch === "\\" && k + 1 < s.length && s[k + 1] === "|" && inCodeTicks === 0) {
        cur += "|";
        k++;
        continue;
      }
      if (ch === "`") {
        let ticks = 0;
        while (k + ticks < s.length && s[k + ticks] === "`") ticks++;
        if (inCodeTicks === 0) inCodeTicks = ticks;
        else if (inCodeTicks === ticks) inCodeTicks = 0;
        cur += "`".repeat(ticks);
        k += ticks - 1;
        continue;
      }
      if (ch === "|" && inCodeTicks === 0) {
        cells.push(cur.trim());
        cur = "";
        continue;
      }
      cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  };

  const parseTableDelimiter = (line: string): string[] | null => {
    const t = String(line || "").trim();
    if (!t || !t.includes("-") || !/^[|:\-\s]+$/.test(t)) return null;
    if (!t.includes("|") && !/^:?-{3,}:?$/.test(t)) return null;
    const cells = splitTableRow(t);
    if (cells.length === 0) return null;
    const aligns: string[] = [];
    for (const c of cells) {
      if (!/^:?-{1,}:?$/.test(c)) return null;
      const left = c.startsWith(":");
      const right = c.endsWith(":");
      aligns.push(left && right ? "center" : right ? "right" : left ? "left" : "");
    }
    return aligns;
  };

  const isTableStartAt = (allLines: string[], idx: number): boolean => {
    if (idx + 1 >= allLines.length) return false;
    const head = allLines[idx].trim();
    if (!head || !head.includes("|")) return false;
    const aligns = parseTableDelimiter(allLines[idx + 1]);
    if (!aligns) return false;
    const headCells = splitTableRow(head);
    return headCells.length > 0 && (headCells.length > 1 || head.startsWith("|") || head.endsWith("|"));
  };

  const parseListMarker = (line: string): { indent: number; type: "ul" | "ol"; start: number; content: string } | null => {
    const expanded = line.replace(/\t/g, "  ");
    const ul = expanded.match(/^( *)([-*+])[ \t]+(.*)$/);
    if (ul) return { indent: ul[1].length, type: "ul", start: 1, content: ul[3] };
    const ol = expanded.match(/^( *)(\d{1,9})[.)][ \t]+(.*)$/);
    if (ol) return { indent: ol[1].length, type: "ol", start: Number(ol[2]), content: ol[3] };
    return null;
  };

  const renderInline = (rawLine: string, nested = false, sharedTokens?: string[]): string => {
    const tokens: string[] = sharedTokens || [];
    const stash = (htmlFrag: string): string => {
      const id = `\u0000TK${tokens.length}\u0000`;
      tokens.push(htmlFrag);
      return id;
    };

    // 1. Inline code (`...` and multi-backtick ``...``)
    let work = "";
    for (let k = 0; k < rawLine.length; ) {
      if (rawLine[k] === "\\" && k + 1 < rawLine.length && (rawLine[k + 1] === "`" || rawLine[k + 1] === "\\")) {
        work += rawLine.slice(k, k + 2);
        k += 2;
        continue;
      }
      if (rawLine[k] !== "`") {
        work += rawLine[k++];
        continue;
      }
      let ticks = 0;
      while (k + ticks < rawLine.length && rawLine[k + ticks] === "`") ticks++;
      const fence = "`".repeat(ticks);
      let search = k + ticks;
      let closePos = -1;
      while (search < rawLine.length) {
        const idx = rawLine.indexOf(fence, search);
        if (idx === -1) break;
        const beforeOk = idx === 0 || rawLine[idx - 1] !== "`";
        const afterOk = idx + ticks >= rawLine.length || rawLine[idx + ticks] !== "`";
        if (beforeOk && afterOk) {
          closePos = idx;
          break;
        }
        search = idx + 1;
      }
      if (closePos !== -1) {
        let code = rawLine.slice(k + ticks, closePos);
        if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && /[^ ]/.test(code)) {
          code = code.slice(1, -1);
        }
        work += stash(`<code class="wx-inline-code">${escapeReaderHtml(code)}</code>`);
        k = closePos + ticks;
      } else {
        work += fence;
        k += ticks;
      }
    }

    // 2. Inline image ![alt](src)
    work = work.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (_, alt: string, src: string) =>
      stash(buildImageTag(alt, src, false))
    );

    // 3. Obsidian WikiLinks [[target|label]] or [[target]]
    work = work.replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (_, target: string, alias?: string) =>
      stash(`<span class="wx-wikilink">🔗 ${escapeReaderHtml((alias || target).trim())}</span>`)
    );

    // 4. Markdown links [label](url) (renders inline formatting inside label)
    work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, rawHref: string) => {
      const safeHref = sanitizeSafeHttpUrl(rawHref);
      const renderedLabel = renderInline(label, true, tokens);
      if (!safeHref) return renderedLabel;
      return stash(
        `<a class="wx-link" href="${escapeReaderHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${renderedLabel}</a>`
      );
    });

    // 5. Backslash escapes
    work = work.replace(/\\([\\`*_{}[\]()#+\-.!|~<>])/g, (_, ch: string) => stash(escapeReaderHtml(ch)));

    // 6. Bare URL autolinks
    if (!nested) {
      work = work.replace(/(^|[\s(（【「『《>：，、；])((?:https?:\/\/)[^\s<>"'\u0000]+)/g, (full, prefix: string, rawUrl: string) => {
        let url = rawUrl;
        let trailing = "";
        while (url.length > 0 && /[.,;:!?'"）\]】」』》、。，；：！？]/.test(url[url.length - 1])) {
          trailing = url[url.length - 1] + trailing;
          url = url.slice(0, -1);
        }
        const safeHref = sanitizeSafeHttpUrl(url);
        if (!safeHref) return full;
        return (
          prefix +
          stash(`<a class="wx-link" href="${escapeReaderHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${escapeReaderHtml(url)}</a>`) +
          trailing
        );
      });
    }

    // Escape all remaining text before applying bold/italic/strikethrough
    let escaped = escapeReaderHtml(work);

    // ***bold italic***
    escaped = escaped.replace(/\*\*\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*\*\*/g, "<strong><em>$1</em></strong>");

    // Bold **...** (tolerant of CJK inner spaces and nested *italic*)
    escaped = escaped.replace(/\*\*((?:[^*\n]|(?<!\*)\*(?!\*))+?)\*\*/g, (_, inner: string) => {
      const trimmed = inner.trim();
      return trimmed ? `<strong>${trimmed}</strong>` : `**${inner}**`;
    });

    // Bold __...__
    escaped = escaped.replace(/(^|[^\w])__([^\s_\n](?:[^_\n]*?[^\s_\n])?)__(?![\w])/g, "$1<strong>$2</strong>");

    // Strikethrough ~~...~~
    escaped = escaped.replace(/~~([^\s~\n](?:[^~\n]*?[^\s~\n])?)~~/g, "<del>$1</del>");

    // Highlight ==...==
    escaped = escaped.replace(/==([^\s=\n](?:[^=\n]*?[^\s=\n])?)==/g, "<mark>$1</mark>");

    // Italic *...* (forbids inner adjacent space so `2 * 3 * 4` is never mangled)
    escaped = escaped.replace(/(^|[^*])\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*(?!\*)/g, "$1<em>$2</em>");

    // Italic _..._ (word-boundary safe)
    escaped = escaped.replace(/(^|[^\w])_([^\s_\n](?:[^_\n]*?[^\s_\n])?)_(?![\w])/g, "$1<em>$2</em>");

    // Restore stashed HTML tokens at top level only (nested calls share the outer token table)
    if (!nested) {
      for (let pass = 0; pass < 6 && escaped.includes("\u0000TK"); pass++) {
        escaped = escaped.replace(/\u0000TK(\d+)\u0000/g, (_, idxStr: string) => tokens[Number(idxStr)] || "");
      }
    }
    return escaped;
  };

  const renderBlocks = (allLines: string[], depth = 0): string[] => {
    if (depth > 8) {
      return allLines.filter((l) => l.trim()).map((l) => `<p class="wx-p">${renderInline(l.trim())}</p>`);
    }
    const outBlocks: string[] = [];
    let i = 0;
    while (i < allLines.length) {
      const rawLine = allLines[i];
      const trimmed = rawLine.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      // Fenced code block
      const fenceMatch = rawLine.match(/^[ \t]{0,3}(`{3,}|~{3,})([^\s`~]*)/);
      if (fenceMatch) {
        const fence = fenceMatch[1];
        const fenceChar = fence[0];
        const lang = fenceMatch[2] || "";
        const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fence.length},}[ \\t]*$`);
        const codeLines: string[] = [];
        i++;
        while (i < allLines.length && !closeRe.test(allLines[i])) {
          codeLines.push(allLines[i]);
          i++;
        }
        if (i < allLines.length) i++; // skip closing fence
        outBlocks.push(
          `<div class="wx-code-wrap">${
            lang ? `<div class="wx-code-lang">${escapeReaderHtml(lang)}</div>` : ""
          }<pre class="wx-code"><code>${escapeReaderHtml(codeLines.join("\n"))}</code></pre></div>`
        );
        continue;
      }

      // Standalone image line ![alt](src)
      const soloImgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)\n]+)\)$/);
      if (soloImgMatch) {
        outBlocks.push(buildImageTag(soloImgMatch[1], soloImgMatch[2], true));
        i++;
        continue;
      }

      // Horizontal rule
      if (/^(?:-[ \t]*){3,}$|^(?:\*[ \t]*){3,}$|^(?:_[ \t]*){3,}$/.test(trimmed)) {
        outBlocks.push("<hr class=\"wx-hr\" />");
        i++;
        continue;
      }

      // Headings
      const headingMatch = trimmed.match(/^(#{1,6})\s+(.+?)(?:\s+#+)?$/);
      if (headingMatch) {
        const level = Math.min(6, headingMatch[1].length);
        outBlocks.push(`<h${level} class="wx-h${level}">${renderInline(headingMatch[2].trim())}</h${level}>`);
        i++;
        continue;
      }

      // Markdown table
      if (isTableStartAt(allLines, i)) {
        const headers = splitTableRow(trimmed);
        const aligns = parseTableDelimiter(allLines[i + 1]) || [];
        i += 2; // skip header + separator
        const bodyRows: string[][] = [];
        while (i < allLines.length && allLines[i].trim().includes("|") && allLines[i].trim() !== "") {
          if (/^[ \t]{0,3}(`{3,}|~{3,}|#{1,6}\s+|>\s?)/.test(allLines[i])) break;
          bodyRows.push(splitTableRow(allLines[i]));
          i++;
        }
        const colCount = Math.max(headers.length, aligns.length);
        const alignAttr = (idx: number) => (aligns[idx] ? ` style="text-align:${aligns[idx]}"` : "");
        const thead = `<thead><tr>${Array.from({ length: colCount }, (_, idx) => `<th${alignAttr(idx)}>${renderInline(headers[idx] ?? "")}</th>`).join("")}</tr></thead>`;
        const tbody =
          bodyRows.length > 0
            ? `<tbody>${bodyRows
                .map((r) => `<tr>${Array.from({ length: colCount }, (_, colIdx) => `<td${alignAttr(colIdx)}>${renderInline(r[colIdx] ?? "")}</td>`).join("")}</tr>`)
                .join("")}</tbody>`
            : "";
        outBlocks.push(`<div class="wx-table-wrap"><table class="wx-table">${thead}${tbody}</table></div>`);
        continue;
      }

      // Blockquote (recursive blocks)
      if (trimmed.startsWith(">")) {
        const quoteLines: string[] = [];
        while (i < allLines.length && allLines[i].trim().startsWith(">")) {
          quoteLines.push(allLines[i].trim().replace(/^>\s?/, ""));
          i++;
        }
        const innerBlocks = renderBlocks(quoteLines, depth + 1);
        outBlocks.push(`<blockquote class="wx-quote">${innerBlocks.join("\n")}</blockquote>`);
        continue;
      }

      // Unordered or ordered list (with nested sublists & task items)
      const firstList = parseListMarker(rawLine);
      if (firstList) {
        const tag = firstList.type;
        const baseIndent = firstList.indent;
        const startAttr = tag === "ol" && firstList.start !== 1 ? ` start="${firstList.start}"` : "";
        const items: string[] = [];
        while (i < allLines.length) {
          const mItem = parseListMarker(allLines[i]);
          if (!mItem || mItem.type !== tag || Math.abs(mItem.indent - baseIndent) > 1) break;
          const itemIndent = mItem.indent;
          const firstContent = mItem.content;
          i++;
          const childLines: string[] = [];
          while (i < allLines.length) {
            const nl = allLines[i];
            if (!nl.trim()) {
              let look = i + 1;
              while (look < allLines.length && !allLines[look].trim()) look++;
              if (look < allLines.length) {
                const nextInd = allLines[look].replace(/\t/g, "  ").match(/^ */)?.[0].length ?? 0;
                if (nextInd > itemIndent) {
                  childLines.push("");
                  i++;
                  continue;
                }
                const nextM = parseListMarker(allLines[look]);
                if (nextM && nextM.type === tag && Math.abs(nextM.indent - baseIndent) <= 1) {
                  i = look;
                  break;
                }
              }
              break;
            }
            const expanded = nl.replace(/\t/g, "  ");
            const lineIndent = expanded.match(/^ */)?.[0].length ?? 0;
            if (lineIndent > itemIndent) {
              childLines.push(expanded.slice(Math.min(lineIndent, itemIndent + 2)));
              i++;
              continue;
            }
            break;
          }
          const taskMatch = firstContent.match(/^\[([ xX])\][ \t]+(.*)$/);
          const hasChildren = childLines.some((cl) => cl.trim() !== "");
          if (taskMatch) {
            const checked = taskMatch[1].toLowerCase() === "x";
            const nestedHtml = hasChildren ? renderBlocks(childLines, depth + 1).join("\n") : "";
            items.push(
              `<li class="md-task-item"><div class="md-task-row"><input class="md-task-box" type="checkbox" disabled${checked ? " checked" : ""} /><span class="md-task-text${checked ? " is-done" : ""}">${renderInline(taskMatch[2])}</span></div>${nestedHtml}</li>`
            );
          } else if (hasChildren) {
            const nestedHtml = renderBlocks(childLines, depth + 1).join("\n");
            items.push(`<li><div>${renderInline(firstContent)}</div>${nestedHtml}</li>`);
          } else {
            items.push(`<li>${renderInline(firstContent)}</li>`);
          }
        }
        outBlocks.push(`<${tag} class="wx-list"${startAttr}>${items.join("")}</${tag}>`);
        continue;
      }

      // Standalone short numeric section badge common in WeChat articles (e.g. "01", "02", "PART 01")
      if (
        depth === 0 &&
        /^(?:PART\s*)?0?[1-9]\d?$/i.test(trimmed) &&
        i + 1 < allLines.length &&
        allLines[i + 1].trim() === ""
      ) {
        outBlocks.push(`<div class="wx-sec-num">${escapeReaderHtml(trimmed)}</div>`);
        i++;
        continue;
      }

      // Standard paragraph (merge consecutive plain lines, stop before block constructs including tables)
      const paraLines: string[] = [];
      while (i < allLines.length) {
        const cur = allLines[i].trim();
        if (
          !cur ||
          /^(`{3,}|~{3,})/.test(cur) ||
          /^!\[([^\]]*)\]\(([^)\n]+)\)$/.test(cur) ||
          /^(?:-[ \t]*){3,}$|^(?:\*[ \t]*){3,}$|^(?:_[ \t]*){3,}$/.test(cur) ||
          /^#{1,6}\s+/.test(cur) ||
          cur.startsWith(">") ||
          parseListMarker(allLines[i]) !== null ||
          isTableStartAt(allLines, i)
        ) {
          break;
        }
        paraLines.push(renderInline(cur));
        i++;
      }
      if (paraLines.length > 0) {
        outBlocks.push(`<p class="wx-p">${paraLines.join("<br />")}</p>`);
      } else {
        i++;
      }
    }
    return outBlocks;
  };

  const lines = body.split("\n");
  const blocks: string[] = [];
  if (chipsHtml) blocks.push(chipsHtml);
  blocks.push(...renderBlocks(lines, 0));

  const html =
    blocks.length > 0
      ? `<article class="wx-rich-reader">${blocks.join("\n")}</article>`
      : `<div class="wx-empty-reader">（暂无正文内容）</div>`;

  return { html, resolvedImages };
}
