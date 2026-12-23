import fs from "node:fs";
import path from "node:path";

export type MacLlmMode = "text" | "json";

export interface MacLlmProviderConfig {
  kind: "openai" | "gemini";
  name: "openai" | "deepseek" | "gemini";
  baseUrl: string;
  apiKey: string;
  model: string;
  embeddingModel?: string;
}

export interface MacLlmGenerateOptions {
  prompt: string;
  systemPrompt?: string;
  mode?: MacLlmMode;
  caller?: string;
  temperature?: number;
  timeoutMs?: number;
}

export interface MacLlmUsageEvent {
  caller: string;
  provider: string;
  model: string;
  mode: MacLlmMode | "embedding";
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  ok: boolean;
  error?: string;
  createdAtMs: number;
}

export type MacLlmStringInvoker = (prompt: string) => Promise<string | null>;

function parseDotEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const out: Record<string, string> = {};
  try {
    for (const rawLine of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim();
      let v = line.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (k) out[k] = v;
    }
  } catch {}
  return out;
}

/**
 * Resolves configured fast LLM & embedding providers from `~/.one_more_step/wechat/.env` + `process.env`.
 */
export function resolveMacLlmProviders(
  homeDir: string,
  envOverride?: Record<string, string | undefined>
): MacLlmProviderConfig[] {
  const wechatEnv = parseDotEnvFile(path.join(homeDir, "wechat", ".env"));
  const env: Record<string, string | undefined> = { ...wechatEnv, ...process.env, ...envOverride };
  const providers: MacLlmProviderConfig[] = [];

  const openaiKey = env.OPENAI_API_KEY?.trim();
  if (openaiKey) {
    providers.push({
      kind: "openai",
      name: "openai",
      baseUrl: (env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/+$/, ""),
      apiKey: openaiKey,
      model: env.OPENAI_FAST_MODEL?.trim() || "gpt-4o-mini",
      embeddingModel: env.OPENAI_EMBEDDING_MODEL?.trim() || "text-embedding-3-small",
    });
  }

  const deepseekKey = env.DEEPSEEK_API_KEY?.trim();
  if (deepseekKey) {
    providers.push({
      kind: "openai",
      name: "deepseek",
      baseUrl: (env.DEEPSEEK_BASE_URL?.trim() || "https://api.deepseek.com/v1").replace(/\/+$/, ""),
      apiKey: deepseekKey,
      model: env.DEEPSEEK_MODEL?.trim() || "deepseek-chat",
    });
  }

  const geminiKey = (env.GEMINI_API_KEY || env.GOOGLE_API_KEY)?.trim();
  if (geminiKey) {
    providers.push({
      kind: "gemini",
      name: "gemini",
      baseUrl: (env.GEMINI_BASE_URL?.trim() || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, ""),
      apiKey: geminiKey,
      model: env.GEMINI_FAST_MODEL?.trim() || "gemini-2.5-flash",
      embeddingModel: env.GEMINI_EMBEDDING_MODEL?.trim() || "gemini-embedding-001",
    });
  }

  return providers;
}

/**
 * Rough per-1M-token pricing estimator in USD for local audit telemetry.
 */
export function estimateLlmCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number
): number {
  const m = String(model || "").toLowerCase();
  let inPer1M = 0.15;
  let outPer1M = 0.6;
  if (m.includes("embedding-3-small") || m.includes("text-embedding-004") || m.includes("gemini-embedding-001")) {
    inPer1M = 0.02;
    outPer1M = 0;
  } else if (m.includes("embedding-3-large")) {
    inPer1M = 0.13;
    outPer1M = 0;
  } else if (m.includes("deepseek")) {
    inPer1M = 0.27;
    outPer1M = 1.1;
  } else if (m.includes("gemini-2.5-flash") || m.includes("gemini-2.0-flash")) {
    inPer1M = 0.15;
    outPer1M = 0.6;
  } else if (m.includes("gemini-2.5-pro")) {
    inPer1M = 1.25;
    outPer1M = 10.0;
  } else if (m.includes("gpt-4o-mini") || m.includes("gpt-4.1-mini") || m.includes("gpt-5-mini")) {
    inPer1M = 0.15;
    outPer1M = 0.6;
  } else if (m.includes("gpt-4o") || m.includes("gpt-4.1")) {
    inPer1M = 2.5;
    outPer1M = 10.0;
  }
  const usd = (Math.max(0, inputTokens) * inPer1M + Math.max(0, outputTokens) * outPer1M) / 1_000_000;
  return Number(usd.toFixed(6));
}

function approxTokens(text: string): number {
  const len = String(text || "").length;
  return Math.max(1, Math.ceil(len / 3));
}

export interface MacLlmClientOptions {
  homeDir: string;
  providersResolver?: () => MacLlmProviderConfig[];
  fetchImpl?: typeof fetch;
  onUsage?: (evt: MacLlmUsageEvent) => void;
  onLog?: (msg: string) => void;
}

/**
 * v5.4 Unified Mac LLM & Embedding Client.
 * Decouples plain-text/Markdown generation (`generateText`) from strict JSON extraction (`generateJson`),
 * provides real vector embeddings (`embedTexts`) for `EntityMemoryIndex`, and meters all calls to `ChiefAuditLedger`.
 */
export class MacLlmClient {
  private readonly homeDir: string;
  private readonly providersResolver: () => MacLlmProviderConfig[];
  private readonly fetchImpl: typeof fetch;
  private readonly onUsage?: (evt: MacLlmUsageEvent) => void;
  private readonly onLog?: (msg: string) => void;

  constructor(opts: MacLlmClientOptions) {
    this.homeDir = path.resolve(opts.homeDir);
    this.providersResolver = opts.providersResolver || (() => resolveMacLlmProviders(this.homeDir));
    this.fetchImpl = opts.fetchImpl || fetch;
    this.onUsage = opts.onUsage;
    this.onLog = opts.onLog;
  }

  public getConfiguredProviders(): MacLlmProviderConfig[] {
    return this.providersResolver();
  }

  public async generate(opts: MacLlmGenerateOptions): Promise<string | null> {
    const mode: MacLlmMode = opts.mode || "text";
    const caller = opts.caller || "mac_llm";
    const timeoutMs = Math.max(3000, Math.min(60_000, opts.timeoutMs ?? 20_000));
    const temperature = opts.temperature ?? (mode === "json" ? 0.1 : 0.35);
    const defaultSystem =
      mode === "json"
        ? "你是用户的私人首席参谋，严格按照指令输出合法 JSON 对象，不要包含 Markdown 代码块。"
        : "你是用户的私人首席参谋，请用简洁、清晰、直接可行动的中文回应，严格遵守格式要求。";
    const systemPrompt = (opts.systemPrompt || defaultSystem).trim();
    const providers = this.providersResolver();

    for (const p of providers) {
      const startedAt = Date.now();
      try {
        if (p.kind === "openai") {
          const payload: Record<string, unknown> = {
            model: p.model,
            temperature,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: opts.prompt },
            ],
          };
          if (mode === "json") {
            payload.response_format = { type: "json_object" };
          }
          const resp = await this.fetchImpl(`${p.baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${p.apiKey}`,
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(timeoutMs),
          });
          const latencyMs = Date.now() - startedAt;
          if (!resp.ok) {
            const errTxt = await resp.text().catch(() => `HTTP ${resp.status}`);
            this.emitUsage({
              caller,
              provider: p.name,
              model: p.model,
              mode,
              inputTokens: approxTokens(systemPrompt + opts.prompt),
              outputTokens: 0,
              estimatedCostUsd: 0,
              latencyMs,
              ok: false,
              error: `HTTP ${resp.status}: ${errTxt.slice(0, 120)}`,
              createdAtMs: Date.now(),
            });
            continue;
          }
          const data = (await resp.json()) as any;
          const content = data?.choices?.[0]?.message?.content;
          if (typeof content === "string" && content.trim()) {
            const inputTokens = Number(data?.usage?.prompt_tokens) || approxTokens(systemPrompt + opts.prompt);
            const outputTokens = Number(data?.usage?.completion_tokens) || approxTokens(content);
            this.emitUsage({
              caller,
              provider: p.name,
              model: p.model,
              mode,
              inputTokens,
              outputTokens,
              estimatedCostUsd: estimateLlmCostUsd(p.model, inputTokens, outputTokens),
              latencyMs,
              ok: true,
              createdAtMs: Date.now(),
            });
            return content.trim();
          }
        } else {
          const generationConfig: Record<string, unknown> = { temperature };
          if (mode === "json") {
            generationConfig.responseMimeType = "application/json";
          }
          const resp = await this.fetchImpl(
            `${p.baseUrl}/models/${encodeURIComponent(p.model)}:generateContent?key=${encodeURIComponent(p.apiKey)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: systemPrompt }] },
                contents: [{ role: "user", parts: [{ text: opts.prompt }] }],
                generationConfig,
              }),
              signal: AbortSignal.timeout(timeoutMs),
            }
          );
          const latencyMs = Date.now() - startedAt;
          if (!resp.ok) {
            const errTxt = await resp.text().catch(() => `HTTP ${resp.status}`);
            this.emitUsage({
              caller,
              provider: p.name,
              model: p.model,
              mode,
              inputTokens: approxTokens(systemPrompt + opts.prompt),
              outputTokens: 0,
              estimatedCostUsd: 0,
              latencyMs,
              ok: false,
              error: `HTTP ${resp.status}: ${errTxt.slice(0, 120)}`,
              createdAtMs: Date.now(),
            });
            continue;
          }
          const data = (await resp.json()) as any;
          const content = data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (typeof content === "string" && content.trim()) {
            const inputTokens =
              Number(data?.usageMetadata?.promptTokenCount) || approxTokens(systemPrompt + opts.prompt);
            const outputTokens =
              Number(data?.usageMetadata?.candidatesTokenCount) || approxTokens(content);
            this.emitUsage({
              caller,
              provider: p.name,
              model: p.model,
              mode,
              inputTokens,
              outputTokens,
              estimatedCostUsd: estimateLlmCostUsd(p.model, inputTokens, outputTokens),
              latencyMs,
              ok: true,
              createdAtMs: Date.now(),
            });
            return content.trim();
          }
        }
      } catch (err) {
        this.emitUsage({
          caller,
          provider: p.name,
          model: p.model,
          mode,
          inputTokens: approxTokens(opts.prompt),
          outputTokens: 0,
          estimatedCostUsd: 0,
          latencyMs: Date.now() - startedAt,
          ok: false,
          error: err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120),
          createdAtMs: Date.now(),
        });
      }
    }
    return null;
  }

  public generateText(
    prompt: string,
    opts?: Omit<MacLlmGenerateOptions, "prompt" | "mode">
  ): Promise<string | null> {
    return this.generate({ ...opts, prompt, mode: "text" });
  }

  public generateJson(
    prompt: string,
    opts?: Omit<MacLlmGenerateOptions, "prompt" | "mode">
  ): Promise<string | null> {
    return this.generate({ ...opts, prompt, mode: "json" });
  }

  public createTextInvoker(caller: string, systemPrompt?: string): MacLlmStringInvoker {
    return (prompt: string) => this.generateText(prompt, { caller, systemPrompt });
  }

  public createJsonInvoker(caller: string, systemPrompt?: string): MacLlmStringInvoker {
    return (prompt: string) => this.generateJson(prompt, { caller, systemPrompt });
  }

  /**
   * Computes dense vector embeddings for semantic entity/memory search.
   * Prefers OpenAI `text-embedding-3-small` or Gemini `gemini-embedding-001` when configured.
   */
  public async embedTexts(
    texts: string[],
    opts?: { caller?: string; timeoutMs?: number }
  ): Promise<number[][]> {
    const cleaned = texts.map((t) => String(t || "").trim().slice(0, 2000)).filter(Boolean);
    if (cleaned.length === 0) return [];
    const caller = opts?.caller || "entity_embed";
    const timeoutMs = Math.max(3000, Math.min(30_000, opts?.timeoutMs ?? 12_000));
    const providers = this.providersResolver().filter((p) => Boolean(p.embeddingModel));

    for (const p of providers) {
      const model = p.embeddingModel!;
      const startedAt = Date.now();
      try {
        if (p.kind === "openai") {
          const resp = await this.fetchImpl(`${p.baseUrl}/embeddings`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${p.apiKey}`,
            },
            body: JSON.stringify({
              model,
              input: cleaned,
            }),
            signal: AbortSignal.timeout(timeoutMs),
          });
          const latencyMs = Date.now() - startedAt;
          if (!resp.ok) {
            this.emitUsage({
              caller,
              provider: p.name,
              model,
              mode: "embedding",
              inputTokens: approxTokens(cleaned.join(" ")),
              outputTokens: 0,
              estimatedCostUsd: 0,
              latencyMs,
              ok: false,
              error: `HTTP ${resp.status}`,
              createdAtMs: Date.now(),
            });
            continue;
          }
          const data = (await resp.json()) as any;
          const rows = Array.isArray(data?.data) ? data.data : [];
          rows.sort((a: any, b: any) => Number(a?.index ?? 0) - Number(b?.index ?? 0));
          const vectors: number[][] = rows
            .map((r: any) => (Array.isArray(r?.embedding) ? r.embedding.map(Number) : []))
            .filter((v: number[]) => v.length > 0);
          if (vectors.length === cleaned.length) {
            const inputTokens = Number(data?.usage?.prompt_tokens) || approxTokens(cleaned.join(" "));
            this.emitUsage({
              caller,
              provider: p.name,
              model,
              mode: "embedding",
              inputTokens,
              outputTokens: 0,
              estimatedCostUsd: estimateLlmCostUsd(model, inputTokens, 0),
              latencyMs,
              ok: true,
              createdAtMs: Date.now(),
            });
            return vectors;
          }
        } else {
          const fullModel = model.startsWith("models/") ? model : `models/${model}`;
          const resp = await this.fetchImpl(
            `${p.baseUrl}/${fullModel}:batchEmbedContents?key=${encodeURIComponent(p.apiKey)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                requests: cleaned.map((text) => ({
                  model: fullModel,
                  content: { parts: [{ text }] },
                })),
              }),
              signal: AbortSignal.timeout(timeoutMs),
            }
          );
          const latencyMs = Date.now() - startedAt;
          if (!resp.ok) {
            this.emitUsage({
              caller,
              provider: p.name,
              model,
              mode: "embedding",
              inputTokens: approxTokens(cleaned.join(" ")),
              outputTokens: 0,
              estimatedCostUsd: 0,
              latencyMs,
              ok: false,
              error: `HTTP ${resp.status}`,
              createdAtMs: Date.now(),
            });
            continue;
          }
          const data = (await resp.json()) as any;
          const embeds = Array.isArray(data?.embeddings) ? data.embeddings : [];
          const vectors: number[][] = embeds
            .map((e: any) => (Array.isArray(e?.values) ? e.values.map(Number) : []))
            .filter((v: number[]) => v.length > 0);
          if (vectors.length === cleaned.length) {
            const inputTokens = approxTokens(cleaned.join(" "));
            this.emitUsage({
              caller,
              provider: p.name,
              model,
              mode: "embedding",
              inputTokens,
              outputTokens: 0,
              estimatedCostUsd: estimateLlmCostUsd(model, inputTokens, 0),
              latencyMs,
              ok: true,
              createdAtMs: Date.now(),
            });
            return vectors;
          }
        }
      } catch (err) {
        this.emitUsage({
          caller,
          provider: p.name,
          model,
          mode: "embedding",
          inputTokens: approxTokens(cleaned.join(" ")),
          outputTokens: 0,
          estimatedCostUsd: 0,
          latencyMs: Date.now() - startedAt,
          ok: false,
          error: err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120),
          createdAtMs: Date.now(),
        });
      }
    }
    return [];
  }

  private emitUsage(evt: MacLlmUsageEvent): void {
    try {
      this.onUsage?.(evt);
    } catch {}
    if (!evt.ok && this.onLog) {
      this.onLog(`[mac-llm] ${evt.caller} (${evt.provider}/${evt.model}/${evt.mode}) failed: ${evt.error || "unknown"}`);
    }
  }
}
