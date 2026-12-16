import { generateUuidV7, type AgentBackendType } from "@oms/shared-protocol";
import type { OmsDaemon } from "../daemon/oms-daemon.js";
import { inspectWorkspaceGitDiffAsync } from "../agent/agent-git-diff.js";
import { normalizeRoutingBackend, normalizeTaskCategory } from "../agent/routing-policy-store.js";

const AGENTS_OVERVIEW_CACHE_TTL_MS = 4_000;
let cachedAgentsOverview: { key: string; atMs: number; body: Record<string, unknown> } | null = null;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function isValidBackend(raw: string): raw is AgentBackendType {
  return raw === "agy" || raw === "codex" || raw === "workbuddy" || raw === "opencode";
}

export async function handleWorkbenchAgentsRequest(
  daemon: OmsDaemon,
  req: Request,
  url: URL
): Promise<Response | null> {
  if (url.pathname === "/api/workbench/agents/overview" && req.method === "GET") {
    const limitRaw = Number(url.searchParams.get("limit") || 48);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, Math.round(limitRaw))) : 48;
    const force = url.searchParams.get("force") === "1";
    const cacheKey = `${daemon.homeDir}|${limit}`;
    const now = Date.now();
    if (!force && cachedAgentsOverview && cachedAgentsOverview.key === cacheKey && now - cachedAgentsOverview.atMs < AGENTS_OVERVIEW_CACHE_TTL_MS) {
      return jsonResponse(cachedAgentsOverview.body);
    }
    const workspaces = daemon.agentHub.getWorkspaceCatalog(Math.max(limit, 96));
    const sessions = workspaces.sessions.slice(0, limit);
    const quotas = workspaces.quotas ?? daemon.agentHub.getQuotasSnapshot();
    const routingPolicy = daemon.routingPolicy.getPolicy();
    const body = {
      ok: true,
      sessions,
      workspaces: { projects: workspaces.projects },
      quotas,
      routingPolicy,
      timestampMs: now,
    };
    cachedAgentsOverview = { key: cacheKey, atMs: now, body };
    return jsonResponse(body);
  }

  if (url.pathname === "/api/workbench/agents/session" && req.method === "GET") {
    const backendRaw = String(url.searchParams.get("backend") || "").trim().toLowerCase();
    const id = String(url.searchParams.get("id") || "").trim();
    if (!isValidBackend(backendRaw) || !id) {
      return jsonResponse({ ok: false, error: "Invalid backend or session id" }, 400);
    }
    try {
      const detail = daemon.agentHub.getSessionDetail(backendRaw, id);
      const workspacePath = detail.session?.workspacePath || "";
      const gitDiff = workspacePath ? await inspectWorkspaceGitDiffAsync(workspacePath) : null;
      return jsonResponse({
        ok: true,
        detail,
        gitDiff,
      });
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "Failed to load session detail" }, 404);
    }
  }

  if (req.method !== "GET") {
    cachedAgentsOverview = null;
  }

  if (url.pathname === "/api/workbench/agents/action" && req.method === "POST") {
    let body: Record<string, any> = {};
    try {
      body = (await req.json()) as Record<string, any>;
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    const action = String(body.action || "").trim();
    try {
      if (action === "reconcile_visibility") {
        const result = daemon.agentHub.reconcileDesktopVisibility();
        daemon.emitWorkbenchEvent?.("agents");
        return jsonResponse({ ok: true, result });
      }
      if (action === "start") {
        const prompt = String(body.prompt || "").trim();
        if (!prompt) return jsonResponse({ ok: false, error: "prompt is required" }, 400);
        const backend = normalizeRoutingBackend(body.backend, daemon.routingPolicy.getPolicy().defaultBackend);
        const workspacePath = typeof body.workspace === "string" && body.workspace.trim() ? body.workspace.trim() : undefined;
        const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined;
        const session = daemon.agentHub.startSession({
          clientRequestId: generateUuidV7(),
          backend,
          prompt,
          ...(workspacePath ? { workspacePath } : {}),
          ...(model ? { model } : {}),
        });
        daemon.syncMacHudState?.();
        daemon.emitWorkbenchEvent?.("agents");
        return jsonResponse({ ok: true, session });
      }
      if (action === "continue") {
        const backendRaw = String(body.backend || "").trim().toLowerCase();
        const sessionId = String(body.sessionId || "").trim();
        const prompt = String(body.prompt || "").trim();
        if (!isValidBackend(backendRaw) || !sessionId || !prompt) {
          return jsonResponse({ ok: false, error: "backend, sessionId and prompt are required" }, 400);
        }
        const session = daemon.agentHub.continueSession({
          clientRequestId: generateUuidV7(),
          backend: backendRaw,
          sessionId,
          prompt,
          ...(typeof body.workspace === "string" && body.workspace.trim() ? { workspacePath: body.workspace.trim() } : {}),
          ...(typeof body.model === "string" && body.model.trim() ? { model: body.model.trim() } : {}),
        });
        daemon.syncMacHudState?.();
        daemon.emitWorkbenchEvent?.("agents");
        return jsonResponse({ ok: true, session });
      }
      if (action === "cancel") {
        const backendRaw = String(body.backend || "").trim().toLowerCase();
        const sessionId = String(body.sessionId || "").trim();
        if (!isValidBackend(backendRaw) || !sessionId) {
          return jsonResponse({ ok: false, error: "backend and sessionId are required" }, 400);
        }
        const cancelled = daemon.agentHub.cancelSession(backendRaw, sessionId);
        daemon.syncMacHudState?.();
        daemon.emitWorkbenchEvent?.("agents");
        return jsonResponse({ ok: true, cancelled });
      }
      return jsonResponse({ ok: false, error: `Unknown agent action: ${action}` }, 400);
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "Agent action failed" }, 500);
    }
  }

  if (url.pathname === "/api/workbench/routing" && req.method === "GET") {
    return jsonResponse({
      ok: true,
      policy: daemon.routingPolicy.getPolicy(),
    });
  }

  if (url.pathname === "/api/workbench/routing" && (req.method === "PUT" || req.method === "POST")) {
    let body: Record<string, any> = {};
    try {
      body = (await req.json()) as Record<string, any>;
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    try {
      const action = typeof body.action === "string" ? body.action.trim() : "";
      if (action === "set_default") {
        const backend = normalizeRoutingBackend(body.backend);
        return jsonResponse({ ok: true, policy: daemon.routingPolicy.setDefaultBackend(backend) });
      }
      if (action === "set_category_rule") {
        const category = normalizeTaskCategory(body.category);
        const primary = normalizeRoutingBackend(body.primary);
        const fallback = body.fallback ? normalizeRoutingBackend(body.fallback) : undefined;
        const strictPin = Boolean(body.strictPin);
        return jsonResponse({
          ok: true,
          policy: daemon.routingPolicy.setCategoryRule(category, primary, fallback, strictPin),
        });
      }
      if (action === "bind_project") {
        const projectKey = String(body.projectKey || "").trim();
        if (!projectKey) return jsonResponse({ ok: false, error: "projectKey is required" }, 400);
        const aliases = Array.isArray(body.aliases)
          ? body.aliases.map((s: unknown) => String(s || "").trim()).filter(Boolean)
          : String(body.aliases || "")
              .split(/[,，\s]+/)
              .map((s) => s.trim())
              .filter(Boolean);
        const policy = daemon.routingPolicy.bindProject({
          projectKey,
          aliases,
          backend: normalizeRoutingBackend(body.backend),
          strictPin: body.strictPin !== false,
          ...(typeof body.note === "string" && body.note.trim() ? { note: body.note.trim() } : {}),
        });
        return jsonResponse({ ok: true, policy });
      }
      if (action === "unbind_project") {
        const projectKey = String(body.projectKey || "").trim();
        if (!projectKey) return jsonResponse({ ok: false, error: "projectKey is required" }, 400);
        return jsonResponse({ ok: true, policy: daemon.routingPolicy.unbindProject(projectKey) });
      }
      const policy = daemon.routingPolicy.savePolicy(body.policy ?? body);
      return jsonResponse({ ok: true, policy });
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "Failed to update routing policy" }, 400);
    }
  }

  return null;
}
