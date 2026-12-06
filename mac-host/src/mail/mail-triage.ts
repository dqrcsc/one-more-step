import fs from "node:fs";
import path from "node:path";
import type {
  MailActionItem,
  MailBriefCounts,
  MailCategory,
  MailSecretaryConfig,
  MailTriageResult,
  ParsedIncomingMail,
  StoredMailRecord,
} from "./mail-types.js";

export interface TriageLlmProvider {
  kind: "openai" | "gemini";
  baseUrl: string;
  apiKey: string;
  model: string;
}

export type MailLlmInvoker = (prompt: string) => Promise<string | null>;

const URGENT_RE =
  /(异地登录|异常登录|安全警报|账户冻结|风控|密码已修改|账号风险|逾期|扣款失败|付款失败|发票作废|航班取消|改签|紧急|加急|立即处理|请尽快确认|请今天内|urgent|security alert|suspicious sign-?in|payment failed|action required|account suspended)/i;

const ACTION_RE =
  /(请回复|请确认|请查收并|麻烦反馈|截止|deadline|待办|审批|报销|面试|会议邀请|日程|账单|还款日|续费提醒|合同|签署|review requested|please confirm|please reply|due by|invoice|receipt)/i;

const BULK_PROMO_RE =
  /(限时优惠|限时折扣|双十一|618|立减|满减|领券|优惠券|促销|特惠|爆款|秒杀|会员专享|推广|营销|买一送一|红包|抽奖|特价|低至\d折|unsubscribe|sale ends|special offer|promo code|limited time|% off|black friday)/i;

const HIGH_SIGNAL_DIGEST_RE =
  /(newsletter|digest|weekly|arxiv|github|paper|research|changelog|release notes|substack|周刊|日报|月报|技术|论文|版本发布)/i;

function extractDomain(email: string): string {
  return String(email || "")
    .trim()
    .toLowerCase()
    .split("@")[1] || "";
}

function cleanSnippetSummary(mail: ParsedIncomingMail): string {
  const subj = mail.subject.replace(/\s+/g, " ").trim();
  const fromLabel = mail.from.name?.trim() || mail.from.address;
  if (subj.length >= 12) {
    return `${fromLabel}：${subj}`.slice(0, 68);
  }
  const combined = [subj, mail.snippet].filter(Boolean).join(" — ");
  return `${fromLabel}：${combined}`.slice(0, 68);
}

/**
 * Tier 1 deterministic rule classifier.
 * Returns a final MailTriageResult immediately for clear muted/promo noise or obvious security alerts,
 * or returns { vipMatch } hint when LLM/heuristic should run.
 */
export function evaluateDeterministicMailRule(
  mail: ParsedIncomingMail,
  config: MailSecretaryConfig
): { immediate?: MailTriageResult; isVip: boolean } {
  const fromAddr = mail.from.address.toLowerCase();
  const fromDomain = extractDomain(fromAddr);
  const subjectAndSnippet = `${mail.subject}\n${mail.snippet}`;

  const isVip = config.vipSenders.some((vip) => {
    const v = vip.toLowerCase();
    return v === fromAddr || (v.startsWith("@") && fromDomain === v.slice(1)) || fromDomain === v;
  });

  if (!isVip) {
    const isMuted = config.mutedDomains.some((dom) => {
      const d = dom.toLowerCase().replace(/^@/, "");
      return fromAddr === d || fromDomain === d || fromDomain.endsWith(`.${d}`);
    });
    if (isMuted) {
      return {
        isVip: false,
        immediate: {
          category: "noise",
          score: 8,
          oneLineSummary: cleanSnippetSummary(mail),
          keyPoints: [],
          actionItems: [],
          needsReply: false,
          ruleMatched: "muted_domain",
          triageEngine: "rule",
        },
      };
    }
  }

  // Bulk promotional mail detection (never drop VIP or high-signal digests)
  const hasBulkHeader = Boolean(
    mail.headers["list-unsubscribe"] ||
      /bulk|list|junk/i.test(mail.headers["precedence"] || "") ||
      /auto-generated/i.test(mail.headers["auto-submitted"] || "")
  );
  if (
    !isVip &&
    hasBulkHeader &&
    BULK_PROMO_RE.test(subjectAndSnippet) &&
    !HIGH_SIGNAL_DIGEST_RE.test(subjectAndSnippet) &&
    !URGENT_RE.test(subjectAndSnippet)
  ) {
    return {
      isVip: false,
      immediate: {
        category: "noise",
        score: 12,
        oneLineSummary: cleanSnippetSummary(mail),
        keyPoints: [],
        actionItems: [],
        needsReply: false,
        ruleMatched: "bulk_promo",
        triageEngine: "rule",
      },
    };
  }

  return { isVip };
}

export function heuristicTriageMail(
  mail: ParsedIncomingMail,
  opts?: { isVip?: boolean }
): MailTriageResult {
  const combined = `${mail.subject}\n${mail.snippet}\n${mail.textBody.slice(0, 1200)}`;
  const isVip = Boolean(opts?.isVip);
  const hasBulkHeader = Boolean(
    mail.headers["list-unsubscribe"] || /bulk|list/i.test(mail.headers["precedence"] || "")
  );

  if (URGENT_RE.test(combined)) {
    return {
      category: "urgent",
      score: isVip ? 98 : 90,
      oneLineSummary: cleanSnippetSummary(mail),
      keyPoints: mail.snippet ? [mail.snippet.slice(0, 120)] : [],
      actionItems: [{ title: `紧急处理：${mail.subject.slice(0, 60)}` }],
      needsReply: !hasBulkHeader && /(请回复|请确认|reply|confirm)/i.test(combined),
      ruleMatched: isVip ? "vip_urgent" : "urgent_keyword",
      triageEngine: "heuristic",
    };
  }

  if (isVip || ACTION_RE.test(combined)) {
    const needsReply = !hasBulkHeader && /(请回复|请确认|麻烦反馈|please reply|please confirm|？|\?)/i.test(combined);
    return {
      category: "action",
      score: isVip ? 84 : 72,
      oneLineSummary: cleanSnippetSummary(mail),
      keyPoints: mail.snippet ? [mail.snippet.slice(0, 120)] : [],
      actionItems: [{ title: `跟进邮件：${mail.subject.slice(0, 60)}` }],
      needsReply,
      ruleMatched: isVip ? "vip_sender" : "action_keyword",
      triageEngine: "heuristic",
    };
  }

  if (BULK_PROMO_RE.test(combined) && !HIGH_SIGNAL_DIGEST_RE.test(combined)) {
    return {
      category: "noise",
      score: 18,
      oneLineSummary: cleanSnippetSummary(mail),
      keyPoints: [],
      actionItems: [],
      needsReply: false,
      ruleMatched: "promo_keyword",
      triageEngine: "heuristic",
    };
  }

  return {
    category: "digest",
    score: 48,
    oneLineSummary: cleanSnippetSummary(mail),
    keyPoints: mail.snippet ? [mail.snippet.slice(0, 120)] : [],
    actionItems: [],
    needsReply: false,
    triageEngine: "heuristic",
  };
}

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

export function resolveMailTriageProviders(homeDir: string): TriageLlmProvider[] {
  const wechatEnv = parseDotEnvFile(path.join(homeDir, "wechat", ".env"));
  const env: Record<string, string | undefined> = { ...wechatEnv, ...process.env };
  const providers: TriageLlmProvider[] = [];

  // Prefer fast OpenAI-compatible / DeepSeek / Gemini keys already configured in OMS
  const openaiKey = env.OPENAI_API_KEY?.trim();
  if (openaiKey) {
    providers.push({
      kind: "openai",
      baseUrl: (env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/+$/, ""),
      apiKey: openaiKey,
      model: env.OPENAI_FAST_MODEL?.trim() || "gpt-4o-mini",
    });
  }

  const deepseekKey = env.DEEPSEEK_API_KEY?.trim();
  if (deepseekKey) {
    providers.push({
      kind: "openai",
      baseUrl: (env.DEEPSEEK_BASE_URL?.trim() || "https://api.deepseek.com/v1").replace(/\/+$/, ""),
      apiKey: deepseekKey,
      model: env.DEEPSEEK_MODEL?.trim() || "deepseek-chat",
    });
  }

  const geminiKey = (env.GEMINI_API_KEY || env.GOOGLE_API_KEY)?.trim();
  if (geminiKey) {
    providers.push({
      kind: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey: geminiKey,
      model: env.GEMINI_FAST_MODEL?.trim() || "gemini-2.5-flash",
    });
  }

  return providers;
}

export function createDefaultMailLlmInvoker(homeDir: string): MailLlmInvoker {
  return async (prompt: string): Promise<string | null> => {
    const providers = resolveMailTriageProviders(homeDir);
    for (const p of providers) {
      try {
        if (p.kind === "openai") {
          const resp = await fetch(`${p.baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${p.apiKey}`,
            },
            body: JSON.stringify({
              model: p.model,
              temperature: 0.1,
              response_format: { type: "json_object" },
              messages: [
                {
                  role: "system",
                  content:
                    "你是用户的私人邮箱秘书，负责精准分类、提炼一句话中文摘要、提取待办并判断是否需要回复。严格只输出合法 JSON，不要 Markdown 代码块。",
                },
                { role: "user", content: prompt },
              ],
            }),
            signal: AbortSignal.timeout(20_000),
          });
          if (!resp.ok) continue;
          const data = (await resp.json()) as any;
          const content = data?.choices?.[0]?.message?.content;
          if (typeof content === "string" && content.trim()) return content.trim();
        } else {
          const resp = await fetch(
            `${p.baseUrl}/models/${encodeURIComponent(p.model)}:generateContent?key=${encodeURIComponent(p.apiKey)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: prompt }] }],
                generationConfig: {
                  temperature: 0.1,
                  responseMimeType: "application/json",
                },
              }),
              signal: AbortSignal.timeout(20_000),
            }
          );
          if (!resp.ok) continue;
          const data = (await resp.json()) as any;
          const content = data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (typeof content === "string" && content.trim()) return content.trim();
        }
      } catch {
        // try next configured provider
      }
    }
    return null;
  };
}

function buildTriagePrompt(mail: ParsedIncomingMail, isVip: boolean): string {
  const attachmentsSummary =
    mail.attachments.length > 0
      ? mail.attachments.map((a) => `${a.filename} (${Math.round(a.size / 1024)}KB)`).join(", ")
      : "无";

  return [
    "请分析以下邮件并严格返回 JSON 对象（字段必须完整）：",
    "{",
    '  "category": "urgent" | "action" | "digest" | "noise",',
    '  "score": 0到100的整数,',
    '  "oneLineSummary": "20到45字以内的一句话中文核心结论（先说结论）",',
    '  "keyPoints": ["最多3条关键信息"],',
    '  "actionItems": [{"title": "需要用户做的事", "dueHint": "可选截止时间"}],',
    '  "needsReply": true或false,',
    '  "suggestedReply": "仅当 needsReply=true 时给出简洁礼貌的草稿正文，否则留空字符串"',
    "}",
    "",
    "分类标准：",
    "- urgent: 账号安全告警、付款/账单异常、紧急工作拍板、重要行程变动、VIP发来的加急事项",
    "- action: 包含明确待办、需要回复/确认/审批/缴费/参加会议的邮件",
    "- digest: 有阅读价值的资讯、技术周刊、正常通知、电子回单、物流动态",
    "- noise: 广告促销、营销推广、无价值的批量自动通知",
    isVip ? "注意：发件人在用户的 VIP 白名单中，除非明显是系统广告，否则至少评为 action。" : "",
    "",
    `发件人: ${mail.from.name ? `${mail.from.name} <${mail.from.address}>` : mail.from.address}`,
    `主题: ${mail.subject}`,
    `时间: ${new Date(mail.dateMs).toISOString()}`,
    `附件: ${attachmentsSummary}`,
    `退订头: ${mail.headers["list-unsubscribe"] ? "有" : "无"}`,
    "正文节选:",
    mail.textBody.slice(0, 3200),
  ]
    .filter(Boolean)
    .join("\n");
}

function parseLlmTriageJson(rawText: string, mail: ParsedIncomingMail, isVip: boolean): MailTriageResult | null {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "");
  let obj: any;
  try {
    obj = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      obj = JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object") return null;

  const validCats: MailCategory[] = ["urgent", "action", "digest", "noise"];
  let category: MailCategory = validCats.includes(obj.category) ? obj.category : "digest";
  let score = Number(obj.score);
  if (!Number.isFinite(score)) {
    score = category === "urgent" ? 90 : category === "action" ? 72 : category === "digest" ? 48 : 15;
  }
  score = Math.max(0, Math.min(100, Math.round(score)));
  if (isVip && (category === "noise" || category === "digest")) {
    category = "action";
    score = Math.max(score, 80);
  }

  const oneLineSummary = String(obj.oneLineSummary || "").trim().slice(0, 90) || cleanSnippetSummary(mail);
  const keyPoints = Array.isArray(obj.keyPoints)
    ? obj.keyPoints.map((x: unknown) => String(x || "").trim()).filter(Boolean).slice(0, 4)
    : [];
  const actionItems: MailActionItem[] = Array.isArray(obj.actionItems)
    ? obj.actionItems
        .map((x: any) => ({
          title: String(x?.title || "").trim().slice(0, 140),
          dueHint: x?.dueHint ? String(x.dueHint).trim().slice(0, 40) : undefined,
        }))
        .filter((x: MailActionItem) => x.title.length > 0)
        .slice(0, 5)
    : [];
  const needsReply = Boolean(obj.needsReply);
  const suggestedReply =
    needsReply && typeof obj.suggestedReply === "string" && obj.suggestedReply.trim()
      ? obj.suggestedReply.trim().slice(0, 2000)
      : undefined;

  return {
    category,
    score,
    oneLineSummary,
    keyPoints,
    actionItems,
    needsReply,
    suggestedReply,
    ruleMatched: isVip ? "vip_sender" : undefined,
    triageEngine: "llm",
  };
}

export async function triageIncomingMail(
  mail: ParsedIncomingMail,
  config: MailSecretaryConfig,
  llmInvoker?: MailLlmInvoker
): Promise<MailTriageResult> {
  const ruleEval = evaluateDeterministicMailRule(mail, config);
  if (ruleEval.immediate) {
    return ruleEval.immediate;
  }

  if (llmInvoker) {
    const prompt = buildTriagePrompt(mail, ruleEval.isVip);
    const llmRaw = await llmInvoker(prompt).catch(() => null);
    if (llmRaw) {
      const parsed = parseLlmTriageJson(llmRaw, mail, ruleEval.isVip);
      if (parsed) return parsed;
    }
  }

  return heuristicTriageMail(mail, { isVip: ruleEval.isVip });
}

export function buildMailBriefing(
  messages: StoredMailRecord[],
  opts?: { slotLabel?: string; nowMs?: number }
): { markdown: string; ttsScript: string; counts: MailBriefCounts } {
  const now = new Date(opts?.nowMs ?? Date.now());
  const dateLabel = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const slotLabel = opts?.slotLabel || (now.getHours() < 12 ? "早间" : "晚间");

  const urgent = messages.filter((m) => m.category === "urgent");
  const action = messages.filter((m) => m.category === "action");
  const digest = messages.filter((m) => m.category === "digest");
  const noise = messages.filter((m) => m.category === "noise");
  const needsReply = messages.filter((m) => m.needsReply);

  const counts: MailBriefCounts = {
    total: messages.length,
    urgent: urgent.length,
    action: action.length,
    digest: digest.length,
    noise: noise.length,
    needsReply: needsReply.length,
  };

  const mdLines: string[] = [];
  mdLines.push(`# 📬 邮箱${slotLabel}简报（${dateLabel}）`);
  mdLines.push(
    `共扫描 **${counts.total}** 封未归档邮件：🔴 紧急 **${counts.urgent}** · 🟡 待办 **${counts.action}** · 📘 资讯 **${counts.digest}** · 🧹 噪音 **${counts.noise}**`
  );
  mdLines.push("");

  if (counts.total === 0) {
    mdLines.push("当前收件箱非常清爽，没有需要你关注的新邮件。");
  }

  if (urgent.length > 0) {
    mdLines.push("## 🔴 紧急 / 需立即关注");
    for (const m of urgent.slice(0, 8)) {
      const replyTag = m.needsReply ? " `[需回复]`" : "";
      mdLines.push(`- **${m.oneLineSummary}**${replyTag} (\`${m.id}\`)`);
      if (m.actionItems.length > 0) {
        mdLines.push(`  - 建议动作：${m.actionItems.map((a) => (a.dueHint ? `${a.title}（${a.dueHint}）` : a.title)).join("；")}`);
      }
    }
    mdLines.push("");
  }

  if (action.length > 0) {
    mdLines.push("## 🟡 待办与需要跟进");
    for (const m of action.slice(0, 10)) {
      const replyTag = m.needsReply ? " `[需回复]`" : "";
      mdLines.push(`- **${m.oneLineSummary}**${replyTag} (\`${m.id}\`)`);
      if (m.actionItems.length > 0) {
        mdLines.push(`  - 待办：${m.actionItems.map((a) => (a.dueHint ? `${a.title}（${a.dueHint}）` : a.title)).join("；")}`);
      }
    }
    mdLines.push("");
  }

  if (digest.length > 0) {
    mdLines.push("## 📘 值得一看的资讯与通知");
    for (const m of digest.slice(0, 10)) {
      mdLines.push(`- ${m.oneLineSummary} (\`${m.id}\`)`);
    }
    mdLines.push("");
  }

  if (noise.length > 0) {
    mdLines.push("## 🧹 已自动识别的低优广告 / 营销噪音");
    mdLines.push(
      `共 **${noise.length}** 封，已为你折叠（可在 CLI 运行 \`oms mail archive-noise\` 或在对话中说「把广告归档」一键标为已读并移入 \`OMS-Archive\`）。`
    );
  }

  // Spoken TTS script (clean, concise, commute-friendly, no markdown/URLs)
  const ttsParts: string[] = [];
  if (counts.total === 0) {
    ttsParts.push(`${slotLabel}好，邮箱目前很清爽，没有需要你关注的新邮件。`);
  } else {
    ttsParts.push(
      `${slotLabel}好，为你播报邮箱简报。共处理了${counts.total}封邮件，其中紧急${counts.urgent}封，待办${counts.action}封，资讯${counts.digest}封，另外帮你挡掉了${counts.noise}封广告噪音。`
    );
    if (urgent.length > 0) {
      ttsParts.push(
        `紧急事项有：${urgent
          .slice(0, 3)
          .map((m) => m.oneLineSummary.replace(/[#*`\[\]()]/g, ""))
          .join("；")}。`
      );
    }
    if (action.length > 0) {
      ttsParts.push(
        `需要跟进的待办有：${action
          .slice(0, 3)
          .map((m) => m.oneLineSummary.replace(/[#*`\[\]()]/g, ""))
          .join("；")}。`
      );
    }
    if (urgent.length === 0 && action.length === 0 && digest.length > 0) {
      ttsParts.push(
        `重点资讯包括：${digest
          .slice(0, 2)
          .map((m) => m.oneLineSummary.replace(/[#*`\[\]()]/g, ""))
          .join("；")}。`
      );
    }
    if (counts.needsReply > 0) {
      ttsParts.push(`共有${counts.needsReply}封邮件建议回复，你可以随时让我起草草稿确认后再发送。`);
    }
  }

  return {
    markdown: mdLines.join("\n").trim(),
    ttsScript: ttsParts.join("").slice(0, 600),
    counts,
  };
}
