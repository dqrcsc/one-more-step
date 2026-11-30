import fs from "node:fs";
import path from "node:path";
import type {
  AgentBackendType,
  AgentCategoryRule,
  AgentProjectBinding,
  AgentRoutingPolicy,
  AgentTaskCategory,
  QuotaFallbackMode,
} from "@oms/shared-protocol";

const ALL_BACKENDS: AgentBackendType[] = ["agy", "codex", "workbuddy", "opencode"];
const ALL_CATEGORIES: AgentTaskCategory[] = [
  "oms_self_heal",
  "coding_core",
  "coding_parallel_review",
  "office_collab",
  "general",
];

export function normalizeRoutingBackend(raw: unknown, fallback: AgentBackendType = "agy"): AgentBackendType {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "agy" || s === "antigravity") return "agy";
  if (s === "codex" || s === "chatgpt") return "codex";
  if (s === "workbuddy" || s === "codebuddy") return "workbuddy";
  if (s === "opencode") return "opencode";
  return fallback;
}

export function normalizeTaskCategory(raw: unknown): AgentTaskCategory {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "oms_self_heal" || s === "oms_self_evolution" || s === "self_heal") return "oms_self_heal";
  if (s === "coding_core" || s === "coding" || s === "engineering") return "coding_core";
  if (s === "coding_parallel_review" || s === "review" || s === "code_review" || s === "parallel") {
    return "coding_parallel_review";
  }
  if (s === "office_collab" || s === "office" || s === "dingtalk" || s === "collab") {
    return "office_collab";
  }
  return "general";
}

export function normalizeQuotaFallbackMode(raw: unknown): QuotaFallbackMode {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "auto") return "auto";
  if (s === "off") return "off";
  return "ask_before_fallback";
}

export function createDefaultAgentRoutingPolicy(nowMs = Date.now()): AgentRoutingPolicy {
  return {
    version: 1,
    defaultBackend: "agy",
    enabledBackends: ["agy", "codex", "workbuddy", "opencode"],
    quotaFallbackMode: "ask_before_fallback",
    lowQuotaThresholdPercent: 10,
    categoryRules: {
      oms_self_heal: { primary: "agy", fallback: "codex", strictPin: true },
      coding_core: { primary: "agy", fallback: "codex", strictPin: false },
      coding_parallel_review: { primary: "codex", fallback: "agy", strictPin: false },
      office_collab: { primary: "workbuddy", fallback: "agy", strictPin: false },
      general: { primary: "agy", fallback: "codex", strictPin: false },
    },
    projectBindings: [
      {
        projectKey: "one_more_step",
        aliases: ["oms", "青简", "咫尺", "onemorestep", "one_more_step"],
        backend: "agy",
        strictPin: true,
        note: "OMS 自身问题诊断修复与自我进化固定派发给 Antigravity",
      },
    ],
    updatedAtMs: nowMs,
  };
}

export function sanitizeAgentRoutingPolicy(raw: unknown, nowMs = Date.now()): AgentRoutingPolicy {
  const defaults = createDefaultAgentRoutingPolicy(nowMs);
  if (!raw || typeof raw !== "object") return defaults;
  const obj = raw as Record<string, unknown>;

  const defaultBackend = normalizeRoutingBackend(obj.defaultBackend, defaults.defaultBackend);

  const rawEnabled = Array.isArray(obj.enabledBackends)
    ? obj.enabledBackends.map((b) => normalizeRoutingBackend(b, defaultBackend))
    : defaults.enabledBackends;
  const enabledBackends = Array.from(new Set(rawEnabled)).filter((b) => ALL_BACKENDS.includes(b));
  if (enabledBackends.length === 0) enabledBackends.push("agy", "codex", "workbuddy", "opencode");
  if (!enabledBackends.includes(defaultBackend)) enabledBackends.unshift(defaultBackend);

  const quotaFallbackMode = normalizeQuotaFallbackMode(obj.quotaFallbackMode);
  const rawThreshold = Number(obj.lowQuotaThresholdPercent);
  const lowQuotaThresholdPercent = Number.isFinite(rawThreshold)
    ? Math.max(1, Math.min(50, Math.round(rawThreshold)))
    : defaults.lowQuotaThresholdPercent;

  const rawCategories =
    obj.categoryRules && typeof obj.categoryRules === "object"
      ? (obj.categoryRules as Record<string, unknown>)
      : {};
  const categoryRules = {} as Record<AgentTaskCategory, AgentCategoryRule>;
  for (const cat of ALL_CATEGORIES) {
    const defRule = defaults.categoryRules[cat];
    const incoming = rawCategories[cat];
    if (incoming && typeof incoming === "object") {
      const r = incoming as Record<string, unknown>;
      const primary = normalizeRoutingBackend(r.primary, defRule.primary);
      const fallback =
        r.fallback !== undefined && String(r.fallback).trim()
          ? normalizeRoutingBackend(r.fallback, defRule.fallback || "codex")
          : defRule.fallback;
      const strictPin = typeof r.strictPin === "boolean" ? r.strictPin : defRule.strictPin;
      categoryRules[cat] = {
        primary,
        ...(fallback && fallback !== primary ? { fallback } : {}),
        strictPin,
      };
    } else {
      categoryRules[cat] = { ...defRule };
    }
  }

  const bindingsMap = new Map<string, AgentProjectBinding>();
  const rawBindings = Array.isArray(obj.projectBindings)
    ? obj.projectBindings
    : defaults.projectBindings;
  for (const item of rawBindings) {
    if (!item || typeof item !== "object") continue;
    const b = item as Record<string, unknown>;
    const projectKey = String(b.projectKey || "").trim();
    if (!projectKey) continue;
    const normKey = projectKey.toLowerCase();
    const aliases = Array.from(
      new Set(
        (Array.isArray(b.aliases) ? b.aliases : [])
          .map((a) => String(a || "").trim())
          .filter(Boolean)
      )
    ).slice(0, 16);
    const backend = normalizeRoutingBackend(b.backend, defaultBackend);
    const strictPin = typeof b.strictPin === "boolean" ? b.strictPin : false;
    const note = typeof b.note === "string" && b.note.trim() ? b.note.trim().slice(0, 160) : undefined;
    bindingsMap.set(normKey, {
      projectKey,
      aliases,
      backend,
      strictPin,
      ...(note ? { note } : {}),
    });
  }

  const updatedAtMs =
    Number.isFinite(Number(obj.updatedAtMs)) && Number(obj.updatedAtMs) > 0
      ? Math.floor(Number(obj.updatedAtMs))
      : nowMs;

  return {
    version: 1,
    defaultBackend,
    enabledBackends,
    quotaFallbackMode,
    lowQuotaThresholdPercent,
    categoryRules,
    projectBindings: Array.from(bindingsMap.values()).slice(0, 48),
    updatedAtMs,
  };
}

/**
 * Canonical Mac-side store for `~/.one_more_step/routing_policy.json`.
 */
export class AgentRoutingPolicyStore {
  public readonly policyPath: string;

  constructor(omsHomeDir: string) {
    fs.mkdirSync(omsHomeDir, { recursive: true, mode: 0o700 });
    this.policyPath = path.join(omsHomeDir, "routing_policy.json");
  }

  public getPolicy(): AgentRoutingPolicy {
    try {
      if (fs.existsSync(this.policyPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.policyPath, "utf8"));
        return sanitizeAgentRoutingPolicy(parsed);
      }
    } catch {
      // fall through to default bootstrap
    }
    const defaults = createDefaultAgentRoutingPolicy();
    try {
      this.writeAtomic(defaults);
    } catch {
      // non-fatal on read-only path
    }
    return defaults;
  }

  public savePolicy(incoming: unknown): AgentRoutingPolicy {
    const now = Date.now();
    const sanitized = sanitizeAgentRoutingPolicy(
      { ...(incoming && typeof incoming === "object" ? (incoming as Record<string, unknown>) : {}), updatedAtMs: now },
      now
    );
    this.writeAtomic(sanitized);
    return sanitized;
  }

  public setDefaultBackend(backend: AgentBackendType): AgentRoutingPolicy {
    const cur = this.getPolicy();
    return this.savePolicy({ ...cur, defaultBackend: normalizeRoutingBackend(backend, cur.defaultBackend) });
  }

  public setCategoryRule(
    category: AgentTaskCategory,
    primary: AgentBackendType,
    fallback?: AgentBackendType,
    strictPin?: boolean
  ): AgentRoutingPolicy {
    const cur = this.getPolicy();
    const cat = normalizeTaskCategory(category);
    const prev = cur.categoryRules[cat];
    return this.savePolicy({
      ...cur,
      categoryRules: {
        ...cur.categoryRules,
        [cat]: {
          primary: normalizeRoutingBackend(primary, prev.primary),
          fallback: fallback !== undefined ? normalizeRoutingBackend(fallback, prev.fallback || "codex") : prev.fallback,
          strictPin: strictPin !== undefined ? strictPin : prev.strictPin,
        },
      },
    });
  }

  public bindProject(binding: {
    projectKey: string;
    backend: AgentBackendType;
    aliases?: string[];
    strictPin?: boolean;
    note?: string;
  }): AgentRoutingPolicy {
    const cur = this.getPolicy();
    const key = String(binding.projectKey || "").trim();
    if (!key) throw new Error("projectKey is required");
    const normKey = key.toLowerCase();
    const filtered = cur.projectBindings.filter((b) => b.projectKey.toLowerCase() !== normKey);
    const prev = cur.projectBindings.find((b) => b.projectKey.toLowerCase() === normKey);
    const nextBinding: AgentProjectBinding = {
      projectKey: key,
      aliases: binding.aliases ?? prev?.aliases ?? [],
      backend: normalizeRoutingBackend(binding.backend, cur.defaultBackend),
      strictPin: binding.strictPin ?? prev?.strictPin ?? false,
      ...(binding.note !== undefined ? { note: binding.note } : prev?.note ? { note: prev.note } : {}),
    };
    return this.savePolicy({
      ...cur,
      projectBindings: [nextBinding, ...filtered],
    });
  }

  public unbindProject(projectKey: string): AgentRoutingPolicy {
    const cur = this.getPolicy();
    const normKey = String(projectKey || "").trim().toLowerCase();
    return this.savePolicy({
      ...cur,
      projectBindings: cur.projectBindings.filter((b) => b.projectKey.toLowerCase() !== normKey),
    });
  }

  private writeAtomic(policy: AgentRoutingPolicy): void {
    const tmp = `${this.policyPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(policy, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.policyPath);
  }
}
