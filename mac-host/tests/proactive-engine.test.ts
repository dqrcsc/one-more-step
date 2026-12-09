import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProactiveChiefEngine, type ProactiveCard } from "../src/chief/proactive-engine.js";
import type { DingTalkEventItem, DingTalkScheduleResult } from "../src/chief/dingtalk-bridge.js";
import type { DriveDailyDigest } from "../src/radar/drive-radar.js";

function makeTempHome(): { homeDir: string; cleanup: () => void } {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-proactive-"));
  return {
    homeDir,
    cleanup: () => fs.rmSync(homeDir, { recursive: true, force: true }),
  };
}

function localMs(year: number, month: number, day: number, hour: number, minute: number, second = 0): number {
  return new Date(year, month - 1, day, hour, minute, second).getTime();
}

function localIso(year: number, month: number, day: number, hour: number, minute: number): string {
  return new Date(year, month - 1, day, hour, minute, 0).toISOString();
}

describe("ProactiveChiefEngine", () => {
  test("triggers real-time alerts for urgent/needsReply mails once and bundles remaining into digest", async () => {
    const { homeDir, cleanup } = makeTempHome();
    try {
      const delivered: ProactiveCard[] = [];
      const mockMails = [
        {
          id: "m_urgent_1",
          category: "urgent",
          fromName: "张总",
          fromEmail: "boss@example.com",
          subject: "下午三点评审材料确认",
          oneLineSummary: "请确认今天下午三点评审会的核心数据页是否已更新",
          snippet: "请确认今天下午三点评审会的核心数据页是否已更新",
          needsReply: true,
          isReadRemote: false,
          dateMs: localMs(2026, 12, 9, 8, 10),
          actionItems: ["回复确认数据页"],
        },
        {
          id: "m_digest_1",
          category: "digest",
          fromName: "GitHub Weekly",
          fromEmail: "news@github.com",
          subject: "本周热门开源项目",
          oneLineSummary: "本周 AI Agent 开源框架周报",
          snippet: "本周 AI Agent 开源框架周报",
          needsReply: false,
          isReadRemote: false,
          dateMs: localMs(2026, 12, 9, 7, 50),
          actionItems: [],
        },
        {
          id: "m_noise_1",
          category: "noise",
          fromName: "促销广告",
          fromEmail: "promo@ads.com",
          subject: "双十二限时折扣",
          oneLineSummary: "广告",
          snippet: "广告",
          needsReply: false,
          isReadRemote: false,
          dateMs: localMs(2026, 12, 9, 8, 0),
          actionItems: [],
        },
      ];

      const engine = new ProactiveChiefEngine({
        homeDir,
        mail: {
          getStatus: () => ({ accountCount: 1, counts: { urgent: 1, action: 0, digest: 1, noise: 1 } }),
          listMessages: () => mockMails,
        } as any,
        dingtalk: {
          getSchedule: async (range: "today" | "tomorrow"): Promise<DingTalkScheduleResult> => ({
            ok: true,
            range,
            count: 0,
            events: [],
          }),
        } as any,
        driveRadar: {
          getConfig: () => ({ enabled: true, scheduleTime: "09:00" }),
          buildDailyPush: async (): Promise<DriveDailyDigest> => ({
            ok: true,
            dateKey: "2026-12-09",
            mode: "evergreen_pick",
            title: "每日精读：RSI 综述",
            subtitle: "每日专题精读",
            items: [
              {
                key: "index:rsi#01",
                kind: "evergreen_paper",
                title: "RSI 综述",
                folder: "RSI",
                relPath: "小君协作/RSI/02_RSI论文索引.json",
                summary: "梳理递归自我改进的演进路径",
                whyWatch: "入门必读",
                mtimeMs: Date.now(),
              },
            ],
            markdown: "为你挑了一篇 RSI 综述精读。",
            spokenSummary: "为你挑了一篇 RSI 综述精读。",
            curatedBy: "heuristic",
            rootPaths: ["/tmp/drive"],
          }),
        } as any,
        deliverCard: async (card) => {
          delivered.push(card);
          return { deliveredVia: "direct" };
        },
      });

      const alerts1 = await engine.handleMailSyncCompleted(localMs(2026, 12, 9, 8, 15));
      expect(alerts1.length).toBe(1);
      expect(alerts1[0]!.kind).toBe("mail_alert");
      expect(alerts1[0]!.cardId).toBe("mail:m_urgent_1");
      expect(alerts1[0]!.actions.some((a) => a.label.includes("起草回复"))).toBe(true);

      // Second sync with same mail does not duplicate
      const alerts2 = await engine.handleMailSyncCompleted(localMs(2026, 12, 9, 8, 20));
      expect(alerts2.length).toBe(0);

      // At 08:30, morning digest bundles remaining non-noise digest mail
      const tickMorning = await engine.runTick(localMs(2026, 12, 9, 8, 30));
      expect(tickMorning.emitted.some((c) => c.kind === "mail_digest")).toBe(true);

      // Re-ticking at 08:30 does not duplicate morning digest
      const tickMorningAgain = await engine.runTick(localMs(2026, 12, 9, 8, 30, 30));
      expect(tickMorningAgain.emitted.filter((c) => c.kind === "mail_digest").length).toBe(0);

      // At 09:00, Google Drive daily push fires once
      const tickDrive = await engine.runTick(localMs(2026, 12, 9, 9, 0));
      expect(tickDrive.emitted.some((c) => c.kind === "drive_daily")).toBe(true);
      const tickDriveAgain = await engine.runTick(localMs(2026, 12, 9, 9, 0, 30));
      expect(tickDriveAgain.emitted.filter((c) => c.kind === "drive_daily").length).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("asks for meeting prep 90m before regular meetings and at 20:30 eve for pre-10:00 tomorrow meetings", async () => {
    const { homeDir, cleanup } = makeTempHome();
    try {
      const todayEvents: DingTalkEventItem[] = [
        {
          id: "ev_afternoon",
          calendarId: "primary",
          title: "AI Agent 架构评审",
          startTime: localIso(2026, 12, 9, 15, 0),
          endTime: localIso(2026, 12, 9, 16, 0),
          location: "3楼会议室",
          organizer: "王明",
          attendees: ["王明", "李华"],
          description: "",
          status: "confirmed",
        },
      ];
      const tomorrowEvents: DingTalkEventItem[] = [
        {
          id: "ev_early_tomorrow",
          calendarId: "primary",
          title: "晨间项目同步会",
          startTime: localIso(2026, 12, 10, 9, 0),
          endTime: localIso(2026, 12, 10, 9, 30),
          location: "钉钉线上",
          organizer: "陈总",
          attendees: [],
          description: "",
          status: "confirmed",
        },
        {
          id: "ev_late_tomorrow",
          calendarId: "primary",
          title: "下午客户交流",
          startTime: localIso(2026, 12, 10, 14, 30),
          endTime: localIso(2026, 12, 10, 15, 30),
          location: "钉钉线上",
          organizer: "陈总",
          attendees: [],
          description: "",
          status: "confirmed",
        },
      ];

      const engine = new ProactiveChiefEngine({
        homeDir,
        mail: {
          getStatus: () => ({ accountCount: 0, counts: { urgent: 0, action: 0, digest: 0, noise: 0 } }),
          listMessages: () => [],
        } as any,
        dingtalk: {
          getSchedule: async (range: "today" | "tomorrow"): Promise<DingTalkScheduleResult> => ({
            ok: true,
            range,
            count: range === "today" ? todayEvents.length : tomorrowEvents.length,
            events: range === "today" ? todayEvents : tomorrowEvents,
          }),
        } as any,
        driveRadar: {
          getConfig: () => ({ enabled: false, scheduleTime: "09:00" }),
          buildDailyPush: async () => ({ ok: false, dateKey: "2026-12-09", mode: "empty", title: "", subtitle: "", items: [], markdown: "", spokenSummary: "", curatedBy: "heuristic", rootPaths: [] }),
        } as any,
        deliverCard: async () => ({ deliveredVia: "direct" }),
      });

      // 13:30 is 90 minutes before 15:00 meeting
      const pre90 = await engine.runTick(localMs(2026, 12, 9, 13, 30));
      expect(pre90.emitted.length).toBe(1);
      expect(pre90.emitted[0]!.kind).toBe("meeting_prep_ask");
      expect(pre90.emitted[0]!.title).toContain("AI Agent 架构评审");
      expect(pre90.emitted[0]!.actions.map((a) => a.id)).toContain("prep_quick");
      expect(pre90.emitted[0]!.actions.map((a) => a.id)).toContain("prep_deep");

      // 20:30 triggers eve reminder ONLY for pre-10:00 tomorrow meeting
      const eve = await engine.runTick(localMs(2026, 12, 9, 20, 30));
      const meetingCards = eve.emitted.filter((c) => c.kind === "meeting_prep_ask");
      expect(meetingCards.length).toBe(1);
      expect(meetingCards[0]!.title).toContain("晨间项目同步会");

      // Quiet hours checks
      expect(engine.isQuietHours(localMs(2026, 12, 9, 23, 10))).toBe(true);
      expect(engine.isQuietHours(localMs(2026, 12, 10, 6, 45))).toBe(true);
      expect(engine.isQuietHours(localMs(2026, 12, 10, 8, 0))).toBe(false);

      // Disabling evening mail digest & eve meeting reminder suppresses 20:00 and 20:30 triggers
      const updated = engine.updateConfig({
        mailEveningEnabled: false,
        eveMeetingEnabled: false,
        quietStart: "21:00",
        quietEnd: "08:00",
      });
      expect(updated.mailEveningEnabled).toBe(false);
      expect(updated.eveMeetingEnabled).toBe(false);
      expect(engine.isQuietHours(localMs(2026, 12, 9, 21, 30))).toBe(true);
    } finally {
      cleanup();
    }
  });
});
