import { apiGet, apiPost, escapeHtml, formatRelativeTime } from "../api.js";

const SECRET_CATEGORIES = [
  { id: "all", label: "全部" },
  { id: "work", label: "工作" },
  { id: "finance", label: "金融" },
  { id: "server", label: "服务器" },
  { id: "social", label: "社交" },
  { id: "subscription", label: "订阅" },
  { id: "other", label: "其他" },
];

const CAT_BADGE = {
  work: ["工作", "chip-blue"],
  finance: ["金融", "chip-amber"],
  server: ["服务器", "chip-purple"],
  social: ["社交", "chip-green"],
  subscription: ["订阅", "chip-blue"],
  other: ["其他", ""],
};

const state = {
  category: "all",
  query: "",
  autoClear: true,
  items: [],
  revealedIds: new Set(),
};

function catChip(cat) {
  const [label, cls] = CAT_BADGE[cat] || ["其他", ""];
  return `<span class="chip ${cls}">${escapeHtml(label)}</span>`;
}

function safeHref(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[a-z0-9.-]+\.[a-z]{2,}/i.test(s)) return `https://${s}`;
  return "";
}

function renderSecretCard(item) {
  const revealed = state.revealedIds.has(item.id);
  const href = safeHref(item.url);
  const masked = "•".repeat(Math.min(16, Math.max(8, (item.password || "").length)));

  return `
    <article class="list-item secret-card" data-secret-id="${escapeHtml(item.id)}">
      <div class="card-header" style="margin-bottom:8px;flex-wrap:wrap;">
        <div class="btn-group">
          ${item.pinned ? `<span class="chip chip-amber">置顶</span>` : ""}
          <strong style="font-size:14px;">${escapeHtml(item.title)}</strong>
          ${catChip(item.category)}
          ${(item.tags || []).map((t) => `<span class="chip">#${escapeHtml(t)}</span>`).join("")}
        </div>
        <div class="btn-group">
          <button class="btn btn-ghost btn-sm" data-sec="toggle-pin" data-id="${escapeHtml(item.id)}">${item.pinned ? "取消置顶" : "置顶"}</button>
          <button class="btn btn-secondary btn-sm" data-sec="edit" data-id="${escapeHtml(item.id)}">编辑</button>
          <button class="btn btn-danger btn-sm" data-sec="delete" data-id="${escapeHtml(item.id)}">删除</button>
        </div>
      </div>

      <div class="secret-fields">
        <div class="secret-row">
          <span class="muted secret-field-label">账号</span>
          <span class="mono secret-field-val">${escapeHtml(item.username || "（未填账号）")}</span>
          ${item.username ? `<button class="btn btn-ghost btn-sm" data-sec="copy" data-id="${escapeHtml(item.id)}" data-field="username">复制账号</button>` : ""}
        </div>
        <div class="secret-row">
          <span class="muted secret-field-label">密码</span>
          <span class="mono secret-field-val">${escapeHtml(revealed ? item.password : masked)}</span>
          <div class="btn-group">
            <button class="btn btn-ghost btn-sm" data-sec="toggle-reveal" data-id="${escapeHtml(item.id)}">${revealed ? "隐藏" : "查看"}</button>
            <button class="btn btn-sm" data-sec="copy" data-id="${escapeHtml(item.id)}" data-field="password">复制密码</button>
          </div>
        </div>
        ${
          item.url
            ? `<div class="secret-row">
                <span class="muted secret-field-label">网址</span>
                ${href ? `<a class="mono secret-field-val" href="${escapeHtml(href)}" target="_blank" rel="noopener">${escapeHtml(item.url)}</a>` : `<span class="mono secret-field-val">${escapeHtml(item.url)}</span>`}
              </div>`
            : ""
        }
        ${
          item.notes
            ? `<div class="secret-row" style="align-items:flex-start;">
                <span class="muted secret-field-label">备注</span>
                <span class="secret-field-val" style="white-space:pre-wrap;color:var(--text-secondary);">${escapeHtml(item.notes)}</span>
              </div>`
            : ""
        }
      </div>
      <div class="muted tabular" style="font-size:11px;margin-top:8px;">更新于 ${escapeHtml(formatRelativeTime(item.updatedAtMs))}</div>
    </article>
  `;
}

function renderEditorDrawer(item) {
  const isEdit = Boolean(item?.id);
  return `
    <div class="list-stack">
      <div>
        <div class="form-label" style="margin-bottom:5px;">名称 / 站点 *</div>
        <input class="input" id="secFormTitle" value="${escapeHtml(item?.title || "")}" placeholder="如：腾讯云、GitHub、招商银行" />
      </div>
      <div class="grid-2">
        <div>
          <div class="form-label" style="margin-bottom:5px;">分组</div>
          <select class="select" id="secFormCategory">
            ${SECRET_CATEGORIES.filter((c) => c.id !== "all")
              .map((c) => `<option value="${c.id}" ${(item?.category || "other") === c.id ? "selected" : ""}>${escapeHtml(c.label)}</option>`)
              .join("")}
          </select>
        </div>
        <div style="display:flex;align-items:flex-end;padding-bottom:6px;">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;">
            <input type="checkbox" id="secFormPinned" ${item?.pinned ? "checked" : ""} />
            <span>置顶为常用账号</span>
          </label>
        </div>
      </div>
      <div>
        <div class="form-label" style="margin-bottom:5px;">账号 / 邮箱 / 手机号</div>
        <input class="input mono" id="secFormUsername" value="${escapeHtml(item?.username || "")}" placeholder="登录用户名、邮箱或手机号" autocomplete="off" />
      </div>
      <div>
        <div class="form-label" style="margin-bottom:5px;">密码 *</div>
        <div class="btn-group" style="flex-wrap:nowrap;">
          <input class="input mono" id="secFormPassword" type="password" value="${escapeHtml(item?.password || "")}" placeholder="输入或点击右侧生成强密码" autocomplete="new-password" style="flex:1;" />
          <button class="btn btn-ghost btn-sm" data-sec="form-toggle-pw" type="button">显隐</button>
          <button class="btn btn-secondary btn-sm" data-sec="form-gen-pw" type="button">随机生成</button>
        </div>
      </div>
      <div>
        <div class="form-label" style="margin-bottom:5px;">网址（可选）</div>
        <input class="input mono" id="secFormUrl" value="${escapeHtml(item?.url || "")}" placeholder="https://..." />
      </div>
      <div>
        <div class="form-label" style="margin-bottom:5px;">标签（可选，逗号分隔）</div>
        <input class="input" id="secFormTags" value="${escapeHtml((item?.tags || []).join(", "))}" placeholder="如：公司, 生产环境, 个人" />
      </div>
      <div>
        <div class="form-label" style="margin-bottom:5px;">备注 / 恢复码（可选）</div>
        <textarea class="textarea" id="secFormNotes" placeholder="密保问题、绑定手机、SSH 备注等…">${escapeHtml(item?.notes || "")}</textarea>
      </div>
      <div class="btn-group" style="justify-content:flex-end;margin-top:6px;">
        <button class="btn btn-secondary" data-action="close-drawer" type="button">取消</button>
        <button class="btn" data-sec="save-form" data-id="${escapeHtml(item?.id || "")}" type="button">${isEdit ? "保存修改" : "加密保存"}</button>
      </div>
    </div>
  `;
}

export async function renderSecretsView(ctx) {
  const fetchItems = async () => {
    const res = await apiGet("/api/workbench/secrets");
    return Array.isArray(res.items) ? res.items : [];
  };

  state.items = await fetchItems();
  if (!ctx.isCurrent()) return;

  const filteredItems = () => {
    const q = state.query.trim().toLowerCase();
    return state.items.filter((item) => {
      if (state.category !== "all" && item.category !== state.category) return false;
      if (q) {
        const hay = [item.title, item.username, item.url, item.notes, ...(item.tags || [])]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  };

  const renderListHtml = () => {
    const list = filteredItems();
    if (!list.length) {
      return `<div class="card empty-state">${state.items.length ? "没有匹配的账号密码记录" : "密码本为空，点击右上角「+ 新增账号」开始保存（AES-256-GCM 本地加密，离线同步手机）"}</div>`;
    }
    return list.map(renderSecretCard).join("");
  };

  const draw = () => {
    const html = `
      <div class="view-stack">
        <div class="card" style="padding:12px 14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
            <div class="btn-group" style="flex:1;min-width:220px;">
              <input class="input" id="secSearchInput" value="${escapeHtml(state.query)}" placeholder="搜索名称、账号、网址、标签或备注…" style="max-width:340px;" />
              <span class="muted tabular" id="secCountLabel" style="font-size:12px;">共 ${state.items.length} 条 · AES-256-GCM 本地加密</span>
            </div>
            <div class="btn-group">
              <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text-secondary);cursor:pointer;">
                <input type="checkbox" id="secAutoClearChk" ${state.autoClear ? "checked" : ""} />
                <span>复制密码 30s 自动清空剪贴板</span>
              </label>
              <button class="btn btn-sm" data-sec="new">+ 新增账号</button>
            </div>
          </div>
          <div class="segmented">
            ${SECRET_CATEGORIES.map(
              (c) => `<button class="seg-btn ${state.category === c.id ? "active" : ""}" data-sec="cat" data-cat="${c.id}">${escapeHtml(c.label)}</button>`
            ).join("")}
          </div>
        </div>

        <div class="list-stack" id="secretsListWrap">
          ${renderListHtml()}
        </div>
      </div>
    `;
    ctx.setContent(html);

    document.getElementById("secSearchInput")?.addEventListener("input", (e) => {
      state.query = e.target.value;
      const wrap = document.getElementById("secretsListWrap");
      if (wrap) wrap.innerHTML = renderListHtml();
    });
    document.getElementById("secAutoClearChk")?.addEventListener("change", (e) => {
      state.autoClear = Boolean(e.target.checked);
    });
  };

  draw();

  if (typeof window !== "undefined" && typeof window.addEventListener === "function" && ctx.onCleanup) {
    const onSse = async (e) => {
      if (e?.detail?.topic !== "secrets" || !ctx.isCurrent()) return;
      try {
        state.items = await fetchItems();
        const wrap = document.getElementById("secretsListWrap");
        if (wrap) wrap.innerHTML = renderListHtml();
        const cnt = document.getElementById("secCountLabel");
        if (cnt) cnt.textContent = `共 ${state.items.length} 条 · AES-256-GCM 本地加密`;
      } catch {}
    };
    window.addEventListener("oms:workbench-event", onSse);
    ctx.onCleanup(() => {
      window.removeEventListener("oms:workbench-event", onSse);
      state.revealedIds.clear();
    });
  }

  ctx.bindClickHandler(async (el) => {
    const sec = el.dataset.sec;
    if (!sec) return false;
    try {
      if (sec === "cat") {
        state.category = el.dataset.cat || "all";
        draw();
      } else if (sec === "new") {
        ctx.openDrawer("新增账号密码", "保存后自动端到端同步到手机", renderEditorDrawer(null));
        document.getElementById("secFormTitle")?.focus();
      } else if (sec === "edit") {
        const item = state.items.find((x) => x.id === el.dataset.id);
        if (!item) return true;
        ctx.openDrawer(`编辑 · ${item.title}`, "本地 AES-256-GCM 加密存储", renderEditorDrawer(item));
      } else if (sec === "form-toggle-pw") {
        const pwInput = document.getElementById("secFormPassword");
        if (pwInput) pwInput.type = pwInput.type === "password" ? "text" : "password";
      } else if (sec === "form-gen-pw") {
        const r = await apiPost("/api/workbench/secrets/generate", { length: 18, symbols: true });
        const pwInput = document.getElementById("secFormPassword");
        if (pwInput && r.password) {
          pwInput.value = r.password;
          pwInput.type = "text";
        }
        ctx.toast("已生成 18 位强密码");
      } else if (sec === "save-form") {
        const id = el.dataset.id || undefined;
        const title = document.getElementById("secFormTitle")?.value?.trim() || "";
        const category = document.getElementById("secFormCategory")?.value || "other";
        const username = document.getElementById("secFormUsername")?.value?.trim() || "";
        const password = document.getElementById("secFormPassword")?.value || "";
        const url = document.getElementById("secFormUrl")?.value?.trim() || "";
        const tags = document.getElementById("secFormTags")?.value?.trim() || "";
        const notes = document.getElementById("secFormNotes")?.value?.trim() || "";
        const pinned = Boolean(document.getElementById("secFormPinned")?.checked);
        if (!title) throw new Error("请填写名称 / 站点");
        if (!password) throw new Error("请填写密码");
        await apiPost("/api/workbench/secrets", { id, title, category, username, password, url, tags, notes, pinned });
        ctx.closeDrawer();
        ctx.toast(id ? "已更新账号密码" : "已加密保存到密码本");
        state.items = await fetchItems();
        draw();
      } else if (sec === "toggle-reveal") {
        const id = el.dataset.id;
        if (state.revealedIds.has(id)) state.revealedIds.delete(id);
        else state.revealedIds.add(id);
        const wrap = document.getElementById("secretsListWrap");
        if (wrap) wrap.innerHTML = renderListHtml();
      } else if (sec === "toggle-pin") {
        const item = state.items.find((x) => x.id === el.dataset.id);
        if (!item) return true;
        await apiPost("/api/workbench/secrets", { ...item, pinned: !item.pinned });
        state.items = await fetchItems();
        draw();
      } else if (sec === "copy") {
        const id = el.dataset.id;
        const field = el.dataset.field || "password";
        const autoClearSec = field === "password" && state.autoClear ? 30 : 0;
        const r = await apiPost("/api/workbench/secrets/copy", { id, field, autoClearSec });
        if (r.ok) {
          ctx.toast(
            field === "username"
              ? "账号已复制到剪贴板"
              : autoClearSec > 0
                ? `密码已复制（${autoClearSec} 秒后自动清空剪贴板）`
                : "密码已复制到剪贴板"
          );
        }
      } else if (sec === "delete") {
        const item = state.items.find((x) => x.id === el.dataset.id);
        if (!window.confirm(`确定删除「${item?.title || "该条记录"}」吗？同步后手机端也会一并删除。`)) return true;
        await apiPost(`/api/workbench/secrets?id=${encodeURIComponent(el.dataset.id)}`, {}, "DELETE");
        state.revealedIds.delete(el.dataset.id);
        ctx.toast("已删除");
        state.items = await fetchItems();
        draw();
      }
    } catch (err) {
      ctx.toast(err.message || "操作失败", true);
    }
    return true;
  });
}
