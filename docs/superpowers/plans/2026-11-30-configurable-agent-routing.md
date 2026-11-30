# Configurable Multi-Agent Routing & OMS Self-Evolution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace hardcoded `codex` dispatch with a bidirectional configurable multi-Agent routing policy (defaulting to Antigravity and strictly pinning `one_more_step` self-diagnosis/self-evolution to Antigravity), add implicit Phone-vs-Mac intent boundaries, and build a one-tap OMS self-diagnosis handoff flow.

**Architecture:** Mac (`omsd`) owns the canonical `~/.one_more_step/routing_policy.json` managed by a dedicated `AgentRoutingPolicyStore` and synced to Android over `agent.routing.get` / `agent.routing.save`. Android caches the policy locally and runs a pure, deterministic `AgentRoutingResolver` (`sessionId` > `explicitBackend` > `projectBindings` > `categoryRules` > `defaultBackend` + quota check) inside `mac_agent_dispatch`, exposed via Settings UI, conversational `routing_policy_manage` tool, and one-tap diagnostic handoff cards on errors/crashes.

**Tech Stack:** TypeScript / Bun (`shared-protocol`, `mac-host`), Kotlin / Jetpack Compose / JUnit (`android-app`), SQLite / JSON atomic persistence.

**Spec:** `docs/plans/2026-11-30-agent-routing-and-memory-v2-design.md`

## Global Constraints

- Full backward compatibility with existing v2 pairing keys and `wan-relay v2` encrypted mailbox; no re-pairing required.
- All Mac unit tests run under `OMS_TEST_ISOLATION=1` in temporary directories; never mutate real `~/.one_more_step` files.
- `one_more_step` (`oms` / `青简` / `咫尺`) is pinned to `agy` with `strictPin: true` by default.
- App-detected errors/crashes never silently dispatch to Mac; they surface a one-tap confirmation card (`🩺 转交 Antigravity 诊断修复`) or dispatch only on explicit user intent.
- No secrets, API keys, or private chat transcripts may be included in `OmsDiagnosticSnapshot`.

---

## File Structure

- Modify: `shared-protocol/src/types.ts` — Add `AgentTaskCategory`, `QuotaFallbackMode`, `AgentCategoryRule`, `AgentProjectBinding`, `AgentRoutingPolicy`.
- Create: `mac-host/src/agent/routing-policy-store.ts` — Atomic JSON store (`~/.one_more_step/routing_policy.json`), defaults, normalization, and validation.
- Create: `mac-host/tests/agent-routing-policy.test.ts` — Unit tests for defaults, validation, persistence, and RPC roundtrip.
- Modify: `mac-host/src/daemon/oms-daemon.ts` — Register `agent.routing.get` / `agent.routing.save` on phone RPC and local IPC handlers.
- Modify: `mac-host/src/cli/index.ts` — Add `oms routing show | set-default | bind-project | unbind-project | set-category` commands.
- Create: `android-app/app/src/main/java/com/oms/client/cockpit/AgentRoutingPolicy.kt` — Kotlin data models, JSON codec, default policy, and deterministic `AgentRoutingResolver`.
- Create: `android-app/app/src/test/java/com/oms/client/cockpit/AgentRoutingResolverTest.kt` — Unit tests covering all 5 priority levels, `one_more_step` strict pin, quota fallback modes, and JSON roundtrip.
- Create: `android-app/app/src/main/java/com/oms/client/cockpit/OmsDiagnosticSnapshot.kt` — Breadcrumb ring buffer, crash persistence (`last_crash_diagnostic.json`), secret redaction, and Antigravity repair prompt builder.
- Create: `android-app/app/src/test/java/com/oms/client/cockpit/OmsDiagnosticSnapshotTest.kt` — Unit tests for redaction, truncation, and prompt generation.
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/AssistantToolRegistryAndDispatcher.kt` — Update `mac_agent_dispatch` schema (`explicitBackend` optional + `taskCategory`), add `routing_policy_manage` tool.
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/CockpitRuntimeCoordinator.kt` — Load/sync `AgentRoutingPolicy`, inject Phone-vs-Mac implicit intent guidance + active project summary into `devPrompt`, route via `AgentRoutingResolver`, handle `routing_policy_manage`, support one-tap diagnostic dispatch & card reassignment.
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/AssistantRichCards.kt` — Show `routingReason` + reassign action on `remote_agent` card, add `oms_diagnostic` confirmation card.
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/CockpitSettingsModal.kt` — Add configurable "智能体路由" section for default backend, category rules, project bindings, and quota fallback mode.

---

### Task 1: Shared Protocol Types & Mac `AgentRoutingPolicyStore`

**Files:**
- Modify: `shared-protocol/src/types.ts:725-785`
- Create: `mac-host/src/agent/routing-policy-store.ts`
- Test: `mac-host/tests/agent-routing-policy.test.ts`

**Interfaces:**
- Produces in `@oms/shared-protocol`: `AgentTaskCategory`, `QuotaFallbackMode`, `AgentCategoryRule`, `AgentProjectBinding`, `AgentRoutingPolicy`
- Produces in `mac-host/src/agent/routing-policy-store.ts`: `createDefaultAgentRoutingPolicy()`, `AgentRoutingPolicyStore` (`getPolicy()`, `savePolicy(patchOrFull)`, `bindProject(...)`, `unbindProject(...)`)

- [ ] **Step 1: Write failing unit tests for `AgentRoutingPolicyStore`**

Create `mac-host/tests/agent-routing-policy.test.ts`:
```ts
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AgentRoutingPolicyStore,
  createDefaultAgentRoutingPolicy,
} from "../src/agent/routing-policy-store.js";

describe("AgentRoutingPolicyStore", () => {
  test("bootstraps default policy with agy default and strict one_more_step binding", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oms-routing-"));
    try {
      const store = new AgentRoutingPolicyStore(tmp);
      const policy = store.getPolicy();
      expect(policy.version).toBe(1);
      expect(policy.defaultBackend).toBe("agy");
      expect(policy.categoryRules.oms_self_heal.primary).toBe("agy");
      expect(policy.categoryRules.oms_self_heal.strictPin).toBe(true);
      expect(policy.categoryRules.coding_parallel_review.primary).toBe("codex");
      expect(policy.categoryRules.office_collab.primary).toBe("workbuddy");
      const omsBinding = policy.projectBindings.find((b) => b.projectKey === "one_more_step");
      expect(omsBinding?.backend).toBe("agy");
      expect(omsBinding?.strictPin).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("persists custom project binding and normalizes invalid backend values", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oms-routing-"));
    try {
      const store = new AgentRoutingPolicyStore(tmp);
      const next = createDefaultAgentRoutingPolicy();
      next.projectBindings.push({
        projectKey: "cad",
        aliases: ["3d", "openscad"],
        backend: "codex",
        strictPin: false,
      });
      next.quotaFallbackMode = "auto";
      store.savePolicy(next);

      const reloaded = new AgentRoutingPolicyStore(tmp).getPolicy();
      expect(reloaded.quotaFallbackMode).toBe("auto");
      expect(reloaded.projectBindings.some((b) => b.projectKey === "cad" && b.backend === "codex")).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `OMS_TEST_ISOLATION=1 bun test mac-host/tests/agent-routing-policy.test.ts`
Expected: FAIL because `routing-policy-store.js` does not exist yet.

- [ ] **Step 3: Add routing policy types to `shared-protocol/src/types.ts`**

Add right after `AgentBackendType`:
```ts
export type AgentTaskCategory =
  | "oms_self_heal"
  | "coding_core"
  | "coding_parallel_review"
  | "office_collab"
  | "general";

export type QuotaFallbackMode = "ask_before_fallback" | "auto" | "off";

export interface AgentCategoryRule {
  primary: AgentBackendType;
  fallback?: AgentBackendType;
  strictPin: boolean;
}

export interface AgentProjectBinding {
  projectKey: string;
  aliases: string[];
  backend: AgentBackendType;
  strictPin: boolean;
  note?: string;
}

export interface AgentRoutingPolicy {
  version: 1;
  defaultBackend: AgentBackendType;
  enabledBackends: AgentBackendType[];
  quotaFallbackMode: QuotaFallbackMode;
  lowQuotaThresholdPercent: number;
  categoryRules: Record<AgentTaskCategory, AgentCategoryRule>;
  projectBindings: AgentProjectBinding[];
  updatedAtMs: number;
}
```

- [ ] **Step 4: Implement `mac-host/src/agent/routing-policy-store.ts`**

Implement `createDefaultAgentRoutingPolicy()`, strict sanitization (`normalizeBackend`, `normalizeQuotaMode`, clamping `lowQuotaThresholdPercent` to `1..50`, deduplicating `projectBindings` by `projectKey`), and atomic temp-file + rename persistence at `path.join(omsHomeDir, "routing_policy.json")`.

- [ ] **Step 5: Run tests & build**

Run: `OMS_TEST_ISOLATION=1 bun test mac-host/tests/agent-routing-policy.test.ts && bun run build`
Expected: PASS and clean TypeScript compilation.

- [ ] **Step 6: Commit**

```bash
git add shared-protocol/src/types.ts mac-host/src/agent/routing-policy-store.ts mac-host/tests/agent-routing-policy.test.ts
git commit -m "feat(routing): add AgentRoutingPolicy protocol types and Mac policy store"
```

---

### Task 2: Wire `agent.routing.get` / `agent.routing.save` into Mac Daemon & CLI

**Files:**
- Modify: `mac-host/src/daemon/oms-daemon.ts` (instantiate `routingPolicyStore`, expose phone RPC + local IPC handlers)
- Modify: `mac-host/src/cli/index.ts` (add `oms routing` subcommands)
- Test: `mac-host/tests/agent-routing-policy.test.ts` (add daemon RPC roundtrip test)

**Interfaces:**
- Consumes: `AgentRoutingPolicyStore`
- Produces: RPC methods `agent.routing.get` → `{ ok: true, policy: AgentRoutingPolicy }`, `agent.routing.save` → `{ ok: true, policy: AgentRoutingPolicy }`

- [ ] **Step 1: Add RPC roundtrip test to `mac-host/tests/agent-routing-policy.test.ts`**

Verify calling `agent.routing.get` returns default policy (`defaultBackend === "agy"`), and calling `agent.routing.save` with a modified `projectBindings` persists across reloads.

- [ ] **Step 2: Run test to verify failure**

Run: `OMS_TEST_ISOLATION=1 bun test mac-host/tests/agent-routing-policy.test.ts`
Expected: FAIL on missing RPC method.

- [ ] **Step 3: Wire `routingPolicyStore` into `oms-daemon.ts` and add CLI commands in `cli/index.ts`**

In `OmsDaemon`:
- Instantiate `public readonly routingPolicy = new AgentRoutingPolicyStore(this.homeDir);`
- Handle `req.method === "agent.routing.get"` and `req.method === "agent.routing.save"` in both phone RPC switch and local IPC switch.
- In `mac-host/src/cli/index.ts`: add `oms routing show`, `oms routing set-default <backend>`, `oms routing bind-project <key> <backend> [--strict] [--aliases a,b]`, `oms routing set-category <cat> <backend>`.

- [ ] **Step 4: Run Mac test suite**

Run: `OMS_TEST_ISOLATION=1 bun test mac-host/tests/agent-routing-policy.test.ts mac-host/tests/daemon-mcp-e2e.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add mac-host/src/daemon/oms-daemon.ts mac-host/src/cli/index.ts mac-host/tests/agent-routing-policy.test.ts
git commit -m "feat(mac-host): expose agent.routing RPCs and oms routing CLI"
```

---

### Task 3: Android `AgentRoutingPolicy` & Deterministic `AgentRoutingResolver`

**Files:**
- Create: `android-app/app/src/main/java/com/oms/client/cockpit/AgentRoutingPolicy.kt`
- Test: `android-app/app/src/test/java/com/oms/client/cockpit/AgentRoutingResolverTest.kt`

**Interfaces:**
- Produces: `AgentTaskCategory`, `QuotaFallbackMode`, `AgentCategoryRule`, `AgentProjectBinding`, `AgentRoutingPolicy`, `RoutingResolutionInput`, `RoutingResolutionResult`, `AgentRoutingResolver.resolve(...)`, `AgentRoutingPolicyJson` (`toJson` / `fromJson` / `defaultPolicy()`)

- [ ] **Step 1: Write failing JUnit tests in `AgentRoutingResolverTest.kt`**

Cover:
1. Default policy resolves `one_more_step` / `"青简"` / `"oms"` to `agy` (`strictPin = true`), even when `taskCategory = "coding_parallel_review"`.
2. `sessionId` continuation preserves original session backend (`codex` stays `codex`).
3. Explicit user backend (`explicitBackend = "codex"`) overrides project binding and category rule.
4. Category rules route `office_collab` → `workbuddy`, `coding_parallel_review` → `codex`, `coding_core` → `agy`.
5. Quota fallback: when `agy` lowest window `< 10%` and `quotaFallbackMode = AUTO`:
   - non-strict `coding_core` falls back to `codex` with `fallbackApplied = true`;
   - strict `oms_self_heal` / `one_more_step` stays `agy` with `lowQuotaWarning` set.
6. JSON roundtrip preserves all fields.

- [ ] **Step 2: Run Android unit test to verify failure**

Run: `bun run scripts/run-gradle.ts :app:testDebugUnitTest --tests "com.oms.client.cockpit.AgentRoutingResolverTest" --no-daemon`
Expected: FAIL (class not found).

- [ ] **Step 3: Implement `AgentRoutingPolicy.kt`**

Implement clean Kotlin data classes, JSON serializer/deserializer (using `org.json.JSONObject`), `defaultPolicy()`, and pure function `AgentRoutingResolver.resolve(...)` implementing exact 5-tier priority + quota check.

- [ ] **Step 4: Run test to verify pass**

Run: `bun run scripts/run-gradle.ts :app:testDebugUnitTest --tests "com.oms.client.cockpit.AgentRoutingResolverTest" --no-daemon`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add android-app/app/src/main/java/com/oms/client/cockpit/AgentRoutingPolicy.kt android-app/app/src/test/java/com/oms/client/cockpit/AgentRoutingResolverTest.kt
git commit -m "feat(android): implement AgentRoutingPolicy and 5-tier deterministic AgentRoutingResolver"
```

---

### Task 4: `OmsDiagnosticSnapshot` & Safe Crash/Error Capture

**Files:**
- Create: `android-app/app/src/main/java/com/oms/client/cockpit/OmsDiagnosticSnapshot.kt`
- Test: `android-app/app/src/test/java/com/oms/client/cockpit/OmsDiagnosticSnapshotTest.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/OmsApplication.kt` (install lightweight crash snapshot writer delegating to previous `UncaughtExceptionHandler`)

**Interfaces:**
- Produces: `OmsDiagnosticBreadcrumb`, `OmsDiagnosticSnapshot`, `OmsDiagnosticRecorder` (`recordBreadcrumb`, `captureError`, `consumePendingCrashSnapshot`, `buildAntigravityRepairPrompt`)

- [ ] **Step 1: Write failing unit tests in `OmsDiagnosticSnapshotTest.kt`**

Test:
1. Secret redaction strips `Bearer ...`, `sk-...`, `AIza...`, `apiKey=...` before storing or building prompt.
2. Stack trace is bounded to 20 lines and breadcrumb ring buffer caps at 8 entries.
3. `buildAntigravityRepairPrompt(...)` includes App version, transport tier, error summary, breadcrumbs, and engineering guardrails (root cause first, run tests, preserve v2 pairing secrets).

- [ ] **Step 2: Run test to verify failure**

Run: `bun run scripts/run-gradle.ts :app:testDebugUnitTest --tests "com.oms.client.cockpit.OmsDiagnosticSnapshotTest" --no-daemon`
Expected: FAIL.

- [ ] **Step 3: Implement `OmsDiagnosticSnapshot.kt` and hook `OmsApplication.kt`**

Write `OmsDiagnosticSnapshot.kt` with regex redaction (`Bearer\s+\S+`, `sk-[A-Za-z0-9_-]+`, `AIza[A-Za-z0-9_-]+`, `token["']?\s*[:=]\s*["']?[^\s"',}]+`), bounded storage, and `last_crash_diagnostic.json` helper. Hook `Thread.setDefaultUncaughtExceptionHandler` in `OmsApplication.onCreate()` preserving the original handler.

- [ ] **Step 4: Run test to verify pass**

Run: `bun run scripts/run-gradle.ts :app:testDebugUnitTest --tests "com.oms.client.cockpit.OmsDiagnosticSnapshotTest" --no-daemon`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add android-app/app/src/main/java/com/oms/client/cockpit/OmsDiagnosticSnapshot.kt android-app/app/src/test/java/com/oms/client/cockpit/OmsDiagnosticSnapshotTest.kt android-app/app/src/main/java/com/oms/client/OmsApplication.kt
git commit -m "feat(android): add redacted OmsDiagnosticSnapshot and crash capture"
```

---

### Task 5: Wire Routing Policy, Implicit Intent Prompt & Self-Heal Handoff into Cockpit Runtime & UI

**Files:**
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/AssistantToolRegistryAndDispatcher.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/CockpitRuntimeCoordinator.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/AssistantRichCards.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/CockpitSettingsModal.kt`

**Interfaces:**
- Consumes: `AgentRoutingPolicy`, `AgentRoutingResolver`, `OmsDiagnosticRecorder`
- Produces:
  - Updated `mac_agent_dispatch` tool (`explicitBackend` optional, `taskCategory` enum)
  - New `routing_policy_manage` tool
  - `coordinator.routingPolicyFlow`, `coordinator.saveRoutingPolicy(...)`, `coordinator.dispatchDiagnosticToAntigravity(snapshot)`, `coordinator.reassignAgentTask(card, newBackend)`
  - `oms_diagnostic` rich card + Settings UI "智能体路由" panel

- [ ] **Step 1: Update `AssistantToolRegistryAndDispatcher.kt`**

Update `mac_agent_dispatch`:
- Change description to clearly state that `backend` / `explicitBackend` is **optional** (only set when the user explicitly names an Agent in this turn) and the local deterministic routing engine automatically selects the right Mac Agent (defaulting to Antigravity, pinning `one_more_step` to Antigravity, WorkBuddy for office/collab, Codex for parallel review/fallback).
- Add `taskCategory` parameter (`oms_self_heal | coding_core | coding_parallel_review | office_collab | general`).
- Add `routing_policy_manage` tool spec (`action: get | set_default | set_category | bind_project | unbind_project | set_quota_mode`).

- [ ] **Step 2: Update `CockpitRuntimeCoordinator.kt`**

1. Load cached `routing_policy_cache.json` on init; sync via `agent.routing.get` on connect; persist & push via `agent.routing.save` on edit.
2. Enrich `devPrompt` with:
   - Compact Phone-vs-Mac execution boundary + 4 gray-area guardrails (implicit intent recognition without requiring the user to name "Mac" or "Antigravity");
   - Active project names summary + current category mapping (`< 120 tokens`).
3. Refactor `mac_agent_dispatch` execution to call `AgentRoutingResolver.resolve(...)` instead of defaulting to `"codex"`; include `routingReason` and optional `lowQuotaWarning` in the mounted `AssistantRichCardModel`.
4. Implement `routing_policy_manage` execution with immediate local apply + Mac sync.
5. On turn error (`catch (err: Throwable)` in `sendMessage`), capture `OmsDiagnosticSnapshot` and attach an `oms_diagnostic` rich card (`🩺 一键转交 Antigravity 诊断修复`) to the error message instead of silently dispatching.
6. Implement `dispatchDiagnosticToAntigravity(snapshot)` and `reassignAgentTask(...)`.

- [ ] **Step 3: Upgrade `AssistantRichCards.kt` & `CockpitSettingsModal.kt`**

- In `AssistantRichCards.kt`:
  - Render `routingReason` badge and a compact "改派" menu (`Antigravity` / `Codex` / `WorkBuddy` / `OpenCode`) on `InlineRemoteAgentLiveCard`.
  - Add `InlineOmsDiagnosticCard` for `kind == "oms_diagnostic"` with one-tap "🩺 转交 Antigravity 诊断修复" button.
- In `CockpitSettingsModal.kt`:
  - Add configurable "智能体路由" card inside `AiModelMatrixSettingsPane` (global default backend picker, 5 category primary/fallback selectors, project bindings list with add/delete, quota fallback mode segmented toggle).

- [ ] **Step 4: Run full Android & Mac test suites**

Run: `OMS_TEST_ISOLATION=1 bun test mac-host shared-protocol && bun run test:android`
Expected: All existing + new tests PASS with zero compilation errors.

- [ ] **Step 5: Commit**

```bash
git add android-app/app/src/main/java/com/oms/client/cockpit/ android-app/app/src/main/java/com/oms/client/ui/cockpit/
git commit -m "feat(cockpit): wire configurable multi-agent routing, implicit intent guidance, and OMS self-heal handoff"
```
