import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AttentionGovernor,
  normalizeMeetingPattern,
  resolveSituationalDeliveryHint,
} from "../src/chief/attention-governor.js";
import { EntityMemoryIndex } from "../src/memory/entity-memory-index.js";
import { ProactiveChiefEngine, type ProactiveCard } from "../src/chief/proactive-engine.js";

function makeTempHome(): { homeDir: string; cleanup: () => void } {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-v52-"));
  return {
    homeDir,
    cleanup: () => fs.rmSync(homeDir, { recursive: true, force: true }),
  };
}

function localMs(year: number, month: number, day: number, hour: number, minute: number): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function makeCard(overrides: Partial<ProactiveCard>): ProactiveCard {
  return {
    cardId: overrides.cardId || `card_${Math.random().toString(36).slice(2, 8)}`,
    kind: overrides.kind || "drive_daily",
    title: overrides.title || "测试卡片",
    subtitle: overrides.subtitle || "",
    assistantMarkdown: overrides.assistantMarkdown || "内容",
    notificationTitle: overrides.notificationTitle || "测试",
    notificationBody: overrides.notificationBody || "摘要",
    actions: overrides.actions || [],
    priority: overrides.priority || "normal",
    respectQuietHours: true,
    createdAtMs: overrides.createdAtMs || localMs(2026, 12, 22, 10, 0),
    metadata: overrides.metadata,
  };
}

describe("v5.2 AttentionGovernor (Budget, Folding & Negative-Feedback Self-Learning)", () => {
  test("auto-mutes recurring meeting pattern after 2 dismissals, emits habit memory, and restores via unmute", () => {
    const { homeDir, cleanup } = makeTempHome();
    try {
      const learnedHabits: string[] = [];
      const gov = new AttentionGovernor(homeDir, {
        onLearnHabitMemory: (text) => learnedHabits.push(text),
      });

      expect(normalizeMeetingPattern("W48 产品研发周会")).toBe(normalizeMeetingPattern("W49 产品研发周会"));

      const m1 = makeCard({
        cardId: "meeting:w48:pre_90m",
        kind: "meeting_prep_ask",
        title: "📅 会前沟通：W48 产品研发周会",
        metadata: { title: "W48 产品研发周会" },
      });
      const m2 = makeCard({
        cardId: "meeting:w49:pre_90m",
        kind: "meeting_prep_ask",
        title: "📅 会前沟通：W49 产品研发周会",
        metadata: { title: "W49 产品研发周会" },
      });
      const m3 = makeCard({
        cardId: "meeting:w50:pre_90m",
        kind: "meeting_prep_ask",
        title: "📅 会前沟通：W50 产品研发周会",
        metadata: { title: "W50 产品研发周会" },
      });

      expect(gov.evaluateEmission(m1).allow).toBe(true);
      gov.recordEmitted(m1);
      const fb1 = gov.recordFeedback({ cardId: m1.cardId, outcome: "dismissed" });
      expect(fb1.mutedNewPattern).toBeUndefined();

      expect(gov.evaluateEmission(m2).allow).toBe(true);
      gov.recordEmitted(m2);
      const fb2 = gov.recordFeedback({ cardId: m2.cardId, outcome: "dismissed" });
      expect(fb2.mutedNewPattern).toBeTruthy();
      expect(learnedHabits.length).toBe(1);
      expect(learnedHabits[0]).toContain("产品研发周会");

      // 3rd occurrence is automatically suppressed!
      const eval3 = gov.evaluateEmission(m3);
      expect(eval3.allow).toBe(false);
      expect(eval3.reason).toBe("muted_meeting_pattern");

      // User can transparently restore it in Memory Center
      expect(gov.unmuteMeetingPattern("W50 产品研发周会")).toBe(true);
      expect(gov.evaluateEmission(m3).allow).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("enforces daily non-urgent budget, folds overflow into next digest, exempts urgent/custom schedules, and throttles 4x ignored kinds", async () => {
    const { homeDir, cleanup } = makeTempHome();
    try {
      const gov = new AttentionGovernor(homeDir);
      const now = localMs(2026, 12, 22, 10, 0);

      // Budget = 2 non-urgent cards/day
      const c1 = makeCard({ cardId: "hb:1", kind: "heartbeat_insight", title: "巡检1", createdAtMs: now });
      const c2 = makeCard({ cardId: "hb:2", kind: "heartbeat_insight", title: "巡检2", createdAtMs: now + 1000 });
      const c3 = makeCard({ cardId: "hb:3", kind: "heartbeat_insight", title: "巡检3（应折叠）", createdAtMs: now + 2000 });
      const urgentMail = makeCard({ cardId: "mail:u1", kind: "mail_alert", priority: "urgent", title: "紧急邮件", createdAtMs: now + 3000 });
      const userSched = makeCard({ cardId: "sched:s1", kind: "custom_schedule", title: "用户显式提醒", createdAtMs: now + 4000 });

      expect(gov.evaluateEmission(c1, { nowMs: now, dailyBudget: 2 }).allow).toBe(true);
      gov.recordEmitted(c1, now);
      expect(gov.evaluateEmission(c2, { nowMs: now, dailyBudget: 2 }).allow).toBe(true);
      gov.recordEmitted(c2, now);

      // 3rd non-urgent card gets folded!
      const eval3 = gov.evaluateEmission(c3, { nowMs: now, dailyBudget: 2 });
      expect(eval3.allow).toBe(false);
      expect(eval3.reason).toBe("daily_budget_folded");

      // Urgent & user-explicit schedules bypass budget
      expect(gov.evaluateEmission(urgentMail, { nowMs: now, dailyBudget: 2 }).allow).toBe(true);
      expect(gov.evaluateEmission(userSched, { nowMs: now, dailyBudget: 2 }).allow).toBe(true);

      // Next mail digest consumes folded items and includes them in markdown
      const engine = new ProactiveChiefEngine({
        homeDir,
        mail: {
          getStatus: () => ({ accountCount: 1, counts: { urgent: 0, action: 1, digest: 0, noise: 0 } }),
          listMessages: () => [
            {
              id: "m_ev_1",
              category: "action",
              fromName: "合作方",
              fromEmail: "p@example.com",
              subject: "晚间同步",
              oneLineSummary: "同步进展",
              snippet: "",
              needsReply: false,
              isReadRemote: false,
              dateMs: localMs(2026, 12, 22, 19, 30),
              actionItems: [],
            },
          ],
        } as any,
        dingtalk: {
          getSchedule: async (range: "today" | "tomorrow") => ({ ok: true, range, count: 0, events: [] }),
        } as any,
        driveRadar: {
          getConfig: () => ({ enabled: false, scheduleTime: "09:00" }),
          getSnapshotSummary: () => ({ ok: false, totalDocs: 0, totalIndexPapers: 0, recentTitles: [], rootPaths: [] }),
        } as any,
        attentionGovernor: gov,
        deliverCard: async () => ({ deliveredVia: "direct" }),
      });

      const eveTick = await engine.runTick(localMs(2026, 12, 22, 20, 5));
      const digestCard = eveTick.emitted.find((c) => c.kind === "mail_digest");
      expect(digestCard).toBeTruthy();
      expect(digestCard!.assistantMarkdown).toContain("今日低优折叠汇总");
      expect(digestCard!.assistantMarkdown).toContain("巡检3（应折叠）");

      // 4 consecutive >6h ignores on open_loop_review auto-throttles it
      for (let i = 1; i <= 4; i++) {
        const card = makeCard({
          cardId: `ol:${i}`,
          kind: "open_loop_review",
          title: `未闭环 ${i}`,
          createdAtMs: localMs(2026, 12, 20, i, 0),
        });
        gov.recordEmitted(card, localMs(2026, 12, 20, i, 0));
      }
      const swept = gov.sweepIgnoredCards(localMs(2026, 12, 22, 21, 0));
      expect(swept.ignoredCount).toBeGreaterThanOrEqual(4);
      expect(swept.newlyThrottledKinds).toContain("open_loop_review");

      const nextOl = makeCard({ cardId: "ol:5", kind: "open_loop_review", title: "第5次未闭环" });
      expect(gov.evaluateEmission(nextOl, { nowMs: localMs(2026, 12, 23, 10, 0) }).reason).toBe("kind_throttled_folded");

      // Unthrottle restores direct delivery
      expect(gov.unthrottleKind("open_loop_review")).toBe(true);
      expect(gov.evaluateEmission(nextOl, { nowMs: localMs(2026, 12, 23, 10, 5) }).allow).toBe(true);

      // Situational delivery hint checks
      expect(
        resolveSituationalDeliveryHint(
          { batteryPct: 80, isCharging: false, lanIps: [], screenLocked: true, bluetoothEnabled: true, activeTransportTier: "WAN_WEBRTC" },
          localMs(2026, 12, 22, 8, 30)
        )
      ).toBe("commute_audio");
      expect(
        resolveSituationalDeliveryHint(
          { batteryPct: 80, isCharging: true, lanIps: [], screenLocked: true, bluetoothEnabled: false, activeTransportTier: "LAN_WS" },
          localMs(2026, 12, 22, 14, 0)
        )
      ).toBe("desktop_silent");
    } finally {
      cleanup();
    }
  });
});

describe("v5.2 EntityMemoryIndex (Cross-Channel Graph + FTS5 + Optional Vector Recall)", () => {
  test("resolves colloquial Chinese aliases across mails, meetings, commitments, and Vault notes with optional vector boost", async () => {
    const { homeDir, cleanup } = makeTempHome();
    const index = new EntityMemoryIndex(homeDir);
    try {
      const now = localMs(2026, 12, 22, 16, 0);
      const synced = index.syncFromSources({
        mails: [
          {
            id: "mail_wang_1",
            fromName: "王明",
            fromEmail: "wangming@corp.com",
            subject: "Q1 预算审批与算力采购方案",
            oneLineSummary: "需要本周五前拍板 GPU 集群预算",
            dateMs: now - 3 * 3600_000,
            category: "urgent",
          },
        ],
        meetings: [
          {
            id: "mt_1",
            title: "GPU 算力预算评审会",
            organizer: "王明",
            attendees: ["王明", "张敏"],
            startTime: "2026-12-23T10:00:00+08:00",
          },
        ],
        projects: [
          {
            projectPath: "/Users/me/x_project/one_more_step",
            displayName: "OneMoreStep",
            lastActiveAtMs: now - 1000,
            recentTitle: "v5.2 混合语义记忆引擎",
          },
        ],
        commitments: [
          {
            id: "cmt_wang_1",
            title: "给王明确认算力采购报价单",
            dueHint: "本周五",
            status: "open",
            createdAtMs: now - 5 * 3600_000,
            updatedAtMs: now - 2 * 3600_000,
          },
        ],
        vaultNotes: [
          {
            title: "王明提出的算力分层方案笔记",
            relPath: "04_topics/gpu_budget.md",
            snippet: "记录王明关于推理与训练卡配比的建议",
            mtimeMs: now - 4 * 3600_000,
          },
        ],
        nowMs: now,
      });

      expect(synced.entitiesCount).toBeGreaterThanOrEqual(4);
      expect(synced.edgesCount).toBeGreaterThanOrEqual(4);

      // Colloquial alias query "老王上周那件事" resolves to "王明" and returns mail + meeting + commitment + vault!
      const hits = await index.hybridSearch("老王最近跟我沟通了什么事", { limit: 5 });
      expect(hits.length).toBeGreaterThanOrEqual(1);
      const wangHit = hits.find((h) => h.entity.canonicalName === "王明")!;
      expect(wangHit).toBeTruthy();
      const rels = new Set(wangHit.evidence.map((e) => e.relation));
      expect(rels.has("sent_mail")).toBe(true);
      expect(rels.has("attended_meeting")).toBe(true);
      expect(rels.has("has_commitment")).toBe(true);
      expect(rels.has("mentioned_in_vault")).toBe(true);

      // Optional vector embedding boost: synonym query "硬件开支" has zero literal overlap with "OneMoreStep" or "预算",
      // but matches via cosine similarity when embedder is present!
      const fakeEmbedder = async (text: string): Promise<Float32Array> => {
        const lower = text.toLowerCase();
        if (lower.includes("预算") || lower.includes("算力") || lower.includes("硬件开支")) {
          return new Float32Array([0.95, 0.3, 0.0]);
        }
        return new Float32Array([0.0, 0.1, 0.99]);
      };
      const embCount = await index.indexEntityEmbeddings(fakeEmbedder, { limit: 20 });
      expect(embCount).toBeGreaterThan(0);

      const vecHits = await index.hybridSearch("硬件开支", { limit: 4, embedder: fakeEmbedder });
      expect(vecHits.some((h) => h.matchSource === "vector" || h.matchSource === "hybrid")).toBe(true);
      expect(vecHits.some((h) => h.entity.canonicalName.includes("预算") || h.entity.canonicalName === "王明")).toBe(true);

      // User alias addition, entity merge, and deletion
      const aliased = index.addEntityAlias(wangHit.entity.entityId, "大王");
      expect(aliased?.aliases).toContain("大王");

      const dupId = index.upsertEntity({
        type: "person",
        canonicalName: "Kevin Wang",
        aliases: ["WM"],
        summary: "英文名",
      });
      const merged = index.mergeEntities(dupId, wangHit.entity.entityId);
      expect(merged?.aliases).toContain("Kevin Wang");
      expect(merged?.aliases).toContain("WM");

      const tmpId = index.upsertEntity({ type: "topic", canonicalName: "临时噪音主题" });
      expect(index.deleteEntity(tmpId)).toBe(true);
    } finally {
      index.close();
      cleanup();
    }
  });
});
