# Living Memory V2 (Structured Dual-Speed Memory Engine) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade the personal assistant's memory engine to a 6-dimension structured profile with semantic conflict replacement (Supersede), immediate `memory_manage` tool, single-turn high-signal detection, offline evolution queue, read-only Mac active session topic feedback, and topic-aware dynamic prompt injection.

**Architecture:** `SecretaryCore` on Mac upgrades `secretary_state.json` (with lossless auto-migration from v1 flat entries) to store 6-dimension `ProfileMemoryEntry` records with `confidence`, `pinned`, `supersededFromId`, and Delta evolution (`secretary.memory.evolve_v2`), plus read-only 72h Mac session focus aggregation. On Android, `ChatMemoryRepository` adds an offline `pending_memory_evolutions` SQLite queue, `MemorySignalDetector` catches high-signal single turns, `MemoryPromptComposer` injects Core Anchors + Topic-Relevant Recall within ~350 tokens, and `MemoryCenterScreen` exposes 6-dimension filtering and pinning.

**Tech Stack:** TypeScript / Bun (`shared-protocol`, `mac-host`), Kotlin / SQLite / Jetpack Compose / JUnit (`android-app`).

**Spec:** `docs/plans/2026-11-30-agent-routing-and-memory-v2-design.md`

## Global Constraints

- Lossless automatic migration from existing `~/.one_more_step/chat/secretary_state.json` v1 entries; zero user memories dropped.
- Strict Vault isolation: neither mobile dialogue evolution nor Mac active-session focus synthesis may write into `VAULT_ROOT`.
- Deleted entries remain blocked by `forgottenFingerprints` tombstones unless explicitly re-added by the user.
- Never auto-evict `pinned` or `source === "manual" | "explicit_tool"` profile entries.
- Total injected `<PERSONAL_SECRETARY_MEMORY>` prompt budget stays around ~350 tokens (<= 8 Core Anchors + <= 5 Topic-Relevant Recall items).

---

## File Structure

- Modify: `shared-protocol/src/types.ts` — Add `MemoryDimension`, `MemoryDeltaOp`, extend `LivingMemoryEntry` and `SecretaryBriefSnapshot` (`desktopFocusItems?: string[]`).
- Modify: `mac-host/src/memory/secretary-core.ts` — Auto-migrate v1 entries to 6 dimensions, implement `applyMemoryDeltas(...)` (`add | update | reinforce | forget`), pin/edit support, 64-entry balanced cap, and `extractDesktopSessionFocus(agentSessions)` (read-only 72h titles/projects).
- Modify: `mac-host/src/daemon/oms-daemon.ts` — Add `secretary.memory.evolve_v2` RPC and extend `memory.entry.upsert` (`dimension`, `pinned`) in both phone RPC and local IPC.
- Create: `mac-host/tests/living-memory-v2.test.ts` — Unit tests for v1 migration, Delta supersede/reinforce/forget, tombstone blocking, pinned protection, and read-only desktop focus extraction.
- Modify: `android-app/core/ai-engine/src/main/kotlin/com/oms/core/ai/AudioTranscribeAndTools.kt` — Upgrade `MemoryEvolutionResult` & `distillMemoryEvolution` to output structured Delta ops (`add | update | reinforce | forget`) with dimensions against existing ID-tagged profile entries.
- Create: `android-app/app/src/main/java/com/oms/client/cockpit/MemoryEngineV2.kt` — `MemorySignalDetector` (zero-latency single-turn high-signal detector) and `MemoryPromptComposer` (Core Anchors + Topic-Relevant keyword scoring within token budget).
- Create: `android-app/app/src/test/java/com/oms/client/cockpit/MemoryEngineV2Test.kt` — Unit tests for signal detection, dynamic recall ranking, and budget enforcement.
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/ChatMemoryRepository.kt` — Bump `DB_VERSION = 3`, add `pending_memory_evolutions` table (`enqueueMemoryEvolution`, `listPendingMemoryEvolutions`, `ackMemoryEvolution`).
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/AssistantToolRegistryAndDispatcher.kt` — Register `memory_manage` tool (`remember | correct | forget | list`).
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/CockpitRuntimeCoordinator.kt` — Wire `memory_manage` tool + immediate local optimistic apply + offline queue replay in `flushPendingSyncToMac()`, single-turn signal trigger, agent reassignment behavior feedback, and dynamic `MemoryPromptComposer` injection.
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/AssistantRichCards.kt` — Add compact undoable `memory_saved` pill card (`🧠 已记住 / 已更新`).
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/MemoryCenterScreen.kt` — Add 6-dimension filter pills, pin toggle button, dimension badge, and confidence/observation indicator.

---

### Task 1: Shared Protocol Types & Mac `SecretaryCore` V2 (6 Dimensions + Delta Supersede + Desktop Focus)

**Files:**
- Modify: `shared-protocol/src/types.ts:688-725`
- Modify: `mac-host/src/memory/secretary-core.ts`
- Modify: `mac-host/src/daemon/oms-daemon.ts:1598-1668` and `3327-3360`
- Test: `mac-host/tests/living-memory-v2.test.ts`

**Interfaces:**
- Produces in `@oms/shared-protocol`: `MemoryDimension`, `MemoryDeltaOp`, updated `LivingMemoryEntry` (`dimension`, `confidence`, `pinned`, `supersededFromId`), `SecretaryBriefSnapshot.desktopFocusItems`
- Produces in `SecretaryCore`: `applyMemoryDeltas({ opId?, deltas, implicitCommitments })`, `extractDesktopSessionFocus(agentSessions, nowMs)`
- Produces RPC: `secretary.memory.evolve_v2`

- [ ] **Step 1: Write failing unit tests in `mac-host/tests/living-memory-v2.test.ts`**

```ts
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SecretaryCore } from "../src/memory/secretary-core.js";

describe("SecretaryCore V2", () => {
  test("auto-migrates v1 secretary_state.json without losing entries", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oms-memv2-"));
    try {
      const chatDir = path.join(tmp, "chat");
      fs.mkdirSync(chatDir, { recursive: true });
      fs.writeFileSync(
        path.join(chatDir, "secretary_state.json"),
        JSON.stringify({
          profileItems: ["主力用 Codex", "回复先给结论"],
          profileEntries: [
            { id: "mem_1", text: "主力用 Codex", source: "auto", observations: 2, createdAtMs: 1000, lastSeenAtMs: 2000 },
            { id: "mem_2", text: "回复先给结论", source: "manual", observations: 1, createdAtMs: 1000, lastSeenAtMs: 2000 },
          ],
          commitments: [],
          dismissedNudges: {},
          updatedAtIso: "2026-11-29T00:00:00.000Z",
        }),
        "utf8"
      );

      const core = new SecretaryCore(tmp);
      const entries = core.getLivingProfileEntries();
      expect(entries.length).toBe(2);
      expect(entries[0].dimension).toBeTruthy();
      expect(entries[1].confidence).toBeGreaterThanOrEqual(0.9);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("applyMemoryDeltas supersedes conflicting memory in-place and respects tombstones", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oms-memv2-"));
    try {
      const core = new SecretaryCore(tmp);
      const added = core.addOrUpdateMemoryEntry({
        text: "主力 Agent 使用 Codex",
        dimension: "workflow",
        source: "auto",
      });

      const res = core.applyMemoryDeltas({
        opId: "op_1",
        deltas: [
          {
            op: "update",
            id: added.id,
            text: "主力 Agent 已切换为 Antigravity，OMS 诊断固定派 Antigravity",
            dimension: "workflow",
            source: "explicit_tool",
            pinned: true,
          },
        ],
      });
      expect(res.updated).toBe(1);
      const all = core.getLivingProfileEntries();
      expect(all.length).toBe(1);
      expect(all[0].text).toContain("Antigravity");
      expect(all[0].pinned).toBe(true);

      // Idempotent replay with same opId must not double-count
      const replay = core.applyMemoryDeltas({
        opId: "op_1",
        deltas: [{ op: "reinforce", id: all[0].id }],
      });
      expect(replay.deduped).toBe(true);

      // Forget writes tombstone and blocks auto re-add
      core.applyMemoryDeltas({ deltas: [{ op: "forget", id: all[0].id }] });
      expect(core.getLivingProfileEntries().length).toBe(0);
      core.applyMemoryDeltas({
        deltas: [{ op: "add", text: "主力 Agent 已切换为 Antigravity，OMS 诊断固定派 Antigravity", dimension: "workflow", source: "auto" }],
      });
      expect(core.getLivingProfileEntries().length).toBe(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("extracts read-only 72h Mac active session focus items without touching Vault", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oms-memv2-"));
    try {
      const core = new SecretaryCore(tmp);
      const now = Date.now();
      const brief = core.buildTodayBrief({
        vaultRoot: path.join(tmp, "vault"),
        wechatDbPath: "",
        nowMs: now,
        agentSessions: [
          {
            sessionId: "s1",
            backend: "agy",
            origin: "desktop",
            title: "多 Agent 路由与记忆 V2 设计",
            workspacePath: "/Users/test/one_more_step",
            projectDisplayName: "one_more_step",
            status: "idle",
            lastSummary: "",
            updatedAtMs: now - 3600_000,
            canContinue: true,
          },
          {
            sessionId: "s2",
            backend: "codex",
            origin: "desktop",
            title: "过期旧会话",
            workspacePath: "/Users/test/old",
            projectDisplayName: "old",
            status: "completed",
            lastSummary: "",
            updatedAtMs: now - 100 * 3600_000,
            canContinue: true,
          },
        ],
      });
      expect(brief.desktopFocusItems?.length).toBe(1);
      expect(brief.desktopFocusItems?.[0]).toContain("one_more_step");
      expect(fs.existsSync(path.join(tmp, "vault"))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `OMS_TEST_ISOLATION=1 bun test mac-host/tests/living-memory-v2.test.ts`
Expected: FAIL (`applyMemoryDeltas` not defined).

- [ ] **Step 3: Extend `shared-protocol/src/types.ts`, `secretary-core.ts`, and `oms-daemon.ts`**

- Update `LivingMemoryEntry` in `shared-protocol/src/types.ts` with optional `dimension`, `confidence`, `pinned`, `supersededFromId`, and `LivingMemorySource` to `"manual" | "auto" | "explicit_tool" | "behavior"`.
- Add `MemoryDimension`, `MemoryDeltaOp`, and `SecretaryBriefSnapshot.desktopFocusItems`.
- In `secretary-core.ts`:
  - Add heuristic `inferDimension(text)` for v1 migration (`style` / `workflow` / `projects` / `habits` / `people` / `identity`).
  - Persist `appliedOpIds` ring (latest 200) for idempotent offline replay.
  - Implement `applyMemoryDeltas(...)` handling `add`, `update`, `reinforce`, `forget`, pinned/manual eviction immunity, and 64-entry cap.
  - Extract 3~5 read-only 72h `desktopFocusItems` inside `buildTodayBrief(...)`.
- In `oms-daemon.ts`: register `secretary.memory.evolve_v2` and forward `dimension` + `pinned` on `memory.entry.upsert`.

- [ ] **Step 4: Run Mac tests**

Run: `OMS_TEST_ISOLATION=1 bun test mac-host/tests/living-memory-v2.test.ts mac-host/tests/mobile-memory-and-agent-hub.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add shared-protocol/src/types.ts mac-host/src/memory/secretary-core.ts mac-host/src/daemon/oms-daemon.ts mac-host/tests/living-memory-v2.test.ts
git commit -m "feat(memory-v2): add 6-dimension structured profile, Delta supersede, and desktop focus synthesis"
```

---

### Task 2: Android `MemorySignalDetector` & Dynamic `MemoryPromptComposer`

**Files:**
- Create: `android-app/app/src/main/java/com/oms/client/cockpit/MemoryEngineV2.kt`
- Test: `android-app/app/src/test/java/com/oms/client/cockpit/MemoryEngineV2Test.kt`

**Interfaces:**
- Produces: `MemorySignalDetector.shouldTriggerSingleTurnDistill(userText, assistantText): Boolean`, `MemoryPromptComposer.compose(query, recentTurns, profileEntries, workingItems, desktopFocusItems, openLoops): String`

- [ ] **Step 1: Write failing unit tests in `MemoryEngineV2Test.kt`**

Test:
1. `MemorySignalDetector` returns `true` for high-signal turns ("记住我以后周三晚上不排会", "我现在主力换 Antigravity 了", "别每次都写那么长，先给结论") and `false` for small talk ("今天北京天气怎么样", "定个明天7点闹钟").
2. `MemoryPromptComposer`:
   - Always includes `pinned` entries and high-confidence `style`/`workflow` anchors in Core Anchors (<= 8 items).
   - Dynamically pulls topic-matching entries (e.g., querying about "青简/OMS" surfaces OMS `projects` memories & desktop focus; querying about "出差" surfaces travel `habits` memories) into Topic Recall (<= 5 items).
   - Never duplicates items between Core Anchors and Topic Recall.
   - Respects character/token budget ceiling (`<= 1200` chars).

- [ ] **Step 2: Run Android unit test to verify failure**

Run: `bun run scripts/run-gradle.ts :app:testDebugUnitTest --tests "com.oms.client.cockpit.MemoryEngineV2Test" --no-daemon`
Expected: FAIL.

- [ ] **Step 3: Implement `MemoryEngineV2.kt`**

Implement zero-allocation regex signal detection and two-tier scoring (`coreScore = (if pinned +10) + (if manual/explicit +4) + confidence * ln(observations + 1.5)`; `topicScore = keywordOverlap * 3.0 + recencyBonus`).

- [ ] **Step 4: Run test to verify pass**

Run: `bun run scripts/run-gradle.ts :app:testDebugUnitTest --tests "com.oms.client.cockpit.MemoryEngineV2Test" --no-daemon`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add android-app/app/src/main/java/com/oms/client/cockpit/MemoryEngineV2.kt android-app/app/src/test/java/com/oms/client/cockpit/MemoryEngineV2Test.kt
git commit -m "feat(android): add MemorySignalDetector and two-tier dynamic MemoryPromptComposer"
```

---

### Task 3: Offline Evolution Queue in `ChatMemoryRepository` & Delta Distiller in `AudioTranscribeAndTools.kt`

**Files:**
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/ChatMemoryRepository.kt`
- Modify: `android-app/core/ai-engine/src/main/kotlin/com/oms/core/ai/AudioTranscribeAndTools.kt`
- Test: `android-app/core/ai-engine/src/test/kotlin/com/oms/core/ai/AiEngineUnitTest.kt`
- Test: `android-app/app/src/test/java/com/oms/client/cockpit/ChatSyncRegressionTest.kt`

**Interfaces:**
- Produces in `ChatMemoryRepository`: `PendingMemoryEvolutionRow`, `enqueueMemoryEvolution(opId, macId, payloadJson)`, `listPendingMemoryEvolutions(macId)`, `ackMemoryEvolution(opId)`
- Produces in `CockpitAiServices`: `MemoryDeltaSpec`, upgraded `MemoryEvolutionResult(workingMemory, deltas, profileAdditions, implicitCommitments)`

- [ ] **Step 1: Add unit tests for Delta JSON parsing and offline queue persistence**

In `AiEngineUnitTest.kt`, test parsing structured `deltas` (`add`, `update` with `id`, `reinforce`, `forget`) with fallback compatibility when legacy `profile_additions` is returned.

- [ ] **Step 2: Run unit tests to verify failure**

Run: `bun run scripts/run-gradle.ts :core:ai-engine:test --no-daemon`
Expected: FAIL.

- [ ] **Step 3: Upgrade `AudioTranscribeAndTools.kt` and `ChatMemoryRepository.kt`**

- In `AudioTranscribeAndTools.kt`: pass existing profile entries with `[id|dimension]` tags into `distillMemoryEvolution` and instruct the model to emit `deltas` (`add | update | reinforce | forget`) so contradictory traits update in place instead of duplicating.
- In `ChatMemoryRepository.kt`: bump `DB_VERSION` to `3`, create `pending_memory_evolutions` table in `onCreate` and `onUpgrade`, and add enqueue/list/ack methods.

- [ ] **Step 4: Run tests to verify pass**

Run: `bun run scripts/run-gradle.ts :core:ai-engine:test :app:testDebugUnitTest --no-daemon`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add android-app/core/ai-engine/ android-app/app/src/main/java/com/oms/client/cockpit/ChatMemoryRepository.kt android-app/app/src/test/
git commit -m "feat(memory-v2): add Delta distillation protocol and SQLite offline evolution queue"
```

---

### Task 4: Wire `memory_manage` Tool, Optimistic Local Apply, Offline Replay & 6-Dimension Memory Center UI

**Files:**
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/AssistantToolRegistryAndDispatcher.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/CockpitRuntimeCoordinator.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/AssistantRichCards.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/MemoryCenterScreen.kt`

**Interfaces:**
- Consumes: `MemorySignalDetector`, `MemoryPromptComposer`, `ChatMemoryRepository.enqueueMemoryEvolution`, Mac RPC `secretary.memory.evolve_v2`
- Produces: `memory_manage` assistant tool, `memory_saved` inline pill card, 6-dimension filter & pin toggle in `MemoryCenterScreen`

- [ ] **Step 1: Register `memory_manage` tool in `AssistantToolRegistryAndDispatcher.kt`**

Add `memory_manage` with `action` (`remember | correct | forget | list`), `content`, `dimension` (`identity | style | workflow | projects | habits | people`), `targetQuery`, and `pin`.

- [ ] **Step 2: Wire end-to-end Memory V2 lifecycle in `CockpitRuntimeCoordinator.kt`**

1. Extend `LivingMemoryEntryUi` with `dimension`, `confidence`, `pinned`, `supersededFromId`, and `SecretaryBriefUi` with `desktopFocusItems`.
2. Replace static `.take(8)` in `buildSecretaryMemoryPromptBlock(...)` with `MemoryPromptComposer.compose(...)`.
3. Implement `memory_manage` execution: apply optimistically to local memory cache immediately, enqueue into `pending_memory_evolutions` if offline (or send `secretary.memory.evolve_v2` if online), and mount an undoable `memory_saved` rich card.
4. Trigger `distillWorkingMemoryQuietly(threadId)` when EITHER `MemorySignalDetector.shouldTriggerSingleTurnDistill(...)` matches OR `completedTurnsSinceDistill >= 3`.
5. Replay queued `pending_memory_evolutions` inside `flushPendingSyncToMac()` and ack on success.
6. Record low-noise `behavior` memory delta when the user manually reassigns a Mac agent task card.

- [ ] **Step 3: Upgrade `AssistantRichCards.kt` & `MemoryCenterScreen.kt`**

- In `AssistantRichCards.kt`: render `kind == "memory_saved"` as a sleek pill with dimension label and one-tap "撤销" button calling `deleteMemoryCenterEntry(...)`.
- In `MemoryCenterScreen.kt`: add 6-dimension filter pills (身份 / 表达 / 工作流 / 项目 / 习惯 / 人际 / 置顶), dimension badges, pin toggle icon button, and confidence/observation metadata.

- [ ] **Step 4: Run full verification across Mac & Android**

Run: `OMS_TEST_ISOLATION=1 bun test mac-host shared-protocol && bun run test:android`
Expected: 100% PASS, zero compiler errors.

- [ ] **Step 5: Commit**

```bash
git add android-app/app/src/main/java/com/oms/client/cockpit/ android-app/app/src/main/java/com/oms/client/ui/cockpit/
git commit -m "feat(memory-v2): integrate memory_manage tool, offline replay, dynamic recall, and 6-dimension Memory Center UI"
```
