package com.oms.client.cockpit

import android.content.Context
import com.oms.core.ai.MiniJson
import java.util.UUID

data class AssistantWatchEntry(
    val watchId: String,
    val threadId: String,
    val backend: String,
    val sessionId: String,
    val taskTitle: String,
    val workspacePath: String = "",
    val speakOnHeadset: Boolean = false,
    val createdAtMs: Long = System.currentTimeMillis()
)

data class TriggeredWatchReport(
    val watch: AssistantWatchEntry,
    val finalStatus: String,
    val notificationTitle: String,
    val notificationBody: String,
    val assistantMarkdown: String,
    val speechText: String
)

interface WatchPersistenceStore {
    fun loadRawJson(): String
    fun saveRawJson(raw: String)
}

class InMemoryWatchStore(private var raw: String = "") : WatchPersistenceStore {
    override fun loadRawJson(): String = raw
    override fun saveRawJson(raw: String) {
        this.raw = raw
    }
}

class SharedPreferencesWatchStore(context: Context) : WatchPersistenceStore {
    private val prefs = context.applicationContext.getSharedPreferences("oms_assistant_watchdog", Context.MODE_PRIVATE)
    override fun loadRawJson(): String = prefs.getString("active_watches_v1", "").orEmpty()
    override fun saveRawJson(raw: String) {
        prefs.edit().putString("active_watches_v1", raw).apply()
    }
}

/**
 * Persistent Asynchronous Watchdog (`v4.0` Chief-of-Staff Proactive Follow-Up).
 * Tracks delegated remote Mac Agent tasks (Codex / Antigravity / WorkBuddy / OpenCode) and fires
 * a single structured report into the originating chat thread + system notification / headset TTS
 * when the task completes, fails, or pauses for approval.
 */
class AssistantWatchdogEngine(
    private val store: WatchPersistenceStore
) {
    private val lock = Any()

    @Suppress("UNCHECKED_CAST")
    fun listActiveWatches(): List<AssistantWatchEntry> = synchronized(lock) {
        val raw = store.loadRawJson().trim()
        if (raw.isEmpty()) return emptyList()
        val parsed = runCatching { MiniJson.parseObject(raw) }.getOrNull() ?: return emptyList()
        val arr = parsed["items"] as? List<*> ?: return emptyList()
        val now = System.currentTimeMillis()
        arr.mapNotNull { item ->
            val m = item as? Map<String, Any?> ?: return@mapNotNull null
            val createdAt = (m["createdAtMs"] as? Number)?.toLong() ?: 0L
            // Expire stale watches older than 72 hours
            if (createdAt > 0L && now - createdAt > 72L * 3600L * 1000L) return@mapNotNull null
            val sid = m["sessionId"]?.toString().orEmpty()
            val tid = m["threadId"]?.toString().orEmpty()
            if (sid.isBlank() || tid.isBlank()) return@mapNotNull null
            AssistantWatchEntry(
                watchId = m["watchId"]?.toString().orEmpty().ifBlank { "w_${UUID.randomUUID()}" },
                threadId = tid,
                backend = m["backend"]?.toString().orEmpty().ifBlank { "codex" },
                sessionId = sid,
                taskTitle = m["taskTitle"]?.toString().orEmpty().ifBlank { "远程研发任务" },
                workspacePath = m["workspacePath"]?.toString().orEmpty(),
                speakOnHeadset = m["speakOnHeadset"] == true,
                createdAtMs = createdAt
            )
        }
    }

    private fun persistWatches(entries: List<AssistantWatchEntry>) {
        val serialized = entries.takeLast(32).map { e ->
            linkedMapOf<String, Any?>(
                "watchId" to e.watchId,
                "threadId" to e.threadId,
                "backend" to e.backend,
                "sessionId" to e.sessionId,
                "taskTitle" to e.taskTitle,
                "workspacePath" to e.workspacePath,
                "speakOnHeadset" to e.speakOnHeadset,
                "createdAtMs" to e.createdAtMs
            )
        }
        store.saveRawJson(MiniJson.stringify(linkedMapOf("items" to serialized)))
    }

    fun registerAgentWatch(
        threadId: String,
        backend: String,
        sessionId: String,
        taskTitle: String,
        workspacePath: String = "",
        speakOnHeadset: Boolean = false,
        nowMs: Long = System.currentTimeMillis()
    ): AssistantWatchEntry = synchronized(lock) {
        val cleanBackend = backend.trim().lowercase().ifBlank { "codex" }
        val existing = listActiveWatches().filterNot {
            it.backend == cleanBackend && it.sessionId == sessionId
        }
        val created = AssistantWatchEntry(
            watchId = "watch_${UUID.randomUUID().toString().take(8)}",
            threadId = threadId,
            backend = cleanBackend,
            sessionId = sessionId,
            taskTitle = taskTitle.trim().ifBlank { "远程智能体任务" },
            workspacePath = workspacePath.trim(),
            speakOnHeadset = speakOnHeadset,
            createdAtMs = nowMs
        )
        persistWatches(existing + created)
        created
    }

    fun evaluateAgentEvent(
        backend: String,
        sessionId: String,
        previousSessionId: String = "",
        rawStatus: String,
        sessionTitle: String = "",
        workspacePath: String = "",
        stepSummary: String = ""
    ): List<TriggeredWatchReport> = synchronized(lock) {
        val normStatus = rawStatus.trim().lowercase()
        val isCompleted = normStatus in setOf("completed", "done", "succeeded", "idle_after_run")
        val isFailed = normStatus in setOf("error", "failed", "cancelled", "aborted")
        val isWaitingApproval = normStatus in setOf("waiting_approval", "blocked", "needs_confirmation")
        if (!isCompleted && !isFailed && !isWaitingApproval) {
            // Still running — update sessionId if reconciled from temp ID
            if (previousSessionId.isNotBlank() && previousSessionId != sessionId) {
                val updated = listActiveWatches().map { w ->
                    if (w.sessionId == previousSessionId) w.copy(sessionId = sessionId) else w
                }
                persistWatches(updated)
            }
            return emptyList()
        }

        val cleanBackend = backend.trim().lowercase()
        val current = listActiveWatches()
        val matched = current.filter { w ->
            w.backend == cleanBackend && (w.sessionId == sessionId || (previousSessionId.isNotBlank() && w.sessionId == previousSessionId))
        }
        if (matched.isEmpty()) return emptyList()

        val remaining = current.filterNot { it in matched }
        persistWatches(remaining)

        val agentName = when (cleanBackend) {
            "agy", "antigravity" -> "Antigravity"
            "workbuddy" -> "WorkBuddy"
            "opencode" -> "OpenCode"
            else -> "Codex"
        }

        return matched.map { w ->
            val effectiveTitle = sessionTitle.trim().ifBlank { w.taskTitle }
            val effectiveWorkspace = workspacePath.trim().ifBlank { w.workspacePath }
            val repoShort = effectiveWorkspace.substringAfterLast('/').ifBlank { "Mac 工作区" }
            val cleanSummary = stepSummary.trim().take(220)

            when {
                isWaitingApproval -> TriggeredWatchReport(
                    watch = w.copy(sessionId = sessionId, workspacePath = effectiveWorkspace),
                    finalStatus = "waiting_approval",
                    notificationTitle = "⏸ 家里 $agentName 等待你拍板确认",
                    notificationBody = "[$repoShort] $effectiveTitle",
                    assistantMarkdown = buildString {
                        appendLine("⏸ **盯办提醒：家里 Mac 的 $agentName 暂停等待确认**")
                        appendLine("- 项目：`$repoShort` · 任务：$effectiveTitle")
                        if (cleanSummary.isNotEmpty()) appendLine("- 当前节点：$cleanSummary")
                    }.trim(),
                    speechText = "随身助理提醒：家里电脑上的 $agentName 在 $repoShort 项目等待你确认操作。"
                )
                isFailed -> TriggeredWatchReport(
                    watch = w.copy(sessionId = sessionId, workspacePath = effectiveWorkspace),
                    finalStatus = "error",
                    notificationTitle = "⚠️ 家里 $agentName 任务遇到异常",
                    notificationBody = "[$repoShort] $effectiveTitle",
                    assistantMarkdown = buildString {
                        appendLine("⚠️ **盯办回执：家里 Mac 的 $agentName 执行中止**")
                        appendLine("- 项目：`$repoShort` · 任务：$effectiveTitle")
                        if (cleanSummary.isNotEmpty()) appendLine("- 原因摘要：$cleanSummary")
                    }.trim(),
                    speechText = "随身助理汇报：家里电脑上的 $agentName 任务执行遇到异常，请抽空查看。"
                )
                else -> TriggeredWatchReport(
                    watch = w.copy(sessionId = sessionId, workspacePath = effectiveWorkspace),
                    finalStatus = "completed",
                    notificationTitle = "✅ 家里 $agentName 任务已完成",
                    notificationBody = "[$repoShort] $effectiveTitle",
                    assistantMarkdown = buildString {
                        appendLine("✅ **盯办汇报：家里 Mac 的 $agentName 已完成你交代的任务**")
                        appendLine("- 项目：`$repoShort` · 任务：$effectiveTitle")
                        if (cleanSummary.isNotEmpty()) appendLine("- 结果摘要：$cleanSummary")
                        appendLine("- 点击下方卡片可直接审阅 **Git Diff** 或继续追问。")
                    }.trim(),
                    speechText = "随身助理汇报：家里电脑上的 $agentName 已经完成 $repoShort 的任务，随时可以查看代码变更。"
                )
            }
        }
    }
}
