import { apiGet, apiPost, escapeHtml } from "../api.js";

const CAL_CATEGORIES = [
  { id: "work", label: "工作", color: "#3B82F6" },
  { id: "life", label: "生活", color: "#10B981" },
  { id: "important", label: "重要", color: "#EF4444" },
  { id: "study", label: "学习", color: "#8B5CF6" },
  { id: "health", label: "健康", color: "#F59E0B" },
  { id: "other", label: "其他", color: "#64748B" },
];

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

function todayYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function catMeta(id) {
  return CAL_CATEGORIES.find((c) => c.id === id) || CAL_CATEGORIES[CAL_CATEGORIES.length - 1];
}

function shiftMonth(ym, delta) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function formatMonthLabel(ym) {
  const [y, m] = ym.split("-").map(Number);
  return `${y} 年 ${m} 月`;
}

function formatDateHeading(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const wd = WEEKDAYS[(dt.getDay() + 6) % 7];
  const isToday = ymd === todayYmd();
  return `${m}月${d}日 周${wd}${isToday ? " · 今天" : ""}`;
}

function buildMonthGridDays(ym) {
  const [y, m] = ym.split("-").map(Number);
  const first = new Date(y, m - 1, 1);
  const startOffset = (first.getDay() + 6) % 7; // Monday = 0
  const daysInMonth = new Date(y, m, 0).getDate();
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;
  const cells = [];
  for (let i = 0; i < totalCells; i++) {
    const dt = new Date(y, m - 1, 1 - startOffset + i);
    const ymd = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    cells.push({
      ymd,
      dayNum: dt.getDate(),
      inMonth: dt.getMonth() === m - 1,
      isToday: ymd === todayYmd(),
    });
  }
  return cells;
}

const state = {
  viewMode: "month", // "month" | "timeline" | "search"
  month: todayYmd().slice(0, 7),
  selectedDate: todayYmd(),
  categoryFilter: "all",
  statusFilter: "all",
  searchQuery: "",
  draftCategory: "life",
  draftTime: "",
  monthEntries: [],
  searchEntries: [],
};

function renderEntryRow(e, showDateChip = false) {
  const meta = catMeta(e.category);
  return `
    <div class="cal-entry-row ${e.done ? "is-done" : ""}" data-entry-id="${escapeHtml(e.id)}">
      <button class="cal-check-btn ${e.done ? "checked" : ""}" data-cal="toggle-done" data-id="${escapeHtml(e.id)}" title="${e.done ? "取消完成" : "标为完成"}">
        ${e.done ? "✓" : ""}
      </button>
      <div style="min-width:0;flex:1;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:2px;">
          <span class="cal-cat-dot" style="background:${meta.color};"></span>
          <span style="font-size:11px;font-weight:600;color:${meta.color};">${escapeHtml(meta.label)}</span>
          ${showDateChip ? `<button class="chip" style="cursor:pointer;" data-cal="jump-date" data-date="${escapeHtml(e.date)}">${escapeHtml(e.date)}</button>` : ""}
          ${e.timeHint ? `<span class="chip tabular" style="font-size:10.5px;">${escapeHtml(e.timeHint)}</span>` : ""}
          ${e.source === "assistant" ? `<span class="chip chip-purple" style="font-size:10.5px;">随行助理代记</span>` : ""}
        </div>
        <div class="cal-entry-content">${escapeHtml(e.content)}</div>
      </div>
      <div class="btn-group" style="flex-shrink:0;">
        <button class="btn btn-ghost btn-sm" data-cal="edit" data-id="${escapeHtml(e.id)}">编辑</button>
        <button class="btn btn-ghost btn-sm" style="color:var(--red);" data-cal="delete" data-id="${escapeHtml(e.id)}">删除</button>
      </div>
    </div>
  `;
}

function renderEditDrawer(entry) {
  return `
    <div class="list-stack">
      <div class="grid-2">
        <div>
          <div class="form-label" style="margin-bottom:5px;">日期 *</div>
          <input class="input mono" id="calEditDate" type="date" value="${escapeHtml(entry.date)}" />
        </div>
        <div>
          <div class="form-label" style="margin-bottom:5px;">时间（可选）</div>
          <input class="input mono" id="calEditTime" type="time" value="${escapeHtml(entry.timeHint || "")}" />
        </div>
      </div>
      <div>
        <div class="form-label" style="margin-bottom:5px;">分类色签</div>
        <select class="select" id="calEditCategory">
          ${CAL_CATEGORIES.map((c) => `<option value="${c.id}" ${entry.category === c.id ? "selected" : ""}>${escapeHtml(c.label)}</option>`).join("")}
        </select>
      </div>
      <div>
        <div class="form-label" style="margin-bottom:5px;">记录内容 *</div>
        <textarea class="textarea" id="calEditContent" style="min-height:110px;">${escapeHtml(entry.content)}</textarea>
      </div>
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;">
        <input type="checkbox" id="calEditDone" ${entry.done ? "checked" : ""} />
        <span>已标为完成</span>
      </label>
      <div class="btn-group" style="justify-content:flex-end;margin-top:8px;">
        <button class="btn btn-secondary" data-action="close-drawer" type="button">取消</button>
        <button class="btn" data-cal="save-edit" data-id="${escapeHtml(entry.id)}" type="button">保存修改</button>
      </div>
    </div>
  `;
}

export async function renderCalendarView(ctx) {
  const loadMonth = async () => {
    const res = await apiGet(`/api/workbench/calendar/month?month=${encodeURIComponent(state.month)}`);
    state.monthEntries = Array.isArray(res.entries) ? res.entries : [];
  };

  const loadSearch = async () => {
    const qs = new URLSearchParams({
      category: state.categoryFilter,
      status: state.statusFilter,
      q: state.searchQuery,
      order: "desc",
      limit: "300",
    });
    const res = await apiGet(`/api/workbench/calendar/entries?${qs.toString()}`);
    state.searchEntries = Array.isArray(res.entries) ? res.entries : [];
  };

  await loadMonth();
  if (state.viewMode === "search") await loadSearch();
  if (!ctx.isCurrent()) return;

  const filterMonthEntries = () =>
    state.monthEntries.filter((e) => {
      if (state.categoryFilter !== "all" && e.category !== state.categoryFilter) return false;
      if (state.statusFilter === "done" && !e.done) return false;
      if (state.statusFilter === "open" && e.done) return false;
      return true;
    });

  const renderMonthView = () => {
    const filtered = filterMonthEntries();
    const byDate = new Map();
    for (const e of filtered) {
      const list = byDate.get(e.date) || [];
      list.push(e);
      byDate.set(e.date, list);
    }
    const cells = buildMonthGridDays(state.month);
    const dayEntries = byDate.get(state.selectedDate) || [];

    return `
      <div class="cal-split">
        <div class="card" style="padding:14px;">
          <div class="cal-weekdays">
            ${WEEKDAYS.map((w) => `<div class="cal-weekday">${w}</div>`).join("")}
          </div>
          <div class="cal-grid">
            ${cells
              .map((cell) => {
                const items = byDate.get(cell.ymd) || [];
                const active = cell.ymd === state.selectedDate;
                return `
                  <button class="cal-cell ${cell.inMonth ? "" : "out-month"} ${cell.isToday ? "is-today" : ""} ${active ? "is-selected" : ""}" data-cal="select-day" data-date="${cell.ymd}" type="button">
                    <div class="cal-cell-head">
                      <span class="cal-day-num tabular">${cell.dayNum}</span>
                      ${items.length ? `<span class="cal-count-pill tabular">${items.length}</span>` : ""}
                    </div>
                    <div class="cal-cell-previews">
                      ${items
                        .slice(0, 2)
                        .map((it) => {
                          const m = catMeta(it.category);
                          return `<div class="cal-cell-pill ${it.done ? "is-done" : ""}" style="border-left-color:${m.color};">${it.timeHint ? `${escapeHtml(it.timeHint)} ` : ""}${escapeHtml(it.content)}</div>`;
                        })
                        .join("")}
                      ${items.length > 2 ? `<div class="cal-cell-more">+${items.length - 2} 条</div>` : ""}
                    </div>
                  </button>
                `;
              })
              .join("")}
          </div>
        </div>

        <div class="card" style="padding:14px;display:flex;flex-direction:column;gap:12px;">
          <div class="card-header" style="margin-bottom:0;">
            <div>
              <div class="card-title">${escapeHtml(formatDateHeading(state.selectedDate))}</div>
              <div class="card-desc tabular">${escapeHtml(state.selectedDate)} · 共 ${dayEntries.length} 条记录</div>
            </div>
          </div>

          <div class="cal-composer">
            <div style="display:flex;gap:6px;margin-bottom:6px;">
              <select class="select" id="calQuickCat" style="width:94px;">
                ${CAL_CATEGORIES.map((c) => `<option value="${c.id}" ${state.draftCategory === c.id ? "selected" : ""}>${escapeHtml(c.label)}</option>`).join("")}
              </select>
              <input class="input mono" id="calQuickTime" type="time" value="${escapeHtml(state.draftTime)}" title="可选时间（如 14:30）" style="width:108px;" />
              <span class="muted" style="font-size:11px;align-self:center;">可选时间</span>
            </div>
            <div style="display:flex;gap:6px;">
              <input class="input" id="calQuickContent" placeholder="记一条今天的事…（回车立即添加）" style="flex:1;" />
              <button class="btn btn-sm" data-cal="quick-add" type="button">添加</button>
            </div>
          </div>

          <div class="list-stack">
            ${
              dayEntries.length
                ? dayEntries.map((e) => renderEntryRow(e, false)).join("")
                : `<div class="empty-state" style="padding:26px 10px;">这一天还没有记录，在上方输入内容回车即可添加多条</div>`
            }
          </div>
        </div>
      </div>
    `;
  };

  const renderTimelineView = () => {
    const filtered = filterMonthEntries();
    const groups = new Map();
    for (const e of filtered) {
      const list = groups.get(e.date) || [];
      list.push(e);
      groups.set(e.date, list);
    }
    const dates = Array.from(groups.keys()).sort();
    if (!dates.length) {
      return `<div class="card empty-state">${escapeHtml(formatMonthLabel(state.month))} 暂无匹配的日历记录</div>`;
    }
    return `
      <div class="list-stack">
        ${dates
          .map((d) => {
            const list = groups.get(d);
            return `
              <div class="card" style="padding:14px;">
                <div class="card-header" style="margin-bottom:8px;">
                  <div class="btn-group">
                    <strong style="font-size:14px;">${escapeHtml(formatDateHeading(d))}</strong>
                    <span class="chip tabular">${escapeHtml(d)}</span>
                    <span class="muted tabular" style="font-size:12px;">${list.length} 条</span>
                  </div>
                  <button class="btn btn-ghost btn-sm" data-cal="jump-date" data-date="${escapeHtml(d)}">在月历查看 / 追加</button>
                </div>
                <div class="list-stack">
                  ${list.map((e) => renderEntryRow(e, false)).join("")}
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;
  };

  const renderSearchView = () => `
    <div class="view-stack">
      <div class="card" style="padding:12px 14px;">
        <div class="btn-group">
          <input class="input" id="calSearchInput" value="${escapeHtml(state.searchQuery)}" placeholder="跨月搜索所有日历记录关键词或日期（如 2026-12）…" style="flex:1;min-width:220px;" />
          <button class="btn btn-sm" data-cal="do-search" type="button">搜索</button>
        </div>
      </div>
      <div class="card" style="padding:14px;">
        <div class="card-title" style="margin-bottom:10px;">跨月检索结果（${state.searchEntries.length} 条）</div>
        <div class="list-stack">
          ${
            state.searchEntries.length
              ? state.searchEntries.map((e) => renderEntryRow(e, true)).join("")
              : `<div class="empty-state">没有找到匹配的记录</div>`
          }
        </div>
      </div>
    </div>
  `;

  const draw = () => {
    const totalCount = state.monthEntries.length;
    const doneCount = state.monthEntries.filter((e) => e.done).length;
    const html = `
      <div class="view-stack">
        <div class="card" style="padding:12px 14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <div class="btn-group">
              <div class="segmented">
                <button class="seg-btn ${state.viewMode === "month" ? "active" : ""}" data-cal="mode" data-mode="month">月历网格</button>
                <button class="seg-btn ${state.viewMode === "timeline" ? "active" : ""}" data-cal="mode" data-mode="timeline">时间线列表</button>
                <button class="seg-btn ${state.viewMode === "search" ? "active" : ""}" data-cal="mode" data-mode="search">跨月检索</button>
              </div>
              ${
                state.viewMode !== "search"
                  ? `<div class="btn-group">
                      <button class="btn btn-secondary btn-sm" data-cal="prev-month">‹ 上月</button>
                      <strong class="tabular" style="min-width:96px;text-align:center;">${escapeHtml(formatMonthLabel(state.month))}</strong>
                      <button class="btn btn-secondary btn-sm" data-cal="next-month">下月 ›</button>
                      <button class="btn btn-ghost btn-sm" data-cal="go-today">今天</button>
                    </div>`
                  : ""
              }
            </div>

            <div class="btn-group">
              <span class="muted tabular" style="font-size:12px;">本月 ${totalCount} 条${doneCount ? ` · 完成 ${doneCount}` : ""}</span>
              <select class="select" id="calCatFilter" style="width:105px;">
                <option value="all" ${state.categoryFilter === "all" ? "selected" : ""}>全部分类</option>
                ${CAL_CATEGORIES.map((c) => `<option value="${c.id}" ${state.categoryFilter === c.id ? "selected" : ""}>${escapeHtml(c.label)}</option>`).join("")}
              </select>
              <select class="select" id="calStatusFilter" style="width:98px;">
                <option value="all" ${state.statusFilter === "all" ? "selected" : ""}>全部状态</option>
                <option value="open" ${state.statusFilter === "open" ? "selected" : ""}>未完成</option>
                <option value="done" ${state.statusFilter === "done" ? "selected" : ""}>已完成</option>
              </select>
            </div>
          </div>
        </div>

        ${state.viewMode === "month" ? renderMonthView() : state.viewMode === "timeline" ? renderTimelineView() : renderSearchView()}
      </div>
    `;
    ctx.setContent(html);

    document.getElementById("calCatFilter")?.addEventListener("change", async (e) => {
      state.categoryFilter = e.target.value;
      if (state.viewMode === "search") await loadSearch();
      draw();
    });
    document.getElementById("calStatusFilter")?.addEventListener("change", async (e) => {
      state.statusFilter = e.target.value;
      if (state.viewMode === "search") await loadSearch();
      draw();
    });
    document.getElementById("calQuickCat")?.addEventListener("change", (e) => {
      state.draftCategory = e.target.value;
    });
    document.getElementById("calQuickTime")?.addEventListener("change", (e) => {
      state.draftTime = e.target.value;
    });
  };

  draw();

  if (typeof window !== "undefined" && typeof window.addEventListener === "function" && ctx.onCleanup) {
    const onSse = async (e) => {
      if (e?.detail?.topic !== "calendar" || !ctx.isCurrent()) return;
      const activeId = document.activeElement?.id;
      if (activeId === "calQuickContent" || activeId === "calEditContent" || activeId === "calSearchInput") return;
      try {
        await loadMonth();
        if (state.viewMode === "search") await loadSearch();
        if (ctx.isCurrent()) draw();
      } catch {}
    };
    window.addEventListener("oms:workbench-event", onSse);
    ctx.onCleanup(() => window.removeEventListener("oms:workbench-event", onSse));
  }

  ctx.bindClickHandler(async (el) => {
    const cal = el.dataset.cal;
    if (!cal) return false;
    try {
      if (cal === "mode") {
        state.viewMode = el.dataset.mode || "month";
        if (state.viewMode === "search") await loadSearch();
        draw();
      } else if (cal === "prev-month" || cal === "next-month") {
        state.month = shiftMonth(state.month, cal === "prev-month" ? -1 : 1);
        if (!state.selectedDate.startsWith(state.month)) {
          state.selectedDate = `${state.month}-01`;
        }
        await loadMonth();
        draw();
      } else if (cal === "go-today") {
        const td = todayYmd();
        state.selectedDate = td;
        state.month = td.slice(0, 7);
        await loadMonth();
        draw();
      } else if (cal === "select-day") {
        const date = el.dataset.date;
        if (!date) return true;
        state.selectedDate = date;
        if (date.slice(0, 7) !== state.month) {
          state.month = date.slice(0, 7);
          await loadMonth();
        }
        draw();
      } else if (cal === "jump-date") {
        const date = el.dataset.date;
        if (!date) return true;
        state.selectedDate = date;
        state.month = date.slice(0, 7);
        state.viewMode = "month";
        await loadMonth();
        draw();
      } else if (cal === "quick-add") {
        const contentEl = document.getElementById("calQuickContent");
        const content = contentEl?.value?.trim() || "";
        if (!content) {
          ctx.toast("请输入记录内容", true);
          return true;
        }
        const category = document.getElementById("calQuickCat")?.value || state.draftCategory || "life";
        const timeHint = document.getElementById("calQuickTime")?.value?.trim() || "";
        await apiPost("/api/workbench/calendar/entries", {
          date: state.selectedDate,
          timeHint,
          content,
          category,
        });
        state.draftTime = "";
        ctx.toast("已添加到日历");
        await loadMonth();
        draw();
        document.getElementById("calQuickContent")?.focus();
      } else if (cal === "do-search") {
        state.searchQuery = document.getElementById("calSearchInput")?.value?.trim() || "";
        await loadSearch();
        draw();
      } else if (cal === "toggle-done") {
        await apiPost("/api/workbench/calendar/toggle", { id: el.dataset.id });
        await loadMonth();
        if (state.viewMode === "search") await loadSearch();
        draw();
      } else if (cal === "edit") {
        const pool = state.viewMode === "search" ? state.searchEntries : state.monthEntries;
        const entry = pool.find((x) => x.id === el.dataset.id);
        if (!entry) return true;
        ctx.openDrawer("编辑日历记录", entry.date, renderEditDrawer(entry));
      } else if (cal === "save-edit") {
        const id = el.dataset.id;
        const date = document.getElementById("calEditDate")?.value?.trim() || state.selectedDate;
        const timeHint = document.getElementById("calEditTime")?.value?.trim() || "";
        const category = document.getElementById("calEditCategory")?.value || "life";
        const content = document.getElementById("calEditContent")?.value?.trim() || "";
        const done = Boolean(document.getElementById("calEditDone")?.checked);
        if (!content) throw new Error("记录内容不能为空");
        await apiPost("/api/workbench/calendar/entries", { id, date, timeHint, category, content, done });
        ctx.closeDrawer();
        ctx.toast("记录已更新");
        await loadMonth();
        if (state.viewMode === "search") await loadSearch();
        draw();
      } else if (cal === "delete") {
        await apiPost(`/api/workbench/calendar/entries?id=${encodeURIComponent(el.dataset.id)}`, {}, "DELETE");
        ctx.toast("已删除记录");
        await loadMonth();
        if (state.viewMode === "search") await loadSearch();
        draw();
      }
    } catch (err) {
      ctx.toast(err.message || "操作失败", true);
    }
    return true;
  });
}
