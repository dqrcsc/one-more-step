import { apiGet, apiPost, escapeHtml } from "../api.js";
import { renderMarkdown } from "../components/markdown.js";

const wxState = {
  subTab: "articles",
  articles: [],
  turns: [],
  schedules: [],
  selectedArticleId: null,
  articleDetail: null,
  docMode: "summary",
  rawMode: false,
};

function getCurrentDocText() {
  const d = wxState.articleDetail;
  if (!d) return "";
  if (wxState.docMode === "source") return d.sourceMarkdown || d.source_markdown || "";
  if (wxState.docMode === "note") return d.noteMarkdown || d.note_markdown || "";
  return d.summary || d.article?.summary || "";
}

export async function renderWeChatView(ctx, params = {}) {
  const overview = await apiGet("/api/wechat/overview").catch(() => ({ ok: false, offline: true }));
  if (overview.offline || overview.ok === false) {
    ctx.setContent(`
      <div class="view-stack">
        <div class="card empty-state">
          <div style="font-size:15px;font-weight:650;color:var(--text-primary);margin-bottom:6px;">微信尺素服务当前未运行</div>
          <div class="muted" style="margin-bottom:14px;">请确认「设置与诊断 → 同步与自动化」中已启用微信桥接，或检查尺素模型配置。</div>
          <div class="btn-group" style="justify-content:center;">
            <button class="btn btn-sm" data-action="nav" data-route="settings">前往系统设置</button>
            <a class="btn btn-secondary btn-sm" href="/wechat/config" target="_blank" rel="noopener">打开尺素配置页</a>
          </div>
        </div>
      </div>
    `);
    ctx.bindClickHandler(() => false);
    return;
  }

  wxState.articles = Array.isArray(overview.articles) ? overview.articles : [];
  wxState.turns = Array.isArray(overview.turns) ? overview.turns : [];
  wxState.schedules = Array.isArray(overview.schedules) ? overview.schedules : [];

  if (params.article) {
    const id = Number(params.article);
    if (Number.isFinite(id) && id > 0) {
      wxState.subTab = "articles";
      wxState.selectedArticleId = id;
    }
  } else if (!wxState.selectedArticleId && wxState.articles.length > 0) {
    wxState.selectedArticleId = wxState.articles[0].id;
  }

  if (wxState.subTab === "articles" && wxState.selectedArticleId) {
    const det = await apiGet(`/api/wechat/articles/${wxState.selectedArticleId}`).catch(() => null);
    wxState.articleDetail = det;
  }

  const draw = () => {
    const listHtml =
      wxState.subTab === "articles"
        ? wxState.articles
            .map(
              (a) => `
            <div class="list-item selectable ${wxState.selectedArticleId === a.id ? "selected" : ""}" data-wx="select-article" data-id="${a.id}">
              <div style="font-weight:600;font-size:13px;line-height:1.4;">${escapeHtml(a.title || "未命名文章")}</div>
              <div class="muted" style="font-size:11.5px;margin-top:4px;">${escapeHtml(a.source || a.accountName || "公众号")} · ${escapeHtml(a.createdAt || a.created_at || "")}</div>
            </div>`
            )
            .join("") || `<div class="empty-state">暂无文章</div>`
        : wxState.subTab === "turns"
          ? wxState.turns
              .map(
                (t) => `
              <div class="list-item">
                <div style="font-weight:600;font-size:12.5px;">${escapeHtml(t.userText || t.question || "速记对话")}</div>
                <div class="muted" style="font-size:12px;margin-top:5px;white-space:pre-wrap;">${escapeHtml(String(t.assistantText || t.answer || "").slice(0, 280))}</div>
              </div>`
              )
              .join("") || `<div class="empty-state">暂无速记与对话</div>`
          : wxState.schedules
              .map(
                (sc) => `
              <div class="list-item">
                <div class="btn-group" style="justify-content:space-between;width:100%;">
                  <strong>${escapeHtml(sc.title || sc.name || "定时任务")}</strong>
                  <span class="chip ${sc.enabled === false ? "" : "chip-green"}">${escapeHtml(sc.cron || sc.schedule || "已配置")}</span>
                </div>
                <div class="muted" style="font-size:12px;margin-top:4px;">${escapeHtml(sc.prompt || sc.description || "")}</div>
              </div>`
              )
              .join("") || `<div class="empty-state">暂无定时提醒与早报</div>`;

    const docText = getCurrentDocText();
    const articleTitle = wxState.articleDetail?.article?.title || wxState.articleDetail?.title || "选择左侧文章开始阅读";

    const readerHtml =
      wxState.subTab === "articles"
        ? `
          <div class="card">
            <div class="card-header">
              <div>
                <div class="card-title">${escapeHtml(articleTitle)}</div>
                <div class="card-desc">${escapeHtml(wxState.articleDetail?.article?.source || "")}</div>
              </div>
              <div class="btn-group">
                ${wxState.selectedArticleId ? `<button class="btn btn-sm" data-wx="push-phone">推到手机朗读</button>` : ""}
                <button class="btn btn-secondary btn-sm" data-wx="copy-doc">复制正文</button>
              </div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
              <div class="segmented">
                <button class="seg-btn ${wxState.docMode === "summary" ? "active" : ""}" data-wx="doc-mode" data-mode="summary">初筛摘要</button>
                <button class="seg-btn ${wxState.docMode === "source" ? "active" : ""}" data-wx="doc-mode" data-mode="source">原文</button>
                <button class="seg-btn ${wxState.docMode === "note" ? "active" : ""}" data-wx="doc-mode" data-mode="note">分析报告</button>
              </div>
              <button class="btn btn-ghost btn-sm" data-wx="toggle-raw">${wxState.rawMode ? "切换富文本阅读" : "查看 Markdown 源码"}</button>
            </div>
            ${
              docText
                ? wxState.rawMode
                  ? `<pre class="mono" style="white-space:pre-wrap;font-size:12px;background:var(--bg-surface-2);padding:12px;border-radius:8px;">${escapeHtml(docText)}</pre>`
                  : renderMarkdown(docText)
                : `<div class="empty-state">当前模式暂无内容</div>`
            }
          </div>
        `
        : `<div class="card"><div class="card-title" style="margin-bottom:10px;">${wxState.subTab === "turns" ? "微信速记与对话流" : "定时提醒与早报列表"}</div><div class="list-stack">${listHtml}</div></div>`;

    const html = `
      <div class="view-stack">
        <div class="card" style="padding:12px 14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <div class="segmented">
              <button class="seg-btn ${wxState.subTab === "articles" ? "active" : ""}" data-wx="subtab" data-sub="articles">文章收件箱 (${wxState.articles.length})</button>
              <button class="seg-btn ${wxState.subTab === "turns" ? "active" : ""}" data-wx="subtab" data-sub="turns">微信速记 (${wxState.turns.length})</button>
              <button class="seg-btn ${wxState.subTab === "schedules" ? "active" : ""}" data-wx="subtab" data-sub="schedules">定时任务 (${wxState.schedules.length})</button>
            </div>
            <div class="btn-group" style="flex:1;justify-content:flex-end;">
              <input class="input" id="wxIngestUrl" placeholder="粘贴公众号或网页链接快速抓取伴读…" style="max-width:300px;" />
              <button class="btn btn-sm" data-wx="ingest">抓取</button>
              <a class="btn btn-secondary btn-sm" href="/wechat/config" target="_blank" rel="noopener">尺素模型配置</a>
            </div>
          </div>
        </div>

        ${
          wxState.subTab === "articles"
            ? `<div class="split-pane"><div class="list-stack" style="max-height:74vh;overflow-y:auto;">${listHtml}</div><div>${readerHtml}</div></div>`
            : readerHtml
        }
      </div>
    `;

    ctx.setContent(html);
  };

  draw();

  ctx.bindClickHandler(async (el) => {
    const wx = el.dataset.wx;
    if (!wx) return false;
    try {
      if (wx === "subtab") {
        wxState.subTab = el.dataset.sub || "articles";
        draw();
      } else if (wx === "select-article") {
        wxState.selectedArticleId = Number(el.dataset.id);
        wxState.articleDetail = await apiGet(`/api/wechat/articles/${wxState.selectedArticleId}`).catch(() => null);
        draw();
      } else if (wx === "doc-mode") {
        wxState.docMode = el.dataset.mode || "summary";
        draw();
      } else if (wx === "toggle-raw") {
        wxState.rawMode = !wxState.rawMode;
        draw();
      } else if (wx === "copy-doc") {
        const text = getCurrentDocText();
        if (!text) return true;
        await navigator.clipboard?.writeText(text).catch(() => {});
        ctx.toast("已复制当前文档内容");
      } else if (wx === "push-phone") {
        if (!wxState.selectedArticleId) return true;
        const r = await apiPost("/api/wechat/to-phone", {
          articleId: wxState.selectedArticleId,
          title: wxState.articleDetail?.article?.title || wxState.articleDetail?.title,
          markdown: getCurrentDocText(),
        });
        ctx.toast(r.ok ? "已推送至手机伴读流" : r.error || "推送失败", !r.ok);
      } else if (wx === "ingest") {
        const url = document.getElementById("wxIngestUrl")?.value?.trim();
        if (!url) {
          ctx.toast("请先粘贴文章链接", true);
          return true;
        }
        ctx.toast("正在提交抓取分析…");
        const r = await apiPost("/api/ingest", { url });
        ctx.toast(r.ok ? "已提交尺素抓取任务" : r.error || "抓取失败", !r.ok);
        if (r.ok) ctx.refresh();
      }
    } catch (err) {
      ctx.toast(err.message || "操作失败", true);
    }
    return true;
  });
}
