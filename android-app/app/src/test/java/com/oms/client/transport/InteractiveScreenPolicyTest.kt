package com.oms.client.transport

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class InteractiveScreenPolicyTest {
    @Test fun foregroundCommandsNeedAnUnlockedScreen() {
        for (action in listOf("launch_app", "open_url", "dial", "call", "call_phone", "take_screenshot")) {
            assertTrue(requiresInteractiveScreen(action, ""))
        }
        for (target in listOf("home", "back", "recents", "notifications", "quick_settings")) {
            assertTrue(requiresInteractiveScreen("system_action", target))
        }
    }

    @Test fun backgroundAndProtectiveActionsRemainAvailable() {
        for (action in listOf("status", "refresh", "find_phone", "hangup", "set_volume", "tts_speak")) {
            assertFalse(requiresInteractiveScreen(action, ""))
        }
        assertFalse(requiresInteractiveScreen("system_action", "lock_screen"))
    }
}
