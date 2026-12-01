# Built-in Proxy Automatic Sensing & Seamless Failover Design

Date: 2026-12-01

## Background & Problem

The Android app's built-in proxy (`android-app/core/net-proxy` + `OmsApplication` / `CockpitRuntimeCoordinator`) frequently stalls or errors when calling Google AI APIs (`generativelanguage.googleapis.com`), forcing the user to manually open settings and run node speed tests.

Root causes identified in the current implementation:
1. **Probe mismatch**: `SmartRegionRouter.probeSingleNodeBlocking()` only probes plaintext HTTP 80 `www.gstatic.com/generate_204`. Nodes that pass HTTP 204 frequently fail TLS 443 to `generativelanguage.googleapis.com` or return geo-block errors.
2. **Incomplete hot-path failover**: `OmsProxyManager`'s `geoFailoverInterceptor` only handles `400/403/451` geo-block responses. Transport errors (`SocketTimeoutException`, `ConnectException`, `SSLException`, `EOFException`) and proxy/gateway `502/503/504` responses are not caught, penalized, or replayed on another node.
3. **Silent prewarm failure & no network-change sensing**: `prewarmAiEndpointsIfDue()` swallows exceptions via `runCatching` without penalizing broken nodes or switching routes. Wi-Fi ↔ 5G transitions do not evict stale pooled connections or re-verify the active node.
4. **Manual-mode deadlock & short cooldown**: `routing == "manual"` disables automatic failover completely even when the pinned node dies. Failure cooldown starts at 5s and requires 2 consecutive failures before marking `healthy = false`, causing repeated hits against bad nodes.
5. **No all-dead subscription fallback or route-change callback**: When all nodes degrade, subscriptions are never refreshed automatically, and UI route summaries do not silently update after background failovers.

## Goals & Non-Goals

- **Goals**:
  - Make Google AI API calls self-healing and invisible to the user when a proxy node times out, drops TLS, returns 502/503/504, or is geo-blocked.
  - Keep `manual` pinned nodes strictly preferred while healthy, but automatically fall back to healthy candidates when the pinned node fails.
  - Use event-driven lightweight probing (network switch, screen-on prewarm failure, hot-path failure reserve refill, stale check > 5 min) with Single-Flight concurrency control—no high-frequency background polling loop.
  - Prevent offline/no-internet states from poisoning all healthy nodes.
  - Auto-refresh subscription URLs silently (with 15-minute cooldown) when all nodes are exhausted.
  - Silently push route updates to UI flows without intrusive Toasts or popups.
- **Non-Goals**:
  - Do not hedge/duplicate concurrent LLM POST calls (would risk double token billing).
  - Do not replay a streaming response after HTTP `200 OK` headers have already been delivered to the caller.

## Architecture & Component Design

### 1. Node Health Model & Two-Stage AI Endpoint Probing (`ProxyModelsAndParser.kt`, `SmartRegionRouter.kt`)

- Extend `ProxyNode` with volatile runtime health fields:
  - `lastCheckedAtMs: Long = 0L`
  - `aiVerified: Boolean = false`
  - `aiLatencyMs: Double = Double.POSITIVE_INFINITY`
  - `lastFailureReason: String = ""`
- Update `SmartRegionRouter.updateNodes()` to preserve `aiGeoBlocked`, `aiVerified`, `aiLatencyMs`, `lastCheckedAtMs`, and valid latencies across subscription refreshes for matching node keys.
- **Two-stage probing**:
  - Stage 1 (fast coarse filter): existing `www.gstatic.com:80/generate_204` probe across node pool.
  - Stage 2 (real Google AI HTTPS 443 verification): `probeAiEndpointForNodeBlocking(node, targetHost = "generativelanguage.googleapis.com", ...)` opens a real TLS tunnel through the node to `generativelanguage.googleapis.com:443` and sends a lightweight `GET /v1beta/models?pageSize=1` (or `HEAD /`) request:
    - Non-geo-blocked HTTP response (`200`, `400`, `401`, `403` without geo-block phrase, `404`) proves TLS + region reachability → `aiVerified = true`, `aiGeoBlocked = false`, `healthy = true`, records `aiLatencyMs` and `lastCheckedAtMs`.
    - Geo-block response (`400/403/451` matching `isAiGeoBlockResponse`) → `aiGeoBlocked = true`, `aiVerified = false`, `lastFailureReason = "ai_geo_blocked"`.
    - Connection/TLS/read error or `502/503/504` → `markFailure(node, reason)` and `aiVerified = false`.
- **Priority ordering & cooldown**:
  - Exponential backoff cooldown on failure: `30s -> 60s -> 180s -> 300s` (capped at 5 min). First failure immediately puts the node into cooldown so the very next attempt picks another candidate.
  - Group ranking in `priorityKey(node)`:
    - Group 0: Preferred region tier, `healthy && !aiGeoBlocked && failCount == 0 && aiVerified` (within latency budget)
    - Group 1: Preferred region tier, `healthy && !aiGeoBlocked && failCount == 0` (within latency budget, not yet AI-verified)
    - Group 2: Non-preferred region (not restricted AI region), `healthy && !aiGeoBlocked && aiVerified`
    - Group 3: Other healthy non-geo-blocked nodes (non-restricted before restricted untested)
    - Group 4: `aiGeoBlocked`
    - Group 5: `!healthy`
  - **`manual` mode fallback**: If `routing == "manual"` and `pinnedNode` is healthy, not geo-blocked, and not in cooldown, place it first. Otherwise, place healthy non-cooldown candidates ahead of it so traffic fails over automatically without breaking the user's request, and `describeSelection()` reports `"📌 手动降级 -> <fallback>"`.

### 2. Hot-Path Seamless Failover (`LoopbackMixedGateway.kt` / `OmsProxyManager`)

- Upgrade OkHttp interceptor from `geoFailoverInterceptor` to `SmartProxyFailoverInterceptor`:
  - Enabled whenever `!router.routing.equals("direct", ignoreCase = true)` and `canReplay` (`req.body == null || !req.body.isOneShot()`).
  - Up to `maxAttempts = 4` (bounded by available candidates).
  - **Before executing**: if `!isNetworkAvailableProvider()` (device offline), proceed once without penalizing nodes so healthy nodes are not poisoned during airplane mode / dead zones.
  - **On `IOException`**:
    - If `chain.call().isCanceled()` → rethrow immediately without penalizing.
    - If offline (`!isNetworkAvailableProvider()`) → rethrow without penalizing.
    - Otherwise → identify active/last-used node for `req.url.host`, call `penalizeActiveNodeForHost(host, geoBlocked = false, reason = errClass)`, evict stale connections, emit route change, and retry on next candidate if `attempt < maxAttempts` and another candidate exists.
  - **On HTTP response**:
    - `400/403/451` matching `isAiGeoBlockResponse` → mark `aiGeoBlocked = true`, evict node connections, retry if clean alternative exists.
    - `502/503/504` → mark failure (`http_5xx`), evict node connections, retry if alternative exists.
    - `401/404/429` or `2xx` → do NOT penalize node; if `2xx` (or non-geo-blocked `400/401/403/404` on `generativelanguage.googleapis.com`), mark current node `aiVerified = true` and update `lastCheckedAtMs`!
  - **Post-failover reserve maintenance**:
    - After any failover switch, trigger background `ensureHealthyAiPoolAsync(reason = "post_failover")` if fewer than 2 healthy AI-verified nodes remain.
    - If all attempts fail and no healthy non-cooldown candidates remain, trigger `triggerSubscriptionRefreshIfDue(reason = "all_nodes_exhausted")` (debounced by 15 min) and if new nodes arrive during the last recovery hook (or for subsequent calls), make them immediately active.

### 3. Event-Driven Background Self-Healing & Single-Flight Control

- Single-Flight guard (`AtomicBoolean` `selfHealInFlight`) ensures at most one background probe/heal coroutine runs at a time.
- **Trigger 1 — Network Switch (`ConnectivityManager.NetworkCallback`)**:
  - Registered in `OmsApplication` / `CockpitRuntimeCoordinator`.
  - On active network change / availability (debounced 1.5s):
    - Immediately call `proxyManager.onHostNetworkChanged(hasInternet = true)`: evicts stale TCP/HTTP2 connections (`evictStaleConnections()`), probes the active node against `generativelanguage.googleapis.com:443`, and if it fails or exceeds 2500ms, probes Top-K (`K = 6`) candidates concurrently and switches silently.
  - When all networks are lost (`onLost` with no active internet): sets `networkAvailable = false` so failures during outage never poison the node table.
- **Trigger 2 — Screen-On Prewarm Upgrade (`prewarmAiEndpointsIfDue`)**:
  - Checks if current active node is stale (`now - lastCheckedAtMs > 5 min`) or untested for AI.
  - Instead of swallowing `HEAD` failures, routes prewarm through the failover-aware client (or explicitly checks Gemini endpoint and triggers `ensureHealthyAiPoolAsync("prewarm_failed")` on failure/geo-block).
- **Trigger 3 — All-Nodes-Exhausted Subscription Auto-Refresh**:
  - `OmsProxyManager` accepts `subscriptionUrlsProvider: () -> List<String>` and `isNetworkAvailableProvider: () -> Boolean`.
  - Protected by 15-minute cooldown (`lastAutoSubRefreshAtMs`) and Single-Flight guard.
  - Fetches fresh nodes from subscription URLs, runs Top-K AI probe, evicts stale connections, and notifies route listeners.

### 4. Silent UI State Synchronization

- Add `onRouteStateChanged: (() -> Unit)?` (or listener list) on `OmsProxyManager`.
- Invoked whenever active node changes due to failover, background probe, network-change heal, or subscription refresh.
- `CockpitRuntimeCoordinator` registers a listener calling `refreshProxyUiState()` silently—no Toast or blocking dialog.

## Verification & Testing Plan

Offline JVM unit tests in `android-app/core/net-proxy/src/test/kotlin/com/oms/core/proxy/NetProxyUnitTest.kt` (plus any dedicated test file) using local mock sockets/HTTP servers and injectable clock:
1. Hot-path `IOException` (timeout / broken connection) and `502/503` failover switches node, evicts pool, and succeeds transparently on attempt 2.
2. Geo-block (`400/403` `"User location is not supported"`) marks `aiGeoBlocked` and fails over; `401`/`429` passes straight through without penalizing node.
3. Manual mode pinned node stays primary while healthy, falls back automatically when penalized/geo-blocked, and recovers once cooldown expires and probe succeeds.
4. Two-stage AI probe differentiates a "204-OK / Gemini-blocked" node from a truly AI-verified node and ranks the verified node first.
5. Offline guard (`isNetworkAvailableProvider = { false }`) prevents poisoning nodes during network outage.
6. All-nodes-exhausted triggers subscription refresh callback once and respects the 15-minute cooldown + Single-Flight lock.
7. Route-change listener fires when failover or healing switches the active node.
