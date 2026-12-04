import { apiGet, apiPost, escapeHtml, formatRelativeTime } from "../api.js";
import { renderGitDiff } from "../components/diff-viewer.js";

const BACKENDS = [
  { id: "agy", label: "Antigravity (agy)" },
  { id: "codex", label: "Codex" },
  { id: "workbuddy", label: "WorkBuddy" },
  { id: "opencode", label: "OpenCode" },
];

const CATEGORIES = [
  { id: "oms_self_heal", label: "OMS 自愈进化" },
  { id: "coding_core", label: "核心研发编码" },
  { id: "coding_parallel_review", label: "并行代码审查" },
  { id: "office_collab", label: "办公协作" },
  { id: "general", label: "通用任务" },
];

let subTab = "sessions";
let backendFilter = "all";
let workspaceFilter = "";

function backendOptions(selected) {
  return BACKENDS.map(
    (b) => `<option value="${b.id}" ${b.id === selected ? "selected" : ""}>${escapeHtml(b.label)}</option>`
  ).join("");
}

function renderQuotaCards(quotas) {
  const backendsMap = quotas || {};
  return `
    <div class="grid-4">
      ${BACKENDS.map((b) => {
        const info = backendsMap[b.id] || {};
        const window = info.windows?.find((w) => Number.isFinite(w.remainingPercent));
        const pct = info.available && window ? Math.max(0, Math.min(100, window.remainingPercent)) : null;
        const barCls = pct !== null ? (pct <= 10 ? "critical" : pct <= 25 ? "low" : "") : "";
        return `
          <div class="stat-card">
            <div class="stat-label">${escapeHtml(b.label)}</div>
            <div class="stat-value">${pct !== null ? `${pct}%` : info.available === false ? "不可用" : info.available ? "就绪" : "状态未知"}</div>
            <div class="stat-sub">${escapeHtml([window?.label, info.planLabel, info.statusNote].filter(Boolean).join(" · ") || "暂无额度信息")}</div>
            ${pct !== null ? `<div class="progress-track"><div class="progress-fill ${barCls}" style="width:${pct}%"></div></div>` : ""}
          </div>
        `;
      }).join("")}
    </div>
  `;
}

function renderSessionsTab(data) {
  const workspaces = data.workspaces?.projects || [];
  if (!workspaces.some((w) => w.projectPath === workspaceFilter)) workspaceFilter = "";
  const sessions = (data.sessions || []).filter((s) =>
    (backendFilter === "all" || s.backend === backendFilter) && (!workspaceFilter || workspaceFilter === s.workspacePath));

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">发起新智能体任务</div>
          <div class="card-desc">直接向本机 Antigravity / Codex / WorkBuddy / OpenCode 派发任务</div>
        </div>
        <button class="btn btn-secondary btn-sm" data-ag="reconcile">修复桌面可见性</button>
      </div>
      <div class="grid-3" style="margin-bottom:8px;">
        <select class="select" id="agStartBackend">${backendOptions(data.routingPolicy?.defaultBackend || "agy")}</select>
        <input class="input" id="agStartWorkspace" list="agWorkspaceList" placeholder="工作区路径或项目别名（可选）" />
        <datalist id="agWorkspaceList">${workspaces.map((w) => `<option value="${escapeHtml(w.projectPath)}">${escapeHtml(w.displayName || w.projectPath)}</option>`).join("")}</datalist>
        <button class="btn" data-ag="start-session">发起任务</button>
      </div>
      <textarea class="textarea" id="agStartPrompt" placeholder="输入给智能体的任务描述…" style="min-height:60px;"></textarea>
    </div>

    <div class="card">
      <div class="card-header">
        <select class="select" aria-label="筛选工作区" id="agWorkspaceFilter" style="max-width:190px">
          <option value="">全部工作区</option>
          ${workspaces.map((w) => `<option value="${escapeHtml(w.projectPath)}" ${workspaceFilter === w.projectPath ? "selected" : ""}>${escapeHtml(w.displayName || w.projectPath)}</option>`).join("")}
        </select>
        <div class="card-title">活跃与历史会话（${sessions.length}）</div>
        <div class="segmented">
          <button class="seg-btn ${backendFilter === "all" ? "active" : ""}" data-ag="filter" data-backend="all">全部</button>
          ${BACKENDS.map(
            (b) => `<button class="seg-btn ${backendFilter === b.id ? "active" : ""}" data-ag="filter" data-backend="${b.id}">${escapeHtml(b.id)}</button>`
          ).join("")}
        </div>
      </div>
      <div class="list-stack">
        ${
          sessions.length
            ? sessions
                .map(
                  (s) => `
              <div class="list-item selectable" data-ag="open-session" data-backend="${escapeHtml(s.backend)}" data-session-id="${escapeHtml(s.sessionId)}">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
                  <div class="btn-group">
                    <span class="chip chip-blue">${escapeHtml(s.backend)}</span>
                    <span class="chip ${s.status === "running" ? "chip-green" : ""}">${escapeHtml(s.status || "idle")}</span>
                    <strong>${escapeHtml(s.title || s.sessionId)}</strong>
                  </div>
                  <span class="muted tabular" style="font-size:12px;">${escapeHtml(formatRelativeTime(s.updatedAtMs))}</span>
                </div>
                <div class="muted mono" style="font-size:11.5px;margin-top:4px;">${escapeHtml(s.workspacePath || "默认工作区")}</div>
              </div>`
                )
                .join("")
            : `<div class="empty-state">暂无匹配会话</div>`
        }
      </div>
    </div>
  `;
}

function renderRoutingTab(policy) {
  const rules = policy.categoryRules || {};
  const bindings = policy.projectBindings || [];

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">全局路由与配额保护策略</div>
          <div class="card-desc">实时写入 ~/.one_more_step/routing_policy.json，与手机端调度保持同步</div>
        </div>
        <button class="btn btn-sm" data-ag="save-routing">保存路由配置</button>
      </div>

      <div class="form-row">
        <div>
          <div class="form-label">启用的后端</div>
          <div class="btn-group">${BACKENDS.map((b) => `<label><input type="checkbox" data-enabled-backend="${b.id}" ${policy.enabledBackends?.includes(b.id) ? "checked" : ""}> ${escapeHtml(b.label)}</label>`).join("")}</div>
        </div>
      </div>
      <div class="form-row">
        <div>
          <div class="form-label">默认首选后端</div>
          <div class="form-hint">未命中项目硬绑定或特定类别规则时的默认派发目标</div>
        </div>
        <div class="form-control">
          <select class="select" id="rtDefaultBackend">${backendOptions(policy.defaultBackend)}</select>
        </div>
      </div>

      <div class="form-row">
        <div>
          <div class="form-label">低配额自动回退模式</div>
          <div class="form-hint">当首选后端剩余配额低于阈值时的处理行为</div>
        </div>
        <div class="form-control">
          <select class="select" id="rtFallbackMode">
            <option value="ask_before_fallback" ${policy.quotaFallbackMode === "ask_before_fallback" ? "selected" : ""}>询问后回退</option>
            <option value="auto" ${policy.quotaFallbackMode === "auto" ? "selected" : ""}>自动无感回退</option>
            <option value="off" ${policy.quotaFallbackMode === "off" ? "selected" : ""}>关闭回退</option>
          </select>
        </div>
      </div>

      <div class="form-row">
        <div>
          <div class="form-label">低配额预警阈值 (%)</div>
          <div class="form-hint">范围 1% – 50%，默认 10%</div>
        </div>
        <div class="form-control">
          <input class="input tabular" type="number" min="1" max="50" id="rtLowThreshold" value="${escapeHtml(policy.lowQuotaThresholdPercent ?? 10)}" style="width:96px;" />
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div class="card-title">任务类别路由表</div>
      </div>
      <table class="data-table">
        <thead>
          <tr><th>任务类别</th><th>主后端</th><th>备选后端</th><th>严格锁定</th></tr>
        </thead>
        <tbody>
          ${CATEGORIES.map((cat) => {
            const r = rules[cat.id] || { primary: "agy", fallback: "codex", strictPin: false };
            return `
              <tr data-cat-row="${cat.id}">
                <td><strong>${escapeHtml(cat.label)}</strong><div class="muted mono" style="font-size:11px;">${cat.id}</div></td>
                <td><select class="select" data-cat-primary="${cat.id}">${backendOptions(r.primary)}</select></td>
                <td><select class="select" data-cat-fallback="${cat.id}"><option value="">无</option>${backendOptions(r.fallback || "")}</select></td>
                <td>
                  <label class="switch">
                    <input type="checkbox" data-cat-strict="${cat.id}" ${r.strictPin ? "checked" : ""} />
                    <span class="switch-track"></span>
                  </label>
                </td>
              </tr>`;
          }).join("")}
        </tbody>
      </table>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">项目硬绑定（Project Bindings）</div>
          <div class="card-desc">针对特定仓库或关键词别名强制路由到指定智能体</div>
        </div>
      </div>

      <div class="grid-4" style="margin-bottom:12px;">
        <input class="input" id="bindProjectKey" placeholder="项目标识（如 one_more_step）" />
        <input class="input" id="bindAliases" placeholder="别名（逗号分隔）" />
        <select class="select" id="bindBackend">${backendOptions("agy")}</select>
        <button class="btn btn-sm" data-ag="add-binding">添加项目绑定</button>
      </div>

      <table class="data-table">
        <thead><tr><th>项目标识</th><th>别名</th><th>绑定后端</th><th>说明</th><th>操作</th></tr></thead>
        <tbody>
          ${
            bindings.length
              ? bindings
                  .map(
                    (b) => `
                  <tr>
                    <td class="mono"><strong>${escapeHtml(b.projectKey)}</strong></td>
                    <td>${escapeHtml((b.aliases || []).join(", "))}</td>
                    <td><span class="chip chip-blue">${escapeHtml(b.backend)}</span>${b.strictPin ? ` <span class="chip">锁定</span>` : ""}</td>
                    <td class="muted">${escapeHtml(b.note || "")}</td>
                    <td><button class="btn btn-danger btn-sm" data-ag="unbind" data-project-key="${escapeHtml(b.projectKey)}">移除</button></td>
                  </tr>`
                  )
                  .join("")
              : `<tr><td colspan="5" class="empty-state">暂无项目绑定</td></tr>`
          }
        </tbody>
      </table>
    </div>
  `;
}

export async function renderAgentsView(ctx) {
  const data = await apiGet("/api/workbench/agents/overview");
  drawAgents(ctx, data);
}

function drawAgents(ctx, data) {
  if (!ctx.isCurrent()) return;

  const html = `
    <div class="view-stack">
      ${renderQuotaCards(data.quotas)}

      <div style="display:flex;justify-content:space-between;align-items:center;">
        <div class="segmented">
          <button class="seg-btn ${subTab === "sessions" ? "active" : ""}" data-ag="subtab" data-sub="sessions">会话与 Git Diff</button>
          <button class="seg-btn ${subTab === "routing" ? "active" : ""}" data-ag="subtab" data-sub="routing">可视化路由策略</button>
        </div>
      </div>

      ${subTab === "sessions" ? renderSessionsTab(data) : renderRoutingTab(data.routingPolicy || {})}
    </div>
  `;
  ctx.setContent(html);
  document.getElementById("agWorkspaceFilter")?.addEventListener("change", (event) => {
    workspaceFilter = event.target.value;
    drawAgents(ctx, data);
  });

  ctx.bindClickHandler(async (el) => {
    const ag = el.dataset.ag;
    if (!ag) return false;
    try {
      if (ag === "subtab") {
        subTab = el.dataset.sub || "sessions";
        drawAgents(ctx, data);
      } else if (ag === "filter") {
        backendFilter = el.dataset.backend || "all";
        drawAgents(ctx, data);
      } else if (ag === "reconcile") {
        const r = await apiPost("/api/workbench/agents/action", { action: "reconcile_visibility" });
        ctx.toast(r.ok ? `已修复桌面可见性（Codex ${r.result?.repairedCodex || 0} / AGY ${r.result?.repairedAgy || 0}）` : r.error || "修复失败", !r.ok);
        ctx.refresh();
      } else if (ag === "start-session") {
        const backend = document.getElementById("agStartBackend")?.value || "agy";
        const workspace = document.getElementById("agStartWorkspace")?.value?.trim() || "";
        const prompt = document.getElementById("agStartPrompt")?.value?.trim() || "";
        if (!prompt) {
          ctx.toast("请输入任务描述", true);
          return true;
        }
        const r = await apiPost("/api/workbench/agents/action", { action: "start", backend, workspace, prompt });
        ctx.toast(r.ok ? `已派发至 ${backend}` : r.error || "派发失败", !r.ok);
        if (r.ok) ctx.refresh();
      } else if (ag === "open-session") {
        const backend = el.dataset.backend;
        const sessionId = el.dataset.sessionId;
        const drawerActive = ctx.openDrawer("会话详情与 Git Diff", `${backend} · ${sessionId}`, `<div class="loading-state">正在加载会话详情…</div>`);
        const r = await apiGet(`/api/workbench/agents/session?backend=${encodeURIComponent(backend)}&id=${encodeURIComponent(sessionId)}`);
        if (!drawerActive?.()) return true;
        if (!r.ok) {
          ctx.openDrawer("会话详情", sessionId, `<div class="empty-state">${escapeHtml(r.error || "加载失败")}</div>`);
          return true;
        }
        const s = r.detail?.session || {};
        const msgs = r.detail?.steps || [];
        const drawerHtml = `
          <div class="list-stack">
            <div class="card" style="padding:12px;">
              <div style="font-weight:600;">${escapeHtml(s.title || sessionId)}</div>
              <div class="muted mono" style="font-size:11.5px;margin-top:4px;">${escapeHtml(s.workspacePath || "")}</div>
              <div class="btn-group" style="margin-top:10px;">
                ${s.canContinue ? `<input class="input" id="drawerContinuePrompt" placeholder="原位续聊指令…" style="flex:1;" />
                <button class="btn btn-sm" data-ag="continue" data-backend="${escapeHtml(backend)}" data-session-id="${escapeHtml(sessionId)}">发送续聊</button>` : ""}
                ${s.status === "running" ? `<button class="btn btn-danger btn-sm" data-ag="cancel" data-backend="${escapeHtml(backend)}" data-session-id="${escapeHtml(sessionId)}">中止</button>` : ""}
              </div>
            </div>
            <div>
              <div class="card-title" style="margin-bottom:8px;">工作区 Git Diff</div>
              ${renderGitDiff(r.gitDiff)}
            </div>
            <div>
              <div class="card-title" style="margin-bottom:8px;">近期对话轨迹（${msgs.length}）</div>
              <div class="list-stack">
                ${msgs.slice(-12).map((m) => `
                  <div class="list-item" style="padding:10px 12px;">
                    <div class="muted" style="font-size:11px;margin-bottom:4px;">${escapeHtml(m.kind || "status")}</div>
                    <div style="white-space:pre-wrap;font-size:12.5px;">${escapeHtml(String(m.detail || m.title || "").slice(0, 1200))}</div>
                  </div>
                `).join("") || `<div class="empty-state">暂无对话记录</div>`}
              </div>
            </div>
          </div>
        `;
        ctx.openDrawer(s.title || "会话详情", `${backend} · ${sessionId}`, drawerHtml);
      } else if (ag === "continue" || ag === "cancel") {
        const { backend, sessionId } = el.dataset;
        const input = document.getElementById("drawerContinuePrompt");
        const prompt = input?.value.trim();
        if (ag === "continue" && !prompt) throw new Error("请输入续聊指令");
        if (ag === "cancel" && !window.confirm("确定中止当前任务吗？")) return true;
        await apiPost("/api/workbench/agents/action", {
          action: ag, backend, sessionId, ...(ag === "continue" ? { prompt } : {}),
        });
        ctx.toast(ag === "continue" ? "续聊指令已发送" : "已中止任务");
        if (el.isConnected) {
          ctx.closeDrawer();
          ctx.refresh();
        }
      } else if (ag === "save-routing") {
        const cur = data.routingPolicy;
        const enabledBackends = [...document.querySelectorAll("[data-enabled-backend]:checked")].map((e) => e.dataset.enabledBackend);
        if (!enabledBackends.includes(document.getElementById("rtDefaultBackend").value)) throw new Error("请启用默认首选后端");
        if (!document.getElementById("rtLowThreshold").reportValidity()) return true;
        const categoryRules = {};
        for (const cat of CATEGORIES) {
          const primary = document.querySelector(`[data-cat-primary="${cat.id}"]`)?.value || "agy";
          const fallback = document.querySelector(`[data-cat-fallback="${cat.id}"]`)?.value || undefined;
          const strictPin = Boolean(document.querySelector(`[data-cat-strict="${cat.id}"]`)?.checked);
          categoryRules[cat.id] = { primary, ...(fallback && fallback !== primary ? { fallback } : {}), strictPin };
        }
        const nextPolicy = {
          ...cur,
          enabledBackends,
          defaultBackend: document.getElementById("rtDefaultBackend")?.value || "agy",
          quotaFallbackMode: document.getElementById("rtFallbackMode")?.value || "ask_before_fallback",
          lowQuotaThresholdPercent: Number(document.getElementById("rtLowThreshold")?.value || 10),
          categoryRules,
        };
        const r = await apiPost("/api/workbench/routing", { policy: nextPolicy }, "PUT");
        ctx.toast(r.ok ? "路由策略已保存并同步" : r.error || "保存失败", !r.ok);
        if (r.ok) ctx.refresh();
      } else if (ag === "add-binding") {
        const projectKey = document.getElementById("bindProjectKey")?.value?.trim();
        const aliases = document.getElementById("bindAliases")?.value?.trim() || "";
        const backend = document.getElementById("bindBackend")?.value || "agy";
        if (!projectKey) {
          ctx.toast("请输入项目标识", true);
          return true;
        }
        const r = await apiPost("/api/workbench/routing", { action: "bind_project", projectKey, aliases, backend, strictPin: true }, "PUT");
        ctx.toast(r.ok ? `已绑定 ${projectKey} -> ${backend}` : r.error || "绑定失败", !r.ok);
        if (r.ok) ctx.refresh();
      } else if (ag === "unbind") {
        const projectKey = el.dataset.projectKey;
        if (!window.confirm(`确定移除项目「${projectKey}」的路由绑定？`)) return true;
        const r = await apiPost("/api/workbench/routing", { action: "unbind_project", projectKey }, "PUT");
        ctx.toast(r.ok ? `已移除 ${projectKey}` : r.error || "移除失败", !r.ok);
        if (r.ok) ctx.refresh();
      }
    } catch (err) {
      if (ag === "open-session") ctx.closeDrawer();
      ctx.toast(err.message || "操作失败", true);
    }
    return true;
  });
}
