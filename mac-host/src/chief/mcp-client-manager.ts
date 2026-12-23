import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { GatewayToolDescriptor } from "@oms/shared-protocol";
import { extractSearchTokens } from "../memory/mobile-memory-mirror.js";

export interface McpServerConfigEntry {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  disabled?: boolean;
}

export interface StandardMcpConfigFile {
  mcpServers: Record<string, McpServerConfigEntry>;
}

export interface DiscoveredMcpTool {
  serverName: string;
  toolName: string;
  toolId: string; // mcp_srv:<serverName>:<toolName>
  description: string;
  riskLevel: "read_only" | "write_confirm";
  parametersHint?: Record<string, string>;
  tags: string[];
}

interface McpToolsCacheFile {
  v: number;
  syncedAtMs: number;
  tools: DiscoveredMcpTool[];
  errors: Record<string, string>;
}

interface PendingRpc {
  resolve: (val: any) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const MCP_PROTOCOL_VERSION = "2024-11-05";
const IDLE_REAP_MS = 5 * 60_000;

function classifyMcpToolRisk(
  toolName: string,
  description: string,
  annotations?: Record<string, unknown>
): "read_only" | "write_confirm" {
  if (annotations?.readOnlyHint === true && annotations?.destructiveHint !== true) {
    return "read_only";
  }
  if (annotations?.destructiveHint === true) {
    return "write_confirm";
  }
  const combined = `${toolName} ${description}`.toLowerCase();
  if (/(delete|remove|drop|write|create|update|send|post|publish|push|merge|exec|run_command|edit|modify|chmod|rm\b)/.test(combined)) {
    return "write_confirm";
  }
  return "read_only";
}

function summarizeInputSchema(schema: any): Record<string, string> | undefined {
  const props = schema?.properties;
  if (!props || typeof props !== "object") return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries<any>(props).slice(0, 10)) {
    const t = String(v?.type || "string");
    const desc = String(v?.description || "").trim().slice(0, 60);
    out[k] = desc ? `${t} (${desc})` : t;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseRpcPayloadFromHttpBody(contentType: string, text: string): any {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (contentType.includes("text/event-stream") || trimmed.startsWith("event:") || trimmed.startsWith("data:")) {
    const lines = trimmed.split(/\r?\n/);
    let lastParsed: any = null;
    for (const line of lines) {
      if (line.startsWith("data:")) {
        const chunk = line.slice(5).trim();
        if (!chunk || chunk === "[DONE]") continue;
        try {
          const parsed = JSON.parse(chunk);
          if (parsed && (parsed.result !== undefined || parsed.error !== undefined)) {
            lastParsed = parsed;
          }
        } catch {}
      }
    }
    return lastParsed;
  }
  return JSON.parse(trimmed);
}

class StdioMcpSession {
  private child: ChildProcessWithoutNullStreams | null = null;
  private initialized = false;
  private nextId = 1;
  private buffer = Buffer.alloc(0);
  private pending = new Map<number, PendingRpc>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly serverName: string,
    private readonly config: McpServerConfigEntry,
    private readonly onLog?: (msg: string) => void
  ) {}

  private touchIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.close();
    }, IDLE_REAP_MS);
    (this.idleTimer as any).unref?.();
  }

  private ensureSpawned(): void {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      this.touchIdleTimer();
      return;
    }
    const cmd = String(this.config.command || "").trim();
    if (!cmd) throw new Error(`MCP server "${this.serverName}" missing command`);
    const args = Array.isArray(this.config.args) ? this.config.args.map(String) : [];
    const child = spawn(cmd, args, {
      env: { ...process.env, ...(this.config.env || {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    this.initialized = false;
    this.buffer = Buffer.alloc(0);

    child.stdout.on("data", (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.drainBuffer();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const msg = chunk.toString("utf8").trim();
      if (msg) this.onLog?.(`[mcp:${this.serverName}:stderr] ${msg.slice(0, 200)}`);
    });
    child.on("exit", (code) => {
      this.rejectAll(new Error(`MCP stdio process "${this.serverName}" exited (code=${code ?? "null"})`));
      this.child = null;
      this.initialized = false;
    });
    child.on("error", (err) => {
      this.rejectAll(err);
      this.child = null;
      this.initialized = false;
    });
    this.touchIdleTimer();
  }

  private drainBuffer(): void {
    while (this.buffer.length > 0) {
      const str = this.buffer.toString("utf8");
      // Handle LSP/Content-Length framed JSON-RPC if present
      if (/^Content-Length:/i.test(str.trimStart())) {
        const headerEnd = this.buffer.indexOf("\r\n\r\n");
        if (headerEnd < 0) return;
        const headerText = this.buffer.subarray(0, headerEnd).toString("utf8");
        const m = /Content-Length:\s*(\d+)/i.exec(headerText);
        if (!m) {
          this.buffer = this.buffer.subarray(headerEnd + 4);
          continue;
        }
        const len = Number(m[1]);
        const bodyStart = headerEnd + 4;
        if (this.buffer.length < bodyStart + len) return;
        const bodyStr = this.buffer.subarray(bodyStart, bodyStart + len).toString("utf8");
        this.buffer = this.buffer.subarray(bodyStart + len);
        this.handleLine(bodyStr);
        continue;
      }

      // Standard MCP newline-delimited JSON-RPC
      const nl = this.buffer.indexOf("\n");
      if (nl < 0) return;
      const line = this.buffer.subarray(0, nl).toString("utf8").trim();
      this.buffer = this.buffer.subarray(nl + 1);
      if (line) this.handleLine(line);
    }
  }

  private handleLine(line: string): void {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof msg?.id === "number" && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) {
        p.reject(new Error(msg.error?.message || `MCP error ${msg.error?.code ?? ""}`));
      } else {
        p.resolve(msg.result);
      }
    }
  }

  private rejectAll(err: Error): void {
    for (const [id, p] of this.pending.entries()) {
      clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.child || !this.child.stdin.writable) {
      throw new Error(`MCP stdio stdin not writable for "${this.serverName}"`);
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  public async request(method: string, params?: Record<string, unknown>, timeoutMs = 15_000): Promise<any> {
    this.ensureSpawned();
    if (!this.initialized && method !== "initialize") {
      await this.initialize(timeoutMs);
    }
    const id = this.nextId++;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP stdio "${this.serverName}" timeout on ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.sendRaw({
          jsonrpc: "2.0",
          id,
          method,
          ...(params ? { params } : {}),
        });
      } catch (err: any) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private async initialize(timeoutMs = 15_000): Promise<void> {
    await this.request(
      "initialize",
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "OneMoreStep-ChiefGateway", version: "5.6.0" },
      },
      timeoutMs
    );
    this.initialized = true;
    try {
      this.sendRaw({ jsonrpc: "2.0", method: "notifications/initialized" });
    } catch {}
  }

  public close(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.rejectAll(new Error(`MCP stdio "${this.serverName}" closed`));
    if (this.child) {
      try {
        this.child.kill("SIGTERM");
      } catch {}
      this.child = null;
    }
    this.initialized = false;
  }
}

/**
 * v5.6 Standard MCP Client Manager (`~/.one_more_step/chief/mcp_config.json`).
 * Supports Claude Desktop / Cursor / Antigravity standard `mcpServers` configs for both
 * local `stdio` child processes and remote Streamable HTTP / SSE endpoints with `tools/list` auto-discovery.
 */
export class McpClientManager {
  public readonly configPath: string;
  public readonly cachePath: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onLog?: (msg: string) => void;
  private readonly stdioSessions = new Map<string, StdioMcpSession>();

  constructor(
    homeDir: string,
    opts?: {
      fetchImpl?: typeof fetch;
      onLog?: (msg: string) => void;
    }
  ) {
    const chiefDir = path.join(path.resolve(homeDir), "chief");
    fs.mkdirSync(chiefDir, { recursive: true, mode: 0o700 });
    this.configPath = path.join(chiefDir, "mcp_config.json");
    this.cachePath = path.join(chiefDir, "mcp-tools-cache.json");
    this.fetchImpl = opts?.fetchImpl || fetch;
    this.onLog = opts?.onLog;
  }

  public dispose(): void {
    for (const sess of this.stdioSessions.values()) {
      sess.close();
    }
    this.stdioSessions.clear();
  }

  public loadConfig(): StandardMcpConfigFile {
    try {
      if (fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, "utf8"));
        if (parsed && typeof parsed.mcpServers === "object" && parsed.mcpServers !== null) {
          return { mcpServers: parsed.mcpServers };
        }
      }
    } catch {}
    return { mcpServers: {} };
  }

  public saveConfig(config: StandardMcpConfigFile): StandardMcpConfigFile {
    const clean: StandardMcpConfigFile = { mcpServers: {} };
    for (const [rawName, entry] of Object.entries(config.mcpServers || {})) {
      const name = String(rawName || "").trim().replace(/[^a-zA-Z0-9._-]+/g, "_");
      if (!name || !entry || typeof entry !== "object") continue;
      if (entry.command && typeof entry.command === "string") {
        clean.mcpServers[name] = {
          command: entry.command.trim(),
          args: Array.isArray(entry.args) ? entry.args.map(String) : [],
          ...(entry.env && typeof entry.env === "object" ? { env: entry.env } : {}),
          ...(entry.disabled ? { disabled: true } : {}),
        };
      } else if (entry.url && typeof entry.url === "string") {
        const parsedUrl = new URL(entry.url.trim());
        if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
          throw new Error(`MCP server "${name}" url 仅支持 http/https`);
        }
        clean.mcpServers[name] = {
          url: parsedUrl.toString(),
          ...(entry.headers && typeof entry.headers === "object" ? { headers: entry.headers } : {}),
          ...(entry.disabled ? { disabled: true } : {}),
        };
      } else {
        throw new Error(`MCP server "${name}" 必须配置 command (stdio) 或 url (HTTP)`);
      }
    }

    // Close stale stdio sessions whose config changed or was removed
    for (const [name, sess] of this.stdioSessions.entries()) {
      sess.close();
      this.stdioSessions.delete(name);
    }

    const tmp = `${this.configPath}.oms_${process.pid}_${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(clean, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.configPath);
    return clean;
  }

  public importConfigJson(rawJson: string, merge = true): StandardMcpConfigFile {
    let parsed: any;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      throw new Error("mcp_config.json 不是合法 JSON");
    }
    const incomingServers =
      parsed?.mcpServers && typeof parsed.mcpServers === "object"
        ? parsed.mcpServers
        : parsed && typeof parsed === "object"
          ? parsed
          : null;
    if (!incomingServers || Array.isArray(incomingServers)) {
      throw new Error('JSON 必须包含 "mcpServers": { ... } 对象');
    }
    const base = merge ? this.loadConfig().mcpServers : {};
    return this.saveConfig({ mcpServers: { ...base, ...incomingServers } });
  }

  public removeServer(serverName: string): boolean {
    const cfg = this.loadConfig();
    if (!cfg.mcpServers[serverName]) return false;
    delete cfg.mcpServers[serverName];
    this.saveConfig(cfg);
    // Remove cached tools for that server
    const cache = this.loadToolsCache();
    cache.tools = cache.tools.filter((t) => t.serverName !== serverName);
    delete cache.errors[serverName];
    this.saveToolsCache(cache);
    return true;
  }

  public getPublicServers(): Array<{
    name: string;
    transport: "stdio" | "http";
    target: string;
    disabled: boolean;
    toolCount: number;
    lastError?: string;
  }> {
    const cfg = this.loadConfig();
    const cache = this.loadToolsCache();
    return Object.entries(cfg.mcpServers).map(([name, entry]) => ({
      name,
      transport: entry.command ? "stdio" : "http",
      target: entry.command
        ? [entry.command, ...(entry.args || [])].join(" ").slice(0, 120)
        : String(entry.url || ""),
      disabled: Boolean(entry.disabled),
      toolCount: cache.tools.filter((t) => t.serverName === name).length,
      ...(cache.errors[name] ? { lastError: cache.errors[name] } : {}),
    }));
  }

  public loadToolsCache(): McpToolsCacheFile {
    try {
      if (fs.existsSync(this.cachePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.cachePath, "utf8"));
        return {
          v: 1,
          syncedAtMs: Number(parsed?.syncedAtMs || 0),
          tools: Array.isArray(parsed?.tools) ? parsed.tools : [],
          errors: parsed?.errors && typeof parsed.errors === "object" ? parsed.errors : {},
        };
      }
    } catch {}
    return { v: 1, syncedAtMs: 0, tools: [], errors: {} };
  }

  private saveToolsCache(cache: McpToolsCacheFile): void {
    const tmp = `${this.cachePath}.oms_${process.pid}_${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.cachePath);
  }

  public listCachedToolDescriptors(): GatewayToolDescriptor[] {
    const cache = this.loadToolsCache();
    return cache.tools.map((t) => ({
      toolId: t.toolId,
      name: `${t.serverName}/${t.toolName}`,
      source: "mcp_server",
      description: t.description,
      riskLevel: t.riskLevel,
      tags: t.tags,
      parametersHint: t.parametersHint,
    }));
  }

  private async callHttpMcp(
    entry: McpServerConfigEntry,
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = 15_000
  ): Promise<any> {
    const resp = await this.fetchImpl(entry.url!, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(entry.headers || {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Date.now(),
        method,
        ...(params ? { params } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const text = await resp.text();
    const parsed = parseRpcPayloadFromHttpBody(resp.headers.get("content-type") || "", text);
    if (!parsed) throw new Error("Empty MCP HTTP response");
    if (parsed.error) {
      throw new Error(parsed.error?.message || `MCP error ${parsed.error?.code ?? ""}`);
    }
    return parsed.result;
  }

  private getOrCreateStdioSession(serverName: string, entry: McpServerConfigEntry): StdioMcpSession {
    let sess = this.stdioSessions.get(serverName);
    if (!sess) {
      sess = new StdioMcpSession(serverName, entry, this.onLog);
      this.stdioSessions.set(serverName, sess);
    }
    return sess;
  }

  /**
   * Connects to all enabled servers in `mcp_config.json`, calls `tools/list`, and persists the discovered catalog.
   */
  public async syncAllServers(timeoutMs = 15_000): Promise<{
    ok: boolean;
    syncedServers: number;
    toolCount: number;
    errors: Record<string, string>;
    tools: DiscoveredMcpTool[];
  }> {
    const cfg = this.loadConfig();
    const discovered: DiscoveredMcpTool[] = [];
    const errors: Record<string, string> = {};
    let syncedServers = 0;

    for (const [serverName, entry] of Object.entries(cfg.mcpServers)) {
      if (entry.disabled) continue;
      try {
        let result: any;
        if (entry.command) {
          const sess = this.getOrCreateStdioSession(serverName, entry);
          result = await sess.request("tools/list", {}, timeoutMs);
        } else if (entry.url) {
          // Best-effort initialize (some stateless HTTP MCP endpoints allow direct tools/list)
          await this.callHttpMcp(
            entry,
            "initialize",
            {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: {},
              clientInfo: { name: "OneMoreStep-ChiefGateway", version: "5.6.0" },
            },
            Math.min(8000, timeoutMs)
          ).catch(() => {});
          result = await this.callHttpMcp(entry, "tools/list", {}, timeoutMs);
        }
        const rawTools = Array.isArray(result?.tools) ? result.tools : [];
        for (const rt of rawTools) {
          const toolName = String(rt?.name || "").trim();
          if (!toolName) continue;
          const description = String(rt?.description || `${serverName} MCP 工具 ${toolName}`).trim().slice(0, 260);
          const riskLevel = classifyMcpToolRisk(toolName, description, rt?.annotations);
          discovered.push({
            serverName,
            toolName,
            toolId: `mcp_srv:${serverName}:${toolName}`,
            description,
            riskLevel,
            parametersHint: summarizeInputSchema(rt?.inputSchema),
            tags: extractSearchTokens(`${serverName} ${toolName.replace(/[_-]/g, " ")} ${description}`).slice(0, 10),
          });
        }
        syncedServers += 1;
      } catch (err: any) {
        errors[serverName] = err?.message || String(err);
        this.onLog?.(`[mcp-sync] server "${serverName}" failed: ${errors[serverName]}`);
      }
    }

    this.saveToolsCache({
      v: 1,
      syncedAtMs: Date.now(),
      tools: discovered,
      errors,
    });
    return {
      ok: Object.keys(errors).length === 0 || discovered.length > 0,
      syncedServers,
      toolCount: discovered.length,
      errors,
      tools: discovered,
    };
  }

  public async invokeDiscoveredTool(
    toolId: string,
    args: Record<string, unknown> = {},
    timeoutMs = 20_000
  ): Promise<{ ok: boolean; spokenSummary: string; data?: Record<string, unknown>; error?: string }> {
    const m = /^mcp_srv:([^:]+):(.+)$/.exec(String(toolId || "").trim());
    if (!m) {
      return { ok: false, spokenSummary: `无效的 MCP 工具 ID：${toolId}`, error: "Invalid mcp_srv toolId" };
    }
    const serverName = m[1]!;
    const toolName = m[2]!;
    const cfg = this.loadConfig();
    const entry = cfg.mcpServers[serverName];
    if (!entry || entry.disabled) {
      return {
        ok: false,
        spokenSummary: `MCP 服务「${serverName}」未配置或已停用。`,
        error: `MCP server not available: ${serverName}`,
      };
    }

    const cleanArgs = { ...args };
    delete cleanArgs.confirmed;

    try {
      const result = entry.command
        ? await this.getOrCreateStdioSession(serverName, entry).request(
            "tools/call",
            { name: toolName, arguments: cleanArgs },
            timeoutMs
          )
        : await this.callHttpMcp(entry, "tools/call", { name: toolName, arguments: cleanArgs }, timeoutMs);

      const textParts: string[] = [];
      if (Array.isArray(result?.content)) {
        for (const item of result.content) {
          if (item?.type === "text" && typeof item.text === "string") {
            textParts.push(item.text);
          }
        }
      }
      const combined = textParts.join("\n").trim() || JSON.stringify(result ?? {}).slice(0, 1200);
      const isErr = Boolean(result?.isError);
      return {
        ok: !isErr,
        spokenSummary: combined.slice(0, 480),
        data: { serverName, toolName, result },
        ...(isErr ? { error: combined.slice(0, 240) } : {}),
      };
    } catch (err: any) {
      return {
        ok: false,
        spokenSummary: `调用 MCP「${serverName}/${toolName}」失败：${err?.message || err}`,
        error: err?.message || String(err),
      };
    }
  }
}
