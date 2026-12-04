import { apiGet, callInboxAction, escapeHtml, formatBytes, formatRelativeTime } from "../api.js";

const state = {
  tag: "all",
  onlyUnprocessed: false,
  search: "",
  items: [],
};

const TAG_META = [
  { id: "all", label: "全部" },
  { id: "sms_otp", label: "验证码" },
  { id: "default_inbox", label: "默认 Inbox" },
  { id: "pkb_vault", label: "存知识库" },
  { id: "voice_idea", label: "我有想法" },
  { id: "ui_bug", label: "修 UI 报错" },
  { id: "browser_download", label: "浏览器直传" },
];

function tagBadge(tag) {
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

function renderItemCard(item) {
  const isOtp = item.intentTag === "sms_otp" && item.otpCode;
  const files = Array.isArray(item.files) ? item.files : [];
  const images = files.filter((f) => String(f.mimeType || "").startsWith("image/"));
  const otherFiles = files.filter((f) => !String(f.mimeType || "").startsWith("image/"));

  return `
    <article class="list-item" data-item-id="${escapeHtml(item.itemId)}">
      <div class="card-header" style="margin-bottom:8px;">
        <div class="btn-group">
          ${tagBadge(item.intentTag)}
          ${item.processed ? `<span class="chip">已处理</span>` : `<span class="chip chip-blue">未处理</span>`}
          <span class="muted tabular" style="font-size:12px;">${escapeHtml(formatRelativeTime(item.createdAtMs))}</span>
        </div>
        <div class="btn-group">
          ${item.textContent ? `<button class="btn btn-ghost btn-sm" data-item-action="copy_text" data-item-id="${escapeHtml(item.itemId)}">复制文本</button>` : ""}
          ${files.some((f) => String(f.mimeType || "").startsWith("audio/")) ? `<button class="btn btn-ghost btn-sm" data-item-action="transcribe" data-item-id="${escapeHtml(item.itemId)}">语音转写</button>` : ""}
          <button class="btn btn-ghost btn-sm" data-item-action="toggle_processed" data-item-id="${escapeHtml(item.itemId)}" data-next="${item.processed ? "0" : "1"}">${item.processed ? "标为未处理" : "标为已处理"}</button>
          <button class="btn btn-danger btn-sm" data-item-action="delete" data-item-id="${escapeHtml(item.itemId)}">删除</button>
        </div>
      </div>

      ${item.title ? `<div style="font-weight:600;margin-bottom:6px;">${escapeHtml(item.title)}</div>` : ""}

      ${
        isOtp
          ? `<div style="margin:6px 0 8px;">
              <button class="otp-pill" data-item-action="copy_otp" data-otp="${escapeHtml(item.otpCode)}" title="点击复制验证码">
                <span>${escapeHtml(item.otpCode)}</span>
                <span style="font-size:11px;font-weight:500;">点击复制</span>
              </button>
            </div>`
          : ""
      }

      ${item.textContent ? `<div style="white-space:pre-wrap;color:var(--text-secondary);font-size:13px;">${escapeHtml(item.textContent)}</div>` : ""}

      ${
        images.length
          ? `<div class="thumb-grid">${images
              .map((f) => {
                const src = `/api/inbox/file?itemId=${encodeURIComponent(item.itemId)}&fileName=${encodeURIComponent(f.fileName)}`;
                return `<img class="thumb-img" src="${src}" alt="${escapeHtml(f.fileName)}" data-action="lightbox" data-src="${src}" />`;
              })
              .join("")}</div>`
          : ""
      }

      ${
        otherFiles.length
          ? `<div class="btn-group" style="margin-top:8px;">${otherFiles
              .map(
                (f) => `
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
  const res = await apiGet("/api/inbox?limit=80").catch(() => ({ ok: false, items: [] }));
  state.items = Array.isArray(res.items) ? res.items : [];
  if (params.item) {
    state.search = "";
    state.tag = "all";
  }

  const draw = () => {
    const q = state.search.trim().toLowerCase();
    const filtered = state.items.filter((item) => {
      if (state.tag !== "all" && item.intentTag !== state.tag) return false;
      if (state.onlyUnprocessed && item.processed) return false;
      if (q) {
        const hay = `${item.title || ""} ${item.textContent || ""} ${item.otpCode || ""} ${(item.files || []).map((f) => f.fileName).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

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
              <input class="input" id="inboxSearchInput" value="${escapeHtml(state.search)}" placeholder="搜索文字、验证码、文件名…" style="width:210px;" />
              <button class="btn btn-secondary btn-sm" data-inb="clear-processed">清理已处理</button>
            </div>
          </div>
        </div>

        <div class="list-stack" id="inboxItemsList">
          ${filtered.length ? filtered.map(renderItemCard).join("") : `<div class="card empty-state">当前筛选条件下暂无投递条目</div>`}
        </div>
      </div>
    `;
    ctx.setContent(html);

    const searchInput = document.getElementById("inboxSearchInput");
    if (searchInput) {
      searchInput.addEventListener("input", (e) => {
        state.search = e.target.value;
        draw();
      });
    }
  };

  draw();

  ctx.bindClickHandler(async (el) => {
    const inb = el.dataset.inb;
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
    if (inb === "clear-processed") {
      if (!window.confirm("确定清理全部已处理的收件箱记录吗？")) return true;
      const r = await callInboxAction({ action: "clear_processed" });
      ctx.toast(r.ok ? "已清理已处理条目" : r.error || "清理失败", !r.ok);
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
        await navigator.clipboard?.writeText(otp).catch(() => {});
        await callInboxAction({ action: "copy_mac_clipboard", text: otp });
        ctx.toast(`验证码 ${otp} 已复制`);
      } else if (itemAction === "copy_text" && item?.textContent) {
        await navigator.clipboard?.writeText(item.textContent).catch(() => {});
        await callInboxAction({ action: "copy_mac_clipboard", text: item.textContent });
        ctx.toast("已复制到剪贴板");
      } else if (itemAction === "toggle_processed") {
        const processed = el.dataset.next === "1";
        await callInboxAction({ action: "mark_processed", itemId, processed });
        ctx.toast(processed ? "已标为已处理" : "已标为未处理");
        ctx.refresh();
      } else if (itemAction === "delete") {
        await callInboxAction({ action: "delete_item", itemId });
        ctx.toast("条目已删除");
        ctx.refresh();
      } else if (itemAction === "open_preview" || itemAction === "reveal_finder") {
        const absPath = el.dataset.absPath || "";
        const r = await callInboxAction({
          action: "open_preview",
          itemId,
          absPath,
          reveal: itemAction === "reveal_finder",
        });
        if (!r.ok) ctx.toast(r.error || "打开失败", true);
      } else if (itemAction === "transcribe") {
        ctx.toast("正在调用本地语音识别转写…");
        const r = await callInboxAction({ action: "transcribe_item", itemId });
        ctx.toast(r.ok ? "转写完成" : r.error || "转写失败", !r.ok);
        ctx.refresh();
      }
    } catch (err) {
      ctx.toast(err.message || "操作失败", true);
    }
    return true;
  });
}
