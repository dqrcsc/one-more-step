# Per-Scene Primary/Fallback Model Routing & Quota Circuit Breaker Design

Date: 2026-12-02
Scope: `android-app/core/ai-engine`, `android-app/app`

## 1. Problem & Goal

Previously, each of the 10 `ModelRoleCategory` scenes stored only a single `provider:model` string. When a primary provider exhausted its billing quota (e.g., OpenAI HTTP 429 `insufficient_quota`), image/voice tasks either failed outright or required manually switching/hardcoding another provider — which then prevented automatic recovery when the primary provider's quota renewed in the next subscription cycle.

Goal:
1. Give every `ModelRoleCategory` scene explicit **Primary + Fallback** model routing (`ModelRoleRoute(primary, fallback)`), configurable by the user with cross-provider defaults.
2. Add a persistent, provider-level **Quota Health Circuit Breaker (`ProviderQuotaHealthTracker`)** that distinguishes billing/quota exhaustion vs transient rate limits vs transient server errors, immediately routes around exhausted providers without repeated 429 roundtrips, and **automatically probes & restores the primary model** once cooldown expires, the configured monthly billing reset day arrives, or the user triggers manual recovery.
3. Wire all four AI execution engines (`DualLlmEngine`, `CreativeMediaEngine`, `CockpitAiServices`, `RealtimeVoiceSessionEngine`) and the Android Settings UI to the unified routing + health system.

## 2. Core Data Structures

- `ModelRoleRoute(val primary: String, val fallback: String? = null)`
  - Backward-compatible JSON migration: legacy `{"IMAGE_GENERATION": "openai:gpt-image-2.6-sunburst"}` loads as `ModelRoleRoute(primary = "openai:gpt-image-2.6-sunburst", fallback = category.defaultFallback)`.
- `ModelRoleCategory`: defines both `defaultSelection` (primary) and `defaultFallback: String?` across all 10 roles.
- `ProviderQuotaHealthTracker`:
  - Tracks per-provider (`openai`, `gemini`) `ProviderQuotaState`:
    - `status`: `HEALTHY` | `RATE_LIMITED` | `QUOTA_EXHAUSTED`
    - `trippedAtMs: Long`, `cooldownUntilMs: Long`, `lastReason: String`, `consecutiveTrips: Int`
  - Optional `billingResetDays: Map<String, Int>` (day of month `1..28`, per provider).
  - Error classification (`classifyFailure(throwable)`):
    - `QUOTA_EXHAUSTED`: 429/402/403 with `insufficient_quota`, `exceeded your current quota`, `billing_hard_limit`, `credit balance`, `quota exceeded`, `resource_exhausted` (non-RPM).
      - Cooldown = `min(now + 12h, nextBillingResetEpochMs(now, resetDay))` when a reset day is configured, else `now + 12h`.
    - `RATE_LIMITED`: HTTP 429 transient RPM/TPM (`rate_limit_exceeded`, `too many requests`, `requests per min`, `tokens per min`).
      - Cooldown = `2 min` (respecting `Retry-After` if larger, capped at `10 min`).
    - `TRANSIENT_ERROR`: HTTP 5xx, network timeout, etc. — triggers single-request failover only; does not enter cooldown.
  - Lifecycle:
    - `isInCooldown(providerId, now)`: returns `true` while `now < cooldownUntilMs` AND local calendar has not crossed the provider's `billingResetDay` since `trippedAtMs`.
    - Once cooldown expires (or billing day crossed, or `resetProvider(providerId)` called), provider enters **Half-Open**: next request tries Primary first.
    - `recordSuccess(providerId)` clears cooldown back to `HEALTHY`.
    - `recordFailure(providerId, err)` sets/extends cooldown while the current request seamlessly completes on the Fallback model.

## 3. Execution Engines

1. **`DualLlmEngine`**: resolves ordered candidate chain `[Primary, UserFallback, CrossProviderAutoFallback, DomesticFallback]`, demoting any provider currently in cooldown behind healthy candidates; reports success/failure to `quotaTracker`.
2. **`CreativeMediaEngine`**: resolves ordered candidate chain `[Primary, UserFallback, SafeAutoFallback]` for image/video/music, skipping cooled-down providers and recording success/failure.
3. **`CockpitAiServices.transcribeAudioFile`**: uses `SPEECH_TRANSCRIBE` `ModelRoleRoute` + `quotaTracker` instead of hardcoded OpenAI-then-Gemini order.
4. **`RealtimeVoiceSessionEngine`**: uses `LIVE_WALK_TALK` / `LIVE_GLASS_CAMERA` `ModelRoleRoute` + `quotaTracker`; when primary is in cooldown or fails pre-ready handshake with quota/429 error, automatically falls back to the configured backup realtime provider.

## 4. Persistence & UI

- `EdgeSecureStore`:
  - `loadModelRoleRoutes()` / `saveModelRoleRoutes()` (backward-compatible with `model_role_selections_v1`).
  - `loadProviderQuotaSnapshot()` / `saveProviderQuotaSnapshot()` (persists cooldown states and per-provider billing reset days).
- `CockpitSettingsModal`:
  - Top **服务商配额健康 & 账单重置日** card showing live `OpenAI` / `Gemini` health status, optional monthly reset day picker (`未设置` / `1~28日`), and one-tap **立即探测恢复** action.
  - Each of the 10 `ModelCategorySelectorCard`s exposes both **主模型** and **备选模型** dropdowns and displays an inline indicator whenever a scene is actively running on its fallback due to primary quota cooldown.
