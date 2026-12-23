import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { GatewayToolDescriptor } from "@oms/shared-protocol";
import { extractSearchTokens } from "../memory/mobile-memory-mirror.js";
import { McpClientManager } from "./mcp-client-manager.js";

const execFileAsync = promisify(execFile);

export interface GatewayCliAdapterConfig {
  toolId: string;
  name: string;
  description: string;
  command: string;
  argsTemplate?: string[];
  riskLevel?: "read_only" | "write_confirm";
  tags?: string[];
  parametersHint?: Record<string, string>;
}

export interface GatewayMcpToolConfig {
  toolId: string;
  name: string;
  description: string;
  endpointUrl: string; // HTTP JSON-RPC MCP endpoint
  mcpToolName: string;
  authHeader?: string;
  riskLevel?: "read_only" | "write_confirm";
  tags?: string[];
  parametersHint?: Record<string, string>;
}

export interface GatewayRegistryFile {
  v: number;
  cliAdapters?: GatewayCliAdapterConfig[];
  mcpTools?: GatewayMcpToolConfig[];
}

export interface SkillMcpGatewayHooks {
  skillsRootDir?: string;
  executeChiefTool?: (
    toolName: string,
    args: Record<string, unknown>
  ) => Promise<{ ok: boolean; spokenSummary: string; markdown?: string; data?: Record<string, unknown>; error?: string }>;
  dispatchMacAgent?: (params: {
    prompt: string;
    titleHint?: string;
    backend?: "codex" | "agy";
    workspacePath?: string;
  }) => Promise<{ ok: boolean; backend?: string; sessionId?: string; message?: string }>;
  invokeSkillOverride?: (
    skill: GatewayToolDescriptor,
    args: Record<string, unknown>
  ) => Promise<{ ok: boolean; spokenSummary: string; data?: Record<string, unknown> }>;
  httpFetch?: (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;
  onLog?: (msg: string) => void;
}

export interface GatewayInvokeResult {
  ok: boolean;
  toolId: string;
  source?: GatewayToolDescriptor["source"];
  requiresConfirmation?: boolean;
  spokenSummary: string;
  markdown?: string;
  data?: Record<string, unknown>;
  error?: string;
}

const BUILTIN_CHIEF_DESCRIPTORS: GatewayToolDescriptor[] = [
  {
    toolId: "chief:chief_hf_radar",
    name: "chief_hf_radar",
    source: "builtin_chief",
    description: "获取 HuggingFace 每日热门开源 AI 模型雷达（支持按 llm/vlm/audio/video/agent/code 赛道筛选）。",
    riskLevel: "read_only",
    tags: ["huggingface", "hf", "ai", "model", "模型", "雷达", "开源"],
    parametersHint: { refresh: "boolean", track: "all|llm|vlm|audio|video|agent|code", limit: "number" },
  },
  {
    toolId: "chief:chief_drive_radar",
    name: "chief_drive_radar",
    source: "builtin_chief",
    description: "读取 Google Drive 论文与调研目录生成今日新增速览或下一篇未读精读推荐。",
    riskLevel: "read_only",
    tags: ["drive", "google", "论文", "调研", "精读", "知识"],
    parametersHint: { next: "boolean", dryRun: "boolean" },
  },
  {
    toolId: "chief:chief_drive_search",
    name: "chief_drive_search",
    source: "builtin_chief",
    description: "按关键词检索 Google Drive 调研目录中的论文索引、每日简报和笔记。",
    riskLevel: "read_only",
    tags: ["drive", "论文", "搜索", "检索", "调研", "笔记"],
    parametersHint: { query: "string", limit: "number" },
  },
  {
    toolId: "chief:chief_prepare_meeting",
    name: "chief_prepare_meeting",
    source: "builtin_chief",
    description: "联动钉钉日程、往来邮件、Vault 知识库与待办为会议自动生成会前准备包。",
    riskLevel: "read_only",
    tags: ["会议", "会前", "准备", "提纲", "钉钉", "meeting"],
    parametersHint: { meetingQuery: "string", deepPrep: "boolean", pushToPhone: "boolean" },
  },
  {
    toolId: "chief:chief_daily_brief",
    name: "chief_daily_brief",
    source: "builtin_chief",
    description: "一键生成随身总管综合晨报/晚报，合并今日会议、重点邮件、待办与热门模型。",
    riskLevel: "read_only",
    tags: ["晨报", "晚报", "简报", "综合", "总管", "brief"],
    parametersHint: { refreshRadar: "boolean" },
  },
  {
    toolId: "chief:chief_heartbeat_run",
    name: "chief_heartbeat_run",
    source: "builtin_chief",
    description: "立即执行一次跨通道主动巡检（未回急件、逾期待办、未闭环承诺、Mac 任务异常）。",
    riskLevel: "read_only",
    tags: ["巡检", "heartbeat", "遗漏", "异常", "全局"],
    parametersHint: { emitCard: "boolean" },
  },
  {
    toolId: "chief:chief_commitment_action",
    name: "chief_commitment_action",
    source: "builtin_chief",
    description: "查看、标记完成、顺延、放弃或派 Mac 推进个人未闭环承诺。",
    riskLevel: "read_only",
    tags: ["承诺", "未闭环", "待办", "顺延", "完成", "commitment"],
    parametersHint: { action: "list|done|snooze|dismiss|dispatch", commitmentId: "string", snoozeHours: "number" },
  },
  {
    toolId: "chief:chief_journal_done",
    name: "chief_journal_done",
    source: "builtin_chief",
    description: "标记日历手账条目完成或顺延至明日/指定日期。",
    riskLevel: "read_only",
    tags: ["手账", "日历", "完成", "顺延", "journal"],
    parametersHint: { entryId: "string", done: "boolean", snoozeToTomorrow: "boolean" },
  },
  {
    toolId: "chief:chief_mail_action",
    name: "chief_mail_action",
    source: "builtin_chief",
    description: "执行邮件草稿起草、广告归档、标为已读或在确认后发送草稿。",
    riskLevel: "write_confirm",
    tags: ["邮件", "草稿", "回复", "归档", "发送", "mail"],
    parametersHint: { action: "draft_reply|send_draft|archive_noise|mark_read", mailId: "string", draftId: "string", confirmed: "boolean" },
  },
];

function parseSkillFrontmatter(rawHead: string, fallbackName: string): { name: string; description: string } {
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(rawHead);
  if (!fmMatch) {
    return { name: fallbackName, description: "" };
  }
  const body = fmMatch[1]!;
  let name = fallbackName;
  let description = "";
  const nameMatch = /^name:\s*(.+)$/m.exec(body);
  if (nameMatch) {
    name = nameMatch[1]!.trim().replace(/^["']|["']$/g, "");
  }
  const descMatch = /^description:\s*(.+)$/m.exec(body);
  if (descMatch) {
    description = descMatch[1]!.trim().replace(/^["']|["']$/g, "");
  }
  return { name: name || fallbackName, description: description.slice(0, 220) };
}

function inferSkillRiskLevel(name: string, description: string): GatewayToolDescriptor["riskLevel"] {
  const combined = `${name} ${description}`.toLowerCase();
  if (/(post-to-|payroll|send|publish|release|push|delete|发微博|发邮件|发工资|发布|推送|删除|打印)/.test(combined)) {
    return "write_confirm";
  }
  return "heavy_agent";
}

/**
 * v5.3 Mid-Brain Skill & MCP Routing Gateway.
 * Indexes built-in Chief tools, local Codex skills (`~/.codex/skills`), and user-configured
 * allowlisted CLI/MCP adapters into a unified searchable catalog for on-demand mobile discovery.
 */
export class SkillMcpGateway {
  public readonly mcpManager: McpClientManager;
  private readonly registryPath: string;
  private readonly skillsRootDir: string;
  private readonly hooks: SkillMcpGatewayHooks;
  private cachedSkills: { loadedAtMs: number; items: GatewayToolDescriptor[] } | null = null;

  constructor(homeDir: string, hooks: SkillMcpGatewayHooks = {}) {
    const chiefDir = path.join(path.resolve(homeDir), "chief");
    fs.mkdirSync(chiefDir, { recursive: true, mode: 0o700 });
    this.registryPath = path.join(chiefDir, "gateway-registry.json");
    this.skillsRootDir = hooks.skillsRootDir || path.join(os.homedir(), ".codex", "skills");
    this.hooks = hooks;
    this.mcpManager = new McpClientManager(homeDir, { onLog: hooks.onLog });
  }

  public dispose(): void {
    this.mcpManager.dispose();
  }

  private loadRegistryFile(): GatewayRegistryFile {
    try {
      if (fs.existsSync(this.registryPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.registryPath, "utf8"));
        return {
          v: 1,
          cliAdapters: Array.isArray(parsed?.cliAdapters) ? parsed.cliAdapters : [],
          mcpTools: Array.isArray(parsed?.mcpTools) ? parsed.mcpTools : [],
        };
      }
    } catch {}
    return { v: 1, cliAdapters: [], mcpTools: [] };
  }

  public getRegistryFile(): GatewayRegistryFile {
    return this.loadRegistryFile();
  }

  public saveRegistryFile(reg: GatewayRegistryFile): void {
    const tmp = `${this.registryPath}.oms_${process.pid}_${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, cliAdapters: reg.cliAdapters || [], mcpTools: reg.mcpTools || [] }, null, 2), {
      mode: 0o600,
    });
    fs.renameSync(tmp, this.registryPath);
  }

  public upsertMcpTool(input: GatewayMcpToolConfig): GatewayMcpToolConfig {
    const name = String(input.name || "").trim();
    const endpointUrl = String(input.endpointUrl || "").trim();
    const mcpToolName = String(input.mcpToolName || name).trim();
    if (!name || !endpointUrl || !mcpToolName) {
      throw new Error("MCP 工具名称、endpointUrl 与 mcpToolName 不能为空");
    }
    let parsed: URL;
    try {
      parsed = new URL(endpointUrl);
    } catch {
      throw new Error("endpointUrl 格式无效");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("endpointUrl 仅支持 http/https 协议");
    }
    const rawId = String(input.toolId || name)
      .trim()
      .replace(/^mcp:/, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "_");
    const entry: GatewayMcpToolConfig = {
      toolId: `mcp:${rawId}`,
      name,
      description: String(input.description || `MCP 工具 ${name}`).trim().slice(0, 260),
      endpointUrl: parsed.toString(),
      mcpToolName,
      authHeader: input.authHeader?.trim() || undefined,
      riskLevel: input.riskLevel === "write_confirm" ? "write_confirm" : "read_only",
      tags: Array.isArray(input.tags) ? input.tags.map((t) => String(t).trim()).filter(Boolean) : undefined,
      parametersHint: input.parametersHint,
    };
    const reg = this.loadRegistryFile();
    const list = (reg.mcpTools || []).filter((m) => (m.toolId.startsWith("mcp:") ? m.toolId : `mcp:${m.toolId}`) !== entry.toolId);
    list.push(entry);
    this.saveRegistryFile({ ...reg, mcpTools: list });
    return entry;
  }

  public upsertCliAdapter(input: GatewayCliAdapterConfig): GatewayCliAdapterConfig {
    const name = String(input.name || "").trim();
    const command = String(input.command || "").trim();
    if (!name || !command) {
      throw new Error("CLI 适配器名称与 command 不能为空");
    }
    const rawId = String(input.toolId || name)
      .trim()
      .replace(/^cli:/, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "_");
    const entry: GatewayCliAdapterConfig = {
      toolId: `cli:${rawId}`,
      name,
      description: String(input.description || `CLI 工具 ${name}`).trim().slice(0, 260),
      command,
      argsTemplate: Array.isArray(input.argsTemplate) ? input.argsTemplate.map((a) => String(a)) : [],
      riskLevel: input.riskLevel === "write_confirm" ? "write_confirm" : "read_only",
      tags: Array.isArray(input.tags) ? input.tags.map((t) => String(t).trim()).filter(Boolean) : undefined,
      parametersHint: input.parametersHint,
    };
    const reg = this.loadRegistryFile();
    const list = (reg.cliAdapters || []).filter((c) => (c.toolId.startsWith("cli:") ? c.toolId : `cli:${c.toolId}`) !== entry.toolId);
    list.push(entry);
    this.saveRegistryFile({ ...reg, cliAdapters: list });
    return entry;
  }

  public removeCustomTool(toolId: string): boolean {
    const clean = String(toolId || "").trim();
    if (!clean) return false;
    const reg = this.loadRegistryFile();
    const prevMcp = reg.mcpTools || [];
    const prevCli = reg.cliAdapters || [];
    const nextMcp = prevMcp.filter((m) => (m.toolId.startsWith("mcp:") ? m.toolId : `mcp:${m.toolId}`) !== clean && m.toolId !== clean);
    const nextCli = prevCli.filter((c) => (c.toolId.startsWith("cli:") ? c.toolId : `cli:${c.toolId}`) !== clean && c.toolId !== clean);
    if (nextMcp.length === prevMcp.length && nextCli.length === prevCli.length) {
      return false;
    }
    this.saveRegistryFile({ ...reg, mcpTools: nextMcp, cliAdapters: nextCli });
    return true;
  }

  private scanCodexSkills(nowMs = Date.now()): GatewayToolDescriptor[] {
    if (this.cachedSkills && nowMs - this.cachedSkills.loadedAtMs < 5 * 60_000) {
      return this.cachedSkills.items;
    }
    const out: GatewayToolDescriptor[] = [];
    try {
      if (!fs.existsSync(this.skillsRootDir)) {
        this.cachedSkills = { loadedAtMs: nowMs, items: [] };
        return [];
      }
      const entries = fs.readdirSync(this.skillsRootDir, { withFileTypes: true }).slice(0, 120);
      for (const ent of entries) {
        if (ent.name.startsWith(".") || ent.name.startsWith("@")) continue;
        const skillDir = path.join(this.skillsRootDir, ent.name);
        const skillMd = path.join(skillDir, "SKILL.md");
        if (!fs.existsSync(skillMd)) continue;
        try {
          const fd = fs.openSync(skillMd, "r");
          const buf = Buffer.alloc(1600);
          const n = fs.readSync(fd, buf, 0, buf.length, 0);
          fs.closeSync(fd);
          const head = buf.subarray(0, n).toString("utf8");
          const { name, description } = parseSkillFrontmatter(head, ent.name);
          const tags = extractSearchTokens(`${name.replace(/[-_]/g, " ")} ${description}`).slice(0, 10);
          out.push({
            toolId: `skill:${name}`,
            name,
            source: "codex_skill",
            description: description || `Mac 本地技能 ${name}`,
            riskLevel: inferSkillRiskLevel(name, description),
            tags,
            parametersHint: { prompt: "string (给该 Skill 的具体目标或输入内容)" },
            skillPath: skillMd,
          });
        } catch {}
      }
    } catch {}
    this.cachedSkills = { loadedAtMs: nowMs, items: out };
    return out;
  }

  public listAllTools(nowMs = Date.now()): GatewayToolDescriptor[] {
    const reg = this.loadRegistryFile();
    const cliItems: GatewayToolDescriptor[] = (reg.cliAdapters || []).map((c) => ({
      toolId: c.toolId.startsWith("cli:") ? c.toolId : `cli:${c.toolId}`,
      name: c.name,
      source: "cli_adapter",
      description: c.description,
      riskLevel: c.riskLevel || "read_only",
      tags: c.tags || extractSearchTokens(`${c.name} ${c.description}`),
      parametersHint: c.parametersHint,
    }));
    const mcpItems: GatewayToolDescriptor[] = (reg.mcpTools || []).map((m) => ({
      toolId: m.toolId.startsWith("mcp:") ? m.toolId : `mcp:${m.toolId}`,
      name: m.name,
      source: "mcp_server",
      description: m.description,
      riskLevel: m.riskLevel || "read_only",
      tags: m.tags || extractSearchTokens(`${m.name} ${m.description}`),
      parametersHint: m.parametersHint,
    }));
    const mcpDiscovered = this.mcpManager.listCachedToolDescriptors();
    const skills = this.scanCodexSkills(nowMs);
    return [...BUILTIN_CHIEF_DESCRIPTORS, ...mcpDiscovered, ...mcpItems, ...cliItems, ...skills];
  }

  public search(query: string, limit = 5): GatewayToolDescriptor[] {
    const clean = String(query || "").trim();
    const all = this.listAllTools();
    const maxN = Math.max(1, Math.min(12, Math.round(limit)));
    if (!clean) {
      return all.slice(0, maxN);
    }
    const qLower = clean.toLowerCase();
    const tokens = extractSearchTokens(clean);

    const scored: Array<{ item: GatewayToolDescriptor; score: number }> = [];
    for (const item of all) {
      let score = 0;
      const nameLow = item.name.toLowerCase();
      const idLow = item.toolId.toLowerCase();
      const descLow = item.description.toLowerCase();
      const tagsLow = item.tags.map((t) => t.toLowerCase());

      if (idLow === qLower || nameLow === qLower) score += 10;
      else if (nameLow.includes(qLower) || idLow.includes(qLower)) score += 6;
      if (descLow.includes(qLower)) score += 4;

      for (const tk of tokens) {
        if (tk.length < 1) continue;
        if (nameLow.includes(tk)) score += 3.0;
        if (tagsLow.some((t) => t === tk || t.includes(tk))) score += 2.2;
        if (descLow.includes(tk)) score += 1.4;
      }

      // Slight priority boost for directly executable read-only / builtin tools
      if (score > 0 && item.source === "builtin_chief") score += 0.4;
      if (score > 0) {
        scored.push({ item, score });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, maxN).map((s) => s.item);
  }

  public async invoke(
    rawToolId: string,
    args: Record<string, unknown> = {},
    opts?: { confirmed?: boolean }
  ): Promise<GatewayInvokeResult> {
    const needle = String(rawToolId || "").trim();
    if (!needle) {
      return { ok: false, toolId: "", spokenSummary: "请指定要调用的工具 ID。", error: "Missing toolId" };
    }
    const all = this.listAllTools();
    const tool =
      all.find((t) => t.toolId === needle || t.name === needle) ||
      all.find((t) => t.toolId.toLowerCase() === needle.toLowerCase() || t.name.toLowerCase() === needle.toLowerCase());

    if (!tool) {
      return {
        ok: false,
        toolId: needle,
        spokenSummary: `未在 Mac 网关目录中找到工具「${needle}」，请先用 mac_skill_search 检索可用能力。`,
        error: `Gateway tool not found: ${needle}`,
      };
    }

    // Safety hard-line: write_confirm requires explicit user confirmation
    const isConfirmed = opts?.confirmed === true || args.confirmed === true;
    if (tool.riskLevel === "write_confirm" && !isConfirmed) {
      // Allow safe sub-actions of chief_mail_action (draft_reply, archive_noise, mark_read) without send confirmation
      const safeMailSubAction =
        tool.name === "chief_mail_action" &&
        ["draft_reply", "archive_noise", "mark_read"].includes(String(args.action || "").toLowerCase());
      if (!safeMailSubAction) {
        return {
          ok: false,
          toolId: tool.toolId,
          source: tool.source,
          requiresConfirmation: true,
          spokenSummary: `工具「${tool.name}」涉及对外写入或高影响操作，需你明确确认后再执行（confirmed=true）。`,
          error: "confirmation_required",
        };
      }
    }

    // 1. Built-in Chief Tool
    if (tool.source === "builtin_chief") {
      if (!this.hooks.executeChiefTool) {
        return { ok: false, toolId: tool.toolId, source: tool.source, spokenSummary: "未挂载 Chief 执行器", error: "executeChiefTool_missing" };
      }
      const res = await this.hooks.executeChiefTool(tool.name, args);
      return {
        ok: res.ok,
        toolId: tool.toolId,
        source: tool.source,
        spokenSummary: res.spokenSummary,
        markdown: res.markdown,
        data: res.data,
        error: res.error,
      };
    }

    // 2. Allowlisted CLI Adapter (execFile only — zero shell interpolation!)
    if (tool.source === "cli_adapter") {
      const reg = this.loadRegistryFile();
      const cfg = (reg.cliAdapters || []).find(
        (c) => c.toolId === tool.toolId || `cli:${c.toolId}` === tool.toolId || c.name === tool.name
      );
      if (!cfg) {
        return { ok: false, toolId: tool.toolId, source: tool.source, spokenSummary: "CLI 适配器配置缺失", error: "cli_config_missing" };
      }
      const resolvedArgs = (cfg.argsTemplate || []).map((tpl) =>
        tpl.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(args[k] ?? ""))
      );
      try {
        const { stdout, stderr } = await execFileAsync(cfg.command, resolvedArgs, {
          timeout: 15_000,
          maxBuffer: 256 * 1024,
        });
        const out = String(stdout || stderr || "").trim().slice(0, 3500);
        return {
          ok: true,
          toolId: tool.toolId,
          source: tool.source,
          spokenSummary: out ? `已执行「${tool.name}」：${out.slice(0, 180)}` : `已执行「${tool.name}」（无输出）。`,
          markdown: out,
          data: { stdout: out },
        };
      } catch (err: any) {
        const msg = err?.message || String(err);
        return {
          ok: false,
          toolId: tool.toolId,
          source: tool.source,
          spokenSummary: `执行 CLI 工具「${tool.name}」失败：${msg.slice(0, 120)}`,
          error: msg,
        };
      }
    }

    // 3a. Standard MCP Server discovered tool (`mcp_srv:<server>:<tool>`)
    if (tool.toolId.startsWith("mcp_srv:")) {
      const res = await this.mcpManager.invokeDiscoveredTool(tool.toolId, args);
      return {
        ok: res.ok,
        toolId: tool.toolId,
        source: "mcp_server",
        spokenSummary: res.spokenSummary,
        markdown: res.spokenSummary,
        data: res.data,
        ...(res.error ? { error: res.error } : {}),
      };
    }

    // 3b. Registered HTTP JSON-RPC MCP Tool
    if (tool.source === "mcp_server") {
      const reg = this.loadRegistryFile();
      const cfg = (reg.mcpTools || []).find(
        (m) => m.toolId === tool.toolId || `mcp:${m.toolId}` === tool.toolId || m.name === tool.name
      );
      if (!cfg) {
        return { ok: false, toolId: tool.toolId, source: tool.source, spokenSummary: "MCP 配置缺失", error: "mcp_config_missing" };
      }
      const fetcher =
        this.hooks.httpFetch ||
        (async (u: string, init: RequestInit) => {
          const resp = await fetch(u, init);
          return { ok: resp.ok, status: resp.status, json: () => resp.json() };
        });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (cfg.authHeader) headers.Authorization = cfg.authHeader;
        const resp = await fetcher(cfg.endpointUrl, {
          method: "POST",
          headers,
          signal: controller.signal,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: `oms_gw_${Date.now()}`,
            method: "tools/call",
            params: { name: cfg.mcpToolName, arguments: args },
          }),
        });
        if (!resp.ok) {
          return {
            ok: false,
            toolId: tool.toolId,
            source: tool.source,
            spokenSummary: `MCP 服务返回 HTTP ${resp.status}`,
            error: `HTTP ${resp.status}`,
          };
        }
        const json = await resp.json();
        if (json?.error) {
          return {
            ok: false,
            toolId: tool.toolId,
            source: tool.source,
            spokenSummary: `MCP 调用报错：${json.error.message || "unknown"}`,
            error: json.error.message || "mcp_error",
          };
        }
        const contentText = Array.isArray(json?.result?.content)
          ? json.result.content.map((c: any) => c?.text || "").filter(Boolean).join("\n")
          : typeof json?.result === "string"
            ? json.result
            : JSON.stringify(json?.result ?? {}).slice(0, 2000);
        return {
          ok: true,
          toolId: tool.toolId,
          source: tool.source,
          spokenSummary: contentText ? contentText.slice(0, 220) : `已调用 MCP 工具「${tool.name}」。`,
          markdown: contentText,
          data: { result: json?.result },
        };
      } catch (err: any) {
        return {
          ok: false,
          toolId: tool.toolId,
          source: tool.source,
          spokenSummary: `MCP 工具「${tool.name}」调用超时或不可达`,
          error: err?.message || String(err),
        };
      } finally {
        clearTimeout(timer);
      }
    }

    // 4. Local Codex Skill -> delegate cleanly to Mac Agent with exact SKILL.md instruction path
    if (this.hooks.invokeSkillOverride) {
      const res = await this.hooks.invokeSkillOverride(tool, args);
      return {
        ok: res.ok,
        toolId: tool.toolId,
        source: tool.source,
        spokenSummary: res.spokenSummary,
        data: res.data,
      };
    }

    if (!this.hooks.dispatchMacAgent) {
      return {
        ok: false,
        toolId: tool.toolId,
        source: tool.source,
        spokenSummary: `已找到技能「${tool.name}」，但当前未配置 Mac 智能体派单通道。`,
        error: "dispatchMacAgent_missing",
      };
    }

    const userPrompt = String(args.prompt || args.input || args.query || "").trim() || `请按技能说明执行 ${tool.name}`;
    const fullPrompt = [
      `请先阅读并遵循本机技能说明文件 \`${tool.skillPath}\`（技能名：${tool.name}），然后完成以下用户需求：`,
      userPrompt,
      Object.keys(args).length > 0 ? `\n附加参数 JSON：${JSON.stringify(args).slice(0, 800)}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const dispatched = await this.hooks.dispatchMacAgent({
      prompt: fullPrompt,
      titleHint: `Skill: ${tool.name}`.slice(0, 40),
    });
    return {
      ok: dispatched.ok,
      toolId: tool.toolId,
      source: tool.source,
      spokenSummary: dispatched.ok
        ? `已调用 Mac 技能「${tool.name}」（通过 ${dispatched.backend || "Mac Agent"} 执行），完成后会自动回报给你。`
        : `调用技能「${tool.name}」失败：${dispatched.message || "请检查 Mac 状态"}`,
      data: { skillPath: tool.skillPath, ...dispatched },
      ...(dispatched.ok ? {} : { error: dispatched.message }),
    };
  }
}
