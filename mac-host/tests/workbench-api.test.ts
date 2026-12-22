import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentRoutingPolicyStore } from "../src/agent/routing-policy-store.js";
import { SecretaryCore } from "../src/memory/secretary-core.js";
import { handleWorkbenchAgentsRequest } from "../src/workbench/api-agents.js";
import { handleWorkbenchKnowledgeRequest } from "../src/workbench/api-knowledge.js";
import { handleWorkbenchSettingsRequest } from "../src/workbench/api-settings.js";
import type { OmsDaemon } from "../src/daemon/oms-daemon.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("Workbench REST APIs (Agents, Knowledge, Settings)", () => {
  test("agents overview, routing policy persistence, and action validation", async () => {
    const dir = createTempDir("oms-wb-agents-");
    const routingPolicy = new AgentRoutingPolicyStore(dir);
    let reconciled = 0;

    const fakeDaemon = {
      routingPolicy,
      agentHub: {
        getWorkspaceCatalog: () => ({
          projects: [{ path: dir, name: "test-ws", sessionCount: 1 }],
          sessions: [{ backend: "agy", sessionId: "sess-1", title: "Mac UI Upgrade", workspace: dir, status: "idle", updatedAtMs: Date.now() }],
          quotas: { updatedAtMs: Date.now(), backends: {} },
        }),
        getSessionDetail: () => ({
          session: { backend: "agy", sessionId: "sess-1", title: "Mac UI Upgrade", workspace: dir, status: "idle", updatedAtMs: Date.now() },
          messages: [],
        }),
        reconcileDesktopVisibility: () => {
          reconciled += 1;
          return { repairedCodex: 1, repairedAgy: 2 };
        },
        cancelSession: () => true,
      },
    } as unknown as OmsDaemon;

    const overviewReq = new Request("http://127.0.0.1:19527/api/workbench/agents/overview");
    const overviewRes = (await handleWorkbenchAgentsRequest(fakeDaemon, overviewReq, new URL(overviewReq.url)))!;
    expect(overviewRes.status).toBe(200);
    const overviewJson = (await overviewRes.json()) as any;
    expect(overviewJson.ok).toBe(true);
    expect(overviewJson.sessions).toHaveLength(1);
    expect(overviewJson.routingPolicy.defaultBackend).toBe("agy");

    const bindReq = new Request("http://127.0.0.1:19527/api/workbench/routing", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "bind_project",
        projectKey: "demo_proj",
        aliases: ["demo", "演示"],
        backend: "codex",
        strictPin: true,
      }),
    });
    const bindRes = (await handleWorkbenchAgentsRequest(fakeDaemon, bindReq, new URL(bindReq.url)))!;
    expect(bindRes.status).toBe(200);
    const bindJson = (await bindRes.json()) as any;
    expect(bindJson.policy.projectBindings.some((b: any) => b.projectKey === "demo_proj" && b.backend === "codex")).toBe(true);

    const reconcileReq = new Request("http://127.0.0.1:19527/api/workbench/agents/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "reconcile_visibility" }),
    });
    const reconcileRes = (await handleWorkbenchAgentsRequest(fakeDaemon, reconcileReq, new URL(reconcileReq.url)))!;
    expect(reconcileRes.status).toBe(200);
    expect(reconciled).toBe(1);

    const badActionReq = new Request("http://127.0.0.1:19527/api/workbench/agents/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "unknown_action" }),
    });
    const badRes = (await handleWorkbenchAgentsRequest(fakeDaemon, badActionReq, new URL(badActionReq.url)))!;
    expect(badRes.status).toBe(400);
  });

  test("knowledge overview, commitment CRUD, memory CRUD, and vault path traversal guard", async () => {
    const dir = createTempDir("oms-wb-knowledge-");
    const vaultRoot = path.join(dir, "vault");
    fs.mkdirSync(vaultRoot, { recursive: true });
    fs.writeFileSync(path.join(vaultRoot, "hello.md"), "# Hello Vault\nTest body", "utf8");

    const secretary = new SecretaryCore(dir);
    let workingMem = ["正在升级 Mac 工作台"];

    const fakeDaemon = {
      homeDir: dir,
      secretary,
      agentHub: { listSessions: () => [] },
      memoryMirror: {
        resolveVaultRoot: () => vaultRoot,
        loadWorkingMemory: () => [...workingMem],
        prependWorkingMemoryObservation: (text: string) => {
          workingMem = [text, ...workingMem];
        },
        deleteWorkingMemoryItem: (text: string) => {
          const before = workingMem.length;
          workingMem = workingMem.filter((x) => x !== text);
          return workingMem.length < before;
        },
        searchContext: (q: string) => ({ query: q, hits: [{ relPath: "hello.md", title: "Hello Vault", snippet: "Test body", score: 1 }] }),
        readVaultDocument: (relPath: string) => ({ ok: true, relPath, content: "# Hello Vault\nTest body" }),
        syncVaultIndex: () => ({ indexedFiles: 1, indexedChunks: 1, updatedFiles: 1 }),
      },
    } as unknown as OmsDaemon;

    const overviewReq = new Request("http://127.0.0.1:19527/api/workbench/knowledge/overview");
    const overviewRes = (await handleWorkbenchKnowledgeRequest(fakeDaemon, overviewReq, new URL(overviewReq.url)))!;
    expect(overviewRes.status).toBe(200);
    const overviewJson = (await overviewRes.json()) as any;
    expect(overviewJson.ok).toBe(true);
    expect(overviewJson.workingMemory).toEqual(["正在升级 Mac 工作台"]);

    // Commitment upsert & toggle
    const addTodoReq = new Request("http://127.0.0.1:19527/api/workbench/knowledge/commitment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "upsert", title: "完成 Mac UI 验收", dueHint: "今晚" }),
    });
    const addTodoRes = (await handleWorkbenchKnowledgeRequest(fakeDaemon, addTodoReq, new URL(addTodoReq.url)))!;
    const addTodoJson = (await addTodoRes.json()) as any;
    expect(addTodoRes.status).toBe(200);
    expect(addTodoJson.item.title).toBe("完成 Mac UI 验收");

    // Memory add
    const addMemReq = new Request("http://127.0.0.1:19527/api/workbench/knowledge/memory", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope: "profile", action: "add", text: "偏好 macOS 原生精致工作台风格" }),
    });
    const addMemRes = (await handleWorkbenchKnowledgeRequest(fakeDaemon, addMemReq, new URL(addMemReq.url)))!;
    expect(addMemRes.status).toBe(200);
    expect(secretary.getProfileItems()).toContain("偏好 macOS 原生精致工作台风格");

    const editMemory = (id: string) => {
      const req = new Request(addMemReq.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: "profile", action: "update", id, text: "偏好简洁工作台" }),
      });
      return handleWorkbenchKnowledgeRequest(fakeDaemon, req, new URL(req.url));
    };
    const originalId = secretary.getProfileEntries()[0].id;
    expect((await editMemory(originalId))?.status).toBe(200);
    expect((await editMemory("missing"))?.status).toBe(404);
    expect(secretary.getProfileItems()).toEqual(["偏好简洁工作台"]);
    expect(secretary.getProfileEntries()[0].id).toBe(originalId);

    // Vault traversal must be rejected
    const badDocReq = new Request("http://127.0.0.1:19527/api/workbench/knowledge/vault/doc?path=../../etc/passwd");
    const badDocRes = (await handleWorkbenchKnowledgeRequest(fakeDaemon, badDocReq, new URL(badDocReq.url)))!;
    expect(badDocRes.status).toBe(403);

    const goodDocReq = new Request("http://127.0.0.1:19527/api/workbench/knowledge/vault/doc?path=hello.md");
    const goodDocRes = (await handleWorkbenchKnowledgeRequest(fakeDaemon, goodDocReq, new URL(goodDocReq.url)))!;
    expect(goodDocRes.status).toBe(200);

    // Vault raster asset endpoint: serves contained raster images and blocks traversal, symlinks & SVG
    const assetsDir = path.join(vaultRoot, "assets");
    fs.mkdirSync(assetsDir, { recursive: true });
    const webpPath = path.join(assetsDir, "diagram.webp");
    const svgPath = path.join(assetsDir, "evil.svg");
    const outsideFile = path.join(dir, "outside.png");
    const symlinkAsset = path.join(assetsDir, "escape.png");
    fs.writeFileSync(webpPath, Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64"));
    fs.writeFileSync(svgPath, "<svg onload=alert(1)/>", "utf8");
    fs.writeFileSync(outsideFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.symlinkSync(outsideFile, symlinkAsset);

    const okAssetReq = new Request("http://127.0.0.1:19527/api/workbench/knowledge/vault/asset?doc=hello.md&path=assets/diagram.webp");
    const okAssetRes = (await handleWorkbenchKnowledgeRequest(fakeDaemon, okAssetReq, new URL(okAssetReq.url)))!;
    expect(okAssetRes.status).toBe(200);
    expect(okAssetRes.headers.get("Content-Type")).toBe("image/webp");
    expect(okAssetRes.headers.get("Content-Security-Policy")).toContain("default-src 'none'");

    for (const badAssetUrl of [
      "http://127.0.0.1:19527/api/workbench/knowledge/vault/asset?doc=hello.md&path=../outside.png",
      "http://127.0.0.1:19527/api/workbench/knowledge/vault/asset?doc=hello.md&path=assets/evil.svg",
      "http://127.0.0.1:19527/api/workbench/knowledge/vault/asset?doc=hello.md&path=assets/escape.png",
    ]) {
      const r = (await handleWorkbenchKnowledgeRequest(fakeDaemon, new Request(badAssetUrl), new URL(badAssetUrl)))!;
      expect([403, 404]).toContain(r.status);
    }
  });

  test("settings masking, update, and diagnostics endpoints", async () => {
    let state: Record<string, any> = {
      lanPort: 19527,
      stayAwakePolicy: "auto_away",
      preferredTtsVoice: "xiaoyi",
      unlockPinConfigured: true,
      dingtalk: { enabled: true, webhookUrl: "https://oapi.dingtalk.com/robot/send", secretConfigured: true },
    };
    const fakeDaemon = {
      getWorkbenchSettingsSnapshot: () => ({ ...state }),
      updateWorkbenchSettings: async (patch: Record<string, unknown>) => {
        if (patch.preferredTtsVoice) state.preferredTtsVoice = patch.preferredTtsVoice;
        if (patch.stayAwakePolicy) state.stayAwakePolicy = patch.stayAwakePolicy;
        return { ...state };
      },
      getDiagnosticsSnapshot: () => ({ activeTier: "LAN_DIRECT", lanPort: 19527 }),
      runWanRelayDoctor: async () => ({ ok: true, reachable: true, summary: "WAN OK" }),
    } as unknown as OmsDaemon;

    const getRes = (await handleWorkbenchSettingsRequest(
      fakeDaemon,
      new Request("http://127.0.0.1:19527/api/workbench/settings"),
      new URL("http://127.0.0.1:19527/api/workbench/settings")
    ))!;
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as any;
    expect(getJson.settings.unlockPinConfigured).toBe(true);
    expect(getJson.settings.unlockPin).toBeUndefined();

    const postReq = new Request("http://127.0.0.1:19527/api/workbench/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preferredTtsVoice: "yunxi", stayAwakePolicy: "always" }),
    });
    const postRes = (await handleWorkbenchSettingsRequest(fakeDaemon, postReq, new URL(postReq.url)))!;
    const postJson = (await postRes.json()) as any;
    expect(postRes.status).toBe(200);
    expect(postJson.settings.preferredTtsVoice).toBe("yunxi");
    expect(postJson.settings.stayAwakePolicy).toBe("always");

    const diagRes = (await handleWorkbenchSettingsRequest(
      fakeDaemon,
      new Request("http://127.0.0.1:19527/api/workbench/diagnostics"),
      new URL("http://127.0.0.1:19527/api/workbench/diagnostics")
    ))!;
    expect(diagRes.status).toBe(200);
    expect(((await diagRes.json()) as any).diagnostics.activeTier).toBe("LAN_DIRECT");
  });
});
