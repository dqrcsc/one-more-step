import fs from "node:fs";
import path from "node:path";
import { createDefaultMailLlmInvoker, type MailLlmInvoker } from "../mail/mail-triage.js";

export interface HfRawModel {
  id: string;
  author?: string;
  pipeline_tag?: string;
  library_name?: string;
  tags?: string[];
  likes?: number;
  downloads?: number;
  trendingScore?: number;
  createdAt?: string;
  lastModified?: string;
  gated?: boolean | string;
}

export interface HfRadarModelItem {
  id: string;
  url: string;
  author: string;
  track: string;
  pipelineTag: string;
  license: string;
  likes: number;
  downloads: number;
  trendingScore: number;
  createdAt: string;
  whyWatch: string;
  useCase: string;
}

export interface HfRadarSnapshot {
  dateKey: string;
  generatedAtMs: number;
  totalScanned: number;
  items: HfRadarModelItem[];
  markdown: string;
  ttsScript: string;
  curatedBy: "llm" | "heuristic";
}

export interface HfRadarConfig {
  enabled: boolean;
  scheduleTime: string; // HH:MM local time, default "08:15"
  topN: number;
  focusTracks: string[];
  excludeQuantDuplicates: boolean;
}

export const DEFAULT_HF_RADAR_CONFIG: HfRadarConfig = {
  enabled: true,
  scheduleTime: "08:15",
  topN: 8,
  focusTracks: ["LLM/推理", "多模态/视觉", "语音/音频", "Agent/编程", "端侧/量化"],
  excludeQuantDuplicates: true,
};

export type HfModelFetcher = (limit: number) => Promise<HfRawModel[]>;

function localDateKey(nowMs = Date.now()): string {
  const d = new Date(nowMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function classifyHfTrack(m: HfRawModel): string {
  const pipe = String(m.pipeline_tag || "").toLowerCase();
  const idLower = String(m.id || "").toLowerCase();
  const tags = (m.tags || []).map((t) => String(t).toLowerCase());
  const allText = `${idLower} ${pipe} ${tags.join(" ")}`;

  if (/(text-to-speech|automatic-speech-recognition|audio|tts|asr|speech|voice|whisper|cosyvoice|sensevoice)/.test(allText)) {
    return "语音/音频";
  }
  if (/(image-text-to-text|vision|vlm|multimodal|text-to-image|text-to-video|image-to-video|video-text|omni|flux|wan2)/.test(allText)) {
    return "多模态/视觉";
  }
  if (/(coder|coding|code|agent|tool-use|function-calling|swe|browser-use|computer-use)/.test(allText)) {
    return "Agent/编程";
  }
  if (/(gguf|mlx|awq|gptq|exl2|fp8|4bit|edge|mobile|mini|0\.5b|1b|1\.5b|2b|3b|4b|7b|8b)/.test(allText)) {
    return "端侧/量化";
  }
  return "LLM/推理";
}

function extractLicense(tags: string[] = []): string {
  for (const t of tags) {
    const lower = String(t).toLowerCase();
    if (lower.startsWith("license:")) {
      return t.slice(8);
    }
  }
  return "未标明";
}

function isPureQuantDerivative(m: HfRawModel): boolean {
  const id = String(m.id || "");
  const author = id.split("/")[0]?.toLowerCase() || "";
  const repo = id.split("/")[1]?.toLowerCase() || "";
  const quantHosts = new Set([
    "unsloth",
    "bartowski",
    "lmstudio-community",
    "mlx-community",
    "mradermacher",
    "quantfactory",
    "ggml-org",
  ]);
  return quantHosts.has(author) || /-(gguf|awq|gptq|exl2|mlx|fp8|bnb-4bit)$/i.test(repo);
}

function formatCompactNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export async function defaultFetchHfTrendingModels(limit = 40): Promise<HfRawModel[]> {
  const url = `https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=${Math.max(10, Math.min(80, limit))}&full=true`;
  const resp = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "OneMoreStep-ChiefRadar/4.4.2",
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!resp.ok) {
    throw new Error(`HuggingFace API HTTP ${resp.status}`);
  }
  const data = await resp.json();
  return Array.isArray(data) ? (data as HfRawModel[]) : [];
}

function heuristicCurate(models: HfRawModel[], topN: number): HfRadarModelItem[] {
  return models.slice(0, topN).map((m) => {
    const id = String(m.id || "");
    const author = id.includes("/") ? id.split("/")[0] : String(m.author || "community");
    const track = classifyHfTrack(m);
    const pipe = String(m.pipeline_tag || "general");
    const license = extractLicense(m.tags);
    const likes = Number(m.likes) || 0;
    const downloads = Number(m.downloads) || 0;
    const trendingScore = Number(m.trendingScore) || 0;

    return {
      id,
      url: `https://huggingface.co/${id}`,
      author,
      track,
      pipelineTag: pipe,
      license,
      likes,
      downloads,
      trendingScore,
      createdAt: String(m.createdAt || m.lastModified || ""),
      whyWatch: `热度分 ${Math.round(trendingScore)}，获赞 ${formatCompactNum(likes)}、下载 ${formatCompactNum(downloads)}（${track} · ${pipe}）`,
      useCase:
        track === "语音/音频"
          ? "适合语音交互、ASR/TTS 或端侧音频能力评估"
          : track === "多模态/视觉"
            ? "适合图文理解、视觉推理或内容创作场景"
            : track === "Agent/编程"
              ? "适合代码生成、工具调用与自主 Agent 编排"
              : track === "端侧/量化"
                ? "适合本机 Apple Silicon / 移动端轻量化部署"
                : "适合通用对话、推理与基准对比",
    };
  });
}

async function llmEnrichCurated(
  candidates: HfRadarModelItem[],
  llmInvoker?: MailLlmInvoker
): Promise<{ items: HfRadarModelItem[]; curatedBy: "llm" | "heuristic" }> {
  if (!llmInvoker || candidates.length === 0) {
    return { items: candidates, curatedBy: "heuristic" };
  }
  const prompt = [
    "你是用户的 AI 首席技术参谋，请对以下今日 HuggingFace 热门模型做简明中文点评，严格返回 JSON：",
    '{ "reviews": [{ "id": "模型ID", "whyWatch": "20-40字亮点与为何值得关注", "useCase": "15-25字适用场景" }] }',
    "",
    "候选模型：",
    ...candidates.map(
      (c) =>
        `- ${c.id} | track=${c.track} | task=${c.pipelineTag} | license=${c.license} | likes=${c.likes} | downloads=${c.downloads} | trending=${c.trendingScore}`
    ),
  ].join("\n");

  try {
    const raw = await llmInvoker(prompt);
    if (!raw) return { items: candidates, curatedBy: "heuristic" };
    const cleaned = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "");
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) return { items: candidates, curatedBy: "heuristic" };
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as any;
    const reviews = Array.isArray(parsed?.reviews) ? parsed.reviews : [];
    const byId = new Map<string, { whyWatch?: string; useCase?: string }>();
    for (const r of reviews) {
      if (r?.id) byId.set(String(r.id), { whyWatch: r.whyWatch, useCase: r.useCase });
    }
    if (byId.size === 0) return { items: candidates, curatedBy: "heuristic" };

    return {
      curatedBy: "llm",
      items: candidates.map((c) => {
        const rev = byId.get(c.id);
        return {
          ...c,
          whyWatch: rev?.whyWatch?.trim() ? rev.whyWatch.trim().slice(0, 90) : c.whyWatch,
          useCase: rev?.useCase?.trim() ? rev.useCase.trim().slice(0, 60) : c.useCase,
        };
      }),
    };
  } catch {
    return { items: candidates, curatedBy: "heuristic" };
  }
}

export function renderHfRadarOutputs(
  dateKey: string,
  items: HfRadarModelItem[],
  totalScanned: number
): { markdown: string; ttsScript: string } {
  const lines: string[] = [];
  lines.push(`# 🤗 HuggingFace 每日热门模型雷达（${dateKey}）`);
  lines.push(`扫描热门榜 **${totalScanned}** 个模型，为你精选 **${items.length}** 个值得关注的代表模型：`);
  lines.push("");

  items.forEach((m, idx) => {
    lines.push(
      `### ${idx + 1}. [${m.id}](${m.url}) \`${m.track}\` · ❤️ ${formatCompactNum(m.likes)} · ⬇️ ${formatCompactNum(m.downloads)}`
    );
    lines.push(`- **关注点**：${m.whyWatch}`);
    lines.push(`- **适用场景**：${m.useCase}（协议：${m.license}）`);
    lines.push("");
  });

  const spokenTop = items
    .slice(0, 4)
    .map((m, i) => `第${i + 1}个是${m.id.replace("/", "的")}，属于${m.track}方向，${m.whyWatch}`)
    .join("；");
  const ttsScript =
    items.length === 0
      ? "今天暂时没有拉取到新的 HuggingFace 热门模型。"
      : `今天 HuggingFace 热门榜精选了${items.length}个值得关注的模型。重点包括：${spokenTop}。`;

  return {
    markdown: lines.join("\n").trim(),
    ttsScript: ttsScript.slice(0, 560),
  };
}

export class HuggingFaceRadarService {
  private readonly radarDir: string;
  private readonly configPath: string;
  private readonly fetcher: HfModelFetcher;
  private readonly llmInvoker: MailLlmInvoker;

  constructor(opts: {
    homeDir: string;
    fetcher?: HfModelFetcher;
    llmInvoker?: MailLlmInvoker;
  }) {
    this.radarDir = path.join(path.resolve(opts.homeDir), "radar");
    fs.mkdirSync(this.radarDir, { recursive: true, mode: 0o700 });
    this.configPath = path.join(this.radarDir, "hf-config.json");
    this.fetcher = opts.fetcher || defaultFetchHfTrendingModels;
    this.llmInvoker = opts.llmInvoker || createDefaultMailLlmInvoker(opts.homeDir);
  }

  public getConfig(): HfRadarConfig {
    if (!fs.existsSync(this.configPath)) {
      return { ...DEFAULT_HF_RADAR_CONFIG, focusTracks: [...DEFAULT_HF_RADAR_CONFIG.focusTracks] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configPath, "utf8"));
      return {
        ...DEFAULT_HF_RADAR_CONFIG,
        ...parsed,
        focusTracks: Array.isArray(parsed.focusTracks)
          ? parsed.focusTracks.map(String)
          : [...DEFAULT_HF_RADAR_CONFIG.focusTracks],
      };
    } catch {
      return { ...DEFAULT_HF_RADAR_CONFIG, focusTracks: [...DEFAULT_HF_RADAR_CONFIG.focusTracks] };
    }
  }

  public updateConfig(patch: Partial<HfRadarConfig>): HfRadarConfig {
    const next: HfRadarConfig = {
      ...this.getConfig(),
      ...patch,
      topN: Math.max(3, Math.min(20, Number(patch.topN ?? this.getConfig().topN) || 8)),
    };
    fs.writeFileSync(this.configPath, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
    return next;
  }

  public getCachedSnapshot(dateKey = localDateKey()): HfRadarSnapshot | null {
    const byDate = path.join(this.radarDir, `hf-${dateKey}.json`);
    const latest = path.join(this.radarDir, "hf-latest.json");
    const target = fs.existsSync(byDate) ? byDate : fs.existsSync(latest) ? latest : null;
    if (!target) return null;
    try {
      return JSON.parse(fs.readFileSync(target, "utf8")) as HfRadarSnapshot;
    } catch {
      return null;
    }
  }

  public hasTodaySnapshot(nowMs = Date.now()): boolean {
    return fs.existsSync(path.join(this.radarDir, `hf-${localDateKey(nowMs)}.json`));
  }

  public async fetchAndCurate(opts?: {
    forceRefresh?: boolean;
    topN?: number;
    focusQuery?: string;
    nowMs?: number;
  }): Promise<HfRadarSnapshot> {
    const nowMs = opts?.nowMs ?? Date.now();
    const dateKey = localDateKey(nowMs);
    if (!opts?.forceRefresh && !opts?.focusQuery) {
      const cached = this.getCachedSnapshot(dateKey);
      if (cached && cached.dateKey === dateKey && nowMs - cached.generatedAtMs < 6 * 3600_000) {
        return cached;
      }
    }

    const cfg = this.getConfig();
    const topN = opts?.topN ?? cfg.topN;
    const rawModels = await this.fetcher(45);

    let filtered = rawModels.filter((m) => Boolean(m?.id));
    if (opts?.focusQuery?.trim()) {
      const kw = opts.focusQuery.trim().toLowerCase();
      const matched = filtered.filter((m) =>
        `${m.id} ${m.pipeline_tag || ""} ${(m.tags || []).join(" ")}`.toLowerCase().includes(kw)
      );
      if (matched.length > 0) filtered = matched;
    }

    if (cfg.excludeQuantDuplicates) {
      const primary = filtered.filter((m) => !isPureQuantDerivative(m));
      const quants = filtered.filter((m) => isPureQuantDerivative(m));
      // Keep original primary models first, append top 1-2 quants only if needed to reach topN
      filtered = [...primary, ...quants.slice(0, 2)];
    }

    const baseItems = heuristicCurate(filtered, topN);
    const { items, curatedBy } = await llmEnrichCurated(baseItems, this.llmInvoker);
    const { markdown, ttsScript } = renderHfRadarOutputs(dateKey, items, rawModels.length);

    const snapshot: HfRadarSnapshot = {
      dateKey,
      generatedAtMs: nowMs,
      totalScanned: rawModels.length,
      items,
      markdown,
      ttsScript,
      curatedBy,
    };

    if (!opts?.focusQuery) {
      const byDate = path.join(this.radarDir, `hf-${dateKey}.json`);
      const latest = path.join(this.radarDir, "hf-latest.json");
      const content = JSON.stringify(snapshot, null, 2) + "\n";
      fs.writeFileSync(byDate, content, { mode: 0o600 });
      fs.writeFileSync(latest, content, { mode: 0o600 });
    }
    return snapshot;
  }
}
