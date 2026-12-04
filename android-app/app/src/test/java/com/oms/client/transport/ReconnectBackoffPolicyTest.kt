package com.oms.client.transport

import org.junit.Assert.*
import org.junit.Test

class ReconnectBackoffPolicyTest {

    @Test
    fun interactiveLanAndWanBackoffStaysResponsiveAndBounded() {
        assertEquals(3_000L, ReconnectBackoffPolicy.lanRetryDelayMs(0, screenInteractive = true))
        assertEquals(5_000L, ReconnectBackoffPolicy.lanRetryDelayMs(1, screenInteractive = true))
        assertEquals(15_000L, ReconnectBackoffPolicy.lanRetryDelayMs(99, screenInteractive = true))

        assertEquals(4_500L, ReconnectBackoffPolicy.wanRetryDelayMs(0, screenInteractive = true))
        assertEquals(60_000L, ReconnectBackoffPolicy.wanRetryDelayMs(99, screenInteractive = true))
    }

    @Test
    fun screenOffOvernightBackoffPreventsSocketAndBleStorms() {
        assertEquals(10_000L, ReconnectBackoffPolicy.lanRetryDelayMs(0, screenInteractive = false))
        assertEquals(45_000L, ReconnectBackoffPolicy.lanRetryDelayMs(2, screenInteractive = false))
        assertEquals(120_000L, ReconnectBackoffPolicy.lanRetryDelayMs(10, screenInteractive = false))

        assertEquals(15_000L, ReconnectBackoffPolicy.wanRetryDelayMs(0, screenInteractive = false))
        assertEquals(180_000L, ReconnectBackoffPolicy.wanRetryDelayMs(10, screenInteractive = false))

        // Screen OFF uses LOW_POWER BLE scan with 60-120s cooldown
        assertTrue(ReconnectBackoffPolicy.useLowPowerBleScan(screenInteractive = false))
        assertFalse(ReconnectBackoffPolicy.useLowPowerBleScan(screenInteractive = true))
        assertTrue(ReconnectBackoffPolicy.bleScanCooldownMs(0, screenInteractive = false) >= 60_000L)
        assertEquals(120_000L, ReconnectBackoffPolicy.bleScanCooldownMs(6, screenInteractive = false))
        assertTrue(ReconnectBackoffPolicy.bleScanCooldownMs(0, screenInteractive = true) >= 15_000L)

        // Watchdog and LAN discovery slow down significantly while disconnected overnight
        assertEquals(15_000L, ReconnectBackoffPolicy.watchdogTickDelayMs(connected = false, screenInteractive = false))
        assertEquals(4_500L, ReconnectBackoffPolicy.watchdogTickDelayMs(connected = true, screenInteractive = false))
        assertEquals(60_000L, ReconnectBackoffPolicy.lanDiscoveryCooldownMs(screenInteractive = false))
    }
}
