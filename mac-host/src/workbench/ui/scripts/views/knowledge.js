import { apiGet, apiPost, escapeHtml } from "../api.js";
import { renderMarkdown } from "../components/markdown.js";

function resolveRelativeVaultPath(docPath, rawTarget) {
  const cleaned = String(rawTarget || "").split("#")[0].trim().replace(/\\/g, "/");
  if (!cleaned || cleaned.startsWith("/") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned)) return null;
  const baseParts = String(docPath || "").replace(/\\/g, "/").split("/").slice(0, -1);
  const segs = [...baseParts, ...cleaned.split("/")];
  const out = [];
  for (const s of segs) {
    if (!s || s === ".") continue;
    if (s === "..") {
      if (!out.length) return null;
      out.pop();
    } else {
      out.push(s);
    }
  }
  return out.length ? out.join("/") : null;
}

let knTab = "brief";
let vaultHits = [];
let vaultQuery = "";

export async function renderKnowledgeView(ctx, params = {}) {
  const data = await apiGet("/api/workbench/knowledge/overview");
  if (!ctx.isCurrent()) return;
  if (params.search) {
    const result = await apiGet(`/api/workbench/knowledge/vault/search?q=${encodeURIComponent(params.search)}&limit=20`);
    if (!ctx.isCurrent()) return;
    knTab = "vault";
    vaultQuery = params.search;
    vaultHits = result.result?.hits || [];
    delete params.search;
  }
  const brief = data.brief || {};
  const commitments = Array.isArray(data.commitments) ? data.commitments : [];
  const profileEntries = data.memoryCenter?.profileEntries || [];
  const workingEntries = data.workingMemory || [];
  const books = Array.isArray(data.books) ? data.books : [];

  const drawBriefTab = () => `
    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">今日简报</div>
            <div class="card-desc">${escapeHtml(brief.dateLabel || "随行助理每日汇总")}</div>
          </div>
        </div>
        ${
          brief.headline
            ? `<div style="font-size:15px;font-weight:650;margin-bottom:8px;">${escapeHtml(brief.headline)}</div>`
            : ""
        }
        ${
          Array.isArray(brief.nudges) && brief.nudges.length
            ? `<ul style="margin:0;padding-left:18px;color:var(--text-secondary);">${brief.nudges
                .map((h) => `<li style="margin-bottom:6px;">${escapeHtml(typeof h === "string" ? h : h.title || h.text || "")}</li>`)
                .join("")}</ul>`
            : `<div class="empty-state" style="padding:18px;">今日暂无新增高亮简报</div>`
        }
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">待办与承诺（${commitments.filter((c) => c.status === "open").length} 待完成）</div>
            <div class="card-desc">与手机端随行助理实时双向同步</div>
          </div>
        </div>
        <div class="btn-group" style="margin-bottom:12px;">
          <input class="input" id="knTodoTitle" placeholder="新增待办事项…" style="flex:1;" />
          <input class="input" id="knTodoDue" placeholder="时间提示（可选）" style="width:130px;" />
          <button class="btn btn-sm" data-kn="add-todo">添加</button>
        </div>
        <div class="list-stack">
          ${
            commitments.length
              ? commitments
                  .map(
                    (c) => `
                <div class="form-row" style="padding:8px 0;">
                  <label style="display:flex;align-items:center;gap:9px;cursor:pointer;flex:1;">
                    <input type="checkbox" ${c.status === "done" ? "checked" : ""} data-kn="toggle-todo" data-id="${escapeHtml(c.id)}" />
                    <span style="${c.status === "done" ? "text-decoration:line-through;color:var(--text-muted);" : "font-weight:550;"}">${escapeHtml(c.title)}</span>
                    ${c.dueHint ? `<span class="chip">${escapeHtml(c.dueHint)}</span>` : ""}
                  </label>
                  <button class="btn btn-ghost btn-sm" data-kn="delete-todo" data-id="${escapeHtml(c.id)}">删除</button>
                </div>`
                  )
                  .join("")
              : `<div class="empty-state" style="padding:18px;">暂无待办事项</div>`
          }
        </div>
      </div>
    </div>
  `;

  const drawMemoryTab = () => `
    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">长期画像记忆（${profileEntries.length}）</div>
            <div class="card-desc">Living Memory V2 沉淀的长期偏好与背景事实</div>
          </div>
        </div>
        <div class="btn-group" style="margin-bottom:12px;">
          <input class="input" id="knProfileText" placeholder="手动补充一条长期记忆…" style="flex:1;" />
          <button class="btn btn-sm" data-kn="add-profile">添加</button>
        </div>
        <div class="list-stack">
          ${
            profileEntries.length
              ? profileEntries
                  .map(
                    (e) => `
                <div class="list-item" style="padding:10px 12px;">
                  <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">
                    <div style="font-size:13px;">${escapeHtml(e.text)}</div>
                    <button class="btn btn-secondary btn-sm" data-kn="edit-profile" data-id="${escapeHtml(e.id)}">编辑</button>
                    <button class="btn btn-ghost btn-sm" data-kn="del-profile" data-id="${escapeHtml(e.id || e.text)}">删除</button>
                  </div>
                  <div class="muted" style="font-size:11px;margin-top:4px;">${escapeHtml(e.originDetail || e.source || "")}</div>
                </div>`
                  )
                  .join("")
              : `<div class="empty-state">暂无长期画像记忆</div>`
          }
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">L1 工作记忆（${workingEntries.length}）</div>
            <div class="card-desc">近期对话自动提炼的活跃上下文观察</div>
          </div>
        </div>
        <div class="btn-group" style="margin-bottom:12px;">
          <input class="input" id="knWorkingText" placeholder="添加工作记忆观察…" style="flex:1;" />
          <button class="btn btn-sm" data-kn="add-working">添加</button>
        </div>
        <div class="list-stack">
          ${
            workingEntries.length
              ? workingEntries
                  .map(
                    (text) => `
                <div class="list-item" style="padding:10px 12px;display:flex;justify-content:space-between;gap:8px;align-items:center;">
                  <div style="font-size:13px;">${escapeHtml(text)}</div>
                  <button class="btn btn-ghost btn-sm" data-kn="del-working" data-text="${escapeHtml(text)}">移除</button>
                </div>`
                  )
                  .join("")
              : `<div class="empty-state">暂无工作记忆条目</div>`
          }
        </div>
      </div>
    </div>
  `;

  const drawVaultTab = () => `
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">本地知识库检索（Vault）</div>
          <div class="card-desc mono">${escapeHtml(data.vaultRoot || "未检测到 Vault 目录")}</div>
        </div>
        <button class="btn btn-secondary btn-sm" data-kn="reindex">重建 Vault 索引</button>
      </div>
      <div class="btn-group" style="margin-bottom:14px;">
        <input class="input" id="knVaultQuery" value="${escapeHtml(vaultQuery)}" placeholder="输入关键词搜索知识库笔记…" style="flex:1;" />
        <button class="btn btn-sm" data-kn="search-vault">检索</button>
      </div>
      <div class="list-stack">
        ${
          vaultHits.length
            ? vaultHits
                .map((hit) => {
                  const path = hit.source === "vault" ? hit.pathOrRef : hit.relPath;
                  const action = path ? `data-kn="open-vault-doc" data-path="${escapeHtml(path)}"`
                    : hit.articleId ? `data-kn="open-article" data-id="${escapeHtml(hit.articleId)}"` : "";
                  return `
                    <div class="list-item ${action ? "selectable" : ""}" ${action}>
                      <div style="font-weight:600;">${escapeHtml(hit.title || hit.pathOrRef)}</div>
                      <div class="muted mono" style="font-size:11.5px;margin:2px 0 6px;">${escapeHtml(path || hit.category || hit.source)}${action ? "" : " · 仅摘要"}</div>
                      <div style="font-size:12.5px;color:var(--text-secondary);">${escapeHtml(String(hit.snippet || "").slice(0, 240))}</div>
                    </div>`;
                })
                .join("")
            : `<div class="empty-state">${vaultQuery ? "未找到匹配笔记" : "输入关键词开始检索个人知识库"}</div>`
        }
      </div>
    </div>
  `;

  const drawBooksTab = () => `
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">EPUB 电子书架（${books.length}）</div>
          <div class="card-desc">将本地 .epub 电子书拆章导入知识库供多端伴读与 AI 检索</div>
        </div>
      </div>
      <div class="btn-group" style="margin-bottom:14px;">
        <input class="input mono" id="knEpubPath" placeholder="输入本机 .epub 绝对路径（如 /Users/.../book.epub）" style="flex:1;" />
        <button class="btn btn-sm" data-kn="import-epub">导入到知识库</button>
      </div>
      <div class="grid-3">
        ${
          books.length
            ? books
                .map(
                  (b) => `
              <div class="list-item selectable" data-kn="open-vault-doc" data-path="${escapeHtml(b.indexRelPath || "")}">
                <div style="font-weight:650;">${escapeHtml(b.title || b.slug)}</div>
                <div class="muted" style="font-size:12px;margin-top:4px;">${escapeHtml(b.author || "未知作者")}</div>
                <div class="btn-group" style="margin-top:8px;">
                  <span class="chip">${escapeHtml(b.chapterCount ?? "--")} 章</span>
                  <span class="chip mono">${escapeHtml(b.slug || "")}</span>
                </div>
              </div>`
                )
                .join("")
            : `<div class="empty-state" style="grid-column:1/-1;">书架暂无已导入的 EPUB 书籍</div>`
        }
      </div>
    </div>
  `;

  const draw = () => ctx.setContent(`
    <div class="view-stack">
      <div class="segmented" style="align-self:flex-start;">
        <button class="seg-btn ${knTab === "brief" ? "active" : ""}" data-kn="tab" data-tab="brief">今日简报与待办</button>
        <button class="seg-btn ${knTab === "memory" ? "active" : ""}" data-kn="tab" data-tab="memory">活记忆中心</button>
        <button class="seg-btn ${knTab === "vault" ? "active" : ""}" data-kn="tab" data-tab="vault">知识库检索</button>
        <button class="seg-btn ${knTab === "books" ? "active" : ""}" data-kn="tab" data-tab="books">EPUB 书架 (${books.length})</button>
      </div>
      ${knTab === "brief" ? drawBriefTab() : knTab === "memory" ? drawMemoryTab() : knTab === "vault" ? drawVaultTab() : drawBooksTab()}
    </div>
  `);
  draw();

  ctx.bindClickHandler(async (el) => {
    const kn = el.dataset.kn;
    if (!kn) return false;
    try {
      if (["delete-todo", "del-working", "del-profile"].includes(kn) && !window.confirm("确定移除这条记录吗？")) return true;
      if (kn === "tab") {
        knTab = el.dataset.tab || "brief";
        draw();
      } else if (kn === "add-todo") {
        const title = document.getElementById("knTodoTitle")?.value?.trim();
        const dueHint = document.getElementById("knTodoDue")?.value?.trim() || "";
        if (!title) return true;
        const r = await apiPost("/api/workbench/knowledge/commitment", { action: "upsert", title, dueHint });
        ctx.toast(r.ok ? "待办已添加" : r.error || "添加失败", !r.ok);
        ctx.refresh();
      } else if (kn === "toggle-todo") {
        el.disabled = true;
        const { item } = await apiPost("/api/workbench/knowledge/commitment", { action: "toggle", id: el.dataset.id });
        el.checked = item.status === "done";
        await ctx.refresh();
      } else if (kn === "delete-todo") {
        await apiPost("/api/workbench/knowledge/commitment", { action: "delete", id: el.dataset.id });
        ctx.toast("待办已删除");
        ctx.refresh();
      } else if (kn === "add-profile") {
        const text = document.getElementById("knProfileText")?.value?.trim();
        if (!text) return true;
        const r = await apiPost("/api/workbench/knowledge/memory", { scope: "profile", action: "add", text });
        ctx.toast(r.ok ? "长期记忆已保存" : r.error || "保存失败", !r.ok);
        ctx.refresh();
      } else if (kn === "edit-profile") {
        const entry = profileEntries.find((e) => e.id === el.dataset.id);
        if (!entry) throw new Error("记录不存在，请刷新");
        const text = window.prompt("编辑长期记忆（最多 160 字）", entry.text)?.trim();
        if (!text || text === entry.text) return true;
        if (text.length > 160) throw new Error("请将内容缩短至 160 字以内");
        await apiPost("/api/workbench/knowledge/memory", { scope: "profile", action: "update", id: entry.id, text });
        ctx.toast("记忆已更新");
        ctx.refresh();
      } else if (kn === "del-profile") {
        await apiPost("/api/workbench/knowledge/memory", { scope: "profile", action: "delete", id: el.dataset.id });
        ctx.toast("已删除记忆");
        ctx.refresh();
      } else if (kn === "add-working") {
        const text = document.getElementById("knWorkingText")?.value?.trim();
        if (!text) return true;
        await apiPost("/api/workbench/knowledge/memory", { scope: "working", action: "add", text });
        ctx.toast("工作记忆已添加");
        ctx.refresh();
      } else if (kn === "del-working") {
        await apiPost("/api/workbench/knowledge/memory", { scope: "working", action: "delete", text: el.dataset.text });
        ctx.toast("工作记忆已移除");
        ctx.refresh();
      } else if (kn === "search-vault") {
        const query = document.getElementById("knVaultQuery")?.value?.trim() || "";
        const r = await apiGet(`/api/workbench/knowledge/vault/search?q=${encodeURIComponent(query)}&limit=20`);
        if (!ctx.isCurrent()) return true;
        vaultQuery = query;
        vaultHits = r.result?.hits || r.result?.results || [];
        draw();
      } else if (kn === "reindex") {
        ctx.toast("正在重建知识库索引…");
        const r = await apiPost("/api/workbench/knowledge/vault/reindex", {});
        ctx.toast(r.ok ? `索引更新完成（${r.stats?.indexedFiles || 0} 篇文档）` : r.error || "索引失败", !r.ok);
      } else if (kn === "open-article") {
        ctx.navigate("wechat", { article: el.dataset.id });
      } else if (kn === "open-vault-doc") {
        const docPath = el.dataset.path;
        if (!docPath) return true;
        const drawerActive = ctx.openDrawer("知识库文档", docPath, `<div class="loading-state">正在读取文档…</div>`);
        const r = await apiGet(`/api/workbench/knowledge/vault/doc?path=${encodeURIComponent(docPath)}`);
        if (!drawerActive?.()) return true;
        if (!r.ok) {
          ctx.openDrawer("知识库文档", docPath, `<div class="empty-state">${escapeHtml(r.error || "读取失败")}</div>`);
          return true;
        }
        const rendered = renderMarkdown(r.doc?.markdown || "此文档为空", {
          resolveImageUrl: (rawSrc) => {
            const s = String(rawSrc || "").trim();
            if (/^(https?:\/\/|\/|data:)/i.test(s)) return s;
            if (!s || s.includes("..")) return null;
            return `/api/workbench/knowledge/vault/asset?doc=${encodeURIComponent(docPath)}&path=${encodeURIComponent(s)}`;
          },
          resolveLink: (rawHref) => {
            const s = String(rawHref || "").trim();
            if (/^(https?:\/\/|mailto:|\/|#)/i.test(s)) return null;
            const resolved = resolveRelativeVaultPath(docPath, s);
            if (resolved && /\.(md|markdown)$/i.test(resolved)) {
              return { attrs: `data-kn="open-vault-doc" data-path="${escapeHtml(resolved)}"` };
            }
            return null;
          },
          resolveWikiLink: (target, alias) => {
            const clean = String(target || "").split("#")[0].trim();
            if (!clean) return null;
            const withExt = /\.(md|markdown)$/i.test(clean) ? clean : `${clean}.md`;
            const resolved = resolveRelativeVaultPath(docPath, withExt);
            if (!resolved) return null;
            return {
              label: alias || clean,
              attrs: `data-kn="open-vault-doc" data-path="${escapeHtml(resolved)}"`,
            };
          },
        });
        ctx.openDrawer(docPath.split("/").pop() || docPath, docPath, rendered);
      } else if (kn === "import-epub") {
        const epubPath = document.getElementById("knEpubPath")?.value?.trim();
        if (!epubPath) {
          ctx.toast("请输入本地 .epub 文件路径", true);
          return true;
        }
        ctx.toast("正在导入 EPUB 电子书…");
        const r = await apiPost("/api/workbench/knowledge/books/import", { epubPath });
        ctx.toast(r.ok ? `已导入《${r.title}》（${r.chapters?.length || 0} 章）` : r.error || "导入失败", !r.ok);
        if (r.ok) ctx.refresh();
      }
    } catch (err) {
      if (kn === "toggle-todo") {
        el.checked = commitments.find((c) => c.id === el.dataset.id)?.status === "done";
        el.disabled = false;
      }
      if (kn === "open-vault-doc") ctx.closeDrawer();
      ctx.toast(err.message || "操作失败", true);
    }
    return true;
  });
}
