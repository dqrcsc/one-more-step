# Proactive Chief-of-Staff Secretary & Google Drive Knowledge Radar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade OMS into a proactive Chief-of-Staff secretary that pushes interactive mail summaries, pre-meeting preparation prompts, and daily Google Drive research digests straight into a pinned Android 「随身秘书」 chat thread + notifications (with encrypted offline mailbox replay), while retiring the standalone Android Mail Secretary inbox entry.

**Architecture:** `mac-host` adds a lightweight CloudStorage-safe `GoogleDriveRadarService` and a unified `ProactiveChiefEngine` inside `ChiefAgentHub` emitting normalized `ProactiveCard` payloads over direct encrypted RPC (`chief.proactive_push`) with automatic fallback to `wan-relay`'s existing encrypted `agent_event` mailbox (`eventType: "chief.proactive_card"`). Android routes both online pushes and replayed mailbox cards through a deduplicated ingestion handler into the pinned `chief_proactive_desk` chat thread, renders interactive action buttons via `AssistantRichCardModel`, deep-links notification taps straight to the thread, and removes the standalone "邮箱秘书" entry from the Workbench and Drawer.

**Tech Stack:** TypeScript / Bun (`mac-host`), Kotlin / Jetpack Compose / SQLite / OkHttp (`android-app`), existing E2EE `wan-relay` mailbox & `ChiefAgentHub`.

**Spec:** `docs/plans/2026-12-09-proactive-chief-secretary-design.md`

## Global Constraints

- Do NOT commit pre-existing unrelated modified/untracked files in the working tree (`CockpitRuntimeCoordinator.kt` pre-existing edits should be preserved carefully and only intentional changes staged when committing).
- Never read large `.pdf` binary content during Google Drive scanning (avoid macOS FileProvider cloud hydration stalls); prioritize `.md`, `.txt`, `.json` with per-file read caps (<= 24 KB).
- Quiet hours default to `22:30 - 07:30`: proactive cards are still written to the `随身秘书` thread, but notifications must be silent (no ring/vibration).
- Offline delivery must remain wire-compatible with the currently deployed `wan-relay` server by reusing `category = "agent_event"` with `{ eventType: "chief.proactive_card", card }`.
- Every `ProactiveCard` must carry a deterministic `cardId` deduplicated on both Mac and Android.
- Standalone "邮箱秘书" entries must be removed from Android `WorkbenchHomeView` and `CockpitNavigationDrawer`, while underlying mail sync/triage/confirmed-SMTP tools remain intact.

---

### Task 1: Google Drive Knowledge Radar Service (`mac-host`)

**Files:**
- Create: `mac-host/src/radar/drive-radar.ts`
- Test: `mac-host/tests/drive-radar.test.ts`

**Interfaces:**
- Consumes: `MailLlmInvoker` from `../mail/mail-triage.js`
- Produces:
  - `DriveRadarConfig`, `DriveRadarItem`, `DriveDailyDigest`, `DriveSearchHit`
  - `GoogleDriveRadarService` with methods:
    - `getConfig(): DriveRadarConfig`
    - `updateConfig(patch: Partial<DriveRadarConfig>): DriveRadarConfig`
    - `scanInventory(nowMs?: number): DriveScanInventory`
    - `buildDailyPush(opts?: { nowMs?: number; forceNewOrNext?: boolean; dryRun?: boolean }): Promise<DriveDailyDigest>`
    - `search(query: string, limit?: number): DriveSearchHit[]`
    - `getSnapshotSummary(): { ok: boolean; rootPaths: string[]; totalDocs: number; totalIndexPapers: number; lastDailyDateKey: string | null; recentTitles: string[] }`

- [ ] **Step 1: Write the failing test in `mac-host/tests/drive-radar.test.ts`**

Create `mac-host/tests/drive-radar.test.ts` testing:
1. 24h new/updated `.md` file priority (e.g., `论文雷达/03_每日简报/arXiv-简报-2026-12-09.md`).
2. When no files changed in 24h, evergreen fallback picks the first unpushed paper following `reading_order` from `02_RSI论文索引.json` (and correlates matching section from sibling `逐篇深读.md`), never repeating pushed paper IDs on subsequent days.
3. Large `.pdf` binary files are NOT read (a huge or unreadable placeholder `.pdf` beside an `.md` is skipped cleanly; a standalone `.pdf` without sibling `.md` records only metadata).
4. `search(query)` matches both Markdown documents and JSON index papers cleanly.

```ts
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GoogleDriveRadarService } from "../src/radar/drive-radar.js";

function makeTempWorkspace(): { homeDir: string; driveRoot: string; cleanup: () => void } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "oms-drive-radar-"));
  const homeDir = path.join(base, "home");
  const driveRoot = path.join(base, "drive", "小君协作");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(path.join(driveRoot, "论文雷达", "03_每日简报"), { recursive: true });
  fs.mkdirSync(path.join(driveRoot, "RSI 递归自我改进｜入门与经典论文"), { recursive: true });
  return {
    homeDir,
    driveRoot,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

describe("GoogleDriveRadarService", () => {
  test("prioritizes files modified in the last 24h and falls back to reading_order evergreen index items without repeats", async () => {
    const { homeDir, driveRoot, cleanup } = makeTempWorkspace();
    try {
      const nowMs = Date.parse("2026-12-09T09:00:00+08:00");
      const oldDate = new Date(nowMs - 72 * 3600 * 1000);
      const freshDate = new Date(nowMs - 2 * 3600 * 1000);

      const briefPath = path.join(driveRoot, "论文雷达", "03_每日简报", "arXiv-简报-2026-12-09.md");
      fs.writeFileSync(
        briefPath,
        "# arXiv 每日论文雷达｜2026-12-09\n\n### 1. EgoProof：结论答对了，画面证据也对吗？\n评估多模态模型是否真正看懂画面证据。\n",
        "utf8"
      );
      fs.utimesSync(briefPath, freshDate, freshDate);

      const idxPath = path.join(driveRoot, "RSI 递归自我改进｜入门与经典论文", "02_RSI论文索引.json");
      fs.writeFileSync(
        idxPath,
        JSON.stringify({
          title: "RSI 文献索引",
          reading_order: ["09", "01"],
          papers: [
            {
              id: "01",
              title: "Recursive Self-Improvement Survey",
              section_title_zh: "RSI 综述",
              authors: "Chen et al.",
              reading_level: "入门",
              theme: "综述",
              arxiv_id: "2607.07663",
              official_url: "https://arxiv.org/abs/2607.07663v1",
            },
            {
              id: "09",
              title: "Darwin Gödel Machine",
              section_title_zh: "达尔文哥德尔机",
              authors: "Zhang et al.",
              reading_level: "进阶",
              theme: "自进化",
              arxiv_id: "2505.22954",
              official_url: "https://arxiv.org/abs/2505.22954",
            },
          ],
        }),
        "utf8"
      );
      fs.utimesSync(idxPath, oldDate, oldDate);

      const pdfPath = path.join(driveRoot, "RSI 递归自我改进｜入门与经典论文", "00_RSI零基础导读.pdf");
      fs.writeFileSync(pdfPath, Buffer.from("%PDF-1.4 fake binary content"));
      fs.utimesSync(pdfPath, oldDate, oldDate);

      const svc = new GoogleDriveRadarService({
        homeDir,
        watchPaths: [driveRoot],
        llmInvoker: async () => null,
      });

      // Day 1: fresh file within 24h wins
      const day1 = await svc.buildDailyPush({ nowMs });
      expect(day1.ok).toBe(true);
      expect(day1.mode).toBe("new_updates");
      expect(day1.items.length).toBe(1);
      expect(day1.markdown).toContain("EgoProof");

      // Day 2: 48h later, no new files -> picks reading_order[0] = paper "09"
      const day2Ms = nowMs + 48 * 3600 * 1000;
      const day2 = await svc.buildDailyPush({ nowMs: day2Ms });
      expect(day2.ok).toBe(true);
      expect(day2.mode).toBe("evergreen_pick");
      expect(day2.markdown).toContain("达尔文哥德尔机");

      // Day 3: next day -> picks reading_order[1] = paper "01" (no repeat)
      const day3Ms = day2Ms + 24 * 3600 * 1000;
      const day3 = await svc.buildDailyPush({ nowMs: day3Ms });
      expect(day3.ok).toBe(true);
      expect(day3.mode).toBe("evergreen_pick");
      expect(day3.markdown).toContain("RSI 综述");

      // Search matches both JSON index and Markdown docs
      const hits = svc.search("达尔文");
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]!.title).toContain("达尔文哥德尔机");
    } finally {
      cleanup();
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test mac-host/tests/drive-radar.test.ts`
Expected: FAIL (`Cannot find module '../src/radar/drive-radar.js'`)

- [ ] **Step 3: Implement `mac-host/src/radar/drive-radar.ts`**

Implement `GoogleDriveRadarService` cleanly with:
- Auto-discovery of `~/Library/CloudStorage/GoogleDrive-*/我的云端硬盘/小君协作` (and `My Drive/小君协作`) when `watchPaths` is empty.
- Config persistence (`~/.one_more_step/radar/drive-radar-config.json`) & push-state persistence (`~/.one_more_step/radar/drive-radar-state.json`).
- Safe recursive walk (`maxDepth = 5`, skips hidden entries, `.Trash`, `node_modules`, `90_试跑归档`).
- Reads `.md`/`.txt`/`.json` capped at `24 * 1024` bytes via `fs.openSync` + `fs.readSync` so even huge text files never blow memory; never opens `.pdf` bytes.
- Parses structured paper index JSONs (`papers[]` + optional `reading_order[]`) and enriches picked papers with matching headings/snippets from sibling `.md` deep-read files if present.
- Supports optional `llmInvoker` to polish the Chinese briefing with deterministic structured fallback when LLM returns `null` or throws.
- Exposes `buildDailyPush`, `search`, `scanInventory`, `getConfig`, `updateConfig`, and `getSnapshotSummary`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test mac-host/tests/drive-radar.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add mac-host/src/radar/drive-radar.ts mac-host/tests/drive-radar.test.ts
git commit -m "feat(radar): add Google Drive knowledge radar with 24h-new priority and evergreen deduplication"
```

---

### Task 2: Unified Proactive Chief Engine (`mac-host`)

**Files:**
- Create: `mac-host/src/chief/proactive-engine.ts`
- Test: `mac-host/tests/proactive-engine.test.ts`

**Interfaces:**
- Consumes: `MailSecretaryService`, `DingTalkWorkspaceBridge`, `GoogleDriveRadarService`, `MailLlmInvoker`
- Produces:
  - `ProactiveCard`, `ProactiveCardAction`, `ProactiveCardKind`, `ProactiveConfig`, `ProactiveState`
  - `ProactiveChiefEngine` with methods:
    - `getConfig(): ProactiveConfig`
    - `updateConfig(patch: Partial<ProactiveConfig>): ProactiveConfig`
    - `getStatus(): Record<string, unknown>`
    - `isQuietHours(nowMs?: number): boolean`
    - `handleMailSyncCompleted(nowMs?: number): Promise<ProactiveCard[]>`
    - `runTick(nowMs?: number): Promise<{ emitted: ProactiveCard[] }>`
    - `dismissCard(cardId: string, meetingEventKey?: string): { ok: boolean }`
    - `buildTestCard(kind: "mail" | "meeting" | "drive", nowMs?: number): Promise<ProactiveCard>`

- [ ] **Step 1: Write failing tests in `mac-host/tests/proactive-engine.test.ts`**

Test all core rules from the spec:
1. **Mail real-time trigger**: `urgent` and `needsReply` mails emit `mail_alert` cards once (deduplicated on second sync); `noise` and regular `digest` do NOT trigger real-time alerts.
2. **Mail morning/evening digest**: At `08:30` / `20:00`, remaining unpushed `action`/`digest` mails bundle into a single `mail_digest` card (deduplicated per slot).
3. **Meeting pre-90m & eve-20:30 trigger**:
   - Meeting starting in 90 minutes emits `meeting_prep_ask` with actions (`快速出提纲`, `深度调研准备`, `不用准备`) and does not fire twice.
   - At `20:30`, a meeting tomorrow at `09:00` (< `10:00`) emits `meeting_prep_ask` (`slot = "eve_2030"`); a meeting tomorrow at `14:00` does NOT trigger at `20:30`.
4. **Google Drive daily trigger**: At `09:00`, invokes `driveRadar.buildDailyPush()` and emits a `drive_daily` card with actions (`展开深讲`, `语音聊这篇`, `换一篇`), deduplicated per dateKey.
5. **Quiet hours**: `23:15` and `06:30` report `isQuietHours() === true`; `09:00` and `21:00` report `false`.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test mac-host/tests/proactive-engine.test.ts`
Expected: FAIL (`Cannot find module '../src/chief/proactive-engine.js'`)

- [ ] **Step 3: Implement `mac-host/src/chief/proactive-engine.ts`**

Implement `ProactiveChiefEngine` with:
- Persistent state in `~/.one_more_step/chief/proactive-state.json` (bounded ring/map of sent `cardIds`, `sentMailIds`, `dismissedMeetingKeys`, `lastDigestSlots`, `lastDriveDateKey`, `lastMeetingPollAtMs`).
- Configurable schedule defaults: `mailMorningTime = "08:30"`, `mailEveningTime = "20:00"`, `driveDailyTime = "09:00"`, `eveMeetingTime = "20:30"`, `meetingLeadMinutes = 90`, `quietStart = "22:30"`, `quietEnd = "07:30"`.
- `deliverCard` callback hook returning `{ deliveredVia: "direct" | "mailbox" | "none" }` so `oms-daemon` plugs in dual-channel online RPC + offline encrypted mailbox delivery cleanly.
- `buildTestCard(kind)` that uses real mail/schedule/drive data when available and falls back to realistic sample data if empty, so `oms chief proactive test` always works for live verification.

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test mac-host/tests/proactive-engine.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add mac-host/src/chief/proactive-engine.ts mac-host/tests/proactive-engine.test.ts
git commit -m "feat(chief): add ProactiveChiefEngine for mail alerts, meeting prep asks, and Drive daily pushes"
```

---

### Task 3: Wire Proactive Engine & Drive Radar into `ChiefAgentHub`, `MailSecretaryService`, `oms-daemon`, and CLI (`mac-host`)

**Files:**
- Modify: `mac-host/src/mail/mail-service.ts` (add `onSyncCompleted?: () => void | Promise<void>` hook called at end of `syncAllAccounts`)
- Modify: `mac-host/src/chief/chief-agent-hub.ts` (attach `driveRadar`, `proactive`, register `chief_drive_radar`, `chief_drive_search`, `chief_proactive_dismiss`, include `driveRadar` summary in `buildCloudSnapshotPayload`, call `proactive.runTick(nowMs)` in `runSchedulerTick`)
- Modify: `mac-host/src/chief/index.ts` (export proactive engine & drive radar types)
- Modify: `mac-host/src/daemon/oms-daemon.ts` (wire `deliverProactiveCard` via online `chief.proactive_push` RPC with offline `session.postWanMailboxEnvelope("agent_event", ...)` fallback; wire `mail.onSyncCompleted` → `chief.proactive.handleMailSyncCompleted()`; add RPCs `chief.proactive.test` / `chief.proactive.status` / `chief.proactive.dismiss`)
- Modify: `mac-host/src/cli/index.ts` (add `oms chief proactive status|tick|test --kind mail|meeting|drive` and `oms chief drive daily|search`)
- Modify: `mac-host/tests/chief-agent-hub.test.ts` (add tests for `chief_drive_radar`, `chief_drive_search`, `chief_proactive_dismiss`, and `buildCloudSnapshotPayload().drive`)

**Interfaces:**
- Consumes: `GoogleDriveRadarService`, `ProactiveChiefEngine`, `OmsSessionManager.callPhone`, `OmsSessionManager.postWanMailboxEnvelope`
- Produces:
  - Phone RPC `chief.proactive_push` (Mac -> Phone, payload: `ProactiveCard`)
  - Offline mailbox event `category: "agent_event"`, payload `{ eventType: "chief.proactive_card", card: ProactiveCard }`
  - Host RPC `chief.tool.execute` supporting `chief_drive_radar`, `chief_drive_search`, `chief_proactive_dismiss`
  - CLI commands `oms chief proactive ...` and `oms chief drive ...`

- [ ] **Step 1: Add failing tests in `mac-host/tests/chief-agent-hub.test.ts`**

Add tests asserting:
- `hub.executeTool("chief_drive_radar", {})` returns `ok: true` with spoken summary and markdown.
- `hub.executeTool("chief_drive_search", { query: "RSI" })` returns matching Drive hits.
- `hub.executeTool("chief_proactive_dismiss", { cardId: "meeting:ev1:pre_90m" })` returns `ok: true`.
- `hub.buildCloudSnapshotPayload()` includes `drive` summary field.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test mac-host/tests/chief-agent-hub.test.ts`
Expected: FAIL on unknown tool `chief_drive_radar`

- [ ] **Step 3: Wire `MailSecretaryService`, `ChiefAgentHub`, `oms-daemon.ts`, and `cli/index.ts`**

1. In `MailSecretaryService`, add optional `onSyncCompleted` hook and fire it after `syncAllAccounts` discovers new messages.
2. In `ChiefAgentHub`, instantiate `GoogleDriveRadarService` and `ProactiveChiefEngine`, add `deliverProactiveCard` hook to `ChiefAgentHooks`, route `chief_drive_radar`, `chief_drive_search`, `chief_proactive_dismiss` in `executeTool`, add `drive` block to `buildCloudSnapshotPayload`, and tick `this.proactive.runTick(nowMs)` inside `runSchedulerTick`.
3. In `oms-daemon.ts`, wire `deliverProactiveCard`:
   - Always show Mac desktop notification (unless quiet hours).
   - If `this.session.getActiveTier() !== "DISCONNECTED"`, try `await this.session.callPhone("chief.proactive_push", card)`.
   - If disconnected or RPC throws, call `this.session.postWanMailboxEnvelope("agent_event", card.priority, { eventType: "chief.proactive_card", card }, card.cardId)`.
4. In `cli/index.ts`, add `oms chief proactive status|tick|test [--kind mail|meeting|drive]` and `oms chief drive [daily|search <query>]`.

- [ ] **Step 4: Run full Mac test suite**

Run: `bun test mac-host/tests/drive-radar.test.ts mac-host/tests/proactive-engine.test.ts mac-host/tests/chief-agent-hub.test.ts`
Expected: All PASS

- [ ] **Step 5: Commit**

```bash
git add mac-host/src/mail/mail-service.ts mac-host/src/chief/chief-agent-hub.ts mac-host/src/chief/index.ts mac-host/src/daemon/oms-daemon.ts mac-host/src/cli/index.ts mac-host/tests/chief-agent-hub.test.ts
git commit -m "feat(chief): wire proactive secretary engine, Drive tools, and dual-channel push delivery"
```

---

### Task 4: Android Proactive Card Protocol, Deduplication, Quiet Hours & Pinned Thread Ingestion

**Files:**
- Create: `android-app/app/src/main/java/com/oms/client/cockpit/ProactiveChiefModels.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/ChatMemoryRepository.kt` (add `PROACTIVE_SECRETARY_THREAD_ID = "chief_proactive_desk"`, `ensureProactiveSecretaryThread()`, and `updateMessageRichCardStatus(...)`)
- Modify: `android-app/app/src/main/java/com/oms/client/transport/OmsTransportClient.kt` (handle online host RPC `"chief.proactive_push"` and WAN mailbox `agent_event` with `eventType == "chief.proactive_card"`)
- Modify: `android-app/app/src/main/java/com/oms/client/capability/NotificationExecutor.kt` (add `EXTRA_OPEN_THREAD_ID = "open_thread_id"` and helper `showProactiveSecretaryNotification(title, body, threadId, silent)`)
- Modify: `android-app/app/src/main/java/com/oms/client/ui/MainActivity.kt` (forward `EXTRA_OPEN_THREAD_ID` to `CockpitRuntimeCoordinator.requestOpenThread(threadId)`)
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/CockpitRuntimeCoordinator.kt` (add `pendingOpenThreadId` StateFlow, `onIncomingProactiveCard(JSONObject)`, `executeProactiveCardAction(...)`, `openProactiveSecretaryDesk()`)
- Test: `android-app/app/src/test/java/com/oms/client/cockpit/ProactiveChiefModelsTest.kt`

**Interfaces:**
- Consumes: `ChatMemoryRepository`, `NotificationExecutor`, `OmsTransportClient.callHostRpc`
- Produces:
  - `ProactiveCardPayload`, `ProactiveCardActionUi`, `ProactiveCardDedupeStore`, `ProactiveQuietHours`
  - `CockpitRuntimeCoordinator.onIncomingProactiveCard(raw: JSONObject)`
  - `CockpitRuntimeCoordinator.executeProactiveCardAction(threadId: String, messageId: String, card: AssistantRichCardModel, action: ProactiveCardActionUi)`
  - `CockpitRuntimeCoordinator.openProactiveSecretaryDesk()`

- [ ] **Step 1: Write failing JUnit test in `android-app/app/src/test/java/com/oms/client/cockpit/ProactiveChiefModelsTest.kt`**

Test:
1. Parsing a `ProactiveCardPayload` JSON (with `actions` array of `chat_prompt`, `chief_tool`, `live_voice`) into `AssistantRichCardModel` and round-tripping `extra` JSON back into `List<ProactiveCardActionUi>`.
2. `ProactiveCardDedupeStore` rejects duplicate `cardId` and caps history cleanly.
3. `ProactiveQuietHours.isQuiet(hour, minute)` returns `true` for `22:30`, `23:59`, `00:15`, `07:29`, and `false` for `07:30`, `12:00`, `22:29`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd android-app && ./gradlew :app:testDebugUnitTest --tests "com.oms.client.cockpit.ProactiveChiefModelsTest"`
Expected: FAIL (`Unresolved reference: ProactiveChiefModels`)

- [ ] **Step 3: Implement `ProactiveChiefModels.kt` and wire Android ingestion & deep-link**

1. Create `ProactiveChiefModels.kt` with `ProactiveCardActionUi`, `ProactiveCardPayload`, JSON parser/serializer to `AssistantRichCardModel`, `ProactiveQuietHours`, and `ProactiveCardDedupeStore` (in-memory + `SharedPreferences` backed).
2. Add `ensureProactiveSecretaryThread()` and `updateMessageRichCardStatus()` to `ChatMemoryRepository.kt`.
3. Add `"chief.proactive_push"` handler and `chief.proactive_card` mailbox routing to `OmsTransportClient.kt`.
4. Add `EXTRA_OPEN_THREAD_ID` notification deep-link support in `NotificationExecutor.kt` and `MainActivity.kt`.
5. Add `onIncomingProactiveCard`, `executeProactiveCardAction`, `openProactiveSecretaryDesk`, and `pendingOpenThreadId` to `CockpitRuntimeCoordinator.kt`.

- [ ] **Step 4: Run JUnit test to verify it passes**

Run: `cd android-app && ./gradlew :app:testDebugUnitTest --tests "com.oms.client.cockpit.ProactiveChiefModelsTest"`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add android-app/app/src/main/java/com/oms/client/cockpit/ProactiveChiefModels.kt android-app/app/src/main/java/com/oms/client/cockpit/ChatMemoryRepository.kt android-app/app/src/main/java/com/oms/client/transport/OmsTransportClient.kt android-app/app/src/main/java/com/oms/client/capability/NotificationExecutor.kt android-app/app/src/main/java/com/oms/client/ui/MainActivity.kt android-app/app/src/test/java/com/oms/client/cockpit/ProactiveChiefModelsTest.kt
```
*(Note: for `CockpitRuntimeCoordinator.kt`, carefully keep the pre-existing uncommitted diff intact or verify before staging.)*

---

### Task 5: Android Interactive Proactive Card UI, Voice/Chat Drive Tools & Retiring Standalone Mail Secretary Entry

**Files:**
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/AssistantRichCards.kt` (render `chief_mail_alert`, `chief_mail_digest`, `chief_meeting_prep`, `chief_drive_daily` cards with interactive action buttons and resolved status pill)
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/ChatWorkspaceView.kt` (pass live-voice launcher callback to `InlineAssistantRichCardView`)
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/CockpitShell.kt` (observe `pendingOpenThreadId` to jump to `随身秘书` thread; remove `showMailSecretary` modal hook from primary navigation and wire `onOpenProactiveSecretary`)
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/WorkbenchHomeView.kt` (replace standalone `邮箱秘书` tile with `随身秘书` tile opening the pinned secretary desk)
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/CockpitNavigationDrawer.kt` (remove standalone `邮箱秘书` drawer item)
- Modify: `android-app/core/ai-engine/src/main/kotlin/com/oms/core/ai/RealtimeVoiceProtocol.kt` (register `chief_drive_radar` and `chief_drive_search` tools for OpenAI Realtime & Gemini Live)
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/AssistantToolRegistryAndDispatcher.kt` (document `chief_drive_radar` & `chief_drive_search` in text chat chief_tool prompt)
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/ChiefOfflineFallbackEngine.kt` (answer `chief_drive_radar` / `chief_drive_search` from offline `cloudSnapshot.drive` when Mac is offline)

**Interfaces:**
- Consumes: `ProactiveCardActionUi`, `CockpitRuntimeCoordinator.executeProactiveCardAction`, `CockpitRuntimeCoordinator.openProactiveSecretaryDesk`
- Produces: Interactive proactive cards inside `ChatWorkspaceView`, direct voice handoff with card context, Drive voice/chat tools, simplified Workbench & Drawer navigation.

- [ ] **Step 1: Add offline fallback unit test for `chief_drive_radar` / `chief_drive_search` in `ChiefOfflineFallbackEngineTest.kt`**

Add a test passing a snapshot with `drive` summary to `ChiefOfflineFallbackEngine.executeOfflineTool("chief_drive_radar", ...)` and `"chief_drive_search"`, asserting non-empty offline Chinese response.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd android-app && ./gradlew :app:testDebugUnitTest --tests "com.oms.client.cockpit.ChiefOfflineFallbackEngineTest"`
Expected: FAIL (unsupported tool `chief_drive_radar`)

- [ ] **Step 3: Implement UI card rendering, Drive tools, and remove standalone Mail Secretary entry points**

1. Add `InlineProactiveChiefCard` in `AssistantRichCards.kt` dispatched for `chief_mail_alert`, `chief_mail_digest`, `chief_meeting_prep`, `chief_drive_daily`. Show category badge, title/subtitle, resolved pill when `card.status == "RESOLVED"`, and horizontal/wrapped interactive buttons calling `coordinator.executeProactiveCardAction(...)` (or `onOpenLiveVoiceWithContext` for `live_voice` actions).
2. Update `ChatWorkspaceView.kt` and `CockpitShell.kt` to connect `onOpenLiveVoiceWithContext` and observe `coordinator.pendingOpenThreadId` so tapping a notification switches immediately to the `随身秘书` thread.
3. Replace `邮箱秘书` tile in `WorkbenchHomeView.kt` with `随身秘书` (`onOpenProactiveSecretary`), and remove `邮箱秘书` item from `CockpitNavigationDrawer.kt`.
4. Add `chief_drive_radar` and `chief_drive_search` declarations to `RealtimeVoiceProtocol.kt`, `AssistantToolRegistryAndDispatcher.kt`, and offline support in `ChiefOfflineFallbackEngine.kt`.

- [ ] **Step 4: Run Android unit tests and build Debug APK**

Run: `cd android-app && ./gradlew :core:ai-engine:test :app:testDebugUnitTest :app:assembleDebug`
Expected: All unit tests PASS and `assembleDebug` succeeds with 0 errors.

- [ ] **Step 5: Commit**

Commit task changes cleanly.

---

### Task 6: End-to-End Verification & Live Dry Run

**Files:**
- Verify all modified files & tests across `mac-host` and `android-app`.

- [ ] **Step 1: Run full `mac-host` tests**

Run: `bun test mac-host/tests/drive-radar.test.ts mac-host/tests/proactive-engine.test.ts mac-host/tests/chief-agent-hub.test.ts mac-host/tests/mail-secretary.test.ts`
Expected: All PASS.

- [ ] **Step 2: Verify real local Google Drive scan via CLI**

Run: `bun run mac-host/src/cli/index.ts chief drive daily --dry-run`
Expected: Detects `~/Library/CloudStorage/GoogleDrive-caoshengcai2026@gmail.com/我的云端硬盘/小君协作`, outputs structured daily summary without blocking on PDFs.

- [ ] **Step 3: Verify `oms chief proactive test` dry run**

Run: `bun run mac-host/src/cli/index.ts chief proactive test --kind drive --dry-run`
Expected: Prints a valid `ProactiveCard` JSON payload ready for phone delivery.

- [ ] **Step 4: Run full Android tests and confirm APK output**

Run: `cd android-app && ./gradlew :core:ai-engine:test :app:testDebugUnitTest :app:assembleDebug`
Expected: BUILD SUCCESSFUL.
