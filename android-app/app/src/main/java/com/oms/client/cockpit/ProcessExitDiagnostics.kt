package com.oms.client.cockpit

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.time.Instant

/**
 * Reads Android 11+ (API 30+) ActivityManager.getHistoricalProcessExitReasons() so ANR,
 * native/Java crash, and OS kill history (including traces.txt main-thread stack) can be
 * inspected directly over OMS diagnostics even across app restarts and OTA updates.
 */
object ProcessExitDiagnostics {

    fun reasonName(reason: Int): String = when (reason) {
        ApplicationExitInfo.REASON_ANR -> "ANR"
        ApplicationExitInfo.REASON_CRASH -> "CRASH"
        ApplicationExitInfo.REASON_CRASH_NATIVE -> "CRASH_NATIVE"
        ApplicationExitInfo.REASON_DEPENDENCY_DIED -> "DEPENDENCY_DIED"
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "EXCESSIVE_RESOURCE_USAGE"
        ApplicationExitInfo.REASON_EXIT_SELF -> "EXIT_SELF"
        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "INITIALIZATION_FAILURE"
        ApplicationExitInfo.REASON_LOW_MEMORY -> "LOW_MEMORY"
        ApplicationExitInfo.REASON_OTHER -> "OTHER"
        ApplicationExitInfo.REASON_PERMISSION_CHANGE -> "PERMISSION_CHANGE"
        ApplicationExitInfo.REASON_SIGNALED -> "SIGNALED"
        ApplicationExitInfo.REASON_USER_REQUESTED -> "USER_REQUESTED"
        ApplicationExitInfo.REASON_USER_STOPPED -> "USER_STOPPED"
        else -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            reason == ApplicationExitInfo.REASON_FREEZER
        ) {
            "FREEZER"
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
            reason == ApplicationExitInfo.REASON_PACKAGE_STATE_CHANGE
        ) {
            "PACKAGE_STATE_CHANGE"
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
            reason == ApplicationExitInfo.REASON_PACKAGE_UPDATED
        ) {
            "PACKAGE_UPDATED"
        } else {
            "REASON_$reason"
        }
    }

    /**
     * Extracts a compact, secret-redacted excerpt from an Android ANR/crash trace stream:
     * header lines + the complete "main" thread block (plus any blocked thread stack up to maxChars).
     */
    fun extractTraceExcerpt(rawTrace: String, maxChars: Int = 4800): String {
        if (rawTrace.isBlank()) return ""
        val lines = rawTrace.lineSequence().iterator()
        val out = StringBuilder()
        var inMainSection = false
        var mainCaptured = false
        var headerLines = 0

        while (lines.hasNext() && out.length < maxChars) {
            val line = lines.next()
            val trimmed = line.trim()
            if (!inMainSection && !mainCaptured) {
                if (trimmed.startsWith("\"main\"")) {
                    inMainSection = true
                    if (out.isNotEmpty()) out.append('\n')
                    out.append(line).append('\n')
                    continue
                }
                if (headerLines < 12 && (
                        trimmed.startsWith("-----") ||
                            trimmed.startsWith("Cmd line:") ||
                            trimmed.startsWith("Subject:") ||
                            trimmed.startsWith("DALVIK THREADS") ||
                            trimmed.startsWith("Build fingerprint:") ||
                            trimmed.startsWith("ABI:")
                        )
                ) {
                    out.append(line).append('\n')
                    headerLines++
                }
            } else if (inMainSection) {
                if (trimmed.isEmpty()) {
                    out.append('\n')
                    inMainSection = false
                    mainCaptured = true
                } else {
                    out.append(line).append('\n')
                }
            } else {
                // After capturing main thread, also include any thread holding a monitor or blocked
                if (trimmed.startsWith("\"") && (
                        line.contains("Blocked") ||
                            line.contains("Waiting") ||
                            line.contains("Runnable") ||
                            line.contains("oms-") ||
                            line.contains("OkHttp") ||
                            line.contains("DefaultDispatcher")
                        )
                ) {
                    out.append(line).append('\n')
                    var blockLines = 0
                    while (lines.hasNext() && out.length < maxChars && blockLines < 14) {
                        val sub = lines.next()
                        if (sub.isBlank()) {
                            out.append('\n')
                            break
                        }
                        out.append(sub).append('\n')
                        blockLines++
                    }
                }
            }
        }

        val result = if (out.isNotEmpty()) out.toString() else rawTrace.take(maxChars)
        return OmsDiagnosticRecorder.redactSecrets(result).trim().take(maxChars)
    }

    fun collectExitReasonsJson(
        context: Context,
        maxCount: Int = 8,
        includeTrace: Boolean = false
    ): JSONArray {
        val arr = JSONArray()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return arr
        try {
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return arr
            val infos = am.getHistoricalProcessExitReasons(context.packageName, 0, maxCount.coerceIn(1, 20))
            for (info in infos) {
                val obj = JSONObject().apply {
                    put("pid", info.pid)
                    put("timestampMs", info.timestamp)
                    put("timestampIso", Instant.ofEpochMilli(info.timestamp).toString())
                    put("reason", info.reason)
                    put("reasonName", reasonName(info.reason))
                    put("status", info.status)
                    put("importance", info.importance)
                    put("pssKb", info.pss)
                    put("rssKb", info.rss)
                    put("processName", info.processName)
                    put("description", OmsDiagnosticRecorder.redactSecrets(info.description ?: "").take(400))
                }
                if (includeTrace) {
                    val traceText = runCatching {
                        info.traceInputStream?.use { stream ->
                            BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { reader ->
                                val sb = StringBuilder()
                                val buf = CharArray(4096)
                                while (sb.length < 131_072) {
                                    val n = reader.read(buf)
                                    if (n <= 0) break
                                    sb.append(buf, 0, n)
                                }
                                sb.toString()
                            }
                        }
                    }.getOrNull().orEmpty()
                    obj.put("hasTrace", traceText.isNotBlank())
                    if (traceText.isNotBlank()) {
                        obj.put("traceExcerpt", extractTraceExcerpt(traceText))
                    }
                } else {
                    val hasTrace = runCatching {
                        info.traceInputStream?.use { true } ?: false
                    }.getOrDefault(false)
                    obj.put("hasTrace", hasTrace)
                }
                arr.put(obj)
            }
        } catch (_: Throwable) {
        }
        return arr
    }
}
