import { getWorkbenchSummary, deviceStatus, escapeHtml } from "./api.js";
import { renderOverviewView, overviewStatus, stopInlineMirror, cancelScreenWait } from "./views/overview.js";
import { renderInboxView } from "./views/inbox.js";
import { renderAgentsView } from "./views/agents.js";
import { renderChiefView } from "./views/chief.js";
import { renderWeChatView } from "./views/wechat.js";
import { renderMailView } from "./views/mail.js";
import { renderKnowledgeView } from "./views/knowledge.js";
import { renderSecretsView } from "./views/secrets.js";
import { renderCalendarView } from "./views/calendar.js";
import { renderFlowView } from "./views/flow.js";
import { renderSettingsView } from "./views/settings.js";

const ROUTES = {
  overview: { title: "总览与手机", subtitle: "实时设备协同、AirPods 路由与远程操控台", render: renderOverviewView },
  mirror: { title: "手机镜像", subtitle: "手动开始共享，离开本页结束当前观看", render: renderMirrorView },
  inbox: { title: "收件箱", subtitle: "验证码、文件投递流、语音转写与浏览器直传", render: renderInboxView },
  agents: { title: "智能体与路由", subtitle: "四端智能体会话、Git Diff 与可视化路由策略", render: renderAgentsView },
  chief: { title: "主动参谋台", subtitle: "持久化工作流、个人定时与盯办、技能/MCP 网关、注意力图谱与审计账本", render: renderChiefView },
  wechat: { title: "微信尺素", subtitle: "公众号文章伴读、速记对话与定时早报", render: renderWeChatView },
  mail: { title: "邮箱助理", subtitle: "163/126/QQ 智能分诊、早晚简报、通勤播报与审批发信", render: renderMailView },
  knowledge: { title: "记忆与知识", subtitle: "今日简报、待办承诺、活记忆 V2、Vault 与 EPUB", render: renderKnowledgeView },
  calendar: { title: "日历记事", subtitle: "月历网格、时间线列表与跨月检索 · 支持单日多条与双端同步", render: renderCalendarView },
  secrets: { title: "密码本", subtitle: "本地 AES-256-GCM 加密存储 · 掩码防窥与手机端离线同步", render: renderSecretsView },
  flow: { title: "Google Flow 创作台", subtitle: "复用 Google 订阅 Flow 额度 · 独立应用窗送镜 · 成片自动回流与 FFmpeg 拼片", render: renderFlowView },
  settings: { title: "设置与诊断", subtitle: "全量系统配置与 LAN / BLE / WAN 三通道诊断", render: renderSettingsView },
};

const COMMANDS = [
  { label: "前往：总览与手机", route: "overview" },
  { label: "前往：收件箱", route: "inbox" },
  { label: "前往：智能体与路由", route: "agents" },
  { label: "前往：主动参谋台（工作流/定时/MCP/审计）", route: "chief" },
  { label: "前往：微信尺素", route: "wechat" },
  { label: "前往：邮箱助理", route: "mail" },
  { label: "前往：记忆与知识", route: "knowledge" },
  { label: "前往：日历记事", route: "calendar" },
  { label: "前往：密码本（账号密码）", route: "secrets" },
  { label: "前往：Google Flow 创作台", route: "flow" },
  { label: "前往：设置与诊断", route: "settings" },
  { label: "前往：手机镜像 · 实时同屏", route: "mirror" },
  { label: "打开：无线安装与配对页 (/install)", href: "/install" },
  { label: "切换：浅色 / 深色 / 跟随系统主题", action: "toggle-theme" },
];

let currentRoute = "overview";
let currentParams = {};
let activeViewClickHandler = null;
let activeCleanups = [];
let renderSeq = 0;

function runActiveCleanups() {
  const fns = activeCleanups;
  activeCleanups = [];
  for (const fn of fns) {
    try { fn(); } catch {}
  }
}
let drawerSeq = 0;
let cmdFocus = null;
let selectedCommand = 0;
let statusSeq = 0;
let lastSidebarDigest = "";
let inboxObserver;
let workbenchEventSource = null;
let sseRefreshTimer = null;
let serverBootId = null;
const routeHtmlCache = new Map();

function renderMirrorView(ctx) {
  ctx.setContent('<iframe id="workbenchMirror" class="mirror-frame" title="手机镜像" src="/mirror?hud=1"></iframe>');
}

function endWorkbenchViewing() {
  cancelScreenWait();
  stopInlineMirror();
  // Keep the mirror page ready for a new, explicit start when the window reopens.
  const frame = document.getElementById("workbenchMirror");
  try {
    frame?.contentWindow?.hostDeactivate?.();
  } catch {
    // A WebKit error document may be inaccessible after a failed frame load.
    frame.src = "/mirror?hud=1";
  }
}

function observeInbox(container) {
  const bridge = window.webkit?.messageHandlers?.omsReadItem;
  if (!bridge) return;
  inboxObserver?.disconnect();
  inboxObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting && entry.target.isConnected && document.visibilityState === "visible") {
        bridge.postMessage(entry.target.dataset.itemId);
        inboxObserver.unobserve(entry.target);
      }
    }
  }, { root: container });
  container.querySelectorAll("article[data-item-id]").forEach((item) => inboxObserver.observe(item));
}

function toast(msg, isError = false) {
  const host = document.getElementById("toastHost");
  if (!host) return;
  const el = document.createElement("div");
  el.className = `toast ${isError ? "error" : ""}`;
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function openDrawer(title, subtitle, bodyHtml) {
  document.getElementById("drawerTitle").textContent = title || "详情";
  document.getElementById("drawerSubtitle").textContent = subtitle || "";
  document.getElementById("drawerBody").innerHTML = bodyHtml || "";
  document.getElementById("drawerBackdrop").classList.remove("hidden");
  document.getElementById("detailDrawer").classList.remove("hidden");
}

function closeDrawer() {
  drawerSeq++;
  document.getElementById("drawerBackdrop").classList.add("hidden");
  document.getElementById("detailDrawer").classList.add("hidden");
}

function openLightbox(src) {
  const img = document.getElementById("lightboxImg");
  img.src = src;
  document.getElementById("lightboxBackdrop").classList.remove("hidden");
}

function closeLightbox() {
  document.getElementById("lightboxBackdrop").classList.add("hidden");
  document.getElementById("lightboxImg").src = "";
}

function applyTheme(mode) {
  const root = document.documentElement;
  if (mode === "light" || mode === "dark") {
    root.setAttribute("data-theme", mode);
  } else {
    root.removeAttribute("data-theme");
  }
  try {
    localStorage.setItem("oms_workbench_theme", mode);
  } catch {}
}

function cycleTheme() {
  const cur = document.documentElement.getAttribute("data-theme") || "system";
  const next = cur === "system" ? "light" : cur === "light" ? "dark" : "system";
  applyTheme(next);
  toast(next === "system" ? "主题：跟随 macOS 系统" : next === "light" ? "主题：浅色模式" : "主题：深色模式");
}

function renderCmdList(query = "") {
  const q = query.trim().toLowerCase();
  const list = document.getElementById("cmdList");
  const matches = COMMANDS.filter((c) => !q || c.label.toLowerCase().includes(q));
  if (q) matches.push({ label: `在知识库搜索「${query.trim()}」`, search: query.trim() });
  list.innerHTML = matches
    .map(
      (c, i) =>
        `<button class="cmd-row" data-cmd-idx="${i}"><span>${escapeHtml(c.label)}</span><span class="muted" style="font-size:11px;">回车</span></button>`
    )
    .join("");
  list.dataset.matches = JSON.stringify(matches);
  selectCommand(0);
}

function selectCommand(index) {
  const rows = document.querySelectorAll("#cmdList .cmd-row");
  if (!rows.length) return;
  selectedCommand = (index + rows.length) % rows.length;
  rows.forEach((row, i) => row.classList.toggle("selected", i === selectedCommand));
  rows[selectedCommand].scrollIntoView({ block: "nearest" });
}

function openCmd() {
  cmdFocus = document.activeElement;
  document.getElementById("cmdBackdrop").classList.remove("hidden");
  const input = document.getElementById("cmdInput");
  input.value = "";
  renderCmdList("");
  input.focus();
}

function closeCmd() {
  document.getElementById("cmdBackdrop").classList.add("hidden");
  cmdFocus?.focus();
  cmdFocus = null;
}

async function refreshSidebarStatus() {
  const seq = ++statusSeq;
  try {
    const { diagnostics, unread, runningAgentsCount = 0 } = await getWorkbenchSummary();
    if (seq !== statusSeq) return;
    const { tier, online, label, phone, battery } = deviceStatus(null, diagnostics);
    const aw = diagnostics?.stayAwake;
    const awText = !aw ? "未知" : aw.policy === "auto_away" ? "智能离席" : aw.policy === "always" ? "常开" : "关闭";
    const phoneText = phone?.deviceModel ? `${phone.deviceModel} ${battery}` : label;
    const unreadText = unread > 0 ? String(unread > 99 ? "99+" : unread) : "";
    const runningText = runningAgentsCount > 0 ? String(runningAgentsCount > 99 ? "99+" : runningAgentsCount) : "";
    const digest = `${tier}|${online}|${phoneText}|${awText}|${unreadText}|${runningText}|${phone?.foregroundAppLabel || ""}|${diagnostics?.airpods?.activeOwner || ""}`;
    if (digest === lastSidebarDigest) return;
    lastSidebarDigest = digest;

    document.getElementById("connDot").className = "status-dot " + (!online ? "offline" : tier === "WAN_WEBRTC" ? "warn" : "online");
    document.getElementById("connLabel").textContent = label;
    document.getElementById("miniPhoneText").textContent = phoneText;
    const cards = document.getElementById("ovStatus");
    if (cards) cards.innerHTML = overviewStatus(null, diagnostics);

    const miniAwake = document.getElementById("miniAwakeText");
    miniAwake.textContent = awText;
    const badge = document.getElementById("inboxUnreadBadge");
    badge.title = "最近 40 条中的未处理数";
    if (unread > 0) {
      badge.textContent = unreadText;
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
    const agentBadge = document.getElementById("agentsRunningBadge");
    if (agentBadge) {
      if (runningAgentsCount > 0) {
        agentBadge.textContent = runningText;
        agentBadge.classList.remove("hidden");
      } else {
        agentBadge.classList.add("hidden");
      }
    }
  } catch {
    if (seq !== statusSeq) return;
    document.getElementById("connDot").className = "status-dot offline";
    document.getElementById("connLabel").textContent = "状态读取失败";
    document.getElementById("miniPhoneText").textContent = "状态未知";
    document.getElementById("miniAwakeText").textContent = "未知";
    const cards = document.getElementById("ovStatus");
    if (cards) cards.innerHTML = overviewStatus(null, null);
  }
}

async function renderCurrentRoute(opts = {}) {
  cancelScreenWait();
  runActiveCleanups();
  const seq = ++renderSeq;
  const routeName = currentRoute;
  const preserveScroll = Boolean(opts.preserveScroll);
  const meta = ROUTES[routeName] || ROUTES.overview;
  document.getElementById("pageTitle").textContent = meta.title;
  document.getElementById("pageSubtitle").textContent = meta.subtitle;

  document.querySelectorAll("#sidebarNav .nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.route === routeName);
  });

  const container = document.getElementById("viewContainer");
  const prevScrollTop = preserveScroll ? container.scrollTop : 0;
  container.classList.toggle("mirror-page", routeName === "mirror");
  if (!preserveScroll) {
    const cachedHtml = routeName !== "mirror" ? routeHtmlCache.get(routeName) : null;
    if (cachedHtml) {
      container.innerHTML = cachedHtml;
    } else {
      container.innerHTML = '<div class="empty-state" role="status">正在加载…</div>';
    }
    activeViewClickHandler = null;
  }
  inboxObserver?.disconnect();

  const ctx = {
    container,
    setContent(html) {
      if (seq !== renderSeq) return;
      container.innerHTML = html;
      if (routeName !== "mirror") {
        routeHtmlCache.set(routeName, html);
      }
      if (preserveScroll && prevScrollTop > 0) {
        container.scrollTop = prevScrollTop;
      }
    },
    bindClickHandler(fn) {
      if (seq !== renderSeq) return;
      activeViewClickHandler = fn;
    },
    toast,
    openDrawer(...args) {
      if (seq !== renderSeq) return;
      const id = ++drawerSeq;
      openDrawer(...args);
      return () => id === drawerSeq && seq === renderSeq;
    },
    closeDrawer() { if (seq === renderSeq) closeDrawer(); },
    observeInbox: () => observeInbox(container),
    refreshStatus: refreshSidebarStatus,
    openLightbox,
    onCleanup(fn) {
      if (seq === renderSeq && typeof fn === "function") activeCleanups.push(fn);
    },
    isCurrent: () => seq === renderSeq,
    refresh: () => seq === renderSeq && renderCurrentRoute({ preserveScroll: true }),
    navigate,
  };

  try {
    await meta.render(ctx, currentParams);
  } catch (err) {
    if (seq !== renderSeq) return;
    container.innerHTML = `<div class="card empty-state" role="alert">加载失败：${escapeHtml(err?.message || "未知错误")}
      <button class="btn btn-secondary" data-action="refresh-current">重试</button></div>`;
  }
}

function navigate(route, params = {}) {
  const normalized = ROUTES[route] ? route : "overview";
  if (currentRoute === "mirror" && normalized === "mirror") return;
  endWorkbenchViewing();
  if (currentRoute !== normalized) document.getElementById("viewContainer").scrollTop = 0;
  currentRoute = normalized;
  currentParams = params || {};
  const qs = currentParams.search ? "" : new URLSearchParams(currentParams).toString();
  const nextHash = `#${normalized}${qs ? `?${qs}` : ""}`;
  if (window.location.hash !== nextHash) {
    window.history.replaceState(null, "", nextHash);
  }
  closeDrawer();
  renderCurrentRoute();
}

function parseInitialRoute() {
  const url = new URL(window.location.href);
  if (url.searchParams.get("embed") === "hud") {
    document.body.classList.add("embed-hud");
  }
  const mod = url.searchParams.get("module") || url.searchParams.get("mod");
  if (mod === "wechat") return { route: "wechat", params: {} };
  if (mod === "wxconfig") return { route: "settings", params: {} };
  if (url.pathname === "/inbox" && !window.location.hash) return { route: "inbox", params: {} };

  const hash = window.location.hash.replace(/^#/, "");
  if (!hash) return { route: "overview", params: {} };
  const [routePart, queryPart] = hash.split("?");
  const params = {};
  if (queryPart) {
    for (const [k, v] of new URLSearchParams(queryPart).entries()) {
      params[k] = v;
    }
  }
  return { route: ROUTES[routePart] ? routePart : "overview", params };
}

// Expose global deep-link & refresh API for native oms-mac-hud WKWebView
window.omsNavigate = (route, params = {}) => {
  navigate(route, params);
};
window.omsRefreshCurrent = () => {
  lastSidebarDigest = "";
  refreshSidebarStatus();
  void renderCurrentRoute({ preserveScroll: true });
};

// Global event delegation
document.addEventListener("click", async (e) => {
  const target = e.target.closest("[data-action], [data-ov], [data-inb], [data-item-action], [data-ag], [data-ch], [data-wx], [data-mail], [data-kn], [data-sec], [data-cal], [data-flow], [data-st], [data-cmd-idx]");
  if (!target) return;

  if (target.dataset.stopProp === "true" || (target.id === "lightboxBackdrop" && e.target !== target)) return;

  if (target.dataset.cmdIdx !== undefined) {
    const matches = JSON.parse(document.getElementById("cmdList").dataset.matches || "[]");
    const cmd = matches[Number(target.dataset.cmdIdx)];
    closeCmd();
    if (cmd?.search) {
      navigate("knowledge", { search: cmd.search });
    } else if (cmd?.route) navigate(cmd.route);
    else if (cmd?.href) window.open(cmd.href, "_blank", "noopener");
    else if (cmd?.action === "toggle-theme") cycleTheme();
    return;
  }

  const action = target.dataset.action;
  if (action === "nav") {
    if (target.dataset.route === currentRoute && !target.dataset.group && activeViewClickHandler) return;
    navigate(target.dataset.route || "overview", target.dataset.group ? { group: target.dataset.group } : {});
    return;
  }
  if (action === "refresh-current") {
    lastSidebarDigest = "";
    refreshSidebarStatus();
    await renderCurrentRoute({ preserveScroll: true });
    return;
  }
  if (action === "toggle-theme") {
    cycleTheme();
    return;
  }
  if (action === "open-cmd") {
    openCmd();
    return;
  }
  if (action === "close-cmd") {
    if (e.target.id === "cmdBackdrop") closeCmd();
    return;
  }
  if (action === "close-drawer") {
    closeDrawer();
    return;
  }
  if (action === "lightbox") {
    openLightbox(target.dataset.src);
    return;
  }
  if (action === "close-lightbox") {
    closeLightbox();
    return;
  }

  if (activeViewClickHandler) {
    if (target.disabled || target.dataset.busy) return;
    target.dataset.busy = "true";
    target.setAttribute("aria-busy", "true");
    try {
      await activeViewClickHandler(target, e);
    } catch (error) {
      toast(error.message || "操作失败", true);
    } finally {
      delete target.dataset.busy;
      target.removeAttribute("aria-busy");
    }
  }
});

document.getElementById("cmdInput")?.addEventListener("input", (e) => {
  renderCmdList(e.target.value);
});

const ENTER_SUBMIT_MAP = {
  knVaultQuery: '[data-kn="search-vault"]',
  knTodoTitle: '[data-kn="add-todo"]',
  knTodoDue: '[data-kn="add-todo"]',
  knProfileText: '[data-kn="add-profile"]',
  knEpubPath: '[data-kn="import-epub"]',
  mailSearchInput: '[data-mail="search"]',
  mailDraftIntent: '[data-mail="create-draft"]',
  wxIngestUrl: '[data-wx="ingest"]',
  bindProjectKey: '[data-ag="add-binding"]',
  bindAliases: '[data-ag="add-binding"]',
  calQuickContent: '[data-cal="quick-add"]',
  calSearchInput: '[data-cal="do-search"]',
};

document.addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  const cmdOpen = !document.getElementById("cmdBackdrop").classList.contains("hidden");
  if (cmdOpen && ["ArrowUp", "ArrowDown", "Enter"].includes(e.key) && e.target.id === "cmdInput") {
    e.preventDefault();
    if (e.key === "Enter") document.querySelector("#cmdList .selected")?.click();
    else selectCommand(selectedCommand + (e.key === "ArrowUp" ? -1 : 1));
    return;
  }
  if (e.key === "Enter" && e.target?.id && ENTER_SUBMIT_MAP[e.target.id]) {
    e.preventDefault();
    document.querySelector(ENTER_SUBMIT_MAP[e.target.id])?.click();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    const open = !document.getElementById("cmdBackdrop").classList.contains("hidden");
    if (open) closeCmd();
    else openCmd();
  } else if (e.key === "Escape") {
    if (cmdOpen) closeCmd();
    else if (!document.getElementById("lightboxBackdrop").classList.contains("hidden")) closeLightbox();
    else closeDrawer();
  }
});

function isUserTypingInInput() {
  const active = document.activeElement;
  if (!active) return false;
  const tag = active.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || active.isContentEditable;
}

function handleWorkbenchSseEvent(evt) {
  if (!evt || typeof evt !== "object") return;
  const topic = String(evt.topic || "");
  if (sseRefreshTimer) clearTimeout(sseRefreshTimer);
  sseRefreshTimer = setTimeout(() => {
    sseRefreshTimer = null;
    if (document.hidden) return;
    if (topic === "inbox" || topic === "agents" || topic === "status") {
      refreshSidebarStatus();
    }
    window.dispatchEvent(new CustomEvent("oms:workbench-event", { detail: evt }));

    if (isUserTypingInInput()) return;
    if (topic === "inbox" && currentRoute === "inbox") {
      renderCurrentRoute({ preserveScroll: true });
    } else if (topic === "wechat" && currentRoute === "wechat") {
      renderCurrentRoute({ preserveScroll: true });
    } else if (topic === "mail" && currentRoute === "mail") {
      renderCurrentRoute({ preserveScroll: true });
    } else if (topic === "chief" && currentRoute === "chief") {
      renderCurrentRoute({ preserveScroll: true });
    }
  }, 320);
}

function connectWorkbenchEvents() {
  if (typeof EventSource !== "function") return;
  if (workbenchEventSource) {
    try { workbenchEventSource.close(); } catch {}
    workbenchEventSource = null;
  }
  try {
    const es = new EventSource("/api/workbench/events");
    es.addEventListener("ready", (e) => {
      try {
        const info = JSON.parse(e.data || "{}");
        if (info.bootId) {
          if (serverBootId && serverBootId !== info.bootId) {
            if (!isUserTypingInInput()) {
              window.location.reload();
              return;
            }
          }
          serverBootId = info.bootId;
        }
      } catch {}
    });
    es.addEventListener("workbench", (e) => {
      try {
        handleWorkbenchSseEvent(JSON.parse(e.data));
      } catch {}
    });
    workbenchEventSource = es;
  } catch {
    // ignore SSE init failure; 15s fallback polling remains active
  }
}

window.omsDeactivate = endWorkbenchViewing;
window.addEventListener("pagehide", () => {
  endWorkbenchViewing();
  if (workbenchEventSource) {
    try { workbenchEventSource.close(); } catch {}
    workbenchEventSource = null;
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) endWorkbenchViewing();
  else {
    lastSidebarDigest = "";
    refreshSidebarStatus();
    if (!workbenchEventSource || workbenchEventSource.readyState === 2) connectWorkbenchEvents();
    if (currentRoute === "inbox") observeInbox(document.getElementById("viewContainer"));
  }
});

window.addEventListener("hashchange", () => {
  endWorkbenchViewing();
  closeDrawer();
  const { route, params } = parseInitialRoute();
  currentRoute = route;
  currentParams = params;
  renderCurrentRoute();
});

function setupNativeWindowDrag() {
  const dragBridge = window.webkit?.messageHandlers?.omsWindowDrag;
  const zoomBridge = window.webkit?.messageHandlers?.omsWindowZoom;
  if (!dragBridge) return;
  document.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (!target.closest(".topbar, .sidebar-drag-spacer, .brand-header")) return;
    if (target.closest("button, a, input, select, textarea, label, [data-action], [contenteditable='true'], .drawer, .modal-backdrop")) {
      return;
    }
    e.preventDefault();
    if (e.detail === 2) {
      zoomBridge?.postMessage("toggle");
    } else if (e.detail === 1) {
      dragBridge.postMessage("start");
    }
  });
}

// Boot
try {
  const savedTheme = localStorage.getItem("oms_workbench_theme");
  if (savedTheme === "light" || savedTheme === "dark") applyTheme(savedTheme);
} catch {}

setupNativeWindowDrag();
const init = parseInitialRoute();
currentRoute = init.route;
currentParams = init.params;
renderCurrentRoute();
refreshSidebarStatus();
connectWorkbenchEvents();
setInterval(() => { if (!document.hidden) refreshSidebarStatus(); }, 15000);
