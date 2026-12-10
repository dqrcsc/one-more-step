# OMS Mobile 3-Tab Simplification, Lightweight Companion Browser & "随行助理" Naming Unification

Date: 2026-12-10
Status: Approved

## 1. Problem & Motivation

Bottom Tab 4 (`应用舱` / `CockpitTab.WEB_APPS`) occupied 25% of top-level mobile navigation while delivering low daily utility:

1. **Low-value bookmark dock**: The 10-card generic web bookmark grid (YouTube, Zhihu, Feishu, GitHub, etc.) could not compete with native apps or Chrome; even Google Flow already moved to Chrome Custom Tabs.
2. **Isolated from real link flows**: All high-frequency link clicks inside OMS — Markdown links and grounding citation pills in chat, "原网页" in Chisu Reader, and specimen reference sources — bypassed `应用舱` via external `Intent.ACTION_VIEW`.
3. **Heavy lifecycle & maintenance overhead**: `WebAppHubOverlay.kt` (~2,441 lines) kept up to 6 live WebViews mounted in a hidden `FrameLayout` inside `CockpitShell`, maintained multi-tab persistence, a 15-second dwell auto-curate timer, and a fragile 4-step DOM automation sheet.
4. **Terminology split**: The mobile UX mixed `随身秘书` (for the proactive desk & cards) and `随身助理` (for chat threads, memory center, and voice), both carrying the static object-like modifier `随身`.

## 2. Core Product Decisions (Validated)

1. **3-Tab Bottom Navigation**: Remove `CockpitTab.WEB_APPS` so the bottom bar streamlines to **`工作台 · 尺素 · 协同`**. Remove the background persistent WebView host from `CockpitShell` (0 WebView memory when closed) and remove the legacy `应用舱` tile from `ChatWorkspaceView`.
2. **On-Demand VPN-Free Companion Browser Modal**: Replace the heavy multi-tab `应用舱` workspace with a single-page fullscreen `CompanionBrowserModal`:
   - Retains the two irreplaceable capabilities:
     1. **Built-in VPN-free proxy routing** (`WebViewProxyControllerBridge` + `SMART / GLOBAL / DIRECT` switch in overflow menu, powered by `:core:net-proxy`).
     2. **One-tap AI Companion Loop**: top bar exposes `✦ 问助理` (extract page content into chat) and manual 1-tap `📥 入库` (triggers `curateBrowserContentToKnowledgeBase(..., captureMode = "manual")` with Mac Vault + offline working-memory sync).
   - Removes: 10-card bookmark dock, custom pinned web apps, multi-tab state & persistence, dwell-based auto-curate timer, and 4-step AI DOM automation playbooks.
   - Keeps smooth single-page WebView ergonomics (`TouchUnimpededWebView`, fullscreen video, Chrome UA sanitization, Cookie persistence, editable address/search bar, desktop/mobile toggle, and `↗ 系统浏览器打开` handoff).
   - Provides a lightweight manual URL fallback inside the Navigation Drawer's Omni-Search bar: typing a URL or domain surfaces a 1-tap "免 VPN 伴读打开" shortcut.
3. **Unified In-App External Link Routing (`LocalOmsUrlOpener`)**:
   - Provide `LocalOmsUrlOpener` at the root of `OmsCockpitRootScreen` to route `http://` / `https://` links into `CompanionBrowserModal` (leaving non-HTTP schemes like `tel:`, `geo:`, `mailto:` on system intents, and keeping Google Flow on Chrome Custom Tabs).
   - Connect: `IncrementalMarkdownView` (citation pills, inline links, external image links), `ChisuAndMissionWorkspaces` ("原网页" / "打开原网页"), `CockpitShell` (specimen reference links), and `PhoneToolExecutor` (`open_in_browser`).
4. **Unified Naming ➔ 「随行助理」**:
   - Unify all user-facing `随身秘书` and `随身助理` labels across Android UI, proactive notifications/cards, voice overlay, settings copy, and Mac proactive/CLI copy to **`随行助理`**.
   - Keep `threadId = "chief_proactive_desk"` unchanged and automatically migrate existing persisted thread titles (`随身秘书` / `随行秘书`) to `随行助理` in `ChatMemoryRepository` with zero chat history loss.

## 3. Architecture & Key Changes

- **Replace `WebAppHubOverlay.kt` with lean `CompanionBrowserOverlay.kt`** (preserving `WebViewProxyControllerBridge`, `BrowserCompanionUrlJudge.canonicalize`, `TouchUnimpededWebView`, `LocalOmsUrlOpener`, `openHttpOrExternalUrl`, and `CompanionBrowserModal`).
- **Update `CockpitShell.kt`**:
  - Remove `CockpitTab.WEB_APPS`, `webAppHubState`, `webAppAddDialogNonce`, and the hidden multi-tab `FrameLayout`.
  - Add lightweight `companionBrowserRequest: CompanionBrowserRequest?` state and render `CompanionBrowserModal` only when non-null.
  - Wrap root content with `CompositionLocalProvider(LocalOmsUrlOpener provides { url, title -> openCompanionBrowser(url, title) })`.
- **Update Link Callers**: `IncrementalMarkdownView.kt`, `ChisuAndMissionWorkspaces.kt`, `CockpitShell.kt`, `ChatWorkspaceView.kt`, `PhoneToolExecutor.kt`, `CockpitNavigationDrawer.kt`.
- **Clean up unused WebAppHub storage keys** from `EdgeSecureStore.kt` (retaining `web_app_proxy_mode_v1`, `web_app_curated_urls_v1`, and `web_app_pending_curates_v1` so proxy preference, curated badges, and offline curation queue remain seamless across upgrades).
- **Unify naming to `随行助理`** across Android (`ChatMemoryRepository`, `ProactiveChiefModels`, `AssistantRichCards`, `WorkbenchHomeView`, `CockpitNavigationDrawer`, `CockpitSettingsModal`, `ChatWorkspaceView`, `GlassAndLiveOverlay`, `MemoryCenterScreen`, `CockpitRuntimeCoordinator`, `AssistantWatchdogEngine`, `AudioTranscribeAndTools`, `RealtimeVoiceProtocol`) and Mac (`proactive-engine.ts`, `cli/index.ts`, `secretary-core.ts`, `knowledge.js`).

## 4. Verification Plan

- Update `BrowserCompanionUrlJudgeTest.kt` to cover URL canonicalization, manual-URL detection/normalization, and `openHttpOrExternalUrl` routing rules.
- Add/verify `ChatMemoryRepository` thread-title migration test (or unit check for `ProactiveChiefModels` fallback title `随行助理提醒`).
- Run `./gradlew :core:ai-engine:test :core:net-proxy:test :app:testDebugUnitTest :app:assembleDebug` in `android-app/`.
- Run `bun run typecheck` and `bun run test` at repo root.
