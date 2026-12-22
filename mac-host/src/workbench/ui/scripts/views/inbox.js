import { apiGet, callInboxAction, escapeHtml, formatBytes, formatRelativeTime } from "../api.js";
import { renderMarkdown } from "../components/markdown.js";

function looksLikeMarkdown(text) {
  const s = String(text || "");
  if (!s.trim()) return false;
  return (
    /^[ \t]{0,3}(?:#{1,6}[ \t]+|```|~~~|>[ \t]+|[-*+][ \t]+\[[ xX]\][ \t]+)/m.test(s) ||
    (/\|.+\|\n[ \t]*\|?[ \t]*:?-{1,}:?[ \t]*\|/m.test(s)) ||
    /\*\*[^*\n]{2,}\*\*/.test(s) ||
    /\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)/.test(s)
  );
}

const state = {
  tag: "all",
  onlyUnprocessed: false,
  search: "",
  items: [],
  limit: 80,
};

const TAG_META = [
  { id: "all", label: "全部" },
  { id: "sms_otp", label: "验证码" },
  { id: "default_inbox", label: "收件箱" },
  { id: "pkb_vault", label: "存知识库" },
  { id: "voice_idea", label: "我有想法" },
  { id: "ui_bug", label: "UI 报错" },
  { id: "browser_download", label: "浏览器直传" },
];

const RETAG_OPTIONS = [
  { id: "default_inbox", label: "收件箱" },
  { id: "pkb_vault", label: "知识库" },
  { id: "voice_idea", label: "灵感语音" },
  { id: "ui_bug", label: "UI 报错" },
  { id: "sms_otp", label: "验证码" },
];

function isScreenshotItem(item) {
  if (!item || item.intentTag !== "default_inbox") return false;
  const title = String(item.title || "");
  if (title.includes("截屏") || /screenshot/i.test(title)) return true;
  const files = Array.isArray(item.files) ? item.files : [];
  return files.some(
    (f) =>
      String(f.mimeType || "").startsWith("image/") &&
      /screenshot|截屏|screen_shot/i.test(String(f.fileName || ""))
  );
}

function tagBadge(itemOrTag) {
  if (itemOrTag && typeof itemOrTag === "object") {
    if (isScreenshotItem(itemOrTag)) {
      return `<span class="chip">截屏</span>`;
    }
    return tagBadge(itemOrTag.intentTag);
  }
  const tag = itemOrTag;
  const map = {
    sms_otp: ["验证码", "chip-blue"],
    pkb_vault: ["知识库", "chip-purple"],
    voice_idea: ["灵感语音", "chip-amber"],
    ui_bug: ["UI 报错", "chip-red"],
    browser_download: ["浏览器直传", "chip-green"],
    default_inbox: ["收件箱", ""],
  };
  const [label, cls] = map[tag] || [tag || "收件箱", ""];
  return `<span class="chip ${cls}">${escapeHtml(label)}</span>`;
}

function buildAgentHandoffPrompt(item) {
  const parts = [];
  if (item.title) parts.push(`标题：${item.title}`);
  if (item.textContent) parts.push(`内容：\n${item.textContent}`);
  if (item.voiceTranscript && item.voiceTranscript !== item.textContent) {
    parts.push(`语音转写：\n${item.voiceTranscript}`);
  }
  const files = Array.isArray(item.files) ? item.files : [];
  if (files.length) {
    parts.push(`附件路径：\n${files.map((f) => `- ${f.absPath || f.fileName}`).join("\n")}`);
  }
  parts.push("\n请帮我处理以上来自手机收件箱的内容：");
  return parts.join("\n\n");
}

function attachmentUrl(item, file) {
  return `/api/inbox/file?itemId=${encodeURIComponent(item.itemId)}&file=${encodeURIComponent(file.fileName)}`;
}

function mediaPreview(item, file) {
  const kind = file.mimeType?.split("/")[0];
  const src = attachmentUrl(item, file);
  if (kind === "audio" || kind === "video") {
    return `<${kind} controls preload="none" style="max-width:100%" src="${src}"></${kind}>`;
  }
  if (file.mimeType === "application/pdf") {
    return `<details><summary>预览 PDF</summary><iframe loading="lazy" title="${escapeHtml(file.fileName)}" style="width:100%;height:55vh;border:0" src="${src}"></iframe></details>`;
  }
  return "";
}

function renderItemCard(item) {
  const isOtp = item.intentTag === "sms_otp" && item.otpCode;
  const files = Array.isArray(item.files) ? item.files : [];
  const images = files.filter((f) => String(f.mimeType || "").startsWith("image/"));
  const otherFiles = files.filter((f) => !String(f.mimeType || "").startsWith("image/"));
  const showRetag = !isOtp && item.intentTag !== "browser_download";

  return `
    <article class="list-item" data-item-id="${escapeHtml(item.itemId)}">
      <div class="card-header" style="margin-bottom:8px;flex-wrap:wrap;">
        <div class="btn-group">
          ${tagBadge(item)}
          ${item.processed ? `<span class="chip">已处理</span>` : `<span class="chip chip-blue">未处理</span>`}
          ${
            showRetag
              ? `<select class="tag-select-inline" aria-label="修改分类标签" data-tag-item-id="${escapeHtml(item.itemId)}" title="切换条目分类">
                  ${RETAG_OPTIONS.map(
                    (opt) => `<option value="${opt.id}" ${item.intentTag === opt.id ? "selected" : ""}>改标: ${escapeHtml(opt.label)}</option>`
                  ).join("")}
                </select>`
              : ""
          }
          <span class="muted tabular" style="font-size:12px;">${escapeHtml(formatRelativeTime(item.createdAtMs))}</span>
        </div>
        <div class="btn-group">
          ${images.length ? `<button class="btn btn-ghost btn-sm" data-item-action="copy_image" data-item-id="${escapeHtml(item.itemId)}" data-abs-path="${escapeHtml(images[0].absPath || "")}">复制图片</button>` : ""}
          ${item.textContent ? `<button class="btn btn-ghost btn-sm" data-item-action="copy_text" data-item-id="${escapeHtml(item.itemId)}">复制文本</button>` : ""}
          ${!isOtp ? `<button class="btn btn-ghost btn-sm" data-item-action="send_to_agent" data-item-id="${escapeHtml(item.itemId)}">转给智能体</button>` : ""}
          ${files.some((f) => String(f.mimeType || "").startsWith("audio/")) ? `<button class="btn btn-ghost btn-sm" data-item-action="transcribe" data-item-id="${escapeHtml(item.itemId)}">语音转写</button>` : ""}
          <button class="btn ${item.processed ? "btn-ghost" : "btn-secondary"} btn-sm" data-item-action="toggle_processed" data-item-id="${escapeHtml(item.itemId)}" data-next="${item.processed ? "0" : "1"}">${item.processed ? "标为未处理" : "✓ 标为已处理"}</button>
          <button class="btn btn-danger btn-sm" data-item-action="delete" data-item-id="${escapeHtml(item.itemId)}">删除</button>
        </div>
      </div>

      ${item.title ? `<div style="font-weight:600;margin-bottom:6px;">${escapeHtml(item.title)}</div>` : ""}

      ${
        isOtp
          ? `<div style="margin:6px 0 8px;">
              <button class="otp-pill" data-item-action="copy_otp" data-item-id="${escapeHtml(item.itemId)}" data-otp="${escapeHtml(item.otpCode)}" title="点击复制验证码并标为已处理">
                <span>${escapeHtml(item.otpCode)}</span>
                <span style="font-size:11px;font-weight:500;">点击复制</span>
              </button>
            </div>`
          : ""
      }

      ${item.voiceTranscript && item.voiceTranscript !== item.textContent ? `<div style="white-space:pre-wrap">语音转写 · ${escapeHtml(item.voiceTranscript)}</div>` : ""}
      ${
        item.textContent
          ? !isOtp && (item.intentTag === "pkb_vault" || item.intentTag === "wechat_context" || looksLikeMarkdown(item.textContent))
            ? `<div class="md-compact" style="margin-top:4px;">${renderMarkdown(item.textContent)}</div>`
            : `<div style="white-space:pre-wrap;color:var(--text-secondary);font-size:13px;">${escapeHtml(item.textContent)}</div>`
          : ""
      }

      ${
        images.length
          ? `<div class="thumb-grid">${images
              .map((f) => {
                const src = attachmentUrl(item, f);
                return `<img class="thumb-img" loading="lazy" decoding="async" src="${src}" alt="${escapeHtml(f.fileName)}" data-action="lightbox" data-src="${src}" />`;
              })
              .join("")}</div>`
          : ""
      }

      ${
        otherFiles.length
          ? `<div class="btn-group" style="margin-top:8px;">${otherFiles
              .map(
                (f) => `
              ${mediaPreview(item, f)}
              <button class="btn btn-secondary btn-sm" data-item-action="open_preview" data-item-id="${escapeHtml(item.itemId)}" data-abs-path="${escapeHtml(f.absPath || "")}">
                ${escapeHtml(f.fileName)} (${escapeHtml(formatBytes(f.sizeBytes))})
              </button>
              <button class="btn btn-ghost btn-sm" data-item-action="reveal_finder" data-item-id="${escapeHtml(item.itemId)}" data-abs-path="${escapeHtml(f.absPath || "")}">
                Finder
              </button>`
              )
              .join("")}</div>`
          : ""
      }
    </article>
  `;
}

export async function renderInboxView(ctx, params = {}) {
  const res = await apiGet(`/api/inbox?limit=${state.limit}&itemsOnly=1`);
  if (!ctx.isCurrent()) return;
  state.items = Array.isArray(res.items) ? res.items : [];
  if (params.item) {
    state.search = "";
    state.tag = "all";
  }

  const getFilteredItems = () => {
    const q = state.search.trim().toLowerCase();
    return state.items.filter((item) => {
      if (state.tag !== "all" && item.intentTag !== state.tag) return false;
      if (state.onlyUnprocessed && item.processed) return false;
      if (q) {
        const hay = `${item.title || ""} ${item.textContent || ""} ${item.otpCode || ""} ${item.voiceTranscript || ""} ${(item.files || []).map((f) => f.fileName).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  };

  const results = () => {
    const filtered = getFilteredItems();
    return filtered.length ? filtered.map(renderItemCard).join("") : `<div class="card empty-state">当前筛选条件下暂无投递条目</div>`;
  };

  const draw = () => {
    const scopeUnprocessed = state.items.filter(
      (item) => !item.processed && (state.tag === "all" || item.intentTag === state.tag)
    ).length;
    const html = `
      <div class="view-stack">
        <div class="card" style="padding:12px 14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <div class="segmented">
              ${TAG_META.map(
                (t) => `<button class="seg-btn ${state.tag === t.id ? "active" : ""}" data-inb="tag" data-tag="${t.id}">${escapeHtml(t.label)}</button>`
              ).join("")}
            </div>
            <div class="btn-group">
              <button class="btn btn-sm ${state.onlyUnprocessed ? "" : "btn-secondary"}" data-inb="toggle-unprocessed">仅看未处理</button>
              <input class="input" id="inboxSearchInput" value="${escapeHtml(state.search)}" placeholder="搜索文字、验证码、文件名…" style="width:190px;" />
              <button class="btn btn-sm ${scopeUnprocessed > 0 ? "" : "btn-secondary"}" data-inb="mark-all-processed" ${scopeUnprocessed === 0 ? "disabled" : ""}>${scopeUnprocessed > 0 ? `全部标为已处理 (${scopeUnprocessed})` : "全部已处理"}</button>
              <button class="btn btn-secondary btn-sm" data-inb="clear-processed">清理已处理</button>
            </div>
          </div>
        </div>

        <div class="btn-group muted">在最近 ${state.items.length} 条投递中筛选
          ${state.items.length === state.limit ? '<button class="btn btn-sm btn-ghost" data-inb="more">再加载 80 条</button>' : ""}
        </div>
        <div class="list-stack" id="inboxItemsList">
          ${results()}
        </div>
      </div>
    `;
    ctx.setContent(html);
    ctx.observeInbox?.();

    const searchInput = document.getElementById("inboxSearchInput");
    if (searchInput) {
      searchInput.addEventListener("input", (e) => {
        state.search = e.target.value;
        const listEl = document.getElementById("inboxItemsList");
        if (listEl) listEl.innerHTML = results();
        ctx.observeInbox?.();
      });
    }
    const listWrap = document.getElementById("inboxItemsList");
    if (listWrap && typeof listWrap.addEventListener === "function") {
      listWrap.addEventListener("change", async (e) => {
        const sel = e.target;
        const itemId = sel?.dataset?.tagItemId;
        const nextTag = sel?.value;
        if (!itemId || !nextTag) return;
        try {
          const r = await callInboxAction({ action: "update_tag", itemId, intentTag: nextTag });
          ctx.toast(r.ok ? "分类标签已更新" : r.error || "更新失败", !r.ok);
          ctx.refreshStatus?.();
          ctx.refresh();
        } catch (err) {
          ctx.toast(err.message || "更新失败", true);
        }
      });
    }
  };

  draw();
  if (params.item && typeof document !== "undefined" && typeof document.querySelector === "function") {
    document.querySelector(`article[data-item-id="${CSS.escape(params.item)}"]`)?.scrollIntoView({ block: "center" });
    delete params.item;
  }

  ctx.bindClickHandler(async (el) => {
    const inb = el.dataset.inb;
    if (inb === "more") {
      state.limit += 80;
      return ctx.refresh();
    }
    if (inb === "tag") {
      state.tag = el.dataset.tag || "all";
      draw();
      return true;
    }
    if (inb === "toggle-unprocessed") {
      state.onlyUnprocessed = !state.onlyUnprocessed;
      draw();
      return true;
    }
    if (inb === "mark-all-processed") {
      const r = await callInboxAction({
        action: "mark_all_processed",
        ...(state.tag !== "all" ? { tag: state.tag } : {}),
      });
      const count = r.markedCount ?? 0;
      ctx.toast(r.ok ? (count > 0 ? `已将 ${count} 条标为已处理` : "当前已全部处理") : r.error || "操作失败", !r.ok);
      ctx.refreshStatus?.();
      ctx.refresh();
      return true;
    }
    if (inb === "clear-processed") {
      if (!window.confirm("确定清理全部已处理的收件箱记录吗？")) return true;
      const r = await callInboxAction({ action: "clear_processed" });
      ctx.toast(r.ok ? "已清理已处理条目" : r.error || "清理失败", !r.ok);
      ctx.refreshStatus?.();
      ctx.refresh();
      return true;
    }

    const itemAction = el.dataset.itemAction;
    if (!itemAction) return false;
    const itemId = el.dataset.itemId || "";
    const item = state.items.find((x) => x.itemId === itemId);

    try {
      if (itemAction === "copy_otp") {
        const otp = el.dataset.otp || "";
        await callInboxAction({ action: "copy_mac_clipboard", text: otp });
        if (itemId && item && !item.processed) {
          await callInboxAction({ action: "mark_processed", itemId, processed: true }).catch(() => {});
          ctx.toast("验证码已复制并标为已处理");
          ctx.refreshStatus?.();
          ctx.refresh();
        } else {
          ctx.toast("验证码已复制");
        }
      } else if (itemAction === "copy_image") {
        const absPath = el.dataset.absPath || "";
        const r = await callInboxAction({ action: "copy_image_clipboard", itemId, absPath });
        ctx.toast(r.ok ? "图片已复制到剪贴板（可 ⌘V 粘贴）" : r.error || "图片复制失败", !r.ok);
      } else if (itemAction === "copy_text" && item?.textContent) {
        await callInboxAction({ action: "copy_mac_clipboard", text: item.textContent });
        ctx.toast("已复制到剪贴板");
      } else if (itemAction === "send_to_agent" && item) {
        ctx.navigate?.("agents", { prompt: buildAgentHandoffPrompt(item) });
      } else if (itemAction === "toggle_processed") {
        const processed = el.dataset.next === "1";
        await callInboxAction({ action: "mark_processed", itemId, processed });
        ctx.toast(processed ? "已标为已处理" : "已标为未处理");
        ctx.refreshStatus?.();
        ctx.refresh();
      } else if (itemAction === "delete") {
        if (!window.confirm("确定删除这条投递吗？")) return true;
        await callInboxAction({ action: "delete_item", itemId });
        ctx.toast("条目已删除");
        ctx.refreshStatus?.();
        ctx.refresh();
      } else if (itemAction === "open_preview" || itemAction === "reveal_finder") {
        const absPath = el.dataset.absPath || "";
        const r = await callInboxAction({
          action: itemAction === "reveal_finder" ? "reveal_in_finder" : "open_preview",
          itemId,
          absPath,
        });
        if (!r.ok) ctx.toast(r.error || "打开失败", true);
      } else if (itemAction === "transcribe") {
        ctx.toast("正在调用本地语音识别转写…");
        const r = await callInboxAction({ action: "transcribe_item", itemId });
        ctx.toast(r.ok ? "转写完成" : r.error || "转写失败", !r.ok);
        ctx.refreshStatus?.();
        ctx.refresh();
      }
    } catch (err) {
      ctx.toast(err.message || "操作失败", true);
    }
    return true;
  });
}
