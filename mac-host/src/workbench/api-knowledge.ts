import fs from "node:fs";
import path from "node:path";
import type { OmsDaemon } from "../daemon/oms-daemon.js";
import { importEpubToVault, listImportedBooks } from "../knowledge/epub-importer.js";

const SAFE_VAULT_IMAGE_MIMES: Record<string, string> = {
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".heic": "image/heic",
  ".heif": "image/heif",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function isSafeRelativeVaultPath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.startsWith("/") || trimmed.startsWith("\\") || trimmed.includes("\0")) {
    return false;
  }
  const normalized = path.posix.normalize(trimmed.replace(/\\/g, "/"));
  if (normalized === ".." || normalized.startsWith("../") || normalized.includes("/../")) {
    return false;
  }
  return true;
}

const KNOWLEDGE_OVERVIEW_CACHE_TTL_MS = 5_000;
let cachedKnowledgeOverview: { key: string; atMs: number; body: Record<string, unknown> } | null = null;

export async function handleWorkbenchKnowledgeRequest(
  daemon: OmsDaemon,
  req: Request,
  url: URL
): Promise<Response | null> {
  if (req.method !== "GET") {
    cachedKnowledgeOverview = null;
  }

  if (url.pathname === "/api/workbench/knowledge/overview" && req.method === "GET") {
    const force = url.searchParams.get("force") === "1";
    const now = Date.now();
    if (!force && cachedKnowledgeOverview && cachedKnowledgeOverview.key === daemon.homeDir && now - cachedKnowledgeOverview.atMs < KNOWLEDGE_OVERVIEW_CACHE_TTL_MS) {
      return jsonResponse(cachedKnowledgeOverview.body);
    }
    const vaultRoot = daemon.memoryMirror.resolveVaultRoot();
    const workingMemory = daemon.memoryMirror.loadWorkingMemory();
    const agentSessions = daemon.agentHub.listSessions(24);
    const wechatDbPath = path.join(daemon.homeDir, "wechat-context", "wechat.db");
    const brief = daemon.secretary.buildTodayBrief({
      vaultRoot,
      wechatDbPath,
      agentSessions,
    });
    const commitments = daemon.secretary.listCommitments(true);
    const memoryCenter = daemon.secretary.buildMemoryCenterSnapshot({
      workingMemoryItems: workingMemory,
      vaultRoot,
    });
    const books = listImportedBooks(vaultRoot);
    const body = {
      ok: true,
      vaultRoot,
      brief,
      commitments,
      memoryCenter,
      workingMemory,
      books,
      timestampMs: now,
    };
    cachedKnowledgeOverview = { key: daemon.homeDir, atMs: now, body };
    return jsonResponse(body);
  }

  if (url.pathname === "/api/workbench/knowledge/commitment" && req.method === "POST") {
    let body: Record<string, any> = {};
    try {
      body = (await req.json()) as Record<string, any>;
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    const action = String(body.action || "upsert").trim();
    if (action === "toggle") {
      const id = String(body.id || "").trim();
      if (!id) return jsonResponse({ ok: false, error: "id is required" }, 400);
      const item = daemon.secretary.toggleCommitment(id);
      if (!item) return jsonResponse({ ok: false, error: "Commitment not found" }, 404);
      return jsonResponse({ ok: true, item, commitments: daemon.secretary.listCommitments(true) });
    }
    if (action === "delete") {
      const id = String(body.id || "").trim();
      if (!id) return jsonResponse({ ok: false, error: "id is required" }, 400);
      const deleted = daemon.secretary.deleteCommitment(id);
      return jsonResponse({ ok: true, deleted, commitments: daemon.secretary.listCommitments(true) });
    }
    if (action === "upsert") {
      const title = String(body.title || "").trim();
      if (!title) return jsonResponse({ ok: false, error: "title is required" }, 400);
      const item = daemon.secretary.upsertCommitment({
        ...(typeof body.id === "string" && body.id.trim() ? { id: body.id.trim() } : {}),
        title,
        ...(typeof body.dueHint === "string" && body.dueHint.trim() ? { dueHint: body.dueHint.trim() } : {}),
        ...(typeof body.source === "string" && body.source.trim() ? { source: body.source.trim() as any } : {}),
      });
      return jsonResponse({ ok: true, item, commitments: daemon.secretary.listCommitments(true) });
    }
    return jsonResponse({ ok: false, error: `Unknown commitment action: ${action}` }, 400);
  }

  if (url.pathname === "/api/workbench/knowledge/memory" && req.method === "POST") {
    let body: Record<string, any> = {};
    try {
      body = (await req.json()) as Record<string, any>;
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    const action = String(body.action || "add").trim();
    const scope = String(body.scope || "profile").trim();
    const vaultRoot = daemon.memoryMirror.resolveVaultRoot();

    if (scope === "working") {
      if (action === "delete") {
        const target = String(body.id || body.text || "").trim();
        if (!target) return jsonResponse({ ok: false, error: "id or text is required" }, 400);
        const deleted = daemon.memoryMirror.deleteWorkingMemoryItem(target);
        const workingMemory = daemon.memoryMirror.loadWorkingMemory();
        return jsonResponse({
          ok: true,
          deleted,
          workingMemory,
          memoryCenter: daemon.secretary.buildMemoryCenterSnapshot({ workingMemoryItems: workingMemory, vaultRoot }),
        });
      }
      const text = String(body.text || "").trim();
      if (!text) return jsonResponse({ ok: false, error: "text is required" }, 400);
      daemon.memoryMirror.prependWorkingMemoryObservation(text);
      const workingMemory = daemon.memoryMirror.loadWorkingMemory();
      return jsonResponse({
        ok: true,
        workingMemory,
        memoryCenter: daemon.secretary.buildMemoryCenterSnapshot({ workingMemoryItems: workingMemory, vaultRoot }),
      });
    }

    if (action === "delete") {
      const target = String(body.id || body.text || "").trim();
      if (!target) return jsonResponse({ ok: false, error: "id or text is required" }, 400);
      const deleted = daemon.secretary.deleteMemoryEntry(target, true);
      const workingMemory = daemon.memoryMirror.loadWorkingMemory();
      return jsonResponse({
        ok: true,
        deleted,
        memoryCenter: daemon.secretary.buildMemoryCenterSnapshot({ workingMemoryItems: workingMemory, vaultRoot }),
      });
    }
    const text = String(body.text || "").trim();
    if (!text) return jsonResponse({ ok: false, error: "text is required" }, 400);
    const id = action === "update" ? String(body.id || "").trim() : undefined;
    if (action === "update" && (!id || !daemon.secretary.getProfileEntries().some((entry) => entry.id === id))) {
      return jsonResponse({ ok: false, error: "记忆不存在，请刷新" }, 404);
    }
    const entry = daemon.secretary.addOrUpdateMemoryEntry({
      ...(id ? { id } : {}),
      text,
      source: "manual",
      ...(typeof body.dimension === "string" ? { dimension: body.dimension as any } : {}),
      originDetail: "Mac 工作台手动录入",
    });
    const workingMemory = daemon.memoryMirror.loadWorkingMemory();
    return jsonResponse({
      ok: true,
      entry,
      memoryCenter: daemon.secretary.buildMemoryCenterSnapshot({ workingMemoryItems: workingMemory, vaultRoot }),
    });
  }

  if (url.pathname === "/api/workbench/knowledge/vault/search" && req.method === "GET") {
    const q = String(url.searchParams.get("q") || "").trim();
    const limitRaw = Number(url.searchParams.get("limit") || 12);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(50, Math.round(limitRaw))) : 12;
    const result = daemon.memoryMirror.searchContext(q, limit);
    return jsonResponse({ ok: true, result });
  }

  if (url.pathname === "/api/workbench/knowledge/vault/doc" && req.method === "GET") {
    const relPath = String(url.searchParams.get("path") || "").trim();
    if (!isSafeRelativeVaultPath(relPath)) {
      return jsonResponse({ ok: false, error: "Invalid vault document path" }, 403);
    }
    const doc = daemon.memoryMirror.readVaultDocument(relPath);
    if (!doc.ok) {
      return jsonResponse({ ok: false, error: doc.error || "Document not found" }, 404);
    }
    return jsonResponse({ ok: true, doc });
  }

  if (url.pathname === "/api/workbench/knowledge/vault/asset" && req.method === "GET") {
    const rawDoc = String(url.searchParams.get("doc") || "").trim();
    const rawAsset = String(url.searchParams.get("path") || "").trim();
    if (!isSafeRelativeVaultPath(rawAsset)) {
      return jsonResponse({ ok: false, error: "Invalid vault asset path" }, 403);
    }
    if (rawDoc && !isSafeRelativeVaultPath(rawDoc)) {
      return jsonResponse({ ok: false, error: "Invalid vault document path" }, 403);
    }
    const ext = path.extname(rawAsset).toLowerCase();
    const mime = SAFE_VAULT_IMAGE_MIMES[ext];
    if (!mime) {
      return jsonResponse({ ok: false, error: "Unsupported asset type" }, 403);
    }
    const vaultRoot = daemon.memoryMirror.resolveVaultRoot();
    try {
      const realRoot = fs.realpathSync(vaultRoot);
      const rootPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
      const docDir = rawDoc ? path.dirname(path.resolve(realRoot, rawDoc)) : realRoot;
      const candidates = [path.resolve(docDir, rawAsset), path.resolve(realRoot, rawAsset)];
      for (const candidate of candidates) {
        if (!candidate.startsWith(rootPrefix) || !fs.existsSync(candidate)) continue;
        const realAsset = fs.realpathSync(candidate);
        if (!realAsset.startsWith(rootPrefix)) continue;
        const st = fs.statSync(realAsset);
        if (!st.isFile() || st.size <= 0 || st.size > 35 * 1024 * 1024) continue;
        return new Response(Bun.file(realAsset), {
          status: 200,
          headers: {
            "Content-Type": mime,
            "Cache-Control": "private, max-age=300",
            "Content-Security-Policy": "default-src 'none'; img-src 'self'",
            "X-Content-Type-Options": "nosniff",
            "Cross-Origin-Resource-Policy": "same-origin",
          },
        });
      }
      return jsonResponse({ ok: false, error: "Vault asset not found" }, 404);
    } catch {
      return jsonResponse({ ok: false, error: "Vault asset unavailable" }, 404);
    }
  }

  if (url.pathname === "/api/workbench/knowledge/vault/reindex" && req.method === "POST") {
    const stats = daemon.memoryMirror.syncVaultIndex(true);
    return jsonResponse({ ok: true, stats });
  }

  if (url.pathname === "/api/workbench/knowledge/books" && req.method === "GET") {
    const vaultRoot = daemon.memoryMirror.resolveVaultRoot();
    const books = listImportedBooks(vaultRoot);
    return jsonResponse({ ok: true, vaultRoot, books });
  }

  if (url.pathname === "/api/workbench/knowledge/books/import" && req.method === "POST") {
    let body: Record<string, any> = {};
    try {
      body = (await req.json()) as Record<string, any>;
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    const epubPath = String(body.epubPath || "").trim();
    if (!epubPath) return jsonResponse({ ok: false, error: "epubPath is required" }, 400);
    const vaultRoot = daemon.memoryMirror.resolveVaultRoot();
    const result = importEpubToVault({
      epubPath,
      vaultRoot,
      ...(typeof body.slug === "string" && body.slug.trim() ? { slug: body.slug.trim() } : {}),
      dryRun: Boolean(body.dryRun),
    });
    return jsonResponse(result, result.ok ? 200 : 400);
  }

  return null;
}
