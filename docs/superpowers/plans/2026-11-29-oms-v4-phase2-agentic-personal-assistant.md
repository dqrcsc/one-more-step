# OMS v4.0 Phase 4.2: Agentic Personal Assistant Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transform OMS daily chat from a single-pass `oms-action` regex chatbot into a genuine Chief-of-Staff Personal AI Assistant featuring a native 6-step multi-provider Function Calling loop (`AssistantAgentLoop`), zero-latency `<280t` live situational context injection (`SituationalCapsuleBuilder`), natural-language dispatch/inspection of home Mac agents (`Codex` / `Antigravity` / `WorkBuddy` / `OpenCode`) with WAN v2 offline mailbox fallback, inline interactive Rich Assistant Cards, and proactive background completion/approval reporting (`AssistantWatchdogEngine`).

**Architecture:** Add `AssistantAgentLoop` inside `:core:ai-engine` supporting iterative tool execution over OpenAI `/v1/responses`, Google Gemini `functionDeclarations`, and OpenAI `/v1/chat/completions` (up to 6 steps per turn with live `ToolStep` UI telemetry). On `:app`, inject a `<280t` situational capsule per non-incognito turn, route 5 tool domains (Calendar/Todo/Vault, Phone OS, Mac Remote Agent Hub + Git Diff, Creative Studio, Async Watchdog), persist structured `AssistantRichCard` items inside `chat_messages.actions_json`, and render live-bound remote-agent & todo/watch cards directly inside `ChatWorkspaceView`.

**Tech Stack:** Kotlin, Coroutines & `Flow`, OkHttp3, SQLite (`ChatMemoryRepository`), Jetpack Compose (`OmsTheme` design system), JUnit4 + JDK `HttpServer` loopback test harness.

**Spec:** `docs/plans/2026-11-29-oms-v4-assistant-studio-cloud-design.md` (Section 4 / Subsystem 2 — Phase 4.2).

## Global Constraints

- Backward compatibility: existing `chat_messages` rows and `oms-action` blocks MUST continue decoding and rendering without schema breakage.
- Safety rails: high-risk phone calls (`phone_call_contact`) MUST preserve explicit two-step user confirmation (`confirmed = true`); tool loops MUST cap at `maxSteps = 6` with per-tool timeout guards.
- Zero external dependencies: unit tests in `:core:ai-engine` and `:app` MUST run pure JVM (`bun run test:android`) using `com.sun.net.httpserver.HttpServer` on `127.0.0.1:0` without Robolectric or external network calls.

---

### Task 1: Native Multi-Step Function-Calling Agent Loop (`AssistantAgentLoop.kt` in `:core:ai-engine`)

**Files:**
- Create: `android-app/core/ai-engine/src/main/kotlin/com/oms/core/ai/AssistantAgentLoop.kt`
- Test: `android-app/core/ai-engine/src/test/kotlin/com/oms/core/ai/AssistantAgentLoopTest.kt`

**Interfaces:**
- Produces:
  - `data class AssistantToolSpec(val name: String, val description: String, val parametersSchema: Map<String, Any?>)`
  - `data class AssistantToolInvocation(val callId: String, val name: String, val arguments: Map<String, Any?>)`
  - `data class AssistantToolExecutionResult(val callId: String, val name: String, val outputJson: String, val stepBadge: String)`
  - `sealed class AssistantLoopEvent { data class ToolStepStarted(val stepIndex: Int, val toolName: String, val hint: String); data class ToolStepCompleted(val stepIndex: Int, val toolName: String, val badge: String); data class TextDelta(val text: String); data class ReasoningDelta(val text: String); data class Grounding(val sources: List<GroundingSource>); data class Completed(val fullText: String, val fullReasoning: String, val modelUsed: String, val sources: List<GroundingSource>, val executedBadges: List<String>) }`
  - `class AssistantAgentLoop(private val httpClientProvider: () -> OkHttpClient, private val llmEngine: DualLlmEngine, private val maxSteps: Int = 6)`

- [x] **Step 1: Write failing unit tests in `AssistantAgentLoopTest.kt` covering multi-step OpenAI `/v1/responses` tool chaining, Gemini `functionCall` -> `functionResponse` chaining, and `maxSteps` cap**
- [x] **Step 2: Run `:core:ai-engine:test` to verify RED failure**
- [x] **Step 3: Implement `AssistantAgentLoop.kt` supporting `openai_responses`, `gemini_native` (preserving Gemini `thoughtSignature` if present on functionCall parts!), and `openai_chat` protocols**
- [x] **Step 4: Run `:core:ai-engine:test` and verify GREEN pass**

---

### Task 2: `<280t` Situational Context Builder & Persistent Async Watchdog (`SituationalCapsuleBuilder.kt` & `AssistantWatchdogEngine.kt`)

**Files:**
- Create: `android-app/app/src/main/java/com/oms/client/cockpit/SituationalCapsuleBuilder.kt`
- Create: `android-app/app/src/main/java/com/oms/client/cockpit/AssistantWatchdogEngine.kt`
- Test: `android-app/app/src/test/java/com/oms/client/cockpit/SituationalAndWatchdogTest.kt`

**Interfaces:**
- Produces:
  - `object SituationalCapsuleBuilder { fun buildHeader(input: SituationalSnapshotInput): String }`
  - `class AssistantWatchdogEngine(...)` with `registerAgentWatch(...)`, `listActiveWatches()`, and `evaluateAgentEvent(...) -> List<TriggeredWatchNotification>`

- [x] **Step 1: Write failing unit tests in `SituationalAndWatchdogTest.kt` verifying token-budgeted situational header formatting and single-fire terminal watchdog transitions**
- [x] **Step 2: Run `:app:testDebugUnitTest --tests "com.oms.client.cockpit.SituationalAndWatchdogTest"` to verify RED**
- [x] **Step 3: Implement `SituationalCapsuleBuilder.kt` and `AssistantWatchdogEngine.kt`**
- [x] **Step 4: Run `:app:testDebugUnitTest --tests "com.oms.client.cockpit.SituationalAndWatchdogTest"` to verify GREEN**

---

### Task 3: Full-Stack 5-Domain Tool Dispatcher, `AssistantRichCard` Persistence & Coordinator Wiring

**Files:**
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/ChatMemoryRepository.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/CockpitRuntimeCoordinator.kt`

**Interfaces:**
- Produces:
  - `data class AssistantRichCardModel(val cardId: String, val kind: String, val title: String, val subtitle: String = "", val backend: String = "", val sessionId: String = "", val workspacePath: String = "", val status: String = "", val extra: String = "")`
  - Extended `ChatMessageModel` with `val richCards: List<AssistantRichCardModel> = emptyList()`, `val toolBadges: List<String> = emptyList()` persisted in `actions_json`
  - Extended `StreamingTurnState` with `val toolBadges: List<String> = emptyList()`
  - 5-domain assistant tool registry & executor inside `CockpitRuntimeCoordinator` (including natural-language `mac_agent_dispatch` with workspace matching + WAN v2 mailbox fallback, `mac_agent_inspect_diff`, `todo_manage`, and `assistant_watch_task`)

- [x] **Step 1: Add `AssistantRichCardModel` & `toolBadges` encoding/decoding in `ChatMemoryRepository.kt` with roundtrip unit test**
- [x] **Step 2: Wire `AssistantAgentLoop`, `SituationalCapsuleBuilder`, 5-domain tool dispatcher, and `AssistantWatchdogEngine` event callback into `CockpitRuntimeCoordinator.kt`**

---

### Task 4: Executive Streaming Tool Pills & Inline Interactive Rich Cards (`AssistantRichCards.kt` & `ChatWorkspaceView.kt`)

**Files:**
- Create: `android-app/app/src/main/java/com/oms/client/ui/cockpit/AssistantRichCards.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/ChatWorkspaceView.kt`

**Interfaces:**
- Produces:
  - `ExecutiveToolBadgesStrip(badges: List<String>, activeHint: String)` shown during streaming & above completed multi-tool assistant turns
  - `InlineAssistantRichCardView(...)` rendering live-updating `remote_agent` cards (with inline `[查看 Diff]`, `[进入协同舱]`, `[中止]`), interactive checkable `todo_commitment` cards, and `watch_registered` status pills inside `ChatWorkspaceView`

- [x] **Step 1: Create `AssistantRichCards.kt` and wire into `ChatWorkspaceView.kt`**
- [x] **Step 2: Run full `bun run test:android` and verify all modules compile and pass 0 failures**
