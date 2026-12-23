import { apiGet, apiPost, escapeHtml, formatTime, formatRelativeTime } from "../api.js";

let activeTab = "workflows";
let gatewayQuery = "";
let gatewaySourceFilter = "all";
let entityQuery = "";
let entityTypeFilter = "all";
let auditCategoryFilter = "all";
let auditWindowHours = 24;

function statusBadge(status) {
  const s = String(status || "").toLowerCase();
  if (s === "waiting_user") return '<span class="badge badge-warn">待你拍板</span>';
  if (s === "waiting_external") return '<span class="badge badge-info">等待外部事件</span>';
  if (s === "running") return '<span class="badge badge-info">运行中</span>';
  if (s === "completed" || s === "done" || s === "ok") return '<span class="badge badge-success">已完成</span>';
  if (s === "folded") return '<span class="badge">已折叠</span>';
  if (s === "failed" || s === "error" || s === "blocked") return '<span class="badge badge-danger">异常</span>';
  if (s === "cancelled") return '<span class="badge">已取消</span>';
  return `<span class="badge">${escapeHtml(status || "-")}</span>`;
}

function riskBadge(risk) {
  if (risk === "write_confirm") return '<span class="badge badge-warn">需确认写操作</span>';
  if (risk === "heavy_agent") return '<span class="badge badge-info">重任务 Agent</span>';
  return '<span class="badge badge-success">只读安全</span>';
}

function sourceLabel(src) {
  return (
    {
      builtin_chief: "内置参谋",
      mcp_server: "MCP 网关",
      cli_adapter: "CLI 适配",
      codex_skill: "Codex Skill",
    }[src] || src || "-"
  );
}

function renderKpiBar(data) {
  const wfPending = (data.workflows || []).filter((w) => w.status === "waiting_user").length;
  const activeScheds = (data.schedules || []).filter((s) => s.enabled && !s.completed).length;
  const att = data.attention || {};
  const audit = data.auditSummary || {};
  return `
    <div class="kpi-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:16px;">
      <div class="card" style="padding:14px;">
        <div class="muted" style="font-size:12px;">待拍板工作流</div>
        <div style="font-size:24px;font-weight:700;margin-top:4px;color:${wfPending > 0 ? "var(--warn, #d97706)" : "inherit"};">${wfPending}</div>
        <div class="muted" style="font-size:11px;margin-top:2px;">共 ${(data.workflows || []).length} 条工作流 · ${(data.routines || []).length} 个例程</div>
      </div>
      <div class="card" style="padding:14px;">
        <div class="muted" style="font-size:12px;">活跃定时 / 盯办</div>
        <div style="font-size:24px;font-weight:700;margin-top:4px;">${activeScheds}</div>
        <div class="muted" style="font-size:11px;margin-top:2px;">总计 ${(data.schedules || []).length} 条规则</div>
      </div>
      <div class="card" style="padding:14px;">
        <div class="muted" style="font-size:12px;">今日注意力配额</div>
        <div style="font-size:24px;font-weight:700;margin-top:4px;">${att.todayNonUrgentUsed ?? 0} / ${att.dailyBudget ?? 8}</div>
        <div class="muted" style="font-size:11px;margin-top:2px;">已自动折叠 ${att.todayFoldedCount ?? 0} 条低优提醒</div>
      </div>
      <div class="card" style="padding:14px;">
        <div class="muted" style="font-size:12px;">已接入技能 & MCP</div>
        <div style="font-size:24px;font-weight:700;margin-top:4px;">${(data.gatewayTools || []).length}</div>
        <div class="muted" style="font-size:11px;margin-top:2px;">实体图谱 ${(data.entities || []).length} 个节点</div>
      </div>
      <div class="card" style="padding:14px;">
        <div class="muted" style="font-size:12px;">24h 后台 LLM 费用</div>
        <div style="font-size:24px;font-weight:700;margin-top:4px;">$${Number(audit.estimatedCostUsd || 0).toFixed(4)}</div>
        <div class="muted" style="font-size:11px;margin-top:2px;">${audit.llmCalls ?? 0} 次调用 · ${((audit.totalInputTokens || 0) + (audit.totalOutputTokens || 0)).toLocaleString()} tok</div>
      </div>
    </div>
  `;
}

function renderTabs(data) {
  const wfPending = (data.workflows || []).filter((w) => w.status === "waiting_user").length;
  const tabs = [
    { id: "workflows", label: `工作流与例程${wfPending > 0 ? ` (${wfPending}待批)` : ""}` },
    { id: "schedules", label: `定时与盯办 (${(data.schedules || []).length})` },
    { id: "gateway", label: `技能与 MCP 网关 (${(data.gatewayTools || []).length})` },
    { id: "attention", label: `注意力与实体图谱 (${(data.entities || []).length})` },
    { id: "audit", label: `巡检与审计账本 (${data.auditSummary?.totalEvents ?? 0})` },
  ];
  return `
    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:16px;">
      <div class="segmented" style="display:flex;flex-wrap:wrap;gap:6px;">
        ${tabs
          .map(
            (t) =>
              `<button class="btn btn-sm ${activeTab === t.id ? "btn-primary" : "btn-secondary"}" data-ch="tab" data-tab="${t.id}">${escapeHtml(t.label)}</button>`
          )
          .join("")}
      </div>
      <div style="display:flex;gap:8px;">
        <button class="btn btn-sm btn-secondary" data-ch="run-heartbeat">立即全盘巡检</button>
      </div>
    </div>
  `;
}

function renderWorkflowsTab(data) {
  const workflows = data.workflows || [];
  const routines = data.routines || [];
  const wfHtml =
    workflows.length === 0
      ? '<div class="empty-state">暂无持久化工作流。可在手机或语音中让随行助理创建跨步骤工作流。</div>'
      : workflows
          .map((wf) => {
            const steps = Array.isArray(wf.steps) ? wf.steps : [];
            const canApprove = wf.status === "waiting_user";
            const canCancel = wf.status === "waiting_user" || wf.status === "waiting_external" || wf.status === "running" || wf.status === "pending";
            return `
              <div class="card" style="padding:14px;margin-bottom:10px;">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;">
                  <div>
                    <div style="display:flex;align-items:center;gap:8px;">
                      <strong>${escapeHtml(wf.title)}</strong>
                      ${statusBadge(wf.status)}
                    </div>
                    <div class="muted" style="font-size:12px;margin-top:4px;">${escapeHtml(wf.goal || "")}</div>
                    <div class="muted" style="font-size:11px;margin-top:4px;">进度：第 ${Math.min((wf.currentStepIndex || 0) + 1, wf.totalSteps || 1)} / ${wf.totalSteps || steps.length} 步 · 更新于 ${formatRelativeTime(wf.updatedAtMs)}</div>
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    ${canApprove ? `<button class="btn btn-sm btn-primary" data-ch="wf-approve" data-id="${escapeHtml(wf.workflowId)}">批准继续</button>` : ""}
                    ${canCancel ? `<button class="btn btn-sm btn-secondary" data-ch="wf-cancel" data-id="${escapeHtml(wf.workflowId)}">取消</button>` : ""}
                    <button class="btn btn-sm btn-ghost" data-ch="wf-save-routine" data-id="${escapeHtml(wf.workflowId)}" data-title="${escapeHtml(wf.title)}">另存例程</button>
                  </div>
                </div>
                ${
                  steps.length > 0
                    ? `<div style="margin-top:10px;border-top:1px solid var(--border);padding-top:8px;display:flex;flex-direction:column;gap:6px;">
                        ${steps
                          .map(
                            (st, i) => `
                              <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;gap:8px;">
                                <span>${i + 1}. <strong>${escapeHtml(st.name)}</strong> <span class="muted">(${escapeHtml(st.kind)})</span>${st.summary ? ` — ${escapeHtml(st.summary.slice(0, 90))}` : ""}</span>
                                ${statusBadge(st.status)}
                              </div>
                            `
                          )
                          .join("")}
                      </div>`
                    : ""
                }
              </div>
            `;
          })
          .join("");

  const routineHtml =
    routines.length === 0
      ? '<div class="muted" style="font-size:12px;">暂无已保存的常用例程。可将跑通的工作流点击「另存例程」复用。</div>'
      : routines
          .map(
            (r) => `
              <div class="card" style="padding:12px;display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px;">
                <div>
                  <strong>${escapeHtml(r.name)}</strong>
                  <span class="muted" style="font-size:12px;margin-left:8px;">${r.stepCount || 0} 步 · 已运行 ${r.runCount || 0} 次</span>
                  ${r.description ? `<div class="muted" style="font-size:12px;margin-top:2px;">${escapeHtml(r.description)}</div>` : ""}
                </div>
                <button class="btn btn-sm btn-primary" data-ch="routine-run" data-id="${escapeHtml(r.routineId)}">一键运行</button>
              </div>
            `
          )
          .join("");

  return `
    <div style="display:grid;grid-template-columns:2fr 1fr;gap:16px;align-items:start;">
      <section>
        <h3 style="margin:0 0 10px 0;">持久化个人工作流</h3>
        ${wfHtml}
      </section>
      <section>
        <h3 style="margin:0 0 10px 0;">常用例程（Saved Routines）</h3>
        ${routineHtml}
      </section>
    </div>
  `;
}

function renderSchedulesTab(data) {
  const schedules = data.schedules || [];
  const rows =
    schedules.length === 0
      ? '<div class="empty-state">暂无个人定时或盯办规则，可在右侧表单新建。</div>'
      : schedules
          .map(
            (s) => `
              <div class="card" style="padding:14px;margin-bottom:10px;">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
                  <div>
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <strong>${escapeHtml(s.title)}</strong>
                      <span class="badge">${escapeHtml(s.kind)} / ${escapeHtml(s.actionKind)}</span>
                      ${s.enabled ? '<span class="badge badge-success">启用</span>' : '<span class="badge">已暂停</span>'}
                    </div>
                    <div class="muted" style="font-size:12px;margin-top:4px;">
                      ${s.cronExpr ? `Cron: <code>${escapeHtml(s.cronExpr)}</code> · ` : ""}
                      ${s.intervalMinutes ? `每 ${s.intervalMinutes} 分钟 · ` : ""}
                      下次触发：${s.nextRunAtMs ? formatTime(s.nextRunAtMs) : "--"} · 已触发 ${s.runCount || 0} 次
                    </div>
                    ${s.payload?.url ? `<div class="muted" style="font-size:11px;margin-top:2px;">监控网址：${escapeHtml(s.payload.url)}</div>` : ""}
                    ${s.payload?.prompt || s.payload?.message ? `<div class="muted" style="font-size:12px;margin-top:4px;">${escapeHtml((s.payload.prompt || s.payload.message || "").slice(0, 120))}</div>` : ""}
                    ${s.lastSummary ? `<div style="font-size:11px;margin-top:4px;color:var(--text-secondary);">最近结果：${escapeHtml(s.lastSummary)}</div>` : ""}
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button class="btn btn-sm btn-secondary" data-ch="sched-run" data-id="${escapeHtml(s.id)}">立即试跑</button>
                    <button class="btn btn-sm btn-secondary" data-ch="sched-toggle" data-id="${escapeHtml(s.id)}" data-enabled="${s.enabled ? "1" : "0"}">${s.enabled ? "暂停" : "恢复"}</button>
                    <button class="btn btn-sm btn-ghost" data-ch="sched-delete" data-id="${escapeHtml(s.id)}">删除</button>
                  </div>
                </div>
              </div>
            `
          )
          .join("");

  return `
    <div style="display:grid;grid-template-columns:1.6fr 1fr;gap:16px;align-items:start;">
      <section>
        <h3 style="margin:0 0 10px 0;">全部定时任务与监控</h3>
        ${rows}
      </section>
      <section class="card" style="padding:16px;">
        <h3 style="margin:0 0 12px 0;">新建定时 / 盯办任务</h3>
        <div style="display:flex;flex-direction:column;gap:10px;">
          <label style="font-size:12px;">标题
            <input class="input" id="chSchedTitle" placeholder="例如：每周五周报汇总 / 监控 OpenAI 更新" />
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label style="font-size:12px;">调度类型
              <select class="input" id="chSchedKind">
                <option value="cron">周期 Cron</option>
                <option value="once">一次性提醒</option>
                <option value="watcher">轮询盯办</option>
              </select>
            </label>
            <label style="font-size:12px;">执行动作
              <select class="input" id="chSchedAction">
                <option value="chief_prompt">参谋智能总结</option>
                <option value="reminder">直接提醒</option>
                <option value="url_watch">网页变更监控</option>
                <option value="mail_watch">邮件发件人盯办</option>
                <option value="agent_dispatch">Mac Agent 定时派单</option>
              </select>
            </label>
          </div>
          <label style="font-size:12px;">Cron 表达式（周期任务，如 <code>0 16 * * 5</code>）
            <input class="input" id="chSchedCron" placeholder="0 9 * * 1-5" value="0 9 * * 1-5" />
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label style="font-size:12px;">延迟分钟（一次性）
              <input class="input" id="chSchedDelay" type="number" min="1" placeholder="例如 60" />
            </label>
            <label style="font-size:12px;">轮询间隔分钟（盯办）
              <input class="input" id="chSchedInterval" type="number" min="10" placeholder="例如 60" />
            </label>
          </div>
          <label style="font-size:12px;">提示词 / 提醒内容
            <textarea class="input" id="chSchedPrompt" rows="2" placeholder="描述需要总结或提醒的内容"></textarea>
          </label>
          <label style="font-size:12px;">监控网址 URL（仅 url_watch）
            <input class="input" id="chSchedUrl" placeholder="https://example.com/releases" />
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label style="font-size:12px;">发件人过滤（mail_watch）
              <input class="input" id="chSchedSender" placeholder="boss@company.com" />
            </label>
            <label style="font-size:12px;">关键词过滤
              <input class="input" id="chSchedKeyword" placeholder="可选关键词" />
            </label>
          </div>
          <button class="btn btn-primary" data-ch="sched-create">保存并启用</button>
        </div>
      </section>
    </div>
  `;
}

function renderGatewayTab(data) {
  const all = data.gatewayTools || [];
  const q = gatewayQuery.trim().toLowerCase();
  const filtered = all.filter((t) => {
    if (gatewaySourceFilter !== "all" && t.source !== gatewaySourceFilter) return false;
    if (!q) return true;
    return `${t.toolId} ${t.name} ${t.description} ${(t.tags || []).join(" ")}`.toLowerCase().includes(q);
  });

  const listHtml =
    filtered.length === 0
      ? '<div class="empty-state">没有匹配的技能或 MCP 工具。</div>'
      : filtered
          .map((t) => {
            const removable = t.source === "mcp_server" || t.source === "cli_adapter";
            return `
              <div class="card" style="padding:12px;margin-bottom:8px;">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
                  <div>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <strong>${escapeHtml(t.name)}</strong>
                      <code style="font-size:11px;">${escapeHtml(t.toolId)}</code>
                      <span class="badge">${escapeHtml(sourceLabel(t.source))}</span>
                      ${riskBadge(t.riskLevel)}
                    </div>
                    <div class="muted" style="font-size:12px;margin-top:4px;">${escapeHtml(t.description || "")}</div>
                  </div>
                  <div style="display:flex;gap:6px;flex-shrink:0;">
                    ${t.riskLevel === "read_only" ? `<button class="btn btn-sm btn-secondary" data-ch="gw-test" data-id="${escapeHtml(t.toolId)}">测试调用</button>` : ""}
                    ${removable ? `<button class="btn btn-sm btn-ghost" data-ch="gw-remove" data-id="${escapeHtml(t.toolId)}">删除</button>` : ""}
                  </div>
                </div>
              </div>
            `;
          })
          .join("");

  return `
    <div style="display:grid;grid-template-columns:1.6fr 1fr;gap:16px;align-items:start;">
      <section>
        <div style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap;">
          <input class="input" id="chGwSearch" style="flex:1;min-width:180px;" placeholder="搜索技能、MCP 工具或标签…" value="${escapeHtml(gatewayQuery)}" />
          <select class="input" id="chGwSource" style="width:150px;">
            <option value="all" ${gatewaySourceFilter === "all" ? "selected" : ""}>全部来源 (${all.length})</option>
            <option value="builtin_chief" ${gatewaySourceFilter === "builtin_chief" ? "selected" : ""}>内置参谋</option>
            <option value="mcp_server" ${gatewaySourceFilter === "mcp_server" ? "selected" : ""}>MCP 网关</option>
            <option value="cli_adapter" ${gatewaySourceFilter === "cli_adapter" ? "selected" : ""}>CLI 适配</option>
            <option value="codex_skill" ${gatewaySourceFilter === "codex_skill" ? "selected" : ""}>Codex Skills</option>
          </select>
          <button class="btn btn-sm btn-secondary" data-ch="gw-filter">筛选</button>
        </div>
        ${listHtml}
      </section>
      <section class="card" style="padding:16px;">
        <h3 style="margin:0 0 10px 0;">注册外部 MCP / CLI 工具</h3>
        <div class="muted" style="font-size:12px;margin-bottom:12px;">保存后立即写入 <code>gateway-registry.json</code>，手机端与 Live Voice 即刻按需发现调用。</div>
        <div style="display:flex;flex-direction:column;gap:10px;">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label style="font-size:12px;">接入类型
              <select class="input" id="chGwKind">
                <option value="mcp">HTTP MCP 工具</option>
                <option value="cli">本机 CLI 适配器</option>
              </select>
            </label>
            <label style="font-size:12px;">风险等级
              <select class="input" id="chGwRisk">
                <option value="read_only">只读安全</option>
                <option value="write_confirm">写操作需确认</option>
              </select>
            </label>
          </div>
          <label style="font-size:12px;">工具名称
            <input class="input" id="chGwName" placeholder="例如：notion_search" />
          </label>
          <label style="font-size:12px;">功能说明（供大模型按需检索）
            <input class="input" id="chGwDesc" placeholder="检索 Notion 团队知识库页面" />
          </label>
          <label style="font-size:12px;">MCP Endpoint URL（MCP 类型必填）
            <input class="input" id="chGwEndpoint" placeholder="http://127.0.0.1:8787/mcp" />
          </label>
          <label style="font-size:12px;">MCP 远端工具名 / 本机 CLI 命令
            <input class="input" id="chGwTarget" placeholder="MCP 填 toolName；CLI 填命令路径" />
          </label>
          <label style="font-size:12px;">Authorization Header / CLI 参数模板（可选）
            <input class="input" id="chGwExtra" placeholder="Bearer xxx 或 --json {{query}}" />
          </label>
          <label style="font-size:12px;">标签（逗号分隔）
            <input class="input" id="chGwTags" placeholder="notion,知识库,搜索" />
          </label>
          <button class="btn btn-primary" data-ch="gw-register">注册到网关</button>
        </div>
        <div style="margin-top:16px;border-top:1px solid var(--border);padding-top:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <strong style="font-size:13px;">标准 MCP Server（stdio / HTTP）</strong>
            <button class="btn btn-sm btn-secondary" data-ch="mcp-sync">同步 tools/list</button>
          </div>
          ${
            (data.mcpServers || []).length === 0
              ? '<div class="muted" style="font-size:12px;margin-bottom:8px;">尚未导入标准 mcp_config.json。支持 Claude Desktop / Cursor 格式。</div>'
              : (data.mcpServers || [])
                  .map(
                    (srv) => `
                      <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;padding:6px 0;border-bottom:1px dashed var(--border);">
                        <div>
                          <strong>${escapeHtml(srv.name)}</strong>
                          <span class="badge" style="margin-left:4px;">${escapeHtml(srv.transport)}</span>
                          <span class="muted" style="margin-left:6px;">${srv.toolCount} 工具</span>
                          ${srv.lastError ? `<div style="color:var(--danger,#ef4444);font-size:11px;">${escapeHtml(srv.lastError.slice(0, 80))}</div>` : ""}
                        </div>
                        <button class="btn btn-sm btn-ghost" data-ch="mcp-remove" data-server="${escapeHtml(srv.name)}">移除</button>
                      </div>
                    `
                  )
                  .join("")
          }
          <textarea class="input" id="chMcpJson" rows="4" style="margin-top:8px;font-family:monospace;font-size:11px;" placeholder='{"mcpServers":{"filesystem":{"command":"npx","args":["-y","@modelcontextprotocol/server-filesystem","/tmp"]}}}'></textarea>
          <button class="btn btn-sm btn-primary" style="margin-top:8px;width:100%;" data-ch="mcp-import">导入标准 mcp_config.json 并自动发现</button>
        </div>
      </section>
    </div>
  `;
}

function renderAttentionTab(data) {
  const cfg = data.proactiveConfig || {};
  const att = data.attention || {};
  const muted = att.mutedPatterns || [];
  const throttled = att.throttledKinds || [];
  const entities = (data.entities || []).filter((e) => {
    if (entityTypeFilter !== "all" && e.type !== entityTypeFilter) return false;
    if (!entityQuery.trim()) return true;
    const q = entityQuery.trim().toLowerCase();
    return `${e.canonicalName} ${(e.aliases || []).join(" ")} ${e.summary || ""}`.toLowerCase().includes(q);
  });

  return `
    <div style="display:grid;grid-template-columns:1fr 1.5fr;gap:16px;align-items:start;">
      <section class="card" style="padding:16px;">
        <h3 style="margin:0 0 12px 0;">注意力治理与主动规则</h3>
        <div style="display:flex;flex-direction:column;gap:10px;">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label style="font-size:12px;">静默开始
              <input class="input" id="chQuietStart" value="${escapeHtml(cfg.quietStart || "23:00")}" />
            </label>
            <label style="font-size:12px;">静默结束
              <input class="input" id="chQuietEnd" value="${escapeHtml(cfg.quietEnd || "07:30")}" />
            </label>
          </div>
          <label style="font-size:12px;">每日非紧急主动提醒上限（预算）
            <input class="input" id="chDailyBudget" type="number" min="1" max="40" value="${Number(cfg.dailyNonUrgentBudget ?? 8)}" />
          </label>
          <label style="display:flex;align-items:center;gap:8px;font-size:13px;">
            <input type="checkbox" id="chAutoLearn" ${cfg.attentionLearningEnabled !== false ? "checked" : ""} />
            开启注意力自学习（连续忽略自动降频/折叠）
          </label>
          <label style="display:flex;align-items:center;gap:8px;font-size:13px;">
            <input type="checkbox" id="chPreBrief" ${cfg.autoPreBriefEnabled !== false ? "checked" : ""} />
            会前 15 分钟自动生成 1 页预加工简报
          </label>
          <label style="display:flex;align-items:center;gap:8px;font-size:13px;">
            <input type="checkbox" id="chAutoDraft" ${cfg.autoMailDraftEnabled !== false ? "checked" : ""} />
            重要需回邮件自动起草待确认草稿
          </label>
          <label style="display:flex;align-items:center;gap:8px;font-size:13px;">
            <input type="checkbox" id="chOpenLoop" ${cfg.openLoopTrackerEnabled !== false ? "checked" : ""} />
            傍晚开放承诺与未闭环事项追踪
          </label>
          <button class="btn btn-primary" data-ch="att-save">保存治理规则</button>
        </div>

        <div style="margin-top:16px;border-top:1px solid var(--border);padding-top:12px;">
          <div style="font-weight:600;font-size:13px;margin-bottom:6px;">手机熄屏强唤醒脉冲（零明文 E2EE 隐私）</div>
          <div class="muted" style="font-size:11px;margin-bottom:8px;">手机离线/休眠时经 ntfy 或 Webhook 仅发空唤醒脉冲，绝不携带任何消息内容；手机醒来后仍通过 E2EE 邮箱拉取密文。</div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;">
              <input type="checkbox" id="chWakeEnabled" ${data.wakePulse?.enabled ? "checked" : ""} />
              启用熄屏无明文唤醒脉冲
            </label>
            <div style="display:grid;grid-template-columns:110px 1fr;gap:6px;">
              <select class="input" id="chWakeProvider">
                <option value="ntfy" ${(data.wakePulse?.provider || "ntfy") === "ntfy" ? "selected" : ""}>ntfy</option>
                <option value="webhook" ${data.wakePulse?.provider === "webhook" ? "selected" : ""}>Webhook</option>
              </select>
              <input class="input" id="chWakeUrl" placeholder="https://ntfy.sh/oms-your-private-topic" value="${escapeHtml(data.wakePulse?.endpointUrl || "")}" />
            </div>
            <input class="input" id="chWakeToken" type="password" placeholder="${data.wakePulse?.hasAuthToken ? "已保存 Auth Token（留空保持不变）" : "可选 Bearer Token"}" />
            <label style="display:flex;align-items:center;gap:8px;font-size:12px;">
              <input type="checkbox" id="chWakeUrgentOnly" ${data.wakePulse?.urgentOnly ? "checked" : ""} />
              仅紧急事件发送唤醒脉冲
            </label>
            <div style="display:flex;gap:8px;">
              <button class="btn btn-sm btn-secondary" data-ch="wake-save">保存唤醒配置</button>
              <button class="btn btn-sm btn-ghost" data-ch="wake-test">测试唤醒脉冲</button>
            </div>
          </div>
        </div>

        <div style="margin-top:16px;border-top:1px solid var(--border);padding-top:12px;">
          <div style="font-weight:600;font-size:13px;margin-bottom:8px;">已自动静默的例会模式（${muted.length}）</div>
          ${
            muted.length === 0
              ? '<div class="muted" style="font-size:12px;">暂无已静默模式。</div>'
              : muted
                  .map(
                    (p) => `
                      <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;margin-bottom:6px;">
                        <span>${escapeHtml(p)}</span>
                        <button class="btn btn-sm btn-ghost" data-ch="att-unmute" data-pattern="${escapeHtml(p)}">恢复提醒</button>
                      </div>
                    `
                  )
                  .join("")
          }
          ${
            throttled.length > 0
              ? `<div style="font-weight:600;font-size:13px;margin:10px 0 6px 0;">已自动降频的频道（${throttled.length}）</div>
                 ${throttled
                   .map(
                     (k) => `
                       <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;margin-bottom:6px;">
                         <code>${escapeHtml(k)}</code>
                         <button class="btn btn-sm btn-ghost" data-ch="att-unthrottle" data-kind="${escapeHtml(k)}">恢复频次</button>
                       </div>
                     `
                   )
                   .join("")}`
              : ""
          }
        </div>
      </section>

      <section class="card" style="padding:16px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h3 style="margin:0;">跨通道实体记忆图谱（${entities.length}）</h3>
          <button class="btn btn-sm btn-secondary" data-ch="ent-sync">立即同步图谱</button>
        </div>
        <div style="display:flex;gap:8px;margin-bottom:12px;">
          <input class="input" id="chEntSearch" style="flex:1;" placeholder="按姓名、别名、项目或关键词检索…" value="${escapeHtml(entityQuery)}" />
          <select class="input" id="chEntType" style="width:120px;">
            <option value="all" ${entityTypeFilter === "all" ? "selected" : ""}>全部类型</option>
            <option value="person" ${entityTypeFilter === "person" ? "selected" : ""}>人物</option>
            <option value="project" ${entityTypeFilter === "project" ? "selected" : ""}>项目</option>
            <option value="topic" ${entityTypeFilter === "topic" ? "selected" : ""}>主题</option>
          </select>
          <button class="btn btn-sm btn-secondary" data-ch="ent-filter">筛选</button>
        </div>
        <div style="max-height:480px;overflow:auto;display:flex;flex-direction:column;gap:8px;">
          ${
            entities.length === 0
              ? '<div class="empty-state">暂无实体节点，点击「立即同步图谱」从邮件、会议与项目中自动抽取。</div>'
              : entities
                  .map(
                    (e) => `
                      <div style="border:1px solid var(--border);border-radius:10px;padding:10px;">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                          <div>
                            <span class="badge">${escapeHtml(e.type)}</span>
                            <strong style="margin-left:6px;">${escapeHtml(e.canonicalName)}</strong>
                            ${(e.aliases || []).length > 0 ? `<span class="muted" style="font-size:11px;margin-left:6px;">别名：${escapeHtml(e.aliases.join(" / "))}</span>` : ""}
                          </div>
                          <div style="display:flex;gap:4px;">
                            <button class="btn btn-sm btn-ghost" data-ch="ent-alias" data-id="${escapeHtml(e.entityId)}" data-name="${escapeHtml(e.canonicalName)}">+别名</button>
                            <button class="btn btn-sm btn-ghost" data-ch="ent-delete" data-id="${escapeHtml(e.entityId)}">删除</button>
                          </div>
                        </div>
                        ${e.summary ? `<div class="muted" style="font-size:12px;margin-top:4px;">${escapeHtml(e.summary)}</div>` : ""}
                      </div>
                    `
                  )
                  .join("")
          }
        </div>
      </section>
    </div>
  `;
}

function renderAuditTab(data) {
  const audit = data.auditSummary || {};
  const allEvents = audit.recentEvents || [];
  const filtered = allEvents.filter((ev) => auditCategoryFilter === "all" || ev.category === auditCategoryFilter);

  return `
    <section class="card" style="padding:16px;">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px;">
        <div>
          <h3 style="margin:0;">后台行动与 LLM 成本审计时间线</h3>
          <div class="muted" style="font-size:12px;margin-top:4px;">
            近 ${audit.windowHours || 24} 小时：主动推送 ${audit.proactiveDelivered || 0} · 折叠降噪 ${audit.proactiveFolded || 0} · 定时触发 ${audit.schedulesFired || 0} · 工作流 ${audit.workflowSteps || 0} · 技能 ${audit.skillInvocations || 0} · LLM 失败 ${audit.llmFailures || 0}
          </div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <select class="input" id="chAuditCat" style="width:140px;">
            <option value="all" ${auditCategoryFilter === "all" ? "selected" : ""}>全部分类</option>
            <option value="llm_call" ${auditCategoryFilter === "llm_call" ? "selected" : ""}>LLM 调用</option>
            <option value="proactive_card" ${auditCategoryFilter === "proactive_card" ? "selected" : ""}>主动卡片</option>
            <option value="schedule" ${auditCategoryFilter === "schedule" ? "selected" : ""}>定时/盯办</option>
            <option value="workflow" ${auditCategoryFilter === "workflow" ? "selected" : ""}>工作流</option>
            <option value="skill" ${auditCategoryFilter === "skill" ? "selected" : ""}>技能网关</option>
            <option value="heartbeat" ${auditCategoryFilter === "heartbeat" ? "selected" : ""}>智能巡检</option>
            <option value="mail" ${auditCategoryFilter === "mail" ? "selected" : ""}>邮件动作</option>
          </select>
          <select class="input" id="chAuditWin" style="width:110px;">
            <option value="24" ${auditWindowHours === 24 ? "selected" : ""}>近 24 小时</option>
            <option value="72" ${auditWindowHours === 72 ? "selected" : ""}>近 3 天</option>
            <option value="168" ${auditWindowHours === 168 ? "selected" : ""}>近 7 天</option>
          </select>
          <button class="btn btn-sm btn-secondary" data-ch="audit-filter">刷新</button>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:8px;">
        ${
          filtered.length === 0
            ? '<div class="empty-state">当前时间窗内暂无匹配的审计记录。</div>'
            : filtered
                .map(
                  (ev) => `
                    <div style="border:1px solid var(--border);border-radius:10px;padding:10px 12px;display:flex;justify-content:space-between;align-items:flex-start;gap:12px;">
                      <div>
                        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                          <span class="badge">${escapeHtml(ev.category)}</span>
                          ${statusBadge(ev.status)}
                          <strong>${escapeHtml(ev.title)}</strong>
                        </div>
                        ${ev.summary ? `<div class="muted" style="font-size:12px;margin-top:4px;">${escapeHtml(ev.summary)}</div>` : ""}
                      </div>
                      <div class="muted" style="font-size:11px;white-space:nowrap;">${formatTime(ev.createdAtMs)}</div>
                    </div>
                  `
                )
                .join("")
        }
      </div>
    </section>
  `;
}

export async function renderChiefView(ctx) {
  const data = await apiGet(`/api/workbench/chief/overview?windowHours=${auditWindowHours}`);
  let bodyHtml = "";
  if (activeTab === "workflows") bodyHtml = renderWorkflowsTab(data);
  else if (activeTab === "schedules") bodyHtml = renderSchedulesTab(data);
  else if (activeTab === "gateway") bodyHtml = renderGatewayTab(data);
  else if (activeTab === "attention") bodyHtml = renderAttentionTab(data);
  else bodyHtml = renderAuditTab(data);

  ctx.setContent(`
    <div class="chief-console">
      ${renderKpiBar(data)}
      ${renderTabs(data)}
      ${bodyHtml}
    </div>
  `);

  ctx.bindClickHandler(async (target) => {
    const act = target.dataset.ch;
    if (!act) return;

    try {
      if (act === "tab") {
        activeTab = target.dataset.tab || "workflows";
        await ctx.refresh({ preserveScroll: false });
        return;
      }
      if (act === "run-heartbeat") {
        ctx.toast("正在执行全盘智能巡检…");
        const res = await apiPost("/api/workbench/chief/heartbeat/run", { emitCard: true });
        ctx.toast(res.spokenSummary || "巡检完成");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "wf-approve") {
        await apiPost("/api/workbench/chief/workflows/action", { action: "approve", workflowId: target.dataset.id });
        ctx.toast("已批准工作流继续推进");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "wf-cancel") {
        await apiPost("/api/workbench/chief/workflows/action", { action: "cancel", workflowId: target.dataset.id });
        ctx.toast("已取消该工作流");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "wf-save-routine") {
        const name = window.prompt("保存为常用例程名称：", target.dataset.title || "我的常用例程");
        if (!name || !name.trim()) return;
        await apiPost("/api/workbench/chief/workflows/action", {
          action: "save_routine",
          workflowId: target.dataset.id,
          routineName: name.trim(),
        });
        ctx.toast(`已保存例程：${name.trim()}`);
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "routine-run") {
        await apiPost("/api/workbench/chief/workflows/action", { action: "run_routine", routineId: target.dataset.id });
        ctx.toast("已按例程启动新工作流");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "sched-create") {
        const title = document.getElementById("chSchedTitle")?.value?.trim();
        if (!title) {
          ctx.toast("请输入定时任务标题", true);
          return;
        }
        const delayVal = Number(document.getElementById("chSchedDelay")?.value || 0);
        const intervalVal = Number(document.getElementById("chSchedInterval")?.value || 0);
        await apiPost("/api/workbench/chief/schedules", {
          title,
          kind: document.getElementById("chSchedKind")?.value || "cron",
          actionKind: document.getElementById("chSchedAction")?.value || "chief_prompt",
          cronExpr: document.getElementById("chSchedCron")?.value?.trim() || undefined,
          delayMinutes: delayVal > 0 ? delayVal : undefined,
          intervalMinutes: intervalVal > 0 ? intervalVal : undefined,
          prompt: document.getElementById("chSchedPrompt")?.value?.trim() || undefined,
          message: document.getElementById("chSchedPrompt")?.value?.trim() || undefined,
          url: document.getElementById("chSchedUrl")?.value?.trim() || undefined,
          sender: document.getElementById("chSchedSender")?.value?.trim() || undefined,
          keyword: document.getElementById("chSchedKeyword")?.value?.trim() || undefined,
        });
        ctx.toast("已创建个人定时/盯办任务");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "sched-run") {
        const res = await apiPost("/api/workbench/chief/schedules/action", { id: target.dataset.id, action: "run_now" });
        ctx.toast(res.summary || "已触发执行");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "sched-toggle") {
        const enabled = target.dataset.enabled === "1";
        await apiPost("/api/workbench/chief/schedules/action", {
          id: target.dataset.id,
          action: enabled ? "pause" : "resume",
        });
        ctx.toast(enabled ? "已暂停任务" : "已恢复任务");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "sched-delete") {
        if (!window.confirm("确定删除该定时/盯办任务吗？")) return;
        await apiPost("/api/workbench/chief/schedules/action", { id: target.dataset.id, action: "delete" });
        ctx.toast("已删除定时任务");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "gw-filter") {
        gatewayQuery = document.getElementById("chGwSearch")?.value || "";
        gatewaySourceFilter = document.getElementById("chGwSource")?.value || "all";
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "gw-register") {
        const kind = document.getElementById("chGwKind")?.value || "mcp";
        const name = document.getElementById("chGwName")?.value?.trim();
        const description = document.getElementById("chGwDesc")?.value?.trim();
        const endpointUrl = document.getElementById("chGwEndpoint")?.value?.trim();
        const targetVal = document.getElementById("chGwTarget")?.value?.trim();
        const extra = document.getElementById("chGwExtra")?.value?.trim();
        const tags = document.getElementById("chGwTags")?.value?.trim();
        const riskLevel = document.getElementById("chGwRisk")?.value || "read_only";
        if (!name) {
          ctx.toast("请填写工具名称", true);
          return;
        }
        await apiPost("/api/workbench/chief/gateway/register", {
          kind,
          name,
          description,
          endpointUrl,
          mcpToolName: kind === "mcp" ? targetVal || name : undefined,
          command: kind === "cli" ? targetVal : undefined,
          authHeader: kind === "mcp" ? extra : undefined,
          argsTemplate: kind === "cli" ? extra : undefined,
          tags,
          riskLevel,
        });
        ctx.toast(`已注册 ${name} 到技能与 MCP 网关`);
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "gw-remove") {
        if (!window.confirm(`确定从网关移除 ${target.dataset.id} 吗？`)) return;
        await apiPost("/api/workbench/chief/gateway/remove", { toolId: target.dataset.id });
        ctx.toast("已移除自定义网关工具");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "gw-test") {
        ctx.toast(`正在测试调用 ${target.dataset.id}…`);
        const res = await apiPost("/api/workbench/chief/gateway/invoke", { toolId: target.dataset.id, args: {} });
        ctx.toast(res.result?.spokenSummary || "调用完成");
        return;
      }
      if (act === "mcp-import") {
        const raw = document.getElementById("chMcpJson")?.value?.trim();
        if (!raw) {
          ctx.toast("请粘贴标准 mcp_config.json 内容", true);
          return;
        }
        ctx.toast("正在导入并同步 MCP tools/list…");
        const res = await apiPost("/api/workbench/chief/mcp/import", { configJson: raw, merge: true, syncNow: true });
        ctx.toast(`已同步 ${res.syncResult?.toolCount ?? 0} 个标准 MCP 工具`);
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "mcp-sync") {
        ctx.toast("正在连接标准 MCP Server 同步 tools/list…");
        const res = await apiPost("/api/workbench/chief/mcp/sync", {});
        ctx.toast(`同步完成：发现 ${res.toolCount ?? 0} 个 MCP 工具`);
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "mcp-remove") {
        if (!window.confirm(`确定移除 MCP Server「${target.dataset.server}」吗？`)) return;
        await apiPost("/api/workbench/chief/mcp/remove", { serverName: target.dataset.server });
        ctx.toast("已移除 MCP Server");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "wake-save") {
        const tok = document.getElementById("chWakeToken")?.value?.trim();
        const body = {
          enabled: Boolean(document.getElementById("chWakeEnabled")?.checked),
          provider: document.getElementById("chWakeProvider")?.value || "ntfy",
          endpointUrl: document.getElementById("chWakeUrl")?.value?.trim() || "",
          urgentOnly: Boolean(document.getElementById("chWakeUrgentOnly")?.checked),
        };
        if (tok) body.authToken = tok;
        await apiPost("/api/workbench/chief/wake/update", body);
        ctx.toast("已保存无明文唤醒脉冲配置");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "wake-test") {
        ctx.toast("正在发送测试唤醒脉冲…");
        await apiPost("/api/workbench/chief/wake/test", {});
        ctx.toast("测试唤醒脉冲发送成功（不含任何明文）");
        return;
      }
      if (act === "att-save") {
        await apiPost("/api/workbench/chief/attention/update", {
          quietStart: document.getElementById("chQuietStart")?.value?.trim() || "23:00",
          quietEnd: document.getElementById("chQuietEnd")?.value?.trim() || "07:30",
          dailyNonUrgentBudget: Number(document.getElementById("chDailyBudget")?.value || 8),
          attentionLearningEnabled: Boolean(document.getElementById("chAutoLearn")?.checked),
          autoPreBriefEnabled: Boolean(document.getElementById("chPreBrief")?.checked),
          autoMailDraftEnabled: Boolean(document.getElementById("chAutoDraft")?.checked),
          openLoopTrackerEnabled: Boolean(document.getElementById("chOpenLoop")?.checked),
        });
        ctx.toast("已保存注意力治理与主动规则");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "att-unmute") {
        await apiPost("/api/workbench/chief/attention/update", { unmutePattern: target.dataset.pattern });
        ctx.toast("已恢复该例会的会前提醒");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "att-unthrottle") {
        await apiPost("/api/workbench/chief/attention/update", { unthrottleKind: target.dataset.kind });
        ctx.toast("已恢复该频道推送频次");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "ent-sync") {
        const res = await apiPost("/api/workbench/chief/entities/action", { action: "sync" });
        ctx.toast(`已同步图谱：${res.entitiesCount || 0} 实体 / ${res.edgesCount || 0} 关系`);
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "ent-filter") {
        entityQuery = document.getElementById("chEntSearch")?.value || "";
        entityTypeFilter = document.getElementById("chEntType")?.value || "all";
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "ent-alias") {
        const alias = window.prompt(`为「${target.dataset.name || ""}」添加常用别名/称呼：`, "");
        if (!alias || !alias.trim()) return;
        await apiPost("/api/workbench/chief/entities/action", {
          action: "add_alias",
          entityId: target.dataset.id,
          alias: alias.trim(),
        });
        ctx.toast("已添加别名");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "ent-delete") {
        if (!window.confirm("确定删除该实体节点吗？")) return;
        await apiPost("/api/workbench/chief/entities/action", { action: "delete", entityId: target.dataset.id });
        ctx.toast("已删除实体节点");
        await ctx.refresh({ preserveScroll: true });
        return;
      }
      if (act === "audit-filter") {
        auditCategoryFilter = document.getElementById("chAuditCat")?.value || "all";
        auditWindowHours = Number(document.getElementById("chAuditWin")?.value || 24);
        await ctx.refresh({ preserveScroll: true });
        return;
      }
    } catch (err) {
      ctx.toast(err?.message || "操作失败", true);
    }
  });
}
