# Four-Agent Session Sync & Anti-Fork Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Eliminate invisible desktop sessions and duplicate/forked same-name sessions when starting or continuing Codex, Antigravity, WorkBuddy, and OpenCode sessions from the mobile app.

**Architecture:** Replace blind file replacement/forking and missing desktop index writes with WAL-safe desktop index registration (`.codex-global-state.sqlite`, `workbuddy.db`, `opencode.global.dat`), in-place SQLite WAL table merging on open idle Antigravity `.db` files, native Codex queue handoff without `thread/fork`, and explicit read-only / running guards surfaced cleanly to Android UI.

**Tech Stack:** Bun, TypeScript, `bun:sqlite` (WAL transactions), Jetpack Compose (Kotlin)

**Spec:** `docs/plans/2026-11-29-four-agent-session-sync-design.md`

## Global Constraints

- All automated tests MUST run under isolated temporary directories (`OMS_TEST_ISOLATION=1` / explicit constructor path overrides) and never touch real `~/.codex`, `~/.gemini`, `~/.workbuddy`, `~/.local/share/opencode`, or `~/Library/Application Support/ai.opencode.desktop`.
- Never probe undocumented local services or read private daemon credential files; rely strictly on sanctioned CLI flags, documented schemas, and standard SQLite WAL transactions.
- Never silently fork a new UUID or append `（手机接续）` on session continuation.

---

### Task 1: Isolated Regression & Feature Tests for All Four Backends

**Files:**
- Modify: `mac-host/tests/mobile-memory-and-agent-hub.test.ts`

**Interfaces:**
- Consumes: `AgentSessionHubOptions` extended with `opencodeDesktopDir?: string`, `isDesktopProcessRunningOverride?: (backend: AgentBackendType) => boolean`, `isFileHeldOpenOverride?: (filePath: string) => boolean`
- Produces: Comprehensive test assertions covering Codex `.codex-global-state.sqlite` + queue-on-active-writer (no fork), Antigravity in-place WAL merge (same inode & UUID) + `RUNNING` guard, WorkBuddy `--session-id` + `workbuddy.db` UPSERT + `transport='cloud'` read-only guard, and OpenCode `directory="/"` preservation + `opencode.global.dat` workspace registration.

- [x] **Step 1: Update legacy auto-fork expectations and add 4-backend sync test suite in `mac-host/tests/mobile-memory-and-agent-hub.test.ts`**
- [x] **Step 2: Run `bun test mac-host/tests/mobile-memory-and-agent-hub.test.ts` to verify new assertions fail before implementation**

---

### Task 2: Codex `.codex-global-state.sqlite` Sync, Queue Handoff & No-Fork Guard

**Files:**
- Modify: `mac-host/src/agent/agent-session-hub.ts`

**Interfaces:**
- Produces:
  - Updated `linkCodexThreadToWorkspaceProject(threadId: string, workspacePath: string, titleHint: string): void` writing missing project/thread mappings into `.codex-global-state.sqlite` (`settings` table) via `BEGIN IMMEDIATE` WAL transaction
  - Updated `launchCodexAppServerSession` that queues via `thread/queue/add` on active writer instead of calling `thread/fork`

- [x] **Step 1: Add `.codex-global-state.sqlite` transactional helper and `Codex (Aperitif)` process check**
- [x] **Step 2: Remove `thread/fork` fallback in `launchCodexAppServerSession` and route `already has an active writer` to `thread/queue/add` + rollout watcher (or explicit busy error if queueing unsupported)**

---

### Task 3: Antigravity In-Place WAL Merge, Running Guard & Orphan Reconciliation

**Files:**
- Modify: `mac-host/src/agent/agent-session-hub.ts`

**Interfaces:**
- Produces:
  - `isAgyConversationRunningOnDesktop(conversationId: string): boolean`
  - `mergeAgySqliteDatabaseInPlace(srcCliDbPath: string, dstDesktopDbPath: string): boolean`
  - Updated `syncAgyCliSessionToDesktop` keeping `finalId = realId` (never `crypto.randomUUID()`) and updating open idle Desktop `.db` files in-place without changing inode

- [x] **Step 1: Add pre-flight `CASCADE_RUN_STATUS_RUNNING` guard in `continueSession` for `agy`**
- [x] **Step 2: Implement `mergeAgySqliteDatabaseInPlace` using `ATTACH DATABASE` + `INSERT OR REPLACE` across trajectory tables, early `.pbtxt` creation, and full mobile task reconciliation**

---

### Task 4: WorkBuddy `workbuddy.db` Bridge & OpenCode Directory / Project Sync

**Files:**
- Modify: `mac-host/src/agent/agent-session-hub.ts`

**Interfaces:**
- Produces:
  - `upsertWorkBuddySessionDb(...)` maintaining `workspaces` and `sessions` rows in `workbuddy.db`
  - Cloud session classification (`canContinue: false` when `transport !== 'local'`) and strict original `cwd` retention
  - OpenCode `directory === "/"` preservation and `ensureOpenCodeWorkspaceRegisteredInDesktop(workspacePath: string)` updating `opencode.global.dat` when `OpenCode.app` is offline

- [x] **Step 1: Implement WorkBuddy `--session-id <uuid>` pre-allocation, `workbuddy.db` WAL UPSERT on start/close, original `cwd` locking, and cloud read-only guard**
- [x] **Step 2: Fix OpenCode `directory === "/"` handling, prefer authoritative `existingDetail.session.workspacePath` on continue, and register new workspaces in `opencode.global.dat`**
- [x] **Step 3: Run `bun test mac-host/tests/mobile-memory-and-agent-hub.test.ts` and verify all tests pass**

---

### Task 5: Android Read-Only Session Composer Guard & Full Suite Verification

**Files:**
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/ChisuAndMissionWorkspaces.kt`

**Interfaces:**
- Consumes: `RemoteAgentSessionUi.canContinue`
- Produces: Read-only notice bar & disabled composer input when `!session.canContinue`

- [x] **Step 1: Update `AgentSessionDetailScreen` in `ChisuAndMissionWorkspaces.kt` to respect `session.canContinue`**
- [x] **Step 2: Run full `mac-host` test suite and `./gradlew :app:compileDebugKotlin` in `android-app` to verify zero regressions**
