import { apiGet, apiPost, escapeHtml, formatBytes, formatRelativeTime } from "../api.js";

const selectedAssetIds = new Set();
let draftTitle = "";
let draftPrompt = "";
let draftAspectRatio = "16:9";
let draftMode = "video";

const PROMPT_MODIFIERS = [
  { label: "电影级运镜", snippet: "cinematic slow dolly-in camera movement, shallow depth of field, 35mm film grain" },
  { label: "自然黄金光", snippet: "warm golden hour natural sunlight, soft volumetric lighting, rich color grading" },
  { label: "慢动作特写", snippet: "ultra smooth 120fps slow motion close-up, crisp micro-details, dramatic focus pull" },
  { label: "9:16 竖屏大片", snippet: "vertical 9:16 framing optimized for mobile, dynamic subject centered" },
  { label: "航拍大景", snippet: "sweeping aerial drone establishing shot, grand atmospheric perspective" },
];

export async function renderFlowView(ctx) {
  const res = await apiGet("/api/workbench/flow");
  drawFlow(ctx, res);
}

function drawFlow(ctx, res) {
  if (!ctx.isCurrent()) return;
  const flow = res.flow;
  const phoneOnline = Boolean(res.phoneOnline);
  const assets = Array.isArray(flow.assets) ? flow.assets : [];
  const prompts = Array.isArray(flow.recentPrompts) ? flow.recentPrompts : [];
  const videoAssets = assets.filter((a) => a.kind === "video");

  // Drop stale selections
  for (const id of [...selectedAssetIds]) {
    if (!assets.some((a) => a.id === id)) selectedAssetIds.delete(id);
  }

  const watchLabel = flow.watchActive
    ? `监听中 (${Math.max(1, Math.ceil((flow.watchRemainingSec || 0) / 60))} 分钟)`
    : "未开启";

  const html = `
    <div class="view-stack">
      <div class="grid-4">
        <div class="stat-card">
          <div class="stat-label">额度与账号方式</div>
          <div class="stat-value" style="font-size:16px;color:var(--accent)">Google 订阅直用</div>
          <div class="stat-sub">复用本机 Chrome 登录态，零 API 额外费用</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Downloads 自动回流</div>
          <div class="stat-value" style="font-size:16px;color:${flow.watchActive ? "var(--green)" : "var(--text-muted)"}">${escapeHtml(watchLabel)}</div>
          <div class="stat-sub">Flow 点击下载后自动收入 OMS 素材库</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">已回流成片与素材</div>
          <div class="stat-value">${assets.length}</div>
          <div class="stat-sub">视频 ${videoAssets.length} · 图片 ${assets.length - videoAssets.length}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">手机联动回传</div>
          <div class="stat-value" style="font-size:16px;color:${phoneOnline ? "var(--green)" : "var(--text-muted)"}">${phoneOnline ? "手机在线" : "手机离线"}</div>
          <div class="stat-sub">成片可一键推送到小米手机</div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">🎬 Google Flow 导演送镜台</div>
            <div class="card-desc">写好分镜 Prompt 后一键以独立应用窗打开 Google Flow（自动复制到 Mac 剪贴板，⌘V 即可生成；同时开启下载目录自动回流）</div>
          </div>
          <div class="btn-group">
            <button class="btn btn-sm" data-flow="open-app">🎬 独立窗口打开 Flow</button>
            <button class="btn btn-secondary btn-sm" data-flow="open-tab">Chrome 标签打开</button>
            <button class="btn btn-secondary btn-sm" data-flow="toggle-watch" data-active="${flow.watchActive ? "1" : "0"}">${flow.watchActive ? "停止回流监听" : "开启 30m 自动回流"}</button>
            <button class="btn btn-ghost btn-sm" data-flow="import-downloads">扫描 Downloads 导入</button>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 140px 140px;gap:10px;margin-bottom:10px;">
          <input id="flowTitleInput" class="input" type="text" placeholder="项目 / 镜头标题（可选，便于自动给回流成片打标签）" value="${escapeHtml(draftTitle)}" />
          <select id="flowModeSelect" class="select">
            <option value="video" ${draftMode === "video" ? "selected" : ""}>Veo 视频</option>
            <option value="image" ${draftMode === "image" ? "selected" : ""}>Imagen / 图片</option>
          </select>
          <select id="flowRatioSelect" class="select">
            <option value="16:9" ${draftAspectRatio === "16:9" ? "selected" : ""}>16:9 横屏</option>
            <option value="9:16" ${draftAspectRatio === "9:16" ? "selected" : ""}>9:16 竖屏</option>
          </select>
        </div>

        <textarea id="flowPromptInput" class="textarea" rows="4" style="width:100%;resize:vertical;font-family:inherit;line-height:1.55;" placeholder="输入英文或中文分镜描述（从手机 OMS 创意工坊点「送 Mac Flow 窗」也会自动同步到这里并复制进剪贴板）…">${escapeHtml(draftPrompt)}</textarea>

        <div class="btn-group" style="margin-top:10px;flex-wrap:wrap;">
          <span class="muted" style="font-size:12px;">运镜质感追加：</span>
          ${PROMPT_MODIFIERS.map(
            (m, i) => `<button class="btn btn-ghost btn-sm" data-flow="append-mod" data-mod-idx="${i}">+ ${escapeHtml(m.label)}</button>`
          ).join("")}
        </div>
      </div>

      ${
        prompts.length > 0
          ? `<div class="card">
              <div class="card-header">
                <div>
                  <div class="card-title">最近送镜记录 (${prompts.length})</div>
                  <div class="card-desc">来自 Mac 工作台或手机 OMS 视频工坊的分镜，点击一键复用并打开 Flow</div>
                </div>
              </div>
              <div style="display:flex;flex-direction:column;gap:8px;">
                ${prompts
                  .slice(0, 8)
                  .map(
                    (p) => `
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 12px;border:1px solid var(--border-subtle);border-radius:10px;background:var(--bg-surface-2);">
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:600;font-size:13px;">${escapeHtml(p.title)} <span class="muted" style="font-weight:400;font-size:11px;">· ${p.source === "phone" ? "来自手机" : "Mac"} · ${escapeHtml(p.aspectRatio)} · ${escapeHtml(formatRelativeTime(p.sentAtMs))}</span></div>
                      <div class="muted" style="font-size:12px;margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.prompt)}</div>
                    </div>
                    <div class="btn-group" style="flex-shrink:0;">
                      <button class="btn btn-secondary btn-sm" data-flow="reuse-prompt" data-prompt-id="${escapeHtml(p.id)}">填入</button>
                      <button class="btn btn-sm" data-flow="relaunch-prompt" data-prompt-id="${escapeHtml(p.id)}">复制并打开 Flow</button>
                    </div>
                  </div>`
                  )
                  .join("")}
              </div>
            </div>`
          : ""
      }

      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">📦 Flow 成片自动回流素材库 (${assets.length})</div>
            <div class="card-desc">在 Flow 生成并下载 MP4 / PNG 后，OMS 会自动归档至本库；勾选多个视频片段可一键调用 Mac FFmpeg 合成完整成片</div>
          </div>
          <div class="btn-group">
            <button class="btn btn-sm" data-flow="assemble-selected" ${selectedAssetIds.size === 0 ? "disabled" : ""}>✂️ 拼接选中视频 (${selectedAssetIds.size})</button>
            <button class="btn btn-secondary btn-sm" data-flow="import-downloads">立即扫描导入</button>
          </div>
        </div>

        ${
          assets.length === 0
            ? `<div class="empty-state" style="padding:28px 16px;text-align:center;">
                 <div style="font-size:14px;font-weight:600;margin-bottom:6px;">还没有回流的 Flow 素材</div>
                 <div class="muted" style="font-size:12px;">点击上方「独立窗口打开 Flow」，用你的 Google 订阅额度生成视频或图片并点击下载，OMS 会自动收入这里。</div>
               </div>`
            : `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;">
                ${assets
                  .map((a) => {
                    const checked = selectedAssetIds.has(a.id);
                    const assetUrl = `/api/workbench/flow/asset/${encodeURIComponent(a.id)}`;
                    return `
                    <div style="border:1px solid ${checked ? "var(--accent)" : "var(--border-subtle)"};border-radius:12px;overflow:hidden;background:var(--bg-surface-2);display:flex;flex-direction:column;">
                      <div style="background:#090d16;height:156px;display:flex;align-items:center;justify-content:center;position:relative;">
                        ${
                          a.kind === "video"
                            ? `<video src="${assetUrl}" controls preload="metadata" style="width:100%;height:100%;object-fit:contain;"></video>`
                            : `<img src="${assetUrl}" alt="${escapeHtml(a.fileName)}" style="width:100%;height:100%;object-fit:cover;cursor:pointer;" data-flow="preview-img" data-src="${assetUrl}" />`
                        }
                      </div>
                      <div style="padding:10px 12px;display:flex;flex-direction:column;gap:6px;flex:1;">
                        <div style="display:flex;align-items:center;gap:6px;">
                          ${
                            a.kind === "video"
                              ? `<input type="checkbox" data-flow-select="${escapeHtml(a.id)}" ${checked ? "checked" : ""} title="勾选参与 FFmpeg 拼片" />`
                              : ""
                          }
                          <div style="font-weight:600;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;" title="${escapeHtml(a.fileName)}">${escapeHtml(a.promptTitle || a.fileName)}</div>
                        </div>
                        <div class="muted" style="font-size:11px;">${a.kind === "video" ? "视频" : "图片"} · ${escapeHtml(formatBytes(a.sizeBytes))} · ${escapeHtml(formatRelativeTime(a.importedAtMs))}</div>
                        <div class="btn-group" style="margin-top:auto;padding-top:4px;flex-wrap:wrap;">
                          <button class="btn btn-secondary btn-sm" data-flow="push-phone" data-asset-id="${escapeHtml(a.id)}" ${phoneOnline ? "" : "disabled"}>📱 发到手机</button>
                          <button class="btn btn-ghost btn-sm" data-flow="reveal-asset" data-asset-id="${escapeHtml(a.id)}">📂 访达</button>
                          <button class="btn btn-ghost btn-sm" data-flow="delete-asset" data-asset-id="${escapeHtml(a.id)}">删除</button>
                        </div>
                      </div>
                    </div>`;
                  })
                  .join("")}
              </div>`
        }
      </div>
    </div>
  `;

  ctx.setContent(html);

  const syncDraftFromDom = () => {
    const t = document.getElementById("flowTitleInput");
    const p = document.getElementById("flowPromptInput");
    const r = document.getElementById("flowRatioSelect");
    const m = document.getElementById("flowModeSelect");
    if (t) draftTitle = t.value;
    if (p) draftPrompt = p.value;
    if (r) draftAspectRatio = r.value;
    if (m) draftMode = m.value;
  };

  const rootEl = ctx.container || document.getElementById("viewContainer");
  rootEl?.querySelectorAll("input:not([data-flow-select]), textarea, select").forEach((input) => {
    input.addEventListener("input", syncDraftFromDom);
  });
  rootEl?.querySelectorAll("input[data-flow-select]").forEach((cb) => {
    cb.addEventListener("change", () => {
      const id = cb.getAttribute("data-flow-select");
      if (!id) return;
      if (cb.checked) selectedAssetIds.add(id);
      else selectedAssetIds.delete(id);
      syncDraftFromDom();
      drawFlow(ctx, res);
    });
  });

  ctx.bindClickHandler(async (target) => {
    const el = target.closest("[data-flow]");
    if (!el) return;
    const action = el.getAttribute("data-flow");
    syncDraftFromDom();

    try {
      if (action === "open-app" || action === "open-tab") {
        const out = await apiPost("/api/workbench/flow/open", {
          title: draftTitle,
          prompt: draftPrompt,
          aspectRatio: draftAspectRatio,
          mode: draftMode,
          windowMode: action === "open-tab" ? "tab" : "app",
          autoWatchMinutes: 30,
        });
        ctx.toast(out.message || "已打开 Google Flow", !out.ok);
        ctx.refresh();
      } else if (action === "append-mod") {
        const idx = Number(el.getAttribute("data-mod-idx"));
        const mod = PROMPT_MODIFIERS[idx];
        if (mod) {
          draftPrompt = draftPrompt.trim() ? `${draftPrompt.trim()}, ${mod.snippet}` : mod.snippet;
          const p = document.getElementById("flowPromptInput");
          if (p) p.value = draftPrompt;
          ctx.toast(`已追加：${mod.label}`);
        }
      } else if (action === "toggle-watch") {
        const currentlyActive = el.getAttribute("data-active") === "1";
        const out = await apiPost("/api/workbench/flow/watch", { active: !currentlyActive, minutes: 30 });
        ctx.toast(out.message || "已更新监听状态");
        ctx.refresh();
      } else if (action === "import-downloads") {
        const out = await apiPost("/api/workbench/flow/import", { sinceMinutes: 60 });
        ctx.toast(out.message || "扫描完成");
        ctx.refresh();
      } else if (action === "reuse-prompt" || action === "relaunch-prompt") {
        const pid = el.getAttribute("data-prompt-id");
        const found = prompts.find((item) => item.id === pid);
        if (!found) return;
        draftTitle = found.title || "";
        draftPrompt = found.prompt || "";
        draftAspectRatio = found.aspectRatio || "16:9";
        draftMode = found.mode || "video";
        if (action === "relaunch-prompt") {
          const out = await apiPost("/api/workbench/flow/open", {
            title: draftTitle,
            prompt: draftPrompt,
            aspectRatio: draftAspectRatio,
            mode: draftMode,
            windowMode: "app",
            autoWatchMinutes: 30,
          });
          ctx.toast(out.message || "已复制并打开 Google Flow", !out.ok);
        } else {
          ctx.toast("已填入送镜台");
        }
        ctx.refresh();
      } else if (action === "preview-img") {
        const src = el.getAttribute("data-src");
        if (src) ctx.openLightbox(src);
      } else if (action === "reveal-asset") {
        const assetId = el.getAttribute("data-asset-id");
        const out = await apiPost("/api/workbench/flow/reveal", { assetId });
        ctx.toast(out.message || "已定位", !out.ok);
      } else if (action === "push-phone") {
        const assetId = el.getAttribute("data-asset-id");
        ctx.toast("正在推送素材到手机…");
        const out = await apiPost("/api/workbench/flow/push-phone", { assetId });
        ctx.toast(out.message || (out.ok ? "已推送到手机" : "推送失败"), !out.ok);
      } else if (action === "delete-asset") {
        const assetId = el.getAttribute("data-asset-id");
        if (!window.confirm("确定从素材库移除这个素材吗？")) return;
        await apiPost("/api/workbench/flow/delete", { assetId });
        selectedAssetIds.delete(assetId);
        ctx.toast("已从素材库移除");
        ctx.refresh();
      } else if (action === "assemble-selected") {
        if (selectedAssetIds.size === 0) return;
        ctx.toast("正在调用 Mac FFmpeg 拼接选中片段…");
        const out = await apiPost("/api/workbench/flow/assemble", {
          assetIds: [...selectedAssetIds],
          aspectRatio: draftAspectRatio,
          transitionStyle: "crossfade",
          title: draftTitle || undefined,
        });
        ctx.toast(out.message || (out.ok ? "拼接完成" : "拼接失败"), !out.ok);
        selectedAssetIds.clear();
        ctx.refresh();
      }
    } catch (err) {
      ctx.toast(err?.message || "操作失败", true);
    }
  });
}
