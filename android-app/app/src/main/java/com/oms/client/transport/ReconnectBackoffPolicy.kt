package com.oms.client.transport

/**
 * Pure adaptive backoff policy for background LAN / BLE / WAN reconnection.
 * Keeps reconnection responsive when the screen is interactive, while preventing
 * aggressive overnight socket/BLE storms and binder contention when the screen is off.
 */
object ReconnectBackoffPolicy {

    private val LAN_INTERACTIVE_STEPS_MS = longArrayOf(
        3_000L,
        5_000L,
        8_000L,
        12_000L,
        15_000L
    )

    private val LAN_SCREEN_OFF_STEPS_MS = longArrayOf(
        10_000L,
        20_000L,
        45_000L,
        90_000L,
        120_000L
    )

    private val WAN_INTERACTIVE_STEPS_MS = longArrayOf(
        4_500L,
        8_000L,
        15_000L,
        30_000L,
        60_000L
    )

    private val WAN_SCREEN_OFF_STEPS_MS = longArrayOf(
        15_000L,
        30_000L,
        60_000L,
        120_000L,
        180_000L
    )

    fun lanRetryDelayMs(consecutiveFailures: Int, screenInteractive: Boolean): Long {
        val steps = if (screenInteractive) LAN_INTERACTIVE_STEPS_MS else LAN_SCREEN_OFF_STEPS_MS
        val idx = consecutiveFailures.coerceAtLeast(0).coerceAtMost(steps.lastIndex)
        return steps[idx]
    }

    fun wanRetryDelayMs(consecutiveFailures: Int, screenInteractive: Boolean): Long {
        val steps = if (screenInteractive) WAN_INTERACTIVE_STEPS_MS else WAN_SCREEN_OFF_STEPS_MS
        val idx = consecutiveFailures.coerceAtLeast(0).coerceAtMost(steps.lastIndex)
        return steps[idx]
    }

    /**
     * Minimum cooldown between BLE scans.
     * Staying >= 15s when interactive also avoids Android's 5-scans-per-30s rate limiter,
     * and backing off to 60-120s when screen is off prevents overnight Bluetooth controller storms.
     */
    fun bleScanCooldownMs(consecutiveMisses: Int, screenInteractive: Boolean): Long {
        if (screenInteractive) {
            return if (consecutiveMisses >= 4) 25_000L else 15_000L
        }
        return when {
            consecutiveMisses <= 1 -> 60_000L
            consecutiveMisses <= 3 -> 90_000L
            else -> 120_000L
        }
    }

    fun bleScanWindowMs(screenInteractive: Boolean): Long =
        if (screenInteractive) 8_000L else 5_000L

    fun useLowPowerBleScan(screenInteractive: Boolean): Boolean = !screenInteractive

    fun watchdogTickDelayMs(connected: Boolean, screenInteractive: Boolean): Long = when {
        connected -> 4_500L
        screenInteractive -> 5_000L
        else -> 15_000L
    }

    fun lanDiscoveryCooldownMs(screenInteractive: Boolean): Long =
        if (screenInteractive) 12_000L else 60_000L
}
