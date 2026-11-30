package com.oms.client.cockpit

import com.oms.core.ai.MiniJson
import java.io.File
import java.util.ArrayDeque

data class OmsDiagnosticBreadcrumb(
    val timestampMs: Long,
    val category: String,
    val detail: String
)

data class OmsDiagnosticSnapshot(
    val snapshotId: String,
    val capturedAtMs: Long,
    val appVersion: String,
    val transportTier: String,
    val source: String, // "chat_error" | "tool_error" | "crash_recovery"
    val errorType: String,
    val errorMessage: String,
    val stackTraceHead: String,
    val breadcrumbs: List<OmsDiagnosticBreadcrumb> = emptyList()
) {
    fun toJsonString(): String {
        val map = linkedMapOf<String, Any?>(
            "snapshotId" to snapshotId,
            "capturedAtMs" to capturedAtMs,
            "appVersion" to appVersion,
            "transportTier" to transportTier,
            "source" to source,
            "errorType" to errorType,
            "errorMessage" to errorMessage,
            "stackTraceHead" to stackTraceHead,
            "breadcrumbs" to breadcrumbs.map {
                linkedMapOf(
                    "timestampMs" to it.timestampMs,
                    "category" to it.category,
                    "detail" to it.detail
                )
            }
        )
        return MiniJson.stringify(map)
    }

    companion object {
        @Suppress("UNCHECKED_CAST")
        fun fromJsonString(raw: String?): OmsDiagnosticSnapshot? {
            if (raw.isNullOrBlank()) return null
            return runCatching {
                val m = MiniJson.parseObject(raw)
                val crumbs = (m["breadcrumbs"] as? List<*>)?.mapNotNull { item ->
                    val bm = item as? Map<String, Any?> ?: return@mapNotNull null
                    OmsDiagnosticBreadcrumb(
                        timestampMs = (bm["timestampMs"] as? Number)?.toLong() ?: 0L,
                        category = bm["category"]?.toString().orEmpty(),
                        detail = bm["detail"]?.toString().orEmpty()
                    )
                } ?: emptyList()
                OmsDiagnosticSnapshot(
                    snapshotId = m["snapshotId"]?.toString().orEmpty(),
                    capturedAtMs = (m["capturedAtMs"] as? Number)?.toLong() ?: 0L,
                    appVersion = m["appVersion"]?.toString().orEmpty(),
                    transportTier = m["transportTier"]?.toString().orEmpty(),
                    source = m["source"]?.toString().orEmpty(),
                    errorType = m["errorType"]?.toString().orEmpty(),
                    errorMessage = m["errorMessage"]?.toString().orEmpty(),
                    stackTraceHead = m["stackTraceHead"]?.toString().orEmpty(),
                    breadcrumbs = crumbs
                )
            }.getOrNull()
        }
    }
}

object OmsDiagnosticRecorder {
    private const val MAX_BREADCRUMBS = 8
    private const val MAX_STACK_LINES = 20

    private val breadcrumbsLock = Any()
    private val ring = ArrayDeque<OmsDiagnosticBreadcrumb>(MAX_BREADCRUMBS + 1)

    private val SECRET_PATTERNS = listOf(
        Regex("""(?i)Bearer\s+[A-Za-z0-9._\-+/=]+"""),
        Regex("""sk-[A-Za-z0-9_\-]{12,}"""),
        Regex("""AIza[0-9A-Za-z\-_]{16,}"""),
        Regex("""(?i)(api[_-]?key|auth[_-]?token|secret|password|pskHex)["']?\s*[:=]\s*["']?[^\s"',;\}]+""")
    )

    fun redactSecrets(input: String): String {
        var out = input
        SECRET_PATTERNS.forEach { rx ->
            out = rx.replace(out) { m ->
                val prefix = m.groupValues.getOrNull(1).orEmpty()
                if (prefix.isNotEmpty()) "$prefix=[REDACTED]" else "[REDACTED]"
            }
        }
        return out
    }

    fun recordBreadcrumb(category: String, detail: String, nowMs: Long = System.currentTimeMillis()) {
        val clean = redactSecrets(detail).trim().take(160)
        if (clean.isEmpty()) return
        synchronized(breadcrumbsLock) {
            if (ring.size >= MAX_BREADCRUMBS) ring.removeFirst()
            ring.addLast(OmsDiagnosticBreadcrumb(nowMs, category.trim().take(32), clean))
        }
    }

    fun recentBreadcrumbs(): List<OmsDiagnosticBreadcrumb> = synchronized(breadcrumbsLock) {
        ring.toList()
    }

    fun clearBreadcrumbs() = synchronized(breadcrumbsLock) {
        ring.clear()
    }

    fun captureError(
        source: String,
        throwable: Throwable?,
        fallbackMessage: String = "",
        appVersion: String = "4.0.0",
        transportTier: String = "UNKNOWN",
        nowMs: Long = System.currentTimeMillis()
    ): OmsDiagnosticSnapshot {
        val errType = throwable?.javaClass?.simpleName ?: "RuntimeError"
        val rawMsg = throwable?.message?.takeIf { it.isNotBlank() } ?: fallbackMessage.ifBlank { "未知异常" }
        val stackHead = throwable?.stackTrace
            ?.take(MAX_STACK_LINES)
            ?.joinToString("\n") { "  at ${it.className}.${it.methodName}(${it.fileName ?: "?"}:${it.lineNumber})" }
            .orEmpty()
        return OmsDiagnosticSnapshot(
            snapshotId = "diag_${nowMs}",
            capturedAtMs = nowMs,
            appVersion = appVersion,
            transportTier = transportTier,
            source = source,
            errorType = errType,
            errorMessage = redactSecrets(rawMsg).take(400),
            stackTraceHead = redactSecrets(stackHead).take(1600),
            breadcrumbs = recentBreadcrumbs()
        )
    }

    fun installUncaughtCrashHook(storageDir: File, appVersion: String) {
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            runCatching {
                val snap = captureError(
                    source = "crash_recovery",
                    throwable = throwable,
                    fallbackMessage = "Uncaught crash on thread ${thread.name}",
                    appVersion = appVersion,
                    transportTier = "CRASH"
                )
                val f = File(storageDir, "last_crash_diagnostic.json")
                f.writeText(snap.toJsonString(), Charsets.UTF_8)
            }
            prev?.uncaughtException(thread, throwable)
        }
    }

    fun consumePendingCrashSnapshot(storageDir: File): OmsDiagnosticSnapshot? {
        val f = File(storageDir, "last_crash_diagnostic.json")
        if (!f.exists()) return null
        val parsed = runCatching { OmsDiagnosticSnapshot.fromJsonString(f.readText(Charsets.UTF_8)) }.getOrNull()
        runCatching { f.delete() }
        return parsed
    }

    fun buildAntigravityRepairPrompt(snapshot: OmsDiagnosticSnapshot, userNote: String = ""): String = buildString {
        appendLine("【OMS 手机端自我诊断与修复任务（请由 Antigravity 在 one_more_step 仓库处理）】")
        if (userNote.isNotBlank()) {
            appendLine("- 用户补充描述：${userNote.trim()}")
        }
        appendLine("- 触发来源：${snapshot.source} | App 版本：${snapshot.appVersion} | 连接链路：${snapshot.transportTier}")
        appendLine("- 异常类型：${snapshot.errorType}")
        appendLine("- 错误摘要：${snapshot.errorMessage}")
        if (snapshot.breadcrumbs.isNotEmpty()) {
            appendLine("- 最近操作轨迹：")
            snapshot.breadcrumbs.forEach { b ->
                appendLine("  · [${b.category}] ${b.detail}")
            }
        }
        if (snapshot.stackTraceHead.isNotBlank()) {
            appendLine("- 堆栈前 20 行：")
            appendLine("```")
            appendLine(snapshot.stackTraceHead)
            appendLine("```")
        }
        appendLine()
        appendLine("执行要求：")
        appendLine("1. 先定位根因并说明涉及文件与触发条件；")
        appendLine("2. 采用最小安全改动修复，绝不破坏既有 v2 配对密钥或用户本地数据；")
        appendLine("3. 补充对应单元测试并跑通验证，完成后汇总改动文件与验证结果。")
    }.trim()
}
