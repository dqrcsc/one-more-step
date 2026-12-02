package com.oms.core.ai

import java.util.Calendar
import java.util.TimeZone

enum class ProviderHealthStatus {
    HEALTHY,
    RATE_LIMITED,
    QUOTA_EXHAUSTED
}

enum class QuotaFailureKind {
    QUOTA_EXHAUSTED,
    RATE_LIMITED,
    TRANSIENT_ERROR
}

data class ProviderQuotaState(
    val providerId: String,
    val status: ProviderHealthStatus = ProviderHealthStatus.HEALTHY,
    val trippedAtMs: Long = 0L,
    val cooldownUntilMs: Long = 0L,
    val lastReason: String = "",
    val consecutiveTrips: Int = 0
)

data class ProviderQuotaSnapshot(
    val states: Map<String, ProviderQuotaState> = emptyMap(),
    val billingResetDays: Map<String, Int> = emptyMap()
)

/**
 * Thread-safe provider-level quota circuit breaker with automatic half-open probing
 * and optional monthly billing-cycle reset recovery.
 *
 * Lifecycle per provider ("openai" / "gemini"):
 * - HEALTHY: primary model is attempted first.
 * - QUOTA_EXHAUSTED: primary is skipped for `QUOTA_COOLDOWN_MS` (default 12h) or until
 *   the provider's configured monthly billing reset day arrives — whichever comes first.
 * - RATE_LIMITED: primary is skipped for a short window (default 2 min) for RPM/TPM spikes.
 * - Half-Open: once `now >= cooldownUntilMs` (or billing reset crossed, or manually reset),
 *   `isInCooldown()` returns false so the next request probes the primary model automatically.
 *   If primary succeeds -> `recordSuccess()` restores HEALTHY; if it still reports quota
 *   exhaustion -> the request seamlessly completes on fallback and cooldown extends again.
 */
class ProviderQuotaHealthTracker(
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val timeZone: TimeZone = TimeZone.getDefault(),
    private val quotaCooldownMs: Long = DEFAULT_QUOTA_COOLDOWN_MS,
    private val rateLimitCooldownMs: Long = DEFAULT_RATE_LIMIT_COOLDOWN_MS,
    private val onStateChanged: ((ProviderQuotaSnapshot) -> Unit)? = null
) {
    companion object {
        const val DEFAULT_QUOTA_COOLDOWN_MS: Long = 12L * 60L * 60L * 1000L // 12 hours
        const val DEFAULT_RATE_LIMIT_COOLDOWN_MS: Long = 2L * 60L * 1000L   // 2 minutes
        const val MAX_RATE_LIMIT_COOLDOWN_MS: Long = 10L * 60L * 1000L      // 10 minutes
        private val HTTP_CODE_REGEX = Regex("""\bHTTP\s+(\d{3})\b""", RegexOption.IGNORE_CASE)

        fun normalizeProvider(raw: String): String = raw.trim().lowercase()

        fun classifyThrowable(err: Throwable): QuotaFailureKind =
            classifyError(err.message.orEmpty())

        fun classifyError(errorMessage: String, explicitHttpCode: Int? = null): QuotaFailureKind {
            val low = errorMessage.lowercase()
            val code = explicitHttpCode ?: HTTP_CODE_REGEX.find(errorMessage)?.groupValues?.getOrNull(1)?.toIntOrNull()

            val hardQuotaMarkers = listOf(
                "insufficient_quota",
                "exceeded your current quota",
                "check your plan and billing",
                "billing_hard_limit",
                "billing hard limit",
                "credit balance",
                "out of credits",
                "quota exceeded",
                "exceeded quota",
                "daily limit exceeded",
                "monthly limit exceeded",
                "spending limit",
                "hard limit reached",
                "payment required",
                "account is not active"
            )
            if (code == 402 || hardQuotaMarkers.any { low.contains(it) }) {
                return QuotaFailureKind.QUOTA_EXHAUSTED
            }

            val shortWindowRateMarkers = listOf(
                "rate_limit_exceeded",
                "rate limit",
                "too many requests",
                "requests per min",
                "tokens per min",
                "per minute",
                "rpm",
                "tpm"
            )
            if (low.contains("resource_exhausted")) {
                return if (shortWindowRateMarkers.any { low.contains(it) }) {
                    QuotaFailureKind.RATE_LIMITED
                } else {
                    QuotaFailureKind.QUOTA_EXHAUSTED
                }
            }

            if (code == 429 || shortWindowRateMarkers.any { low.contains(it) }) {
                return QuotaFailureKind.RATE_LIMITED
            }

            return QuotaFailureKind.TRANSIENT_ERROR
        }

        fun snapshotToJsonMap(snapshot: ProviderQuotaSnapshot): Map<String, Any?> {
            val statesMap = LinkedHashMap<String, Any?>()
            for ((prov, st) in snapshot.states) {
                statesMap[prov] = linkedMapOf(
                    "status" to st.status.name,
                    "trippedAtMs" to st.trippedAtMs,
                    "cooldownUntilMs" to st.cooldownUntilMs,
                    "lastReason" to st.lastReason,
                    "consecutiveTrips" to st.consecutiveTrips
                )
            }
            val resetMap = LinkedHashMap<String, Any?>()
            for ((prov, day) in snapshot.billingResetDays) {
                if (day in 1..28) resetMap[prov] = day
            }
            return linkedMapOf(
                "states" to statesMap,
                "billingResetDays" to resetMap
            )
        }

        @Suppress("UNCHECKED_CAST")
        fun snapshotFromJsonMap(raw: Map<String, Any?>): ProviderQuotaSnapshot {
            val statesOut = LinkedHashMap<String, ProviderQuotaState>()
            val rawStates = raw["states"] as? Map<String, Any?> ?: emptyMap()
            for ((provKey, v) in rawStates) {
                val prov = normalizeProvider(provKey)
                val vm = v as? Map<String, Any?> ?: continue
                val status = runCatching {
                    ProviderHealthStatus.valueOf(vm["status"]?.toString().orEmpty())
                }.getOrDefault(ProviderHealthStatus.HEALTHY)
                statesOut[prov] = ProviderQuotaState(
                    providerId = prov,
                    status = status,
                    trippedAtMs = (vm["trippedAtMs"] as? Number)?.toLong() ?: 0L,
                    cooldownUntilMs = (vm["cooldownUntilMs"] as? Number)?.toLong() ?: 0L,
                    lastReason = vm["lastReason"]?.toString().orEmpty(),
                    consecutiveTrips = (vm["consecutiveTrips"] as? Number)?.toInt() ?: 0
                )
            }
            val resetOut = LinkedHashMap<String, Int>()
            val rawResets = raw["billingResetDays"] as? Map<String, Any?> ?: emptyMap()
            for ((provKey, v) in rawResets) {
                val prov = normalizeProvider(provKey)
                val day = (v as? Number)?.toInt() ?: v?.toString()?.toIntOrNull() ?: continue
                if (day in 1..28) resetOut[prov] = day
            }
            return ProviderQuotaSnapshot(states = statesOut, billingResetDays = resetOut)
        }
    }

    private val lock = Any()
    private val states = LinkedHashMap<String, ProviderQuotaState>()
    private val billingResetDays = LinkedHashMap<String, Int>()

    fun restore(snapshot: ProviderQuotaSnapshot) {
        synchronized(lock) {
            states.clear()
            for ((k, v) in snapshot.states) {
                val p = normalizeProvider(k)
                if (p.isNotEmpty()) states[p] = v.copy(providerId = p)
            }
            billingResetDays.clear()
            for ((k, d) in snapshot.billingResetDays) {
                val p = normalizeProvider(k)
                if (p.isNotEmpty() && d in 1..28) billingResetDays[p] = d
            }
        }
    }

    fun snapshot(): ProviderQuotaSnapshot = synchronized(lock) {
        ProviderQuotaSnapshot(
            states = LinkedHashMap(states),
            billingResetDays = LinkedHashMap(billingResetDays)
        )
    }

    fun getBillingResetDay(providerId: String): Int? = synchronized(lock) {
        billingResetDays[normalizeProvider(providerId)]
    }

    fun setBillingResetDay(providerId: String, dayOfMonth: Int?) {
        val prov = normalizeProvider(providerId)
        if (prov.isEmpty()) return
        val snap = synchronized(lock) {
            if (dayOfMonth == null || dayOfMonth !in 1..28) {
                billingResetDays.remove(prov)
            } else {
                billingResetDays[prov] = dayOfMonth
                val existing = states[prov]
                if (existing != null && existing.status == ProviderHealthStatus.QUOTA_EXHAUSTED && existing.trippedAtMs > 0L) {
                    val resetBoundary = nextBillingResetEpochMs(existing.trippedAtMs, dayOfMonth)
                    if (resetBoundary < existing.cooldownUntilMs) {
                        states[prov] = existing.copy(cooldownUntilMs = resetBoundary)
                    }
                }
            }
            snapshotLocked()
        }
        onStateChanged?.invoke(snap)
    }

    fun nextBillingResetEpochMs(afterMs: Long, resetDayOfMonth: Int): Long {
        val day = resetDayOfMonth.coerceIn(1, 28)
        val cal = Calendar.getInstance(timeZone).apply {
            timeInMillis = afterMs
            set(Calendar.DAY_OF_MONTH, day)
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }
        if (cal.timeInMillis <= afterMs) {
            cal.add(Calendar.MONTH, 1)
            cal.set(Calendar.DAY_OF_MONTH, day)
        }
        return cal.timeInMillis
    }

    fun stateFor(providerId: String, nowMs: Long = clockMs()): ProviderQuotaState = synchronized(lock) {
        val prov = normalizeProvider(providerId)
        val raw = states[prov] ?: return@synchronized ProviderQuotaState(providerId = prov)
        if (raw.status == ProviderHealthStatus.HEALTHY) return@synchronized raw
        val resetDay = billingResetDays[prov]
        val crossedBillingReset = resetDay != null &&
            raw.trippedAtMs > 0L &&
            nowMs >= nextBillingResetEpochMs(raw.trippedAtMs, resetDay)
        if (crossedBillingReset || nowMs >= raw.cooldownUntilMs) {
            // Cooldown elapsed or new subscription cycle reached -> Half-Open (eligible to probe primary)
            return@synchronized ProviderQuotaState(providerId = prov, status = ProviderHealthStatus.HEALTHY)
        }
        raw
    }

    fun isInCooldown(providerId: String, nowMs: Long = clockMs()): Boolean =
        stateFor(providerId, nowMs).status != ProviderHealthStatus.HEALTHY

    fun remainingCooldownMs(providerId: String, nowMs: Long = clockMs()): Long {
        val st = stateFor(providerId, nowMs)
        if (st.status == ProviderHealthStatus.HEALTHY) return 0L
        return (st.cooldownUntilMs - nowMs).coerceAtLeast(0L)
    }

    fun recordSuccess(providerId: String) {
        val prov = normalizeProvider(providerId)
        if (prov.isEmpty()) return
        val snap = synchronized(lock) {
            val prev = states[prov]
            if (prev == null || prev.status == ProviderHealthStatus.HEALTHY) return
            states.remove(prov)
            snapshotLocked()
        }
        onStateChanged?.invoke(snap)
    }

    fun recordFailure(
        providerId: String,
        error: Throwable,
        explicitHttpCode: Int? = null,
        retryAfterSec: Long? = null
    ): QuotaFailureKind {
        val kind = classifyError(error.message.orEmpty(), explicitHttpCode)
        recordFailureKind(providerId, kind, error.message.orEmpty().take(160), retryAfterSec)
        return kind
    }

    fun recordFailureKind(
        providerId: String,
        kind: QuotaFailureKind,
        reason: String = "",
        retryAfterSec: Long? = null
    ) {
        val prov = normalizeProvider(providerId)
        if (prov.isEmpty() || kind == QuotaFailureKind.TRANSIENT_ERROR) return
        val now = clockMs()
        val snap = synchronized(lock) {
            val prev = states[prov]
            val trips = (prev?.consecutiveTrips ?: 0) + 1
            val newStatus: ProviderHealthStatus
            val untilMs: Long
            when (kind) {
                QuotaFailureKind.QUOTA_EXHAUSTED -> {
                    newStatus = ProviderHealthStatus.QUOTA_EXHAUSTED
                    val defaultUntil = now + quotaCooldownMs
                    val resetDay = billingResetDays[prov]
                    untilMs = if (resetDay != null) {
                        minOf(defaultUntil, nextBillingResetEpochMs(now, resetDay))
                    } else {
                        defaultUntil
                    }
                }
                QuotaFailureKind.RATE_LIMITED -> {
                    newStatus = ProviderHealthStatus.RATE_LIMITED
                    val retryMs = (retryAfterSec?.takeIf { it > 0L }?.times(1000L) ?: rateLimitCooldownMs)
                        .coerceIn(rateLimitCooldownMs, MAX_RATE_LIMIT_COOLDOWN_MS)
                    untilMs = now + retryMs
                }
                QuotaFailureKind.TRANSIENT_ERROR -> return
            }
            states[prov] = ProviderQuotaState(
                providerId = prov,
                status = newStatus,
                trippedAtMs = now,
                cooldownUntilMs = untilMs,
                lastReason = reason.ifBlank {
                    if (newStatus == ProviderHealthStatus.QUOTA_EXHAUSTED) "额度耗尽" else "请求频控"
                },
                consecutiveTrips = trips
            )
            snapshotLocked()
        }
        onStateChanged?.invoke(snap)
    }

    fun resetProvider(providerId: String) {
        val prov = normalizeProvider(providerId)
        if (prov.isEmpty()) return
        val snap = synchronized(lock) {
            if (states.remove(prov) == null) return
            snapshotLocked()
        }
        onStateChanged?.invoke(snap)
    }

    fun resetAll() {
        val snap = synchronized(lock) {
            if (states.isEmpty()) return
            states.clear()
            snapshotLocked()
        }
        onStateChanged?.invoke(snap)
    }

    private fun snapshotLocked(): ProviderQuotaSnapshot = ProviderQuotaSnapshot(
        states = LinkedHashMap(states),
        billingResetDays = LinkedHashMap(billingResetDays)
    )
}
