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

function formatYmd(dt) {
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}

function todayYmd() {
  return formatYmd(new Date());
}

function catMeta(id) {
  return CAL_CATEGORIES.find((c) => c.id === id) || CAL_CATEGORIES[CAL_CATEGORIES.length - 1];
}

export function shiftMonth(ym, delta) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function shiftDateYmd(ymd, deltaDays) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return formatYmd(dt);
}

function formatMonthLabel(ym) {
  const [y, m] = ym.split("-").map(Number);
  return `${y} 年 ${m} 月`;
}

function relativeDayTag(ymd) {
  const td = todayYmd();
  if (ymd === td) return "今天";
  const [y1, m1, d1] = td.split("-").map(Number);
  const [y2, m2, d2] = ymd.split("-").map(Number);
  const diffDays = Math.round((new Date(y2, m2 - 1, d2) - new Date(y1, m1 - 1, d1)) / 86400000);
  if (diffDays === 1) return "明天";
  if (diffDays === 2) return "后天";
  if (diffDays === -1) return "昨天";
  if (diffDays === -2) return "前天";
  if (diffDays > 2 && diffDays <= 30) return `${diffDays} 天后`;
  if (diffDays < -2 && diffDays >= -30) return `${Math.abs(diffDays)} 天前`;
  return "";
}

function formatDateHeading(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const wd = WEEKDAYS[(dt.getDay() + 6) % 7];
  const rel = relativeDayTag(ymd);
  return `${m}月${d}日 周${wd}${rel ? ` · ${rel}` : ""}`;
}

export function buildMonthGridDays(ym) {
  const [y, m] = ym.split("-").map(Number);
  const first = new Date(y, m - 1, 1);
  const startOffset = (first.getDay() + 6) % 7; // Monday = 0
  const td = todayYmd();
  // Always render 6 full weeks (42 cells) to prevent vertical layout shift during horizontal month swipes
  const totalCells = 42;
  const cells = [];
  for (let i = 0; i < totalCells; i++) {
    const dt = new Date(y, m - 1, 1 - startOffset + i);
    const ymd = formatYmd(dt);
    const wdIdx = (dt.getDay() + 6) % 7;
    cells.push({
      ymd,
      dayNum: dt.getDate(),
      inMonth: dt.getMonth() === m - 1,
      isToday: ymd === td,
      isWeekend: wdIdx >= 5,
    });
  }
  return cells;
}

function defaultSelectedDateForMonth(ym, prevSelected) {
  if (prevSelected && prevSelected.startsWith(`${ym}-`)) return prevSelected;
  const td = todayYmd();
  if (td.startsWith(`${ym}-`)) return td;
  return `${ym}-01`;
}

/**
 * Stateful horizontal-swipe gesture detector for macOS trackpad wheel inertia + pointer drag.
 * Guarantees at most ONE month transition per trackpad flick even across long macOS momentum tails.
 */
export function createMonthSwipeController(onSwipeMonth, opts = {}) {
  const wheelThreshold = opts.wheelThreshold ?? 42;
  const dragThreshold = opts.dragThreshold ?? 54;
  const cooldownMs = opts.cooldownMs ?? 420;
  const idleResetMs = opts.idleResetMs ?? 150;

  let wheelAccumX = 0;
  let wheelLocked = false;
  let wheelLockUntil = 0;
  let wheelIdleTimer = null;
  let suppressClickUntil = 0;
  let drag = null;

  const scheduleWheelIdleReset = () => {
    if (wheelIdleTimer) clearTimeout(wheelIdleTimer);
    wheelIdleTimer = setTimeout(() => {
      wheelIdleTimer = null;
      wheelAccumX = 0;
      wheelLocked = false;
    }, idleResetMs);
  };

  return {
    handleWheel(e) {
      if (!e || e.ctrlKey || e.metaKey) return false;
      const dx = Number(e.deltaX || 0);
      const dy = Number(e.deltaY || 0);
      if (Math.abs(dx) < 3 || Math.abs(dx) <= Math.abs(dy) * 1.35) return false;
      e.preventDefault?.();
      scheduleWheelIdleReset();
      const now = Date.now();
      if (wheelLocked || now < wheelLockUntil) return true;
      // If direction flipped mid-accumulation, reset so reverse flick feels crisp
      if (wheelAccumX !== 0 && Math.sign(dx) !== Math.sign(wheelAccumX)) {
        wheelAccumX = 0;
      }
      wheelAccumX += dx;
      if (Math.abs(wheelAccumX) >= wheelThreshold) {
        const delta = wheelAccumX > 0 ? 1 : -1;
        wheelAccumX = 0;
        wheelLocked = true;
        wheelLockUntil = now + cooldownMs;
        onSwipeMonth(delta);
      }
      return true;
    },

    handlePointerDown(e) {
      if (!e || (e.pointerType === "mouse" && e.button !== 0)) return;
      const target = e.target;
      if (target && typeof target.closest === "function" && target.closest("input, textarea, select, a, .cal-composer")) {
        return;
      }
      drag = {
        pointerId: e.pointerId,
        startX: Number(e.clientX || 0),
        startY: Number(e.clientY || 0),
        dx: 0,
        dragging: false,
      };
    },

    handlePointerMove(e, previewEl) {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const dx = Number(e.clientX || 0) - drag.startX;
      const dy = Number(e.clientY || 0) - drag.startY;
      if (!drag.dragging) {
        if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          drag.dragging = true;
        } else if (Math.abs(dy) > 16) {
          drag = null;
          return;
        } else {
          return;
        }
      }
      drag.dx = dx;
      if (previewEl && previewEl.style) {
        const clamped = Math.max(-44, Math.min(44, dx * 0.38));
        previewEl.style.transform = `translateX(${clamped}px)`;
        previewEl.style.transition = "none";
      }
    },

    handlePointerEnd(e, previewEl) {
      if (!drag || (e && e.pointerId !== drag.pointerId)) return false;
      const finished = drag;
      drag = null;
      if (previewEl && previewEl.style) {
        previewEl.style.transform = "";
        previewEl.style.transition = "";
      }
      if (finished.dragging && Math.abs(finished.dx) >= dragThreshold) {
        suppressClickUntil = Date.now() + 260;
        onSwipeMonth(finished.dx < 0 ? 1 : -1);
        return true;
      }
      return false;
    },

    shouldSuppressClick() {
      return Date.now() < suppressClickUntil;
    },

    dispose() {
      if (wheelIdleTimer) clearTimeout(wheelIdleTimer);
      wheelIdleTimer = null;
      drag = null;
    },
  };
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
  draftContent: "",
  monthEntries: [],
  adjacentEntries: [],
  searchEntries: [],
  slideDir: "", // "next" | "prev" | ""
  monthPickerOpen: false,
  monthPickerYear: Number(todayYmd().slice(0, 4)),
};

const monthCache = new Map();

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
  const tomorrow = shiftDateYmd(todayYmd(), 1);
  const nextDayFromEntry = shiftDateYmd(entry.date, 1);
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
      <div class="btn-group">
        <button class="btn btn-ghost btn-sm" type="button" data-cal="edit-set-date" data-date="${escapeHtml(nextDayFromEntry)}">顺延一天 (${escapeHtml(nextDayFromEntry.slice(5))})</button>
        ${entry.date !== tomorrow ? `<button class="btn btn-ghost btn-sm" type="button" data-cal="edit-set-date" data-date="${escapeHtml(tomorrow)}">改到明天 (${escapeHtml(tomorrow.slice(5))})</button>` : ""}
        ${entry.timeHint ? `<button class="btn btn-ghost btn-sm" type="button" data-cal="edit-clear-time">清除时间</button>` : ""}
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
  let monthLoadSeq = 0;
  let searchDebounceTimer = null;

  const fetchMonthData = async (ym, force = false) => {
    if (!force && monthCache.has(ym)) {
      return monthCache.get(ym);
    }
    const res = await apiGet(`/api/workbench/calendar/month?month=${encodeURIComponent(ym)}&includeAdjacent=1`);
    const payload = {
      entries: Array.isArray(res.entries) ? res.entries : [],
      adjacentEntries: Array.isArray(res.adjacentEntries) ? res.adjacentEntries : [],
    };
    monthCache.set(ym, payload);
    if (monthCache.size > 18) {
      const oldestKey = monthCache.keys().next().value;
      if (oldestKey) monthCache.delete(oldestKey);
    }
    return payload;
  };

  const prefetchNeighbors = (ym) => {
    for (const delta of [-1, 1]) {
      const target = shiftMonth(ym, delta);
      if (!monthCache.has(target)) {
        void fetchMonthData(target, false).catch(() => {});
      }
    }
  };

  const loadMonth = async (force = false) => {
    const seq = ++monthLoadSeq;
    const targetMonth = state.month;
    if (!force && monthCache.has(targetMonth)) {
      const cached = monthCache.get(targetMonth);
      state.monthEntries = cached.entries;
      state.adjacentEntries = cached.adjacentEntries;
      prefetchNeighbors(targetMonth);
      return;
    }
    const payload = await fetchMonthData(targetMonth, force);
    if (seq !== monthLoadSeq) return;
    state.monthEntries = payload.entries;
    state.adjacentEntries = payload.adjacentEntries;
    prefetchNeighbors(targetMonth);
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

  await loadMonth(true);
  if (state.viewMode === "search") await loadSearch();
  if (!ctx.isCurrent()) return;

  const applyFilters = (list) =>
    list.filter((e) => {
      if (state.categoryFilter !== "all" && e.category !== state.categoryFilter) return false;
      if (state.statusFilter === "done" && !e.done) return false;
      if (state.statusFilter === "open" && e.done) return false;
      return true;
    });

  const navigateMonth = async (delta, explicitDate = "") => {
    if (!delta && !explicitDate) return;
    const nextMonth = explicitDate ? explicitDate.slice(0, 7) : shiftMonth(state.month, delta);
    const dir = nextMonth === state.month ? "" : nextMonth > state.month ? "next" : "prev";
    state.month = nextMonth;
    state.selectedDate = explicitDate || defaultSelectedDateForMonth(nextMonth, "");
    state.slideDir = dir;
    if (monthCache.has(nextMonth)) {
      const cached = monthCache.get(nextMonth);
      state.monthEntries = cached.entries;
      state.adjacentEntries = cached.adjacentEntries;
      draw();
      prefetchNeighbors(nextMonth);
      // Silently keep cache fresh in background
      void fetchMonthData(nextMonth, true)
        .then((fresh) => {
          if (state.month === nextMonth && ctx.isCurrent()) {
            state.monthEntries = fresh.entries;
            state.adjacentEntries = fresh.adjacentEntries;
          }
        })
        .catch(() => {});
    } else {
      await loadMonth(false);
      if (ctx.isCurrent()) draw();
    }
  };

  const swipeCtrl = createMonthSwipeController((delta) => {
    if (state.viewMode === "search") return;
    void navigateMonth(delta);
  });

  const renderMonthView = () => {
    const filteredMonth = applyFilters(state.monthEntries);
    const filteredAdj = applyFilters(state.adjacentEntries);
    const byDate = new Map();
    for (const e of [...filteredMonth, ...filteredAdj]) {
      const list = byDate.get(e.date) || [];
      list.push(e);
      byDate.set(e.date, list);
    }
    const cells = buildMonthGridDays(state.month);
    const dayEntries = byDate.get(state.selectedDate) || [];
    const slideCls = state.slideDir === "next" ? "cal-slide-next" : state.slideDir === "prev" ? "cal-slide-prev" : "";

    return `
      <div class="cal-split">
        <div class="card cal-swipe-surface" id="calSwipeSurface" style="padding:14px;">
          <div class="cal-weekdays">
            ${WEEKDAYS.map((w, idx) => `<div class="cal-weekday ${idx >= 5 ? "is-weekend" : ""}">${w}</div>`).join("")}
          </div>
          <div class="cal-grid ${slideCls}" id="calMonthGrid">
            ${cells
              .map((cell) => {
                const items = byDate.get(cell.ymd) || [];
                const active = cell.ymd === state.selectedDate;
                const allDone = items.length > 0 && items.every((it) => Boolean(it.done));
                return `
                  <button class="cal-cell ${cell.inMonth ? "" : "out-month"} ${cell.isWeekend ? "is-weekend" : ""} ${cell.isToday ? "is-today" : ""} ${active ? "is-selected" : ""}" data-cal="select-day" data-date="${cell.ymd}" type="button">
                    <div class="cal-cell-head">
                      <span class="cal-day-num tabular">${cell.dayNum}</span>
                      ${
                        items.length
                          ? `<span class="cal-count-pill ${allDone ? "all-done" : ""} tabular">${allDone ? `✓${items.length}` : items.length}</span>`
                          : ""
                      }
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
          <div class="cal-swipe-hint">
            <span>双指左右滑动或拖曳切换月份 · 方向键切换日期 · 双击日期直接输入 · T 回今天</span>
          </div>
        </div>

        <div class="card" style="padding:14px;display:flex;flex-direction:column;gap:12px;">
          <div class="card-header" style="margin-bottom:0;">
            <div>
              <div class="card-title">${escapeHtml(formatDateHeading(state.selectedDate))}</div>
              <div class="card-desc tabular">${escapeHtml(state.selectedDate)} · 共 ${dayEntries.length} 条记录</div>
            </div>
            <div class="btn-group">
              <button class="btn btn-ghost btn-sm" data-cal="shift-day" data-delta="-1" title="前一天 (←)">‹ 前一天</button>
              <button class="btn btn-ghost btn-sm" data-cal="shift-day" data-delta="1" title="后一天 (→)">后一天 ›</button>
            </div>
          </div>

          <div class="cal-composer">
            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-bottom:7px;">
              ${CAL_CATEGORIES.map((c) => {
                const active = state.draftCategory === c.id;
                return `<button class="cal-cat-pill ${active ? "active" : ""}" type="button" data-cal="pick-draft-cat" data-cat="${c.id}" style="${
                  active ? `border-color:${c.color};color:${c.color};background:${c.color}1A;` : ""
                }"><span class="cal-cat-dot" style="background:${c.color};"></span>${escapeHtml(c.label)}</button>`;
              }).join("")}
              <div style="margin-left:auto;display:flex;align-items:center;gap:4px;">
                <input class="input mono" id="calQuickTime" type="time" value="${escapeHtml(state.draftTime)}" title="可选时间（如 14:30）" style="width:104px;padding:4px 7px;font-size:12px;" />
                ${state.draftTime ? `<button class="btn btn-ghost btn-sm" type="button" data-cal="clear-draft-time" title="清除时间" style="padding:3px 6px;">✕</button>` : ""}
              </div>
            </div>
            <div style="display:flex;gap:6px;">
              <input class="input" id="calQuickContent" value="${escapeHtml(state.draftContent)}" placeholder="记一条这一天的事…（回车立即添加）" style="flex:1;" />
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
    const filtered = applyFilters(state.monthEntries);
    const groups = new Map();
    for (const e of filtered) {
      const list = groups.get(e.date) || [];
      list.push(e);
      groups.set(e.date, list);
    }
    const dates = Array.from(groups.keys()).sort();
    const slideCls = state.slideDir === "next" ? "cal-slide-next" : state.slideDir === "prev" ? "cal-slide-prev" : "";
    if (!dates.length) {
      return `
        <div class="card empty-state cal-swipe-surface ${slideCls}" id="calSwipeSurface">
          <div>${escapeHtml(formatMonthLabel(state.month))} 暂无匹配的日历记录</div>
          <div class="muted" style="font-size:11.5px;margin-top:8px;">双指左右滑动或点击上方箭头可切换月份</div>
        </div>`;
    }
    return `
      <div class="list-stack cal-swipe-surface ${slideCls}" id="calSwipeSurface">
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
          ${state.searchQuery ? `<button class="btn btn-ghost btn-sm" data-cal="clear-search" type="button">清空</button>` : ""}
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

  const bindSwipeSurface = () => {
    const surface = document.getElementById("calSwipeSurface");
    if (!surface || typeof surface.addEventListener !== "function") return;
    const previewEl = document.getElementById("calMonthGrid") || surface;
    surface.addEventListener("wheel", (e) => swipeCtrl.handleWheel(e), { passive: false });
    surface.addEventListener("pointerdown", (e) => swipeCtrl.handlePointerDown(e));
    surface.addEventListener("pointermove", (e) => swipeCtrl.handlePointerMove(e, previewEl));
    surface.addEventListener("pointerup", (e) => swipeCtrl.handlePointerEnd(e, previewEl));
    surface.addEventListener("pointercancel", (e) => swipeCtrl.handlePointerEnd(e, previewEl));
    surface.addEventListener("dblclick", (e) => {
      const cell = e.target?.closest?.('[data-cal="select-day"]');
      if (!cell) return;
      document.getElementById("calQuickContent")?.focus();
    });
  };

  const draw = () => {
    const td = todayYmd();
    const isOffToday = state.month !== td.slice(0, 7) || state.selectedDate !== td;
    const totalCount = state.monthEntries.length;
    const doneCount = state.monthEntries.filter((e) => e.done).length;
    const openCount = totalCount - doneCount;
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
                      <button class="btn btn-secondary btn-sm" data-cal="prev-month" title="上一月 ([ 或 双指右滑)">‹ 上月</button>
                      <div class="cal-month-picker-wrap">
                        <button class="btn btn-ghost btn-sm cal-month-label tabular" type="button" data-cal="toggle-month-picker" title="点击快速选择年月">${escapeHtml(formatMonthLabel(state.month))} ▾</button>
                        ${
                          state.monthPickerOpen
                            ? `<div class="cal-month-popover">
                                <div class="cal-mp-head">
                                  <button class="btn btn-ghost btn-sm" type="button" data-cal="mp-year" data-delta="-1">‹</button>
                                  <strong class="tabular">${state.monthPickerYear} 年</strong>
                                  <button class="btn btn-ghost btn-sm" type="button" data-cal="mp-year" data-delta="1">›</button>
                                </div>
                                <div class="cal-mp-grid">
                                  ${Array.from({ length: 12 }, (_, i) => {
                                    const mNum = i + 1;
                                    const ym = `${state.monthPickerYear}-${String(mNum).padStart(2, "0")}`;
                                    const isSel = ym === state.month;
                                    const isCur = ym === td.slice(0, 7);
                                    return `<button class="cal-mp-cell ${isSel ? "active" : ""} ${isCur ? "is-today" : ""}" type="button" data-cal="mp-pick" data-month="${ym}">${mNum} 月</button>`;
                                  }).join("")}
                                </div>
                              </div>`
                            : ""
                        }
                      </div>
                      <button class="btn btn-secondary btn-sm" data-cal="next-month" title="下一月 (] 或 双指左滑)">下月 ›</button>
                      <button class="btn ${isOffToday ? "btn-sm" : "btn-ghost btn-sm"}" data-cal="go-today" title="回到今天 (T)">今天</button>
                    </div>`
                  : ""
              }
            </div>

            <div class="btn-group">
              <span class="muted tabular" style="font-size:12px;">本月 ${totalCount} 条${openCount ? ` · 待办 ${openCount}` : ""}${doneCount ? ` · 完成 ${doneCount}` : ""}</span>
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
    state.slideDir = "";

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
    document.getElementById("calQuickTime")?.addEventListener("change", (e) => {
      state.draftTime = e.target.value;
      draw();
    });
    document.getElementById("calQuickContent")?.addEventListener("input", (e) => {
      state.draftContent = e.target.value;
    });
    const searchInput = document.getElementById("calSearchInput");
    if (searchInput) {
      let composingSearch = false;
      const scheduleLiveSearch = () => {
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(async () => {
          searchDebounceTimer = null;
          if (composingSearch || !ctx.isCurrent() || state.viewMode !== "search") return;
          const pos = document.getElementById("calSearchInput")?.selectionStart ?? null;
          await loadSearch();
          if (composingSearch || !ctx.isCurrent() || state.viewMode !== "search") return;
          draw();
          const refreshed = document.getElementById("calSearchInput");
          if (refreshed) {
            refreshed.focus();
            if (pos !== null) try { refreshed.setSelectionRange(pos, pos); } catch {}
          }
        }, 260);
      };
      searchInput.addEventListener("compositionstart", () => {
        composingSearch = true;
        if (searchDebounceTimer) {
          clearTimeout(searchDebounceTimer);
          searchDebounceTimer = null;
        }
      });
      searchInput.addEventListener("compositionend", (e) => {
        composingSearch = false;
        state.searchQuery = e.target.value;
        scheduleLiveSearch();
      });
      searchInput.addEventListener("input", (e) => {
        state.searchQuery = e.target.value;
        if (!composingSearch && !e.isComposing) scheduleLiveSearch();
      });
    }
    bindSwipeSurface();
  };

  draw();

  if (typeof document !== "undefined" && typeof document.addEventListener === "function" && ctx.onCleanup) {
    const onKeyDown = (e) => {
      if (!ctx.isCurrent() || e.isComposing || e.keyCode === 229) return;
      if (e.metaKey || e.ctrlKey) return;
      const active = document.activeElement;
      const tag = active?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || active?.isContentEditable) return;
      const drawer = document.getElementById("detailDrawer");
      if (drawer && !drawer.classList.contains("hidden")) return;
      const cmd = document.getElementById("cmdBackdrop");
      if (cmd && !cmd.classList.contains("hidden")) return;

      if (e.key === "Escape" && state.monthPickerOpen) {
        e.preventDefault();
        state.monthPickerOpen = false;
        draw();
        return;
      }
      if (state.viewMode !== "search") {
        if (e.key === "[" || e.key === "PageUp" || (e.altKey && e.key === "ArrowLeft")) {
          e.preventDefault();
          void navigateMonth(-1);
          return;
        }
        if (e.key === "]" || e.key === "PageDown" || (e.altKey && e.key === "ArrowRight")) {
          e.preventDefault();
          void navigateMonth(1);
          return;
        }
        if ((e.key === "t" || e.key === "T") && !e.altKey) {
          e.preventDefault();
          const td = todayYmd();
          void navigateMonth(0, td);
          return;
        }
      }
      if (state.viewMode === "month" && !e.altKey && !e.shiftKey) {
        const dayDelta =
          e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" ? -7 : e.key === "ArrowDown" ? 7 : 0;
        if (dayDelta !== 0) {
          e.preventDefault();
          const nextDate = shiftDateYmd(state.selectedDate, dayDelta);
          if (nextDate.slice(0, 7) !== state.month) {
            void navigateMonth(0, nextDate);
          } else {
            state.selectedDate = nextDate;
            draw();
          }
        }
      }
    };
    const onDocPointerDown = (e) => {
      if (!ctx.isCurrent() || !state.monthPickerOpen) return;
      if (e.target && typeof e.target.closest === "function" && e.target.closest(".cal-month-picker-wrap")) return;
      state.monthPickerOpen = false;
      draw();
    };
    const onWinPointerEnd = (e) => {
      if (!ctx.isCurrent()) return;
      const previewEl = document.getElementById("calMonthGrid") || document.getElementById("calSwipeSurface");
      swipeCtrl.handlePointerEnd(e, previewEl);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onDocPointerDown);
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pointerup", onWinPointerEnd);
      window.addEventListener("pointercancel", onWinPointerEnd);
    }
    ctx.onCleanup(() => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onDocPointerDown);
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("pointerup", onWinPointerEnd);
        window.removeEventListener("pointercancel", onWinPointerEnd);
      }
      swipeCtrl.dispose();
      if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
    });
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function" && ctx.onCleanup) {
    const onSse = async (e) => {
      if (e?.detail?.topic !== "calendar" || !ctx.isCurrent()) return;
      monthCache.clear();
      const activeId = document.activeElement?.id;
      if (activeId === "calQuickContent" || activeId === "calEditContent" || activeId === "calSearchInput") return;
      try {
        await loadMonth(true);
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
    if (cal === "select-day" && swipeCtrl.shouldSuppressClick()) return true;
    try {
      if (cal === "mode") {
        state.monthPickerOpen = false;
        state.viewMode = el.dataset.mode || "month";
        if (state.viewMode === "search") await loadSearch();
        draw();
      } else if (cal === "toggle-month-picker") {
        state.monthPickerOpen = !state.monthPickerOpen;
        if (state.monthPickerOpen) {
          state.monthPickerYear = Number(state.month.slice(0, 4)) || new Date().getFullYear();
        }
        draw();
      } else if (cal === "mp-year") {
        const delta = Number(el.dataset.delta || 0);
        state.monthPickerYear = Math.max(1970, Math.min(2099, state.monthPickerYear + delta));
        draw();
      } else if (cal === "mp-pick") {
        const ym = el.dataset.month;
        state.monthPickerOpen = false;
        if (ym && /^\d{4}-\d{2}$/.test(ym)) {
          await navigateMonth(0, defaultSelectedDateForMonth(ym, ""));
        } else {
          draw();
        }
      } else if (cal === "prev-month" || cal === "next-month") {
        state.monthPickerOpen = false;
        await navigateMonth(cal === "prev-month" ? -1 : 1);
      } else if (cal === "go-today") {
        state.monthPickerOpen = false;
        const td = todayYmd();
        await navigateMonth(0, td);
      } else if (cal === "shift-day") {
        const delta = Number(el.dataset.delta || 0);
        if (!delta) return true;
        const nextDate = shiftDateYmd(state.selectedDate, delta);
        if (nextDate.slice(0, 7) !== state.month) {
          await navigateMonth(0, nextDate);
        } else {
          state.selectedDate = nextDate;
          draw();
        }
      } else if (cal === "select-day") {
        const date = el.dataset.date;
        if (!date) return true;
        if (date.slice(0, 7) !== state.month) {
          await navigateMonth(0, date);
        } else {
          state.selectedDate = date;
          draw();
        }
      } else if (cal === "jump-date") {
        const date = el.dataset.date;
        if (!date) return true;
        state.viewMode = "month";
        await navigateMonth(0, date);
      } else if (cal === "pick-draft-cat") {
        state.draftCategory = el.dataset.cat || "life";
        draw();
        document.getElementById("calQuickContent")?.focus();
      } else if (cal === "clear-draft-time") {
        state.draftTime = "";
        draw();
      } else if (cal === "quick-add") {
        const contentEl = document.getElementById("calQuickContent");
        const content = (contentEl?.value ?? state.draftContent).trim();
        if (!content) {
          ctx.toast("请输入记录内容", true);
          return true;
        }
        const category = state.draftCategory || "life";
        const timeHint = document.getElementById("calQuickTime")?.value?.trim() || state.draftTime || "";
        await apiPost("/api/workbench/calendar/entries", {
          date: state.selectedDate,
          timeHint,
          content,
          category,
        });
        state.draftTime = "";
        state.draftContent = "";
        monthCache.clear();
        ctx.toast("已添加到日历");
        await loadMonth(true);
        draw();
        document.getElementById("calQuickContent")?.focus();
      } else if (cal === "do-search") {
        state.searchQuery = document.getElementById("calSearchInput")?.value?.trim() || "";
        await loadSearch();
        draw();
      } else if (cal === "clear-search") {
        state.searchQuery = "";
        await loadSearch();
        draw();
        document.getElementById("calSearchInput")?.focus();
      } else if (cal === "toggle-done") {
        await apiPost("/api/workbench/calendar/toggle", { id: el.dataset.id });
        monthCache.clear();
        await loadMonth(true);
        if (state.viewMode === "search") await loadSearch();
        draw();
      } else if (cal === "edit") {
        const pool = state.viewMode === "search" ? state.searchEntries : [...state.monthEntries, ...state.adjacentEntries];
        const entry = pool.find((x) => x.id === el.dataset.id);
        if (!entry) return true;
        ctx.openDrawer("编辑日历记录", entry.date, renderEditDrawer(entry));
      } else if (cal === "edit-set-date") {
        const dateInput = document.getElementById("calEditDate");
        if (dateInput && el.dataset.date) dateInput.value = el.dataset.date;
      } else if (cal === "edit-clear-time") {
        const timeInput = document.getElementById("calEditTime");
        if (timeInput) timeInput.value = "";
      } else if (cal === "save-edit") {
        const id = el.dataset.id;
        const date = document.getElementById("calEditDate")?.value?.trim() || state.selectedDate;
        const timeHint = document.getElementById("calEditTime")?.value?.trim() || "";
        const category = document.getElementById("calEditCategory")?.value || "life";
        const content = document.getElementById("calEditContent")?.value?.trim() || "";
        const done = Boolean(document.getElementById("calEditDone")?.checked);
        if (!content) throw new Error("记录内容不能为空");
        await apiPost("/api/workbench/calendar/entries", { id, date, timeHint, category, content, done });
        monthCache.clear();
        ctx.closeDrawer();
        ctx.toast("记录已更新");
        await loadMonth(true);
        if (state.viewMode === "search") await loadSearch();
        draw();
      } else if (cal === "delete") {
        const pool = state.viewMode === "search" ? state.searchEntries : [...state.monthEntries, ...state.adjacentEntries];
        const target = pool.find((x) => x.id === el.dataset.id);
        const snippet = target?.content ? `「${target.content.slice(0, 24)}${target.content.length > 24 ? "…" : ""}」` : "这条记录";
        if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(`确定删除${snippet}吗？`)) {
          return true;
        }
        await apiPost(`/api/workbench/calendar/entries?id=${encodeURIComponent(el.dataset.id)}`, {}, "DELETE");
        monthCache.clear();
        ctx.toast("已删除记录");
        await loadMonth(true);
        if (state.viewMode === "search") await loadSearch();
        draw();
      }
    } catch (err) {
      ctx.toast(err.message || "操作失败", true);
    }
    return true;
  });
}
