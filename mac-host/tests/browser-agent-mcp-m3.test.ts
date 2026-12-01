import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { OMS_MCP_TOOLS, OmsMcpServer } from "../src/mcp/server.js";
import { OmsDaemon } from "../src/daemon/oms-daemon.js";
import {
  MAX_BROWSER_DOWNLOAD_BYTES,
  saveBrowserDownloadToMacInbox,
  commitBrowserDownloadStream,
} from "../src/inbox/browser-download-receiver.js";

function makeTempDir(prefix = "oms-browser-m3-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("M3 Desktop MCP Browser Tool Suite", () => {
  test("OMS_MCP_TOOLS exposes phone_browser_explore, phone_browser_handoff, and phone_browser_download_to_mac in full mode", async () => {
    const names = OMS_MCP_TOOLS.map((t) => t.name);
    expect(names).toContain("phone_browser_verify");
    expect(names).toContain("phone_browser_explore");
    expect(names).toContain("phone_browser_handoff");
    expect(names).toContain("phone_browser_download_to_mac");

    const exploreTool = OMS_MCP_TOOLS.find((t) => t.name === "phone_browser_explore")!;
    expect(exploreTool.inputSchema.required).toContain("operation");
    const ops = (exploreTool.inputSchema.properties.operation as { enum?: string[] }).enum;
    expect(ops).toEqual(["capabilities", "request", "get", "observe", "act", "read", "cancel"]);
    expect(exploreTool.annotations.title.length).toBeGreaterThan(0);

    const handoffTool = OMS_MCP_TOOLS.find((t) => t.name === "phone_browser_handoff")!;
    expect(handoffTool.inputSchema.required).toContain("url");
    expect(handoffTool.annotations.title.length).toBeGreaterThan(0);

    const dlTool = OMS_MCP_TOOLS.find((t) => t.name === "phone_browser_download_to_mac")!;
    expect(dlTool.inputSchema.required).toContain("url");
    expect(dlTool.annotations.title.length).toBeGreaterThan(0);

    const fullServer = new OmsMcpServer(makeTempDir("oms-mcp-full-"), false);
    const fullList = await fullServer.handleRpcRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    const fullToolNames = (fullList.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(fullToolNames).toContain("phone_browser_explore");
    expect(fullToolNames).toContain("phone_browser_handoff");
    expect(fullToolNames).toContain("phone_browser_download_to_mac");
  });

  test("verificationOnly (--browser-verify-only) mode strictly exposes ONLY phone_browser_verify", async () => {
    const verifyServer = new OmsMcpServer(makeTempDir("oms-mcp-verify-only-"), true);
    const listResp = await verifyServer.handleRpcRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    const toolNames = (listResp.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(toolNames).toEqual(["phone_browser_verify"]);

    for (const leakedTool of [
      "phone_browser_explore",
      "phone_browser_handoff",
      "phone_browser_download_to_mac",
    ]) {
      const callResp = await verifyServer.handleRpcRequest({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: leakedTool, arguments: {} },
      });
      expect(callResp.result.isError).toBe(true);
    }
  });

  test("OmsMcpServer attaches session UUID to phone_browser_explore calls just like phone_browser_verify", async () => {
    const server = new OmsMcpServer(makeTempDir("oms-mcp-session-"), false);
    const captured: Array<{ action: string; params: Record<string, unknown> }> = [];
    (server as any).ipc = {
      call: async (action: string, params: Record<string, unknown>) => {
        captured.push({ action, params });
        return { ok: true };
      },
    };

    await server.handleRpcRequest({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "phone_browser_verify", arguments: { operation: "capabilities" } },
    });
    await server.handleRpcRequest({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "phone_browser_explore", arguments: { operation: "capabilities" } },
    });

    expect(captured.length).toBe(2);
    expect(captured[0].action).toBe("phone_browser_verify");
    expect(captured[1].action).toBe("phone_browser_explore");
    expect(String(captured[1].params.session)).toMatch(/^[0-9a-f-]{36}$/);
    expect(captured[1].params.session).toBe(captured[0].params.session);
  });
});

describe("saveBrowserDownloadToMacInbox", () => {
  test("saves decoded base64 file atomically, returns savedPath & sizeBytes, and disambiguates collisions with _2", () => {
    const inboxDir = path.join(makeTempDir("oms-dl-inbox-"), "browser_downloads");
    const content1 = Buffer.from("Hello M3 Browser Download v1!", "utf8");
    const res1 = saveBrowserDownloadToMacInbox(
      {
        fileName: "quarterly report?.pdf",
        contentBase64: content1.toString("base64"),
        sourceUrl: "https://example.com/reports/q4.pdf",
        mimeType: "application/pdf",
      },
      inboxDir
    );

    expect(res1.ok).toBe(true);
    expect(res1.sizeBytes).toBe(content1.byteLength);
    expect(res1.savedPath).toBe(path.join(inboxDir, "quarterly report_.pdf"));
    expect(fs.readFileSync(res1.savedPath!).equals(content1)).toBe(true);

    // Second save with same filename must NOT overwrite; must create _2 suffix
    const content2 = Buffer.from("Second distinct download payload", "utf8");
    const res2 = saveBrowserDownloadToMacInbox(
      {
        fileName: "quarterly report?.pdf",
        contentBase64: content2.toString("base64"),
        sourceUrl: "https://example.com/reports/q4-v2.pdf",
        mimeType: "application/pdf",
      },
      inboxDir
    );

    expect(res2.ok).toBe(true);
    expect(res2.sizeBytes).toBe(content2.byteLength);
    expect(res2.savedPath).toBe(path.join(inboxDir, "quarterly report__2.pdf"));
    expect(fs.readFileSync(res1.savedPath!).equals(content1)).toBe(true);
    expect(fs.readFileSync(res2.savedPath!).equals(content2)).toBe(true);

    // Clean filename collision test (exact _2)
    const clean1 = saveBrowserDownloadToMacInbox(
      { fileName: "paper.pdf", contentBase64: Buffer.from("A").toString("base64") },
      inboxDir
    );
    const clean2 = saveBrowserDownloadToMacInbox(
      { fileName: "paper.pdf", contentBase64: Buffer.from("B").toString("base64") },
      inboxDir
    );
    expect(clean1.ok).toBe(true);
    expect(clean2.ok).toBe(true);
    expect(clean1.savedPath).toBe(path.join(inboxDir, "paper.pdf"));
    expect(clean2.savedPath).toBe(path.join(inboxDir, "paper_2.pdf"));
    expect(fs.readFileSync(clean1.savedPath!, "utf8")).toBe("A");
    expect(fs.readFileSync(clean2.savedPath!, "utf8")).toBe("B");
  });

  test("rejects path traversal filenames without writing anything", () => {
    const inboxDir = path.join(makeTempDir("oms-dl-trav-"), "browser_downloads");
    const payload = Buffer.from("malicious", "utf8").toString("base64");

    for (const badName of [
      "../escape.txt",
      "../../etc/passwd",
      "sub/dir/file.txt",
      "sub\\dir\\file.txt",
      "/abs/path.txt",
      "..",
      ".",
      "file\u0000.pdf",
    ]) {
      const res = saveBrowserDownloadToMacInbox(
        { fileName: badName, contentBase64: payload },
        inboxDir
      );
      expect(res.ok).toBe(false);
      expect(res.code).toBe("INVALID_FILENAME");
      expect(res.savedPath).toBeUndefined();
    }
    expect(fs.existsSync(inboxDir)).toBe(false);
  });

  test("rejects empty base64 and enforces 25 MB maximum size limit", () => {
    const inboxDir = path.join(makeTempDir("oms-dl-limits-"), "browser_downloads");

    const emptyRes = saveBrowserDownloadToMacInbox(
      { fileName: "empty.bin", contentBase64: "   " },
      inboxDir
    );
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.code).toBe("EMPTY_CONTENT");

    expect(MAX_BROWSER_DOWNLOAD_BYTES).toBe(25 * 1024 * 1024);
    const oversized = Buffer.alloc(MAX_BROWSER_DOWNLOAD_BYTES + 1, 0x41);
    const overRes = saveBrowserDownloadToMacInbox(
      { fileName: "huge.bin", contentBase64: oversized.toString("base64") },
      inboxDir
    );
    expect(overRes.ok).toBe(false);
    expect(overRes.code).toBe("FILE_TOO_LARGE");
    expect(fs.existsSync(inboxDir)).toBe(false);
  });
});

describe("verified browser Inbox streams", () => {
  test("publishes the verified file once, checks caller and intent, and preserves colliding files", () => {
    const dir = makeTempDir();
    const downloads = path.join(dir, "browser_downloads");
    fs.mkdirSync(downloads);
    fs.writeFileSync(path.join(downloads, "report.pdf"), "previous download");
    for (const size of [2, 25]) {
      const data = Buffer.alloc(size * 1024 * 1024, size);
      const sha256 = createHash("sha256").update(data).digest("hex");
      const staged = path.join(dir, String(size));
      fs.writeFileSync(staged, data);
      const stream = { savedAbsPath: staged, sha256Actual: sha256, phoneId: "paired",
        header: { fileName: "report.pdf", mimeType: "application/pdf", streamId: String(size), totalBytes: data.length,
          chunkSize: 65536, totalChunks: data.length / 65536, sha256, intentTag: "browser_download" as const } };
      expect(commitBrowserDownloadStream(stream, "other", "", downloads).ok).toBe(false);
      expect(commitBrowserDownloadStream({ ...stream, header: { ...stream.header, intentTag: "default_inbox" } },
        "paired", "", downloads).ok).toBe(false);
      const receipt = commitBrowserDownloadStream(stream, "paired", "", downloads);
      expect(receipt.ok).toBe(true);
      expect(receipt.sha256).toBe(sha256);
      expect(fs.existsSync(staged)).toBe(false);
      expect(createHash("sha256").update(fs.readFileSync(receipt.savedPath!)).digest("hex")).toBe(sha256);
      const retried = commitBrowserDownloadStream(stream, "paired", "", downloads);
      expect(retried.savedPath).toBe(receipt.savedPath);
      expect(retried.alreadySaved).toBe(true);
    }
    expect(fs.readFileSync(path.join(downloads, "report.pdf"), "utf8")).toBe("previous download");
    expect(fs.readdirSync(downloads)).toHaveLength(3);
  });
});

describe("OmsDaemon M3 browser IPC handlers", () => {
  test("validates URL schemes, forwards explore/handoff/download_to_mac to phone RPC, and falls back cleanly on older client", async () => {
    process.env.OMS_DISABLE_OSASCRIPT = "1";
    const tmpHome = makeTempDir("oms-daemon-m3-");
    fs.writeFileSync(
      path.join(tmpHome, "config.json"),
      JSON.stringify({ lanPort: 0, enableBluetoothBridge: false, dingtalk: { enabled: false } }),
      "utf8"
    );
    const daemon = new OmsDaemon(tmpHome);
    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
    let simulateOldClient = false;

    (daemon.session as any).callPhone = async (method: string, params: Record<string, unknown>) => {
      rpcCalls.push({ method, params });
      if (simulateOldClient) {
        throw new Error(`Unknown RPC method: ${method}`);
      }
      return { ok: true, echoMethod: method, echoParams: params };
    };

    // Invalid URLs rejected before touching phone RPC
    for (const badUrl of ["file:///etc/passwd", "javascript:alert(1)", "ftp://example.com/a"]) {
      const h = await daemon.handleIpcAction("phone_browser_handoff", { url: badUrl });
      expect(h.ok).toBe(false);
      expect(h.code).toBe("INVALID_URL_SCHEME");

      const d = await daemon.handleIpcAction("phone_browser_download_to_mac", { url: badUrl });
      expect(d.ok).toBe(false);
      expect(d.code).toBe("INVALID_URL_SCHEME");
    }
    expect(rpcCalls.length).toBe(0);

    // Invalid session/op rejected on phone_browser_explore
    const badExplore = await daemon.handleIpcAction("phone_browser_explore", {
      session: "not-a-uuid",
      operation: "capabilities",
    });
    expect(badExplore.ok).toBe(false);
    expect(badExplore.code).toBe("INVALID_ARGUMENT");

    // Valid calls forward cleanly
    const validSession = "123e4567-e89b-12d3-a456-426614174000";
    const expRes = await daemon.handleIpcAction("phone_browser_explore", {
      session: validSession,
      operation: "request",
      goal: "Inspect pricing table",
      allowedHosts: ["example.com"],
      maxSteps: 5,
    });
    expect(expRes.ok).toBe(true);
    expect(expRes.echoMethod).toBe("browser.explore");

    const handoffRes = await daemon.handleIpcAction("phone_browser_handoff", {
      url: "https://example.com/article",
      title: "Article",
    });
    expect(handoffRes.ok).toBe(true);
    expect(handoffRes.echoMethod).toBe("browser.handoff");

    const dlRes = await daemon.handleIpcAction("phone_browser_download_to_mac", {
      url: "https://example.com/report.pdf",
      filename: "report.pdf",
      sessionApproval: "one-time-test",
    });
    expect(dlRes.ok).toBe(true);
    expect(dlRes.echoMethod).toBe("browser.download_to_mac");
    expect(dlRes.echoParams.sessionApproval).toBe("one-time-test");

    // Clean fallback on older Android client
    simulateOldClient = true;
    const oldExp = await daemon.handleIpcAction("phone_browser_explore", {
      session: validSession,
      operation: "capabilities",
    });
    expect(oldExp.ok).toBe(false);
    expect(oldExp.code).toBe("UNSUPPORTED_VERSION");
    expect(oldExp.retryable).toBe(false);
  });
});
