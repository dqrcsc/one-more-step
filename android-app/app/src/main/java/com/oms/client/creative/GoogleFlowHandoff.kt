package com.oms.client.creative

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import com.oms.core.ai.VideoProjectSpec
import com.oms.core.ai.VideoShotSpec

/**
 * Bridges OMS Creative Studio prompts to Google Flow (labs.google/fx/tools/flow)
 * so the user can directly spend their Google AI Pro/Ultra subscription Flow credits
 * without extra API billing or OAuth WebView rejections.
 */
object GoogleFlowHandoff {
    const val GOOGLE_FLOW_URL = "https://labs.google/fx/tools/flow"
    private const val CHROME_PACKAGE = "com.android.chrome"
    private const val EXTRA_CUSTOM_TABS_SESSION = "android.support.customtabs.extra.SESSION"
    private const val EXTRA_CUSTOM_TABS_TITLE_VISIBILITY = "android.support.customtabs.extra.TITLE_VISIBILITY"

    fun buildFlowShotPrompt(spec: VideoProjectSpec, shot: VideoShotSpec): String {
        val parts = mutableListOf<String>()
        if (shot.actionPrompt.isNotBlank()) {
            parts += shot.actionPrompt.trim()
        }
        if (shot.cameraMovement.isNotBlank()) {
            parts += "Camera movement: ${shot.cameraMovement.trim()}"
        }
        if (spec.characterBible.isNotBlank()) {
            parts += "Subject consistency: ${spec.characterBible.trim()}"
        }
        if (spec.visualStylePrompt.isNotBlank()) {
            parts += "Visual style: ${spec.visualStylePrompt.trim()}"
        }
        if (shot.subtitleLine.isNotBlank()) {
            parts += "Spoken mood/beat: ${shot.subtitleLine.trim()}"
        }
        val ratio = if (spec.aspectRatio == "9:16") "9:16 vertical" else "16:9 widescreen"
        parts += "Framing: $ratio, duration ~${shot.durationSec}s"
        return parts.joinToString(". ").replace("..", ".").trim()
    }

    fun buildFlowProjectPrompt(spec: VideoProjectSpec): String {
        val firstShot = spec.shots.firstOrNull()
        if (firstShot != null && spec.shots.size == 1) {
            return buildFlowShotPrompt(spec, firstShot)
        }
        val lines = mutableListOf<String>()
        if (spec.title.isNotBlank()) {
            lines += "Title: ${spec.title.trim()}"
        }
        if (spec.visualStylePrompt.isNotBlank()) {
            lines += "Visual style: ${spec.visualStylePrompt.trim()}"
        }
        if (spec.characterBible.isNotBlank()) {
            lines += "Characters & setting: ${spec.characterBible.trim()}"
        }
        spec.shots.forEach { shot ->
            val cam = if (shot.cameraMovement.isNotBlank()) " [${shot.cameraMovement.trim()}]" else ""
            lines += "Shot ${shot.shotIndex} (${shot.durationSec}s)$cam: ${shot.actionPrompt.trim()}"
        }
        val ratio = if (spec.aspectRatio == "9:16") "9:16 vertical" else "16:9 widescreen"
        lines += "Aspect ratio: $ratio"
        return lines.joinToString("\n").trim()
    }

    fun copyPromptToClipboard(context: Context, prompt: String, label: String = "OMS Google Flow Prompt"): Boolean {
        if (prompt.isBlank()) return false
        return runCatching {
            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText(label, prompt))
            true
        }.getOrDefault(false)
    }

    /**
     * Opens Google Flow via Chrome Custom Tabs (reusing the user's real Chrome Google login)
     * with safe fallback to the system browser.
     */
    fun openOnPhone(context: Context, prompt: String, label: String = "OMS Google Flow Prompt"): Boolean {
        if (prompt.isNotBlank()) {
            copyPromptToClipboard(context, prompt, label)
        }
        val uri = Uri.parse(GOOGLE_FLOW_URL)
        val chromeCustomTab = Intent(Intent.ACTION_VIEW, uri).apply {
            setPackage(CHROME_PACKAGE)
            putExtras(Bundle().apply {
                putBinder(EXTRA_CUSTOM_TABS_SESSION, null)
                putInt(EXTRA_CUSTOM_TABS_TITLE_VISIBILITY, 1)
            })
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val launchedChrome = runCatching {
            context.startActivity(chromeCustomTab)
            true
        }.getOrDefault(false)
        if (launchedChrome) return true

        val fallback = Intent(Intent.ACTION_VIEW, uri).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return runCatching {
            context.startActivity(fallback)
            true
        }.getOrDefault(false)
    }
}
