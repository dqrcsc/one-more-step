import type { OmsDaemon } from "../daemon/oms-daemon.js";
import { PersonalVaultStore } from "../vault/personal-vault-store.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function handleWorkbenchSecretsRequest(
  daemon: OmsDaemon,
  req: Request,
  url: URL
): Promise<Response | null> {
  if (!url.pathname.startsWith("/api/workbench/secrets")) return null;

  if (url.pathname === "/api/workbench/secrets" && req.method === "GET") {
    const query = url.searchParams.get("q") || "";
    const category = url.searchParams.get("category") || "all";
    const items = daemon.personalVault.listItems({ query, category });
    const total = daemon.personalVault.listItems({}).length;
    return jsonResponse({ ok: true, items, total });
  }

  if (url.pathname === "/api/workbench/secrets" && req.method === "POST") {
    let body: Record<string, any>;
    try {
      body = (await req.json()) as Record<string, any>;
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    try {
      const item = daemon.personalVault.upsertItem({
        id: typeof body.id === "string" ? body.id : undefined,
        title: String(body.title || ""),
        category: typeof body.category === "string" ? body.category : undefined,
        username: typeof body.username === "string" ? body.username : "",
        password: String(body.password || ""),
        url: typeof body.url === "string" ? body.url : undefined,
        notes: typeof body.notes === "string" ? body.notes : undefined,
        tags: body.tags,
        pinned: typeof body.pinned === "boolean" ? body.pinned : undefined,
      });
      daemon.emitWorkbenchEvent?.("secrets", { id: item.id });
      daemon.notifyPhoneSecretsUpdated?.();
      return jsonResponse({ ok: true, item });
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "保存失败" }, 400);
    }
  }

  if (url.pathname === "/api/workbench/secrets" && req.method === "DELETE") {
    const id = String(url.searchParams.get("id") || "").trim();
    if (!id) return jsonResponse({ ok: false, error: "缺少条目 ID" }, 400);
    const ok = daemon.personalVault.deleteItem(id);
    if (ok) {
      daemon.emitWorkbenchEvent?.("secrets", { id, deleted: true });
      daemon.notifyPhoneSecretsUpdated?.();
    }
    return jsonResponse({ ok });
  }

  if (url.pathname === "/api/workbench/secrets/generate" && req.method === "POST") {
    let body: Record<string, any> = {};
    try {
      body = (await req.json()) as Record<string, any>;
    } catch {}
    const length = Number(body.length || 16);
    const symbols = body.symbols !== false;
    const password = PersonalVaultStore.generateStrongPassword({ length, symbols });
    return jsonResponse({ ok: true, password });
  }

  if (url.pathname === "/api/workbench/secrets/copy" && req.method === "POST") {
    let body: Record<string, any>;
    try {
      body = (await req.json()) as Record<string, any>;
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    const id = String(body.id || "").trim();
    const field = body.field === "username" ? "username" : "password";
    const autoClearSec =
      field === "password"
        ? Math.max(0, Math.min(180, Number(body.autoClearSec ?? 30)))
        : 0;
    const item = daemon.personalVault.getItem(id);
    if (!item) return jsonResponse({ ok: false, error: "未找到该密码条目" }, 404);
    const value = field === "username" ? item.username : item.password;
    if (!value) return jsonResponse({ ok: false, error: field === "username" ? "该条目无账号信息" : "密码为空" }, 400);
    const copied =
      autoClearSec > 0
        ? await daemon.copySecretToMacClipboard(value, autoClearSec)
        : await daemon.copyTextToMacClipboard(value);
    return copied
      ? jsonResponse({ ok: true, autoClearSec })
      : jsonResponse({ ok: false, error: "写入 Mac 剪贴板失败" }, 500);
  }

  return jsonResponse({ ok: false, error: "Not found" }, 404);
}
