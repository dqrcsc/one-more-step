import type { OmsDaemon } from "../daemon/oms-daemon.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function readJsonBody(req: Request): Promise<Record<string, any> | null> {
  try {
    const parsed = await req.json();
    return parsed && typeof parsed === "object" ? (parsed as Record<string, any>) : {};
  } catch {
    return null;
  }
}

/**
 * v5.5 Mac Workbench Chief Command Center REST API (`/api/workbench/chief/*`).
 * Gives desktop users a full visual control plane over Personal Schedules, Durable Workflows & Routines,
 * Attention Governor, Entity Memory Graph, Skill/MCP Gateway registry, Heartbeat Patrol, and Audit Ledger.
 */
export async function handleWorkbenchChiefRequest(
  daemon: OmsDaemon,
  req: Request,
  url: URL
): Promise<Response | null> {
  if (!url.pathname.startsWith("/api/workbench/chief")) return null;
  const chief = daemon.chief;
  if (!chief) {
    return jsonResponse({ ok: false, error: "ChiefAgentHub 尚未初始化" }, 503);
  }

  // 1. Unified Overview Snapshot
  if (url.pathname === "/api/workbench/chief/overview" && req.method === "GET") {
    const windowHours = Number(url.searchParams.get("windowHours") || 24);
    const entityQuery = url.searchParams.get("entityQuery") || undefined;
    const entityType = url.searchParams.get("entityType") || undefined;
    const proactiveConfig = chief.proactive.getConfig();
    const proactiveStatus = {
      enabled: proactiveConfig.enabled,
      isQuietHours: chief.proactive.isQuietHours(),
      ...chief.proactive.getHeartbeatStateSnapshot(),
    };
    const attention = chief.attention.getSnapshot(proactiveConfig.dailyNonUrgentBudget);
    const schedules = chief.scheduler.list(true);
    const workflows = chief.workflows.listWorkflows(25);
    const routines = chief.workflows.listRoutines(25);
    const entities = chief.entityMemory.listEntities({
      type: entityType && entityType !== "all" ? (entityType as any) : undefined,
      query: entityQuery,
      limit: 60,
    });
    const gatewayTools = chief.gateway.listAllTools();
    const gatewayRegistry = chief.gateway.getRegistryFile();
    const auditSummary = chief.auditLedger.getSummary({ windowHours, recentLimit: 30 });

    return jsonResponse({
      ok: true,
      proactiveConfig,
      proactiveStatus,
      attention,
      schedules,
      workflows,
      routines,
      entities,
      gatewayTools,
      gatewayRegistry: {
        cliAdapters: gatewayRegistry.cliAdapters || [],
        mcpTools: (gatewayRegistry.mcpTools || []).map((m) => ({
          ...m,
          authHeader: m.authHeader ? "••••••••" : undefined,
        })),
      },
      mcpServers: chief.gateway.mcpManager.getPublicServers(),
      wakePulse: chief.wakePulse.getPublicConfig(),
      auditSummary,
    });
  }

  // 2. Personal Schedules CRUD & Run Now
  if (url.pathname === "/api/workbench/chief/schedules" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    try {
      const item = chief.scheduler.create({
        title: String(body.title || "").trim(),
        kind: (body.kind === "once" || body.kind === "watcher" ? body.kind : "cron") as any,
        actionKind: body.actionKind ? String(body.actionKind) as any : undefined,
        cronExpr: typeof body.cronExpr === "string" ? body.cronExpr : undefined,
        delayMinutes: typeof body.delayMinutes === "number" ? body.delayMinutes : undefined,
        runAtIso: typeof body.runAtIso === "string" ? body.runAtIso : undefined,
        intervalMinutes: typeof body.intervalMinutes === "number" ? body.intervalMinutes : undefined,
        quietPolicy: body.quietPolicy === "urgent_bypass" ? "urgent_bypass" : "respect",
        payload: {
          message: typeof body.message === "string" ? body.message : undefined,
          prompt: typeof body.prompt === "string" ? body.prompt : undefined,
          url: typeof body.url === "string" ? body.url : undefined,
          sender: typeof body.sender === "string" ? body.sender : undefined,
          keyword: typeof body.keyword === "string" ? body.keyword : undefined,
          projectQuery: typeof body.projectQuery === "string" ? body.projectQuery : undefined,
          backend: typeof body.backend === "string" ? (body.backend as any) : undefined,
        },
      });
      daemon.emitWorkbenchEvent?.("chief", { topic: "schedule", id: item.id });
      return jsonResponse({ ok: true, item, schedules: chief.scheduler.list(true) });
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "创建定时任务失败" }, 400);
    }
  }

  if (url.pathname === "/api/workbench/chief/schedules/action" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    const id = String(body.id || "").trim();
    const action = String(body.action || "").trim();
    if (!id || !action) return jsonResponse({ ok: false, error: "缺少 id 或 action" }, 400);
    try {
      if (action === "pause" || action === "resume") {
        const updated = chief.scheduler.update(id, { enabled: action === "resume" });
        if (!updated) return jsonResponse({ ok: false, error: "任务不存在" }, 404);
        daemon.emitWorkbenchEvent?.("chief", { topic: "schedule", id, action });
        return jsonResponse({ ok: true, item: updated, schedules: chief.scheduler.list(true) });
      }
      if (action === "delete") {
        const removed = chief.scheduler.delete(id);
        daemon.emitWorkbenchEvent?.("chief", { topic: "schedule", id, deleted: removed });
        return jsonResponse({ ok: true, removed, schedules: chief.scheduler.list(true) });
      }
      if (action === "run_now") {
        const runRes = await chief.scheduler.runTaskNow(id);
        daemon.emitWorkbenchEvent?.("chief", { topic: "schedule", id, action: "run_now" });
        return jsonResponse({ ok: runRes.ok, summary: runRes.summary, schedules: chief.scheduler.list(true) });
      }
      return jsonResponse({ ok: false, error: `不支持的操作: ${action}` }, 400);
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "定时任务操作失败" }, 400);
    }
  }

  // 3. Durable Workflows & Saved Routines
  if (url.pathname === "/api/workbench/chief/workflows/action" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    try {
      const res = await chief.executeTool("chief_workflow_manage", body);
      daemon.emitWorkbenchEvent?.("chief", { topic: "workflow", action: body.action });
      return jsonResponse({
        ok: res.ok,
        spokenSummary: res.spokenSummary,
        error: res.error,
        workflows: chief.workflows.listWorkflows(25),
        routines: chief.workflows.listRoutines(25),
      });
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "工作流操作失败" }, 400);
    }
  }

  // 4. On-Demand Heartbeat Patrol
  if (url.pathname === "/api/workbench/chief/heartbeat/run" && req.method === "POST") {
    const body = (await readJsonBody(req)) || {};
    try {
      const res = await chief.executeTool("chief_heartbeat_run", {
        emitCard: body.emitCard !== false,
        force: true,
      });
      daemon.emitWorkbenchEvent?.("chief", { topic: "heartbeat" });
      return jsonResponse({
        ok: res.ok,
        spokenSummary: res.spokenSummary,
        markdown: res.markdown,
        data: res.data,
      });
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "巡检执行失败" }, 500);
    }
  }

  // 5. Attention Governor & Proactive Config
  if (url.pathname === "/api/workbench/chief/attention/update" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    try {
      if (typeof body.unmutePattern === "string" && body.unmutePattern.trim()) {
        chief.attention.unmuteMeetingPattern(body.unmutePattern.trim());
      }
      if (typeof body.unthrottleKind === "string" && body.unthrottleKind.trim()) {
        chief.attention.unthrottleKind(body.unthrottleKind.trim());
      }
      const configPatch: Record<string, unknown> = {};
      for (const k of [
        "enabled",
        "quietStart",
        "quietEnd",
        "dailyNonUrgentBudget",
        "attentionLearningEnabled",
        "heartbeatEnabled",
        "autoPreBriefEnabled",
        "autoMailDraftEnabled",
        "openLoopTrackerEnabled",
      ]) {
        if (body[k] !== undefined) configPatch[k] = body[k];
      }
      const proactiveConfig =
        Object.keys(configPatch).length > 0
          ? chief.proactive.updateConfig(configPatch as any)
          : chief.proactive.getConfig();
      const attention = chief.attention.getSnapshot(proactiveConfig.dailyNonUrgentBudget);
      daemon.emitWorkbenchEvent?.("chief", { topic: "attention" });
      return jsonResponse({ ok: true, proactiveConfig, attention });
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "更新注意力规则失败" }, 400);
    }
  }

  // 6. Entity Memory Graph Management
  if (url.pathname === "/api/workbench/chief/entities/action" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    const action = String(body.action || "").trim();
    try {
      if (action === "sync") {
        const res = await chief.syncEntityMemoryNow();
        return jsonResponse({ ok: true, ...res, entities: chief.entityMemory.listEntities({ limit: 60 }) });
      }
      if (action === "add_alias") {
        const updated = chief.entityMemory.addEntityAlias(String(body.entityId || ""), String(body.alias || ""));
        if (!updated) return jsonResponse({ ok: false, error: "实体不存在或别名为空" }, 400);
        return jsonResponse({ ok: true, entity: updated, entities: chief.entityMemory.listEntities({ limit: 60 }) });
      }
      if (action === "delete") {
        const removed = chief.entityMemory.deleteEntity(String(body.entityId || ""));
        return jsonResponse({ ok: true, removed, entities: chief.entityMemory.listEntities({ limit: 60 }) });
      }
      return jsonResponse({ ok: false, error: `不支持的实体操作: ${action}` }, 400);
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "实体图谱操作失败" }, 400);
    }
  }

  // 7. Skill & MCP Gateway Registration, Deletion & Live Test
  if (url.pathname === "/api/workbench/chief/gateway/register" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    try {
      const kind = String(body.kind || "mcp").trim().toLowerCase();
      if (kind === "cli") {
        const entry = chief.gateway.upsertCliAdapter({
          toolId: String(body.toolId || body.name || ""),
          name: String(body.name || ""),
          description: String(body.description || ""),
          command: String(body.command || ""),
          argsTemplate: Array.isArray(body.argsTemplate)
            ? body.argsTemplate.map(String)
            : typeof body.argsTemplate === "string" && body.argsTemplate.trim()
              ? body.argsTemplate.trim().split(/\s+/)
              : [],
          riskLevel: body.riskLevel === "write_confirm" ? "write_confirm" : "read_only",
          tags: typeof body.tags === "string"
            ? body.tags.split(/[,，\s]+/).map((s: string) => s.trim()).filter(Boolean)
            : Array.isArray(body.tags)
              ? body.tags.map(String)
              : undefined,
        });
        daemon.emitWorkbenchEvent?.("chief", { topic: "gateway", toolId: entry.toolId });
        return jsonResponse({ ok: true, entry, gatewayTools: chief.gateway.listAllTools() });
      } else {
        const entry = chief.gateway.upsertMcpTool({
          toolId: String(body.toolId || body.name || ""),
          name: String(body.name || ""),
          description: String(body.description || ""),
          endpointUrl: String(body.endpointUrl || ""),
          mcpToolName: String(body.mcpToolName || body.name || ""),
          authHeader: typeof body.authHeader === "string" ? body.authHeader : undefined,
          riskLevel: body.riskLevel === "write_confirm" ? "write_confirm" : "read_only",
          tags: typeof body.tags === "string"
            ? body.tags.split(/[,，\s]+/).map((s: string) => s.trim()).filter(Boolean)
            : Array.isArray(body.tags)
              ? body.tags.map(String)
              : undefined,
        });
        daemon.emitWorkbenchEvent?.("chief", { topic: "gateway", toolId: entry.toolId });
        return jsonResponse({ ok: true, entry, gatewayTools: chief.gateway.listAllTools() });
      }
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "注册网关工具失败" }, 400);
    }
  }

  if (url.pathname === "/api/workbench/chief/gateway/remove" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    const removed = chief.gateway.removeCustomTool(String(body.toolId || ""));
    daemon.emitWorkbenchEvent?.("chief", { topic: "gateway", removed });
    return jsonResponse({ ok: true, removed, gatewayTools: chief.gateway.listAllTools() });
  }

  if (url.pathname === "/api/workbench/chief/gateway/invoke" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    try {
      const res = await chief.gateway.invoke(
        String(body.toolId || ""),
        (body.args && typeof body.args === "object" ? body.args : {}) as Record<string, unknown>,
        { confirmed: Boolean(body.confirmed) }
      );
      return jsonResponse({ ok: res.ok, result: res });
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "调用技能网关失败" }, 400);
    }
  }

  // 8. v5.6 Standard MCP Config Import, Sync (`tools/list`), and Server Remove
  if (url.pathname === "/api/workbench/chief/mcp/import" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    try {
      const rawJson = typeof body.configJson === "string" ? body.configJson : JSON.stringify(body.mcpServers ? { mcpServers: body.mcpServers } : {});
      chief.gateway.mcpManager.importConfigJson(rawJson, body.merge !== false);
      const syncRes = body.syncNow === false ? null : await chief.gateway.mcpManager.syncAllServers();
      daemon.emitWorkbenchEvent?.("chief", { topic: "mcp" });
      return jsonResponse({
        ok: true,
        mcpServers: chief.gateway.mcpManager.getPublicServers(),
        syncResult: syncRes,
        gatewayTools: chief.gateway.listAllTools(),
      });
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "导入 mcp_config.json 失败" }, 400);
    }
  }

  if (url.pathname === "/api/workbench/chief/mcp/sync" && req.method === "POST") {
    try {
      const syncRes = await chief.gateway.mcpManager.syncAllServers();
      daemon.emitWorkbenchEvent?.("chief", { topic: "mcp" });
      return jsonResponse({
        ...syncRes,
        ok: true,
        mcpServers: chief.gateway.mcpManager.getPublicServers(),
        gatewayTools: chief.gateway.listAllTools(),
      });
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "同步 MCP tools/list 失败" }, 500);
    }
  }

  if (url.pathname === "/api/workbench/chief/mcp/remove" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    const removed = chief.gateway.mcpManager.removeServer(String(body.serverName || ""));
    daemon.emitWorkbenchEvent?.("chief", { topic: "mcp", removed });
    return jsonResponse({
      ok: true,
      removed,
      mcpServers: chief.gateway.mcpManager.getPublicServers(),
      gatewayTools: chief.gateway.listAllTools(),
    });
  }

  // 9. v5.6 Zero-Plaintext Wake-Only Pulse Config & Test
  if (url.pathname === "/api/workbench/chief/wake/update" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    try {
      chief.wakePulse.updateConfig(body as any);
      daemon.emitWorkbenchEvent?.("chief", { topic: "wake" });
      return jsonResponse({ ok: true, wakePulse: chief.wakePulse.getPublicConfig() });
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "保存唤醒脉冲配置失败" }, 400);
    }
  }

  if (url.pathname === "/api/workbench/chief/wake/test" && req.method === "POST") {
    const res = await chief.wakePulse.sendWakePulse({
      priority: "urgent",
      phoneConnected: false,
      force: true,
    });
    return jsonResponse({ ok: res.ok, result: res, error: res.ok ? undefined : res.reason });
  }

  // 10. v5.6 Workflow External Webhook Trigger
  if (url.pathname === "/api/workbench/chief/workflows/webhook" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body) return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    const resumed = await chief.workflows.onExternalWebhook({
      token: String(body.token || body.workflowId || ""),
      summary: typeof body.summary === "string" ? body.summary : undefined,
      payload: body.payload && typeof body.payload === "object" ? body.payload : undefined,
    });
    daemon.emitWorkbenchEvent?.("chief", { topic: "workflow", resumedCount: resumed.length });
    return jsonResponse({ ok: true, resumedCount: resumed.length, workflows: chief.workflows.listWorkflows(25) });
  }

  // 11. Audit Ledger Query
  if (url.pathname === "/api/workbench/chief/audit" && req.method === "GET") {
    const windowHours = Number(url.searchParams.get("windowHours") || 24);
    const category = url.searchParams.get("category") || undefined;
    const limit = Number(url.searchParams.get("limit") || 50);
    const summary = chief.auditLedger.getSummary({ windowHours, recentLimit: limit });
    const events = category && category !== "all"
      ? chief.auditLedger.list({ category: category as any, limit, sinceMs: summary.sinceMs })
      : summary.recentEvents;
    return jsonResponse({ ok: true, summary, events });
  }

  return jsonResponse({ ok: false, error: "Not found" }, 404);
}
