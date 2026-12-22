import { escapeHtml } from "../api.js";

const TOKEN_RE = /\u0000MDT(\d+)\u0000/g;

const CALLOUT_META = {
  note: { label: "笔记", icon: "ℹ️" },
  info: { label: "信息", icon: "ℹ️" },
  tip: { label: "提示", icon: "💡" },
  important: { label: "重要", icon: "📌" },
  warning: { label: "注意", icon: "⚠️" },
  caution: { label: "警告", icon: "🚨" },
  todo: { label: "待办", icon: "☑️" },
  abstract: { label: "摘要", icon: "📝" },
  summary: { label: "总结", icon: "📝" },
  example: { label: "示例", icon: "🧪" },
  quote: { label: "引用", icon: "💬" },
  bug: { label: "问题", icon: "🐞" },
  success: { label: "完成", icon: "✅" },
  question: { label: "疑问", icon: "❓" },
};

const GENERIC_ALT_RE = /^(image|img|pic|photo|screenshot|截图|图片|\d+)$/i;

function sanitizeLinkUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^(https?:\/\/|mailto:|\/(?!\/)|#)/i.test(s)) return s;
  return null;
}

function sanitizeImageUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^(https?:\/\/|\/(?!\/))/i.test(s)) return s;
  if (/^data:image\/(png|jpe?g|webp|gif|avif);base64,[A-Za-z0-9+/=\s]+$/i.test(s)) return s;
  return null;
}

function unescapeBackslashes(str) {
  return String(str || "").replace(/\\([\\`*_{}[\]()#+\-.!|~<>])/g, "$1");
}

function parseFrontmatter(normalized) {
  const meta = {};
  if (!/^---[ \t]*\n/.test(normalized)) {
    return { body: normalized, meta, hasFrontmatter: false };
  }
  const rest = normalized.replace(/^---[ \t]*\n/, "");
  const closeMatch = rest.match(/(?:^|\n)---[ \t]*(?:\n|$)/);
  if (!closeMatch || closeMatch.index === undefined) {
    return { body: normalized, meta, hasFrontmatter: false };
  }
  const yamlBlock = closeMatch.index === 0 ? "" : rest.slice(0, closeMatch.index);
  const afterIdx = closeMatch.index + closeMatch[0].length;
  const body = rest.slice(afterIdx).replace(/^\n+/, "");

  const yamlLines = yamlBlock.split("\n");
  let currentListKey = null;
  for (const line of yamlLines) {
    const listItem = line.match(/^[ \t]+-[ \t]+(.+)$/);
    if (listItem && currentListKey) {
      const val = listItem[1].trim().replace(/^["']|["']$/g, "");
      if (val) {
        if (!Array.isArray(meta[currentListKey])) meta[currentListKey] = [];
        meta[currentListKey].push(val);
      }
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/);
    if (!kv) {
      if (line.trim()) currentListKey = null;
      continue;
    }
    const key = kv[1].trim();
    const rawVal = kv[2].trim();
    if (!rawVal) {
      currentListKey = key;
      if (!(key in meta)) meta[key] = [];
      continue;
    }
    currentListKey = null;
    if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
      meta[key] = rawVal
        .slice(1, -1)
        .split(",")
        .map((x) => x.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
    } else {
      meta[key] = rawVal.replace(/^["']|["']$/g, "");
    }
  }
  return { body, meta, hasFrontmatter: true };
}

function renderFrontmatterBar(meta) {
  const chips = [];
  const author = typeof meta.author === "string" ? meta.author.trim() : "";
  const publisher = typeof meta.publisher === "string" ? meta.publisher.trim() : "";
  const date =
    (typeof meta.published_at === "string" && meta.published_at.trim()) ||
    (typeof meta.date === "string" && meta.date.trim()) ||
    (typeof meta.captured_date === "string" && meta.captured_date.trim()) ||
    (typeof meta.updated === "string" && meta.updated.trim()) ||
    (typeof meta.created === "string" && meta.created.trim()) ||
    "";
  const sourceUrl =
    (typeof meta.source_url === "string" && sanitizeLinkUrl(meta.source_url)) ||
    (typeof meta.url === "string" && sanitizeLinkUrl(meta.url)) ||
    "";
  const tags = Array.isArray(meta.tags) ? meta.tags.filter(Boolean).slice(0, 8) : [];

  if (author) chips.push(`<span class="md-meta-chip">✍️ ${escapeHtml(author)}</span>`);
  if (publisher && publisher !== author) chips.push(`<span class="md-meta-chip">🏛️ ${escapeHtml(publisher)}</span>`);
  if (date && !/未知|unknown/i.test(date)) chips.push(`<span class="md-meta-chip tabular">📅 ${escapeHtml(date)}</span>`);
  if (sourceUrl) {
    chips.push(
      `<a class="md-meta-chip md-meta-link" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer">🔗 原文链接</a>`
    );
  }
  for (const tag of tags) {
    chips.push(`<span class="md-meta-chip md-meta-tag">#${escapeHtml(tag)}</span>`);
  }
  return chips.length ? `<div class="md-frontmatter">${chips.join("")}</div>` : "";
}

function parseLinkDestination(str, startIdx) {
  // startIdx points right after '('
  let i = startIdx;
  const len = str.length;
  while (i < len && (str[i] === " " || str[i] === "\t")) i++;
  if (i >= len) return null;

  let dest = "";
  if (str[i] === "<") {
    const closeAngle = str.indexOf(">", i + 1);
    if (closeAngle === -1) return null;
    dest = str.slice(i + 1, closeAngle).trim();
    i = closeAngle + 1;
  } else {
    let depth = 0;
    const begin = i;
    while (i < len) {
      const ch = str[i];
      if (ch === "\\" && i + 1 < len) {
        i += 2;
        continue;
      }
      if (ch === "(") {
        depth++;
        i++;
        continue;
      }
      if (ch === ")") {
        if (depth === 0) break;
        depth--;
        i++;
        continue;
      }
      if (ch === " " || ch === "\t" || ch === "\n") break;
      i++;
    }
    dest = str.slice(begin, i);
  }

  while (i < len && (str[i] === " " || str[i] === "\t")) i++;
  let title = "";
  if (i < len && (str[i] === '"' || str[i] === "'")) {
    const quote = str[i];
    i++;
    const titleStart = i;
    while (i < len && str[i] !== quote) {
      if (str[i] === "\\" && i + 1 < len) i += 2;
      else i++;
    }
    if (i >= len) return null;
    title = unescapeBackslashes(str.slice(titleStart, i));
    i++;
    while (i < len && (str[i] === " " || str[i] === "\t")) i++;
  }
  if (i >= len || str[i] !== ")") return null;
  return { dest: unescapeBackslashes(dest.trim()), title, endIdx: i + 1 };
}

function findMatchingBracket(str, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (ch === "\\" && i + 1 < str.length) {
      i++;
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function buildImageHtml(rawAlt, rawSrc, title, ctx, isBlockFigure) {
  const cleanAlt = String(rawAlt || "").trim();
  const meaningfulCaption = cleanAlt && !GENERIC_ALT_RE.test(cleanAlt) ? cleanAlt : "";
  const resolved = typeof ctx.resolveImageUrl === "function" ? ctx.resolveImageUrl(rawSrc, cleanAlt) : null;

  let finalSrc = null;
  let missingText = "";
  if (typeof resolved === "string") {
    finalSrc = sanitizeImageUrl(resolved);
  } else if (resolved && typeof resolved === "object") {
    if (resolved.src) finalSrc = sanitizeImageUrl(resolved.src);
    if (resolved.missingText) missingText = String(resolved.missingText);
  } else {
    finalSrc = sanitizeImageUrl(rawSrc);
  }

  if (finalSrc) {
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : ` title="点击放大查看图片"`;
    const imgHtml = `<img class="md-inline-img" src="${escapeHtml(finalSrc)}" alt="${escapeHtml(cleanAlt || "图片")}" loading="lazy" decoding="async" data-action="lightbox" data-src="${escapeHtml(finalSrc)}"${titleAttr} />`;
    if (!isBlockFigure) return imgHtml;
    return `<figure class="md-figure">${imgHtml}${
      meaningfulCaption ? `<figcaption class="md-figcaption">${escapeHtml(meaningfulCaption)}</figcaption>` : ""
    }</figure>`;
  }

  const label = missingText || (rawSrc ? `图片路径不可直接加载 (${String(rawSrc).slice(0, 80)})` : "图片无法加载");
  return `<span class="md-missing-img">🖼️ ${escapeHtml(label)}</span>`;
}

function extractInlineCodeSpans(text, stash) {
  let out = "";
  let i = 0;
  const len = text.length;
  while (i < len) {
    if (text[i] === "\\" && i + 1 < len && (text[i + 1] === "`" || text[i + 1] === "\\")) {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (text[i] !== "`") {
      out += text[i];
      i++;
      continue;
    }
    let tickCount = 0;
    while (i + tickCount < len && text[i + tickCount] === "`") tickCount++;
    const fence = "`".repeat(tickCount);
    let search = i + tickCount;
    let closePos = -1;
    while (search < len) {
      const idx = text.indexOf(fence, search);
      if (idx === -1) break;
      const beforeOk = idx === 0 || text[idx - 1] !== "`";
      const afterOk = idx + tickCount >= len || text[idx + tickCount] !== "`";
      if (beforeOk && afterOk) {
        closePos = idx;
        break;
      }
      search = idx + 1;
    }
    if (closePos !== -1) {
      let code = text.slice(i + tickCount, closePos);
      if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && /[^ ]/.test(code)) {
        code = code.slice(1, -1);
      }
      out += stash(`<code>${escapeHtml(code)}</code>`);
      i = closePos + tickCount;
    } else {
      out += fence;
      i += tickCount;
    }
  }
  return out;
}

function extractMarkdownLinksAndImages(text, ctx, stash, sharedTokens) {
  let out = "";
  let i = 0;
  const len = text.length;
  while (i < len) {
    const isImg = text[i] === "!" && text[i + 1] === "[";
    const isLink = text[i] === "[";
    if (!isImg && !isLink) {
      out += text[i];
      i++;
      continue;
    }
    const bracketStart = isImg ? i + 1 : i;
    const bracketEnd = findMatchingBracket(text, bracketStart);
    if (bracketEnd === -1 || text[bracketEnd + 1] !== "(") {
      out += text[i];
      i++;
      continue;
    }
    const parsedDest = parseLinkDestination(text, bracketEnd + 2);
    if (!parsedDest) {
      out += text[i];
      i++;
      continue;
    }
    const innerLabel = text.slice(bracketStart + 1, bracketEnd);
    if (isImg) {
      out += stash(buildImageHtml(unescapeBackslashes(innerLabel), parsedDest.dest, parsedDest.title, ctx, false));
    } else {
      const resolvedLink = typeof ctx.resolveLink === "function" ? ctx.resolveLink(parsedDest.dest, innerLabel) : null;
      const renderedLabel = renderInline(innerLabel, ctx, true, sharedTokens);
      if (resolvedLink && resolvedLink.html) {
        out += stash(resolvedLink.html);
      } else if (resolvedLink && resolvedLink.attrs) {
        out += stash(`<button type="button" class="md-inline-link-btn" ${resolvedLink.attrs}>${renderedLabel}</button>`);
      } else {
        const safeHref = sanitizeLinkUrl(resolvedLink?.href ?? parsedDest.dest);
        if (safeHref) {
          const isInternal = safeHref.startsWith("#") || safeHref.startsWith("/");
          const targetAttrs = isInternal ? "" : ` target="_blank" rel="noopener noreferrer"`;
          const titleAttr = parsedDest.title ? ` title="${escapeHtml(parsedDest.title)}"` : "";
          out += stash(`<a href="${escapeHtml(safeHref)}"${targetAttrs}${titleAttr}>${renderedLabel}</a>`);
        } else {
          out += renderedLabel;
        }
      }
    }
    i = parsedDest.endIdx;
  }
  return out;
}

function renderInline(raw, ctx, nested = false, sharedTokens = null) {
  const tokens = sharedTokens || [];
  const stash = (htmlFrag) => {
    const id = `\u0000MDT${tokens.length}\u0000`;
    tokens.push(htmlFrag);
    return id;
  };

  let work = String(raw ?? "");

  // 1. Protect inline code spans (`...` and multi-backtick ``...``) before any other inline rule
  work = extractInlineCodeSpans(work, stash);

  // 2. Obsidian embeds ![[target]] and WikiLinks [[target|alias]]
  work = work.replace(/!\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (_, target, alias) => {
    const cleanTarget = target.trim();
    const cleanAlias = (alias || "").trim();
    if (/\.(png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i.test(cleanTarget)) {
      return stash(buildImageHtml(cleanAlias || cleanTarget, cleanTarget, "", ctx, false));
    }
    return stash(`<span class="md-wikilink">📎 ${escapeHtml(cleanAlias || cleanTarget)}</span>`);
  });

  work = work.replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (_, target, alias) => {
    const cleanTarget = target.trim();
    const cleanLabel = (alias || cleanTarget).trim();
    if (typeof ctx.resolveWikiLink === "function") {
      const resolved = ctx.resolveWikiLink(cleanTarget, cleanLabel);
      if (resolved?.html) return stash(resolved.html);
      if (resolved?.attrs) {
        return stash(`<button type="button" class="md-wikilink md-wikilink-btn" ${resolved.attrs}>🔗 ${escapeHtml(resolved.label || cleanLabel)}</button>`);
      }
    }
    return stash(`<span class="md-wikilink">🔗 ${escapeHtml(cleanLabel)}</span>`);
  });

  // 3. Images ![alt](src) and links [label](href) using balanced-bracket & balanced-paren scanner
  work = extractMarkdownLinksAndImages(work, ctx, stash, tokens);

  // 4. Backslash escapes (\*, \_, \`, \[, \\, etc.)
  work = work.replace(/\\([\\`*_{}[\]()#+\-.!|~<>])/g, (_, ch) => stash(escapeHtml(ch)));

  // 5. Angle-bracket autolinks <https://...> / <mailto:...>
  work = work.replace(/<((?:https?:\/\/|mailto:)[^<>\s]+)>/gi, (_, url) => {
    const safe = sanitizeLinkUrl(url);
    if (!safe) return escapeHtml(`<${url}>`);
    const label = url.replace(/^mailto:/i, "");
    return stash(`<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`);
  });

  // 6. Bare http(s) URL autolinks (skip when inside a link label to avoid nested <a>)
  if (!nested) {
    work = work.replace(/(^|[\s(（【「『《>：，、；])((?:https?:\/\/)[^\s<>"'\u0000]+)/g, (full, prefix, rawUrl) => {
      let url = rawUrl;
      let trailing = "";
      while (url.length > 0) {
        const last = url[url.length - 1];
        if (/[.,;:!?'"）\]】」』》、。，；：！？]/.test(last)) {
          trailing = last + trailing;
          url = url.slice(0, -1);
          continue;
        }
        if (last === ")") {
          const opens = (url.match(/\(/g) || []).length;
          const closes = (url.match(/\)/g) || []).length;
          if (closes > opens) {
            trailing = ")" + trailing;
            url = url.slice(0, -1);
            continue;
          }
        }
        break;
      }
      const safe = sanitizeLinkUrl(url);
      if (!safe) return full;
      return (
        prefix +
        stash(`<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`) +
        trailing
      );
    });
  }

  // 7. Escape all remaining plain text ONCE
  let out = escapeHtml(work);

  // 8. Emphasis, strikethrough, and highlight on escaped text
  // ***bold italic***
  out = out.replace(/\*\*\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*\*\*/g, "<strong><em>$1</em></strong>");

  // **bold** (supports single * inside e.g. **foo *bar* baz** and tolerant of CJK inner whitespace)
  out = out.replace(/\*\*((?:[^*\n]|(?<!\*)\*(?!\*))+?)\*\*/g, (_, inner) => {
    const trimmed = inner.trim();
    return trimmed ? `<strong>${trimmed}</strong>` : `**${inner}**`;
  });

  // __bold__ (avoid matching inside snake_case__identifiers)
  out = out.replace(/(^|[^\w])__([^\s_\n](?:[^_\n]*?[^\s_\n])?)__(?![\w])/g, "$1<strong>$2</strong>");

  // ~~strikethrough~~
  out = out.replace(/~~([^\s~\n](?:[^~\n]*?[^\s~\n])?)~~/g, "<del>$1</del>");

  // ==highlight==
  out = out.replace(/==([^\s=\n](?:[^=\n]*?[^\s=\n])?)==/g, "<mark>$1</mark>");

  // *italic* (forbid space adjacent to inner delimiters so `2 * 3 * 4` is never mangled)
  out = out.replace(/(^|[^*])\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*(?!\*)/g, "$1<em>$2</em>");

  // _italic_ (word-boundary safe so `snake_case_name` is never mangled)
  out = out.replace(/(^|[^\w])_([^\s_\n](?:[^_\n]*?[^\s_\n])?)_(?![\w])/g, "$1<em>$2</em>");

  // 9. Restore stashed HTML fragments at top level only (nested calls share the outer token table)
  if (!nested) {
    for (let pass = 0; pass < 6 && out.includes("\u0000MDT"); pass++) {
      out = out.replace(TOKEN_RE, (_, idx) => tokens[Number(idx)] ?? "");
    }
  }
  return out;
}

function splitTableRow(rowStr) {
  let s = String(rowStr || "").trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);

  const cells = [];
  let cur = "";
  let inCodeTicks = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && i + 1 < s.length && s[i + 1] === "|" && inCodeTicks === 0) {
      cur += "|";
      i++;
      continue;
    }
    if (ch === "`") {
      let ticks = 0;
      while (i + ticks < s.length && s[i + ticks] === "`") ticks++;
      if (inCodeTicks === 0) inCodeTicks = ticks;
      else if (inCodeTicks === ticks) inCodeTicks = 0;
      cur += "`".repeat(ticks);
      i += ticks - 1;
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
}

function parseTableDelimiter(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed || !trimmed.includes("-")) return null;
  if (!/^[|:\-\s]+$/.test(trimmed)) return null;
  if (!trimmed.includes("|") && !/^:?-{3,}:?$/.test(trimmed)) return null;
  const cells = splitTableRow(trimmed);
  if (!cells.length) return null;
  const aligns = [];
  for (const c of cells) {
    if (!/^:?-{1,}:?$/.test(c)) return null;
    const left = c.startsWith(":");
    const right = c.endsWith(":");
    aligns.push(left && right ? "center" : right ? "right" : left ? "left" : "");
  }
  return aligns;
}

function isTableStart(lines, idx) {
  if (idx + 1 >= lines.length) return false;
  const head = lines[idx].trim();
  if (!head || !head.includes("|")) return false;
  const aligns = parseTableDelimiter(lines[idx + 1]);
  if (!aligns) return false;
  const headCells = splitTableRow(head);
  return headCells.length > 0 && (headCells.length > 1 || head.startsWith("|") || head.endsWith("|"));
}

function isFenceStart(line) {
  const m = String(line || "").match(/^[ \t]{0,3}(`{3,}|~{3,})(.*)$/);
  if (!m) return null;
  const fence = m[1];
  const info = m[2] || "";
  if (fence[0] === "`" && info.includes("`")) return null;
  return { char: fence[0], length: fence.length, lang: info.trim().split(/\s+/)[0] || "" };
}

function isHorizontalRule(line) {
  const t = String(line || "").trim();
  return /^(?:-[ \t]*){3,}$|^(?:\*[ \t]*){3,}$|^(?:_[ \t]*){3,}$/.test(t);
}

function parseListMarker(line) {
  const expanded = String(line || "").replace(/\t/g, "  ");
  const ul = expanded.match(/^( *)([-*+])[ \t]+(.*)$/);
  if (ul) {
    return { indent: ul[1].length, type: "ul", marker: ul[2], start: 1, content: ul[3] };
  }
  const ol = expanded.match(/^( *)(\d{1,9})([.)])[ \t]+(.*)$/);
  if (ol) {
    return { indent: ol[1].length, type: "ol", marker: ol[3], start: Number(ol[2]), content: ol[4] };
  }
  return null;
}

function parseSoloImageLine(line) {
  const t = String(line || "").trim();
  if (!t.startsWith("![")) return null;
  const bracketEnd = findMatchingBracket(t, 1);
  if (bracketEnd === -1 || t[bracketEnd + 1] !== "(") return null;
  const dest = parseLinkDestination(t, bracketEnd + 2);
  if (!dest || dest.endIdx !== t.length) return null;
  return { alt: unescapeBackslashes(t.slice(2, bracketEnd)), src: dest.dest, title: dest.title };
}

function isBlockStart(lines, idx) {
  const line = lines[idx];
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (isFenceStart(line)) return true;
  if (/^[ \t]{0,3}#{1,6}(?:[ \t]+|$)/.test(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (/^[ \t]{0,3}>/.test(line)) return true;
  if (parseListMarker(line)) return true;
  if (parseSoloImageLine(line)) return true;
  if (isTableStart(lines, idx)) return true;
  return false;
}

function parseBlocks(lines, ctx, depth = 0) {
  if (depth > 8) {
    return lines.map((l) => (l.trim() ? `<p>${renderInline(l, ctx)}</p>` : "")).filter(Boolean).join("\n");
  }
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // 1. Fenced code block (``` or ~~~, matching char and >= opening length)
    const fence = isFenceStart(rawLine);
    if (fence) {
      const codeLines = [];
      const closeRe = new RegExp(`^[ \\t]{0,3}${fence.char}{${fence.length},}[ \\t]*$`);
      i++;
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const safeLang = fence.lang.replace(/[^a-zA-Z0-9_+#.-]/g, "");
      const langAttr = safeLang ? ` class="language-${escapeHtml(safeLang)}"` : "";
      const headerHtml = safeLang
        ? `<div class="md-code-header"><span class="md-code-lang">${escapeHtml(safeLang)}</span></div>`
        : "";
      html.push(
        `<div class="md-code-block">${headerHtml}<pre><code${langAttr}>${escapeHtml(codeLines.join("\n"))}</code></pre></div>`
      );
      continue;
    }

    // 2. ATX Heading (# to ######)
    const heading = rawLine.match(/^[ \t]{0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/);
    if (heading && (heading[2] !== undefined || rawLine.trim() === heading[1])) {
      const level = heading[1].length;
      const content = (heading[2] || "").trim();
      if (content) {
        html.push(`<h${level}>${renderInline(content, ctx)}</h${level}>`);
        i++;
        continue;
      }
    }

    // 3. Horizontal rule (---, ***, ___)
    if (isHorizontalRule(rawLine)) {
      html.push("<hr />");
      i++;
      continue;
    }

    // 4. Standalone image figure
    const soloImg = parseSoloImageLine(rawLine);
    if (soloImg) {
      html.push(buildImageHtml(soloImg.alt, soloImg.src, soloImg.title, ctx, true));
      i++;
      continue;
    }

    // 5. GFM Table
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]);
      const aligns = parseTableDelimiter(lines[i + 1]) || [];
      i += 2;
      const bodyRows = [];
      while (i < lines.length) {
        const cur = lines[i];
        const ct = cur.trim();
        if (!ct || !ct.includes("|")) break;
        if (isFenceStart(cur) || /^[ \t]{0,3}#{1,6}[ \t]+/.test(cur) || /^[ \t]{0,3}>/.test(cur)) break;
        bodyRows.push(splitTableRow(cur));
        i++;
      }
      const colCount = Math.max(headers.length, aligns.length);
      const alignStyle = (idx) => (aligns[idx] ? ` style="text-align:${aligns[idx]}"` : "");
      const thead = `<thead><tr>${Array.from({ length: colCount }, (_, idx) => `<th${alignStyle(idx)}>${renderInline(headers[idx] || "", ctx)}</th>`).join("")}</tr></thead>`;
      const tbody = bodyRows.length
        ? `<tbody>${bodyRows
            .map(
              (row) =>
                `<tr>${Array.from({ length: colCount }, (_, idx) => `<td${alignStyle(idx)}>${renderInline(row[idx] || "", ctx)}</td>`).join("")}</tr>`
            )
            .join("")}</tbody>`
        : "";
      html.push(`<div class="md-table-wrap"><table class="md-table">${thead}${tbody}</table></div>`);
      continue;
    }

    // 6. Blockquote (with nested block parsing and GitHub/Obsidian callouts)
    if (/^[ \t]{0,3}>/.test(rawLine)) {
      const quoteLines = [];
      while (i < lines.length && /^[ \t]{0,3}>/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^[ \t]{0,3}> ?/, ""));
        i++;
      }
      const firstLine = (quoteLines[0] || "").trim();
      const calloutMatch = firstLine.match(/^\[!([A-Za-z]+)\](?:[ \t]+(.*))?$/);
      const calloutKey = calloutMatch ? calloutMatch[1].toLowerCase() : "";
      if (calloutMatch && CALLOUT_META[calloutKey]) {
        const meta = CALLOUT_META[calloutKey];
        const title = calloutMatch[2]?.trim() ? renderInline(calloutMatch[2].trim(), ctx) : escapeHtml(meta.label);
        const bodyHtml = parseBlocks(quoteLines.slice(1), ctx, depth + 1);
        html.push(
          `<div class="md-callout md-callout-${calloutKey}"><div class="md-callout-title">${meta.icon} ${title}</div>${
            bodyHtml ? `<div class="md-callout-body">${bodyHtml}</div>` : ""
          }</div>`
        );
      } else {
        const innerHtml = parseBlocks(quoteLines, ctx, depth + 1);
        html.push(`<blockquote>${innerHtml}</blockquote>`);
      }
      continue;
    }

    // 7. Unordered / Ordered / Nested / Task Lists
    const firstList = parseListMarker(rawLine);
    if (firstList) {
      const listType = firstList.type;
      const baseIndent = firstList.indent;
      const startAttr = listType === "ol" && firstList.start !== 1 ? ` start="${firstList.start}"` : "";
      const itemsHtml = [];

      while (i < lines.length) {
        const marker = parseListMarker(lines[i]);
        if (!marker || marker.type !== listType || Math.abs(marker.indent - baseIndent) > 1) {
          break;
        }
        const itemIndent = marker.indent;
        const firstContent = marker.content;
        i++;

        const childLines = [];
        while (i < lines.length) {
          const nextLine = lines[i];
          if (!nextLine.trim()) {
            // Look ahead: include blank line only if followed by indented continuation or sub-list
            let look = i + 1;
            while (look < lines.length && !lines[look].trim()) look++;
            if (look < lines.length) {
              const nextExpanded = lines[look].replace(/\t/g, "  ");
              const nextIndent = nextExpanded.match(/^ */)[0].length;
              if (nextIndent > itemIndent) {
                childLines.push("");
                i++;
                continue;
              }
            }
            // Also check if another sibling item follows this blank line
            if (look < lines.length) {
              const nextMarker = parseListMarker(lines[look]);
              if (nextMarker && nextMarker.type === listType && Math.abs(nextMarker.indent - baseIndent) <= 1) {
                i = look;
                break;
              }
            }
            break;
          }
          const expanded = nextLine.replace(/\t/g, "  ");
          const lineIndent = expanded.match(/^ */)[0].length;
          if (lineIndent > itemIndent) {
            const stripSpaces = Math.min(lineIndent, itemIndent + 2);
            childLines.push(expanded.slice(stripSpaces));
            i++;
            continue;
          }
          break;
        }

        const taskMatch = firstContent.match(/^\[([ xX])\][ \t]+(.*)$/);
        const taskChecked = taskMatch ? taskMatch[1].toLowerCase() === "x" : false;
        const headText = taskMatch ? taskMatch[2] : firstContent;

        // Check if childLines contain nested blocks (sublists, code fences, quotes, tables) or just continuation text
        const hasChildBlocks = childLines.some((cl) => cl.trim() !== "");
        let liBody = "";
        if (taskMatch) {
          const checkbox = `<input class="md-task-box" type="checkbox" disabled${taskChecked ? " checked" : ""} />`;
          const headHtml = `<span class="md-task-text${taskChecked ? " is-done" : ""}">${renderInline(headText, ctx)}</span>`;
          const nestedHtml = hasChildBlocks ? parseBlocks(childLines, ctx, depth + 1) : "";
          liBody = `<li class="md-task-item"><div class="md-task-row">${checkbox}${headHtml}</div>${nestedHtml}</li>`;
        } else if (hasChildBlocks) {
          const nestedStartsBlock = childLines.some(
            (cl, idx) =>
              parseListMarker(cl) ||
              isFenceStart(cl) ||
              /^[ \t]{0,3}>/.test(cl) ||
              /^[ \t]{0,3}#{1,6}[ \t]+/.test(cl) ||
              isTableStart(childLines, idx)
          );
          if (nestedStartsBlock) {
            liBody = `<li><div>${renderInline(headText, ctx)}</div>${parseBlocks(childLines, ctx, depth + 1)}</li>`;
          } else {
            const merged = [headText, ...childLines.filter((cl) => cl.trim())].map((l) => renderInline(l.trim(), ctx));
            liBody = `<li>${merged.join("<br />")}</li>`;
          }
        } else {
          liBody = `<li>${renderInline(headText, ctx)}</li>`;
        }
        itemsHtml.push(liBody);
      }

      html.push(`<${listType}${startAttr}>${itemsHtml.join("")}</${listType}>`);
      continue;
    }

    // 8. Paragraph (with optional Setext heading === / --- detection)
    const paraLines = [];
    let setextLevel = 0;
    while (i < lines.length) {
      const cur = lines[i];
      if (!cur.trim()) break;
      if (paraLines.length === 1 && paraLines[0].length <= 80 && !/[。！？.!?]$/.test(paraLines[0])) {
        const setext = cur.trim().match(/^(=+|-+)$/);
        if (setext && setext[1].length >= 3) {
          setextLevel = setext[1][0] === "=" ? 1 : 2;
          i++;
          break;
        }
      }
      if (paraLines.length > 0 && isBlockStart(lines, i)) {
        break;
      }
      paraLines.push(cur.replace(/[ \t]+$/, "").replace(/\\$/, ""));
      i++;
    }

    if (setextLevel) {
      html.push(`<h${setextLevel}>${renderInline(paraLines[0].trim(), ctx)}</h${setextLevel}>`);
    } else if (paraLines.length > 0) {
      html.push(`<p>${paraLines.map((pl) => renderInline(pl, ctx)).join("<br />")}</p>`);
    } else {
      i++;
    }
  }

  return html.join("\n");
}

export function renderMarkdown(raw, options = {}) {
  const normalized = String(raw ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
  const ctx = {
    resolveImageUrl: options.resolveImageUrl,
    resolveLink: options.resolveLink,
    resolveWikiLink: options.resolveWikiLink,
  };

  const { body, meta, hasFrontmatter } =
    options.stripFrontmatter === false
      ? { body: normalized, meta: {}, hasFrontmatter: false }
      : parseFrontmatter(normalized);

  const parts = [];
  if (hasFrontmatter && options.showFrontmatter !== false) {
    const fmHtml = renderFrontmatterBar(meta);
    if (fmHtml) parts.push(fmHtml);
  }
  const bodyHtml = parseBlocks(body.split("\n"), ctx, 0);
  if (bodyHtml) parts.push(bodyHtml);

  return `<div class="md-body">${parts.join("\n")}</div>`;
}
