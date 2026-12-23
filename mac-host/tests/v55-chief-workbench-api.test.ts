import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MailSecretaryService } from "../src/mail/mail-service.js";
import { ChiefAgentHub } from "../src/chief/chief-agent-hub.js";
import { handleWorkbenchHttpRequest } from "../src/workbench/workbench-server.js";

const tmpDirs: string[] = [];
const activeDisposables: Array<() => void> = [];

function makeMockDaemon() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-v55-wb-"));
  tmpDirs.push(dir);
  const mail = new MailSecretaryService({ homeDir: dir });
  const chief = new ChiefAgentHub({
    homeDir: dir,
    mail,
    hooks: {
      deliverProactiveCard: async () => ({ deliveredVia: "direct" }),
    },
  });
  activeDisposables.push(() => {
    chief.dispose();
    mail.dispose();
  });
  return {
    chief,
    emitWorkbenchEvent: () => {},
  } as any;
}

afterEach(() => {
  while (activeDisposables.length > 0) {
    try {
      activeDisposables.pop()!();
    } catch {}
  }
  while (tmpDirs.length > 0) {
    try {
      fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    } catch {}
  }
});

describe("v5.5 Mac Workbench Chief Command Center REST API & UI assets", () => {
  test("blocks non-loopback requests to /api/workbench/chief/* with 403", async () => {
    const daemon = makeMockDaemon();
    const url = new URL("http://127.0.0.1:4190/api/workbench/chief/overview");
    const req = new Request(url.toString(), { method: "GET" });
    const res = await handleWorkbenchHttpRequest(daemon, req, url, "192.168.1.50");
    expect(res?.status).toBe(403);
  });

  test("serves overview, schedule CRUD, gateway registration/masking, attention update, and audit query", async () => {
    const daemon = makeMockDaemon();
    const call = async (pathname: string, method = "GET", body?: Record<string, unknown>) => {
      const url = new URL(`http://127.0.0.1:4190${pathname}`);
      const req = new Request(url.toString(), {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const res = await handleWorkbenchHttpRequest(daemon, req, url, "127.0.0.1");
      expect(res).not.toBeNull();
      return { status: res!.status, json: (await res!.json()) as any };
    };

    // 1. Overview baseline
    const ov1 = await call("/api/workbench/chief/overview");
    expect(ov1.status).toBe(200);
    expect(ov1.json.ok).toBe(true);
    expect(Array.isArray(ov1.json.gatewayTools)).toBe(true);
    expect(ov1.json.auditSummary.windowHours).toBe(24);

    // 2. Schedule create -> pause -> delete
    const created = await call("/api/workbench/chief/schedules", "POST", {
      title: "每周五下午汇报",
      kind: "cron",
      actionKind: "reminder",
      cronExpr: "0 16 * * 5",
      prompt: "整理本周工作进展",
    });
    expect(created.status).toBe(200);
    expect(created.json.ok).toBe(true);
    const schedId = created.json.item.id;
    expect(schedId).toBeTruthy();

    const paused = await call("/api/workbench/chief/schedules/action", "POST", {
      id: schedId,
      action: "pause",
    });
    expect(paused.json.ok).toBe(true);
    expect(paused.json.item.enabled).toBe(false);

    const deleted = await call("/api/workbench/chief/schedules/action", "POST", {
      id: schedId,
      action: "delete",
    });
    expect(deleted.json.ok).toBe(true);
    expect(deleted.json.removed).toBe(true);

    // 3. Gateway MCP tool register + secret masking + remove
    const reg = await call("/api/workbench/chief/gateway/register", "POST", {
      kind: "mcp",
      name: "notion_search",
      description: "检索 Notion 页面",
      endpointUrl: "http://127.0.0.1:8787/mcp",
      mcpToolName: "search_pages",
      authHeader: "Bearer super-secret-token",
      riskLevel: "read_only",
      tags: "notion,搜索",
    });
    expect(reg.status).toBe(200);
    expect(reg.json.entry.toolId).toBe("mcp:notion_search");

    const ov2 = await call("/api/workbench/chief/overview");
    const maskedMcp = ov2.json.gatewayRegistry.mcpTools.find((m: any) => m.toolId === "mcp:notion_search");
    expect(maskedMcp).toBeTruthy();
    expect(maskedMcp.authHeader).toBe("••••••••");

    const rem = await call("/api/workbench/chief/gateway/remove", "POST", {
      toolId: "mcp:notion_search",
    });
    expect(rem.json.ok).toBe(true);
    expect(rem.json.removed).toBe(true);

    // 4. Attention update
    const att = await call("/api/workbench/chief/attention/update", "POST", {
      dailyNonUrgentBudget: 12,
      quietStart: "22:30",
      quietEnd: "07:00",
    });
    expect(att.json.ok).toBe(true);
    expect(att.json.proactiveConfig.dailyNonUrgentBudget).toBe(12);

    // 5. Audit endpoint
    daemon.chief.auditLedger.record({
      category: "schedule",
      action: "fire",
      title: "测试审计事件",
      status: "ok",
    });
    const aud = await call("/api/workbench/chief/audit?windowHours=24&category=schedule");
    expect(aud.status).toBe(200);
    expect(aud.json.events.length).toBeGreaterThanOrEqual(1);
    expect(aud.json.events[0].title).toBe("测试审计事件");
  });

  test("serves chief.js workbench view asset cleanly", async () => {
    const daemon = makeMockDaemon();
    const url = new URL("http://127.0.0.1:4190/workbench/assets/scripts/views/chief.js");
    const req = new Request(url.toString(), { method: "GET" });
    const res = await handleWorkbenchHttpRequest(daemon, req, url, "127.0.0.1");
    expect(res?.status).toBe(200);
    expect(res?.headers.get("content-type")).toContain("application/javascript");
    const body = await res!.text();
    expect(body).toContain("renderChiefView");
    expect(body).toContain("ctx.bindClickHandler");
    expect(body).not.toContain("ctx.onViewClick");
  });
});
