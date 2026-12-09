# OMS Proactive Chief-of-Staff Secretary & Google Drive Knowledge Radar Design

Date: 2026-12-09
Status: Approved

## 1. Background & Problem Statement

OMS currently exposes Mail Secretary (`MailSecretaryScreen`), DingTalk schedule/todo queries, Meeting Prep (`prepare_meeting`), and HuggingFace Model Radar through `ChiefAgentHub` and voice/chat tools. However, the mobile experience has two major gaps:

1. **Fragmented & Passive Mail UI**: The standalone "邮箱秘书" screen on Android behaves like a basic passive inbox viewer rather than a personal secretary. Users already interact via chat and full-duplex voice, where email and schedule are just parts of the secretary's responsibility.
2. **Missing Proactive Initiative & Google Drive Knowledge Loop**:
   - Important emails do not proactively push concise summaries with one-tap actions into the secretary conversation.
   - Upcoming meetings do not proactively initiate a conversation asking whether materials should be prepared.
   - Research assets already stored in Google Drive (papers, daily radars, open-source investigations under `我的云端硬盘/小君协作` and configurable folders) are not monitored or pushed daily.

## 2. Core Product Decisions (Validated)

1. **Single Conversational Entry Point**: All proactive reminders land inside a dedicated pinned Android chat thread (**「随身秘书」**, `threadId = "chief_proactive_desk"`) as interactive cards + system notifications. Tapping a notification opens this thread directly for text or voice follow-up. Standalone "邮箱秘书" entry points are removed from the Android Workbench Home and Navigation Drawer (underlying mail sync, triage, and confirmed SMTP sending remain intact for the secretary and Mac Workbench).
2. **Google Drive Daily Radar Policy**: Default watch root is the locally mounted Google Drive folder `我的云端硬盘/小君协作` (auto-discovered under `~/Library/CloudStorage/GoogleDrive-*`, extensible via config). Strategy: **24h new/updated research first**; if nothing changed in the past 24 hours, select 1 unseen item from existing collections/indices as a deduplicated "Daily Deep-Read Reminder".
3. **Hybrid Trigger Cadence & Quiet Hours**:
   - **Mail**: Real-time proactive alert cards for newly synced `urgent` or `needsReply` emails; remaining `action` / high-value `digest` items bundled into morning (`08:30`) and evening (`20:00`) summary cards.
   - **Schedule**: Proactive meeting-prep conversation card **90 minutes** before regular meetings (75–105 min window); meetings starting before `10:00` the next day are instead asked the **previous evening at `20:30`**.
   - **Google Drive**: Fixed daily push at **`09:00`** (staggered from the `08:30` morning brief).
   - **Quiet Hours**: **`22:30 - 07:30`** (configurable). Cards generated during quiet hours are still written quietly to the secretary thread and delivered silently without audible ring/vibration.

## 3. Architecture & Protocol

### 3.1 Unified `ProactiveCard` Payload

Every proactive trigger emits a normalized `ProactiveCard`:

```ts
export type ProactiveCardKind =
  | "mail_alert"
  | "mail_digest"
  | "meeting_prep_ask"
  | "drive_daily";

export interface ProactiveCardAction {
  id: string;
  label: string;
  style?: "primary" | "secondary" | "ghost";
  mode: "chat_prompt" | "chief_tool" | "live_voice";
  prompt?: string;            // Sent to secretary thread when mode === "chat_prompt" or voice context
  toolName?: string;          // Executed via chief.tool.execute when mode === "chief_tool"
  toolArgs?: Record<string, unknown>;
  resolvedLabel?: string;     // Displayed badge after lightweight action completes
}

export interface ProactiveCard {
  cardId: string;             // Idempotency key, e.g. mail:<id>, meeting:<eventId>:<slot>, drive:<dateKey>
  kind: ProactiveCardKind;
  title: string;
  subtitle: string;
  assistantMarkdown: string;  // Secretary conversational body rendered as chat message content
  notificationTitle: string;
  notificationBody: string;
  actions: ProactiveCardAction[];
  priority: "urgent" | "normal";
  respectQuietHours: boolean;
  createdAtMs: number;
  metadata?: Record<string, unknown>;
}
```

### 3.2 Dual-Channel Reliable Delivery (Online Push + Encrypted Offline Mailbox)

1. **Online Direct Push**: When the phone is connected (`session.getActiveTier() !== "DISCONNECTED"`), `oms-daemon` sends encrypted RPC `chief.proactive_push` directly to Android.
2. **Offline / Fallback Delivery**: If the phone is disconnected or direct RPC fails/times out, `oms-daemon` wraps the `ProactiveCard` inside the existing `wan-relay` encrypted mailbox using the already-supported `"agent_event"` category (`{ eventType: "chief.proactive_card", card }`). This ensures zero-downtime compatibility with the deployed `wan-relay` server while guaranteeing end-to-end encrypted persistence and automatic replay upon phone reconnection.
3. **End-to-End Idempotency**: Both Mac (`~/.one_more_step/chief/proactive-state.json`) and Android (`SharedPreferences` ring buffer of seen `cardId`s) deduplicate by `cardId` so retries or replay never create duplicate chat bubbles or duplicate notifications.

## 4. Mac-Side Proactive Pipelines (`mac-host`)

### 4.1 Google Drive Knowledge Radar (`mac-host/src/radar/drive-radar.ts`)

- **Mount Discovery & Config**: Persisted in `~/.one_more_step/radar/drive-radar-config.json`. Automatically locates `~/Library/CloudStorage/GoogleDrive-*/我的云端硬盘/小君协作` (or `My Drive/小君协作`) and supports arbitrary extra watched paths.
- **CloudStorage-Safe Scanning**:
  - Recursively walks watched folders (depth-bounded, ignoring hidden files and `.Trash`).
  - Reads lightweight text formats (`.md`, `.txt`, `.json`) capped per file (e.g., 24 KB excerpt) to produce rich summaries without hanging on large binaries.
  - **Never reads large `.pdf` binary content** (avoiding macOS FileProvider cloud hydration stalls); only records PDF filenames/folder titles when no sibling `.md` exists.
  - Parses JSON paper index files (such as `02_RSI论文索引.json`) into individual indexable paper entries so large topic folders can be dripped out one paper per quiet day.
- **Selection Strategy (`09:00` daily)**:
  - **New/Updated Priority**: Files modified within the past 24 hours whose `(relPath, mtimeMs)` has not been pushed yet are synthesized via OMS LLM (with deterministic offline structured fallback) into a concise "今日 Drive 调研速览" card.
  - **Evergreen Deep-Read Fallback**: If no new files arrived in 24h, picks 1 unpushed item (prioritizing unpushed JSON index paper entries or topic `.md` guides) and generates a "每日专题精读提醒" card.
  - Tracks pushed files and index entries in `~/.one_more_step/radar/drive-radar-state.json`.
- **Chief Tools & Cloud Snapshot**:
  - Registers `chief_drive_radar` (daily digest / pick next evergreen item) and `chief_drive_search` (keyword search across Drive markdown/JSON research notes) in `ChiefAgentHub`, `RealtimeVoiceProtocol`, and `AssistantToolRegistryAndDispatcher`.
  - Includes compact Drive radar summary inside `buildCloudSnapshotPayload` for offline voice/chat queries.

### 4.2 Unified Proactive Engine (`mac-host/src/chief/proactive-engine.ts`)

Runs inside `ChiefAgentHub`'s 60-second scheduler tick plus Mail sync hook:

1. **Mail Proactive Pipeline**:
   - Hooks into `MailSecretaryService` post-sync: newly discovered `urgent` or `needsReply` messages (not yet in `sentMailIds`) immediately emit `mail_alert` cards with actions: `起草回复` (`chat_prompt`), `标为已读` (`chief_tool: chief_mail_action`), `忽略` (`chief_tool: chief_proactive_dismiss`).
   - At `08:30` and `20:00`: bundles remaining unpushed `action` and top `digest` mails into a single `mail_digest` card in the secretary chat thread (with `查看行动项` and `归档广告噪音` buttons).
2. **Schedule Meeting-Prep Pipeline**:
   - Refreshes DingTalk `today` and `tomorrow` schedules every 15 minutes (cached).
   - For each non-cancelled meeting:
     - If meeting starts within `75..105` minutes from now → emits `meeting_prep_ask` (`slot = "pre_90m"`).
     - At `20:30`, for any meeting tomorrow starting before `10:00` → emits `meeting_prep_ask` (`slot = "eve_2030"`).
   - Enriches prompt with quick count of related recent emails / vault notes and asks whether to prepare materials, with actions:
     - `快速出提纲` (`chat_prompt` → triggers `chief_prepare_meeting` lightweight pack)
     - `深度调研准备` (`chat_prompt` → triggers `chief_prepare_meeting` with `deepPrep: true`)
     - `不用准备` (`chief_tool: chief_proactive_dismiss`)
3. **Google Drive Daily Pipeline**:
   - At `09:00` (configurable), runs `driveRadar.buildDailyPush()` and emits `drive_daily` card with actions:
     - `展开深讲` (`chat_prompt`)
     - `语音聊这篇` (`live_voice`)
     - `换一篇` (`chat_prompt` requesting next unpushed Drive topic)
4. **CLI & Manual Test Support**:
   - Adds `oms chief proactive status`, `oms chief proactive tick`, `oms chief proactive test --kind mail|meeting|drive`, and `oms chief drive [search|daily]`.

## 5. Android-Side Experience Upgrade (`android-app`)

1. **Pinned Secretary Thread (`chief_proactive_desk`)**:
   - `ChatMemoryRepository` provides `ensureProactiveSecretaryThread()` creating/returning a pinned thread titled `随身秘书`.
   - Incoming `chief.proactive_push` RPCs and `wan-relay` `chief.proactive_card` mailbox deliveries route through a single `ProactiveCardIngestionHandler` (dedupe by `cardId`, persist assistant message + `AssistantRichCardModel` with serialized `actions` in `extra`, check quiet hours `22:30-07:30`, post notification).
2. **Interactive Rich Card Rendering**:
   - Extend the existing `AssistantRichCardModel` renderer in the chat message list to display proactive cards (`chief_mail_alert`, `chief_mail_digest`, `chief_meeting_prep`, `chief_drive_daily`) with compact action buttons:
     - `chat_prompt`: appends and sends the prompt directly in the `随身秘书` thread.
     - `chief_tool`: executes `chief.tool.execute` via `transportClient`, updates the card `status` to `"RESOLVED"` with `resolvedLabel` persisted in SQLite.
     - `live_voice`: launches Live Voice overlay seeded with the card's topic & summary context.
3. **Notification Deep-Link**:
   - Tapping a proactive secretary notification passes `EXTRA_OPEN_THREAD_ID = "chief_proactive_desk"` to `MainActivity` / `CockpitShell`, switching immediately to the Chat view on the `随身秘书` thread.
4. **UI Simplification**:
   - Remove standalone `邮箱秘书` tile from `WorkbenchHomeView` (replace with direct `随身秘书` entry to the pinned proactive desk) and remove `邮箱秘书` item from `CockpitNavigationDrawer`.
   - Keep `MailSecretaryModels` / mail RPCs intact in backend & voice/chat tools.

## 6. Verification Plan

- **Mac Host Unit Tests (`bun test`)**:
  - `drive-radar.test.ts`: local mount scanning, 24h new-item priority, evergreen JSON index + Markdown rotation without duplicates, large PDF skip guard, keyword search.
  - `proactive-engine.test.ts`: urgent/needsReply real-time mail trigger, morning/evening digest batching, 90m pre-meeting & 20:30 eve trigger for pre-10:00 meetings, quiet-hours flagging, offline mailbox fallback, `cardId` idempotency.
- **Android Unit Tests & Build (`./gradlew :app:testDebugUnitTest :app:assembleDebug`)**:
  - Proactive card JSON parsing, `cardId` deduplication, quiet-hours evaluation, action execution mapping, and full debug APK compilation.
- **Live Verification**:
  - Run `oms chief proactive test --kind drive` / `mail` / `meeting` to validate end-to-end delivery to the paired phone.
