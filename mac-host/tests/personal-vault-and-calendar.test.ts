import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PersonalVaultStore } from "../src/vault/personal-vault-store.js";
import { CalendarJournalStore } from "../src/calendar/calendar-journal-store.js";
import { handleDashboardHttpRequest } from "../src/inbox/inbox-web-dashboard.js";
import type { OmsDaemon } from "../src/daemon/oms-daemon.js";

describe("Personal Password Vault & Calendar Journal (Mac Host)", () => {
  test("PersonalVaultStore encrypts secrets at rest with AES-256-GCM and merges LWW tombstones", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oms-vault-test-"));
    try {
      const store = new PersonalVaultStore(tmpHome);
      const saved = store.upsertItem({
        title: "腾讯云控制台",
        category: "server",
        username: "admin@example.com",
        password: "SuperSecret!Password#9876",
        url: "https://console.cloud.tencent.com",
        tags: ["生产", "云服务"],
        notes: "绑定手机号 13800001111",
        pinned: true,
      });

      // Verify raw disk file contains zero plaintext leaks
      const rawDisk = fs.readFileSync(store.secretsPath, "utf8");
      expect(rawDisk).toContain('"alg": "aes-256-gcm"');
      expect(rawDisk).not.toContain("SuperSecret!Password#9876");
      expect(rawDisk).not.toContain("admin@example.com");
      expect(rawDisk).not.toContain("腾讯云控制台");

      // Reload fresh instance from disk
      const reloaded = new PersonalVaultStore(tmpHome);
      const found = reloaded.listItems({ query: "云服务" });
      expect(found.length).toBe(1);
      expect(found[0]?.password).toBe("SuperSecret!Password#9876");
      expect(found[0]?.pinned).toBe(true);

      // LWW sync merge: newer remote item wins, older remote item loses, remote tombstone deletes
      const remoteNewer = {
        ...saved,
        password: "RotatedPassword!2027",
        updatedAtMs: saved.updatedAtMs + 5000,
      };
      const remoteOnly = {
        id: "phone-item-001",
        title: "招商银行",
        category: "finance" as const,
        username: "6225****8888",
        password: "BankPin#4567",
        tags: ["银行"],
        pinned: false,
        createdAtMs: Date.now() - 1000,
        updatedAtMs: Date.now(),
      };
      const merge1 = reloaded.syncMerge([remoteNewer, remoteOnly]);
      expect(merge1.mergedCount).toBe(2);
      expect(reloaded.getItem(saved.id)?.password).toBe("RotatedPassword!2027");
      expect(reloaded.getItem("phone-item-001")?.title).toBe("招商银行");

      // Stale older update from another device must NOT overwrite newer password
      const staleMerge = reloaded.syncMerge([
        { ...saved, password: "StalePassword", updatedAtMs: saved.updatedAtMs },
      ]);
      expect(staleMerge.mergedCount).toBe(0);
      expect(reloaded.getItem(saved.id)?.password).toBe("RotatedPassword!2027");

      // Tombstone delete propagates
      const delTs = Date.now() + 20_000;
      reloaded.syncMerge([
        { ...remoteOnly, password: "", updatedAtMs: delTs, deletedAtMs: delTs },
      ]);
      expect(reloaded.getItem("phone-item-001")).toBeUndefined();

      // Strong password generator sanity
      const pw = PersonalVaultStore.generateStrongPassword({ length: 20, symbols: true });
      expect(pw.length).toBe(20);
      expect(/[A-Z]/.test(pw)).toBe(true);
      expect(/[a-z]/.test(pw)).toBe(true);
      expect(/[0-9]/.test(pw)).toBe(true);
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  test("CalendarJournalStore supports multiple entries per date, monthly overview, search, and LWW merge", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oms-cal-test-"));
    const store = new CalendarJournalStore(tmpHome);
    try {
      const eUntimed = store.upsertEntry({
        date: "2026-12-18",
        content: "整理年终总结材料",
        category: "work",
      });
      const eAfternoon = store.upsertEntry({
        date: "2026-12-18",
        timeHint: "15:30",
        content: "和设计团队评审新版交互",
        category: "important",
        source: "assistant",
      });
      const eMorning = store.upsertEntry({
        date: "2026-12-18",
        timeHint: "09:00",
        content: "晨跑 5 公里",
        category: "health",
        done: true,
      });
      store.upsertEntry({
        date: "2027-01-05",
        content: "续费云主机",
        category: "work",
      });

      // Intra-day order: timed entries sorted chronologically first, then untimed
      const dec18 = store.listEntries({ date: "2026-12-18" });
      expect(dec18.map((x) => x.id)).toEqual([eMorning.id, eAfternoon.id, eUntimed.id]);

      const overview = store.getMonthOverview("2026-12");
      expect(overview.entries.length).toBe(3);
      expect(overview.summaryByDate["2026-12-18"]?.total).toBe(3);
      expect(overview.summaryByDate["2026-12-18"]?.done).toBe(1);

      // Toggle done
      const toggled = store.toggleDone(eUntimed.id);
      expect(toggled?.done).toBe(true);

      // Cross-month search & status filter
      expect(store.listEntries({ query: "续费" }).length).toBe(1);
      expect(store.listEntries({ month: "2026-12", status: "open" }).length).toBe(1);
      expect(store.listEntries({ month: "2026-12", status: "done" }).length).toBe(2);

      // Sync merge with phone entry + tombstone delete
      const now = Date.now() + 5000;
      const syncRes = store.syncMerge([
        {
          id: "phone-cal-1",
          date: "2026-12-20",
          timeHint: "18:00",
          content: "家庭聚餐",
          category: "life",
          source: "manual",
          createdAtMs: now - 1000,
          updatedAtMs: now,
        },
        {
          ...eMorning,
          updatedAtMs: now + 1000,
          deletedAtMs: now + 1000,
        },
      ]);
      expect(syncRes.mergedCount).toBe(2);
      expect(store.getEntry("phone-cal-1")?.content).toBe("家庭聚餐");
      expect(store.getEntry(eMorning.id)).toBeUndefined();
    } finally {
      store.close();
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  test("Workbench REST APIs for secrets & calendar enforce loopback guard and emit SSE + phone notifications", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oms-wb-vc-api-"));
    const personalVault = new PersonalVaultStore(tmpHome);
    const calendarJournal = new CalendarJournalStore(tmpHome);
    const sseTopics: string[] = [];
    let phoneSecretPushes = 0;
    let phoneCalPushes = 0;

    const daemon = {
      personalVault,
      calendarJournal,
      emitWorkbenchEvent: (topic: string) => sseTopics.push(topic),
      notifyPhoneSecretsUpdated: () => { phoneSecretPushes += 1; },
      notifyPhoneCalendarUpdated: () => { phoneCalPushes += 1; },
      copyTextToMacClipboard: async () => true,
      copySecretToMacClipboard: async () => true,
    } as unknown as OmsDaemon;

    try {
      // Non-loopback must be 403
      const remoteUrl = new URL("http://127.0.0.1:19527/api/workbench/secrets");
      const blocked = (await handleDashboardHttpRequest(daemon, new Request(remoteUrl), remoteUrl, "192.168.1.50"))!;
      expect(blocked.status).toBe(403);

      // Create secret via REST
      const createSecRes = (await handleDashboardHttpRequest(
        daemon,
        new Request(remoteUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "GitHub", username: "dev", password: "pw!123456", category: "work" }),
        }),
        remoteUrl,
        "127.0.0.1"
      ))!;
      expect(createSecRes.status).toBe(200);
      const secData = await createSecRes.json();
      expect(secData.ok).toBe(true);
      expect(sseTopics).toContain("secrets");
      expect(phoneSecretPushes).toBe(1);

      // Create calendar entry via REST
      const calUrl = new URL("http://127.0.0.1:19527/api/workbench/calendar/entries");
      const createCalRes = (await handleDashboardHttpRequest(
        daemon,
        new Request(calUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ date: "2026-12-18", timeHint: "10:00", content: "提交 v4.8.0", category: "work" }),
        }),
        calUrl,
        "127.0.0.1"
      ))!;
      expect(createCalRes.status).toBe(200);
      expect(sseTopics).toContain("calendar");
      expect(phoneCalPushes).toBe(1);

      // Query month overview via REST
      const monthUrl = new URL("http://127.0.0.1:19527/api/workbench/calendar/month?month=2026-12");
      const monthRes = (await handleDashboardHttpRequest(daemon, new Request(monthUrl), monthUrl, "127.0.0.1"))!;
      const monthJson = await monthRes.json();
      expect(monthJson.ok).toBe(true);
      expect(monthJson.entries.length).toBe(1);

      // Adjacent-month entries inside the 6-week grid (2026-11-30 and 2027-01-05) are returned when includeAdjacent=1
      calendarJournal.upsertEntry({ date: "2026-11-30", content: "月末结账", category: "work" });
      calendarJournal.upsertEntry({ date: "2027-01-05", content: "新年例会", category: "important" });
      calendarJournal.upsertEntry({ date: "2027-01-20", content: "月末复盘（不在12月网格）", category: "other" });

      const adjUrl = new URL("http://127.0.0.1:19527/api/workbench/calendar/month?month=2026-12&includeAdjacent=1");
      const adjRes = (await handleDashboardHttpRequest(daemon, new Request(adjUrl), adjUrl, "127.0.0.1"))!;
      const adjJson = await adjRes.json();
      expect(adjJson.ok).toBe(true);
      expect(adjJson.entries.length).toBe(1);
      expect(adjJson.adjacentEntries.map((x: { date: string }) => x.date).sort()).toEqual([
        "2026-11-30",
        "2027-01-05",
      ]);
    } finally {
      calendarJournal.close();
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
