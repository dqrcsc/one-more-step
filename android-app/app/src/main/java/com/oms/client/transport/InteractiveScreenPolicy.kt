package com.oms.client.transport

internal fun requiresInteractiveScreen(action: String, target: String): Boolean = when (action) {
    "launch_app", "open_url", "dial", "call", "call_phone", "take_screenshot" -> true
    "system_action" -> target in setOf("home", "back", "recents", "notifications", "quick_settings")
    else -> false
}
