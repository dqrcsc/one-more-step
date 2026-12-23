package com.oms.client.cockpit

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

data class ProactiveCardActionUi(
    val id: String,
    val label: String,
    val style: String = "secondary", // "primary" | "secondary" | "ghost"
    val mode: String = "chat_prompt", // "chat_prompt" | "chief_tool" | "live_voice" | "confirm_draft_send"
    val prompt: String = "",
    val toolName: String = "",
    val toolArgsJson: String = "{}",
    val resolvedLabel: String = "已处理"
)

data class ProactiveDraftPreviewUi(
    val draftId: String,
    val to: List<String>,
    val subject: String,
    val bodyPreview: String
)

data class ProactivePreBriefUi(
    val bullets: List<String>,
    val generatedBy: String = "heuristic"
)

data class ProactiveCardPayload(
    val cardId: String,
    val kind: String, // "mail_alert" | "mail_digest" | "meeting_prep_ask" | "drive_daily" | "custom_schedule" | "watcher_alert" | "heartbeat_insight" | "open_loop_review"
    val title: String,
    val subtitle: String,
    val assistantMarkdown: String,
    val notificationTitle: String,
    val notificationBody: String,
    val actions: List<ProactiveCardActionUi>,
    val priority: String = "normal",
    val respectQuietHours: Boolean = true,
    val silentByHostQuietHours: Boolean = false,
    val silentByHostDesktopActive: Boolean = false,
    val deliveryHint: String = "standard",
    val createdAtMs: Long = System.currentTimeMillis(),
    val draftPreview: ProactiveDraftPreviewUi? = null,
    val preBrief: ProactivePreBriefUi? = null
) {
    fun toRichCardKind(): String = when (kind.trim().lowercase()) {
        "mail_alert" -> "chief_mail_alert"
        "mail_digest" -> "chief_mail_digest"
        "meeting_prep_ask", "meeting_prep" -> "chief_meeting_prep"
        "drive_daily" -> "chief_drive_daily"
        "custom_schedule" -> "chief_custom_schedule"
        "watcher_alert" -> "chief_watcher_alert"
        "heartbeat_insight" -> "chief_heartbeat_insight"
        "open_loop_review" -> "chief_open_loop_review"
        "workflow_checkpoint" -> "chief_workflow_checkpoint"
        else -> "chief_drive_daily"
    }

    fun toRichCardModel(): AssistantRichCardModel {
        val actionsArr = JSONArray()
        for (a in actions) {
            actionsArr.put(
                JSONObject()
                    .put("id", a.id)
                    .put("label", a.label)
                    .put("style", a.style)
                    .put("mode", a.mode)
                    .put("prompt", a.prompt)
                    .put("toolName", a.toolName)
                    .put("toolArgsJson", a.toolArgsJson)
                    .put("resolvedLabel", a.resolvedLabel)
            )
        }
        val extraObj = JSONObject()
            .put("sourceKind", kind)
            .put("priority", priority)
            .put("deliveryHint", deliveryHint)
            .put("actions", actionsArr)
        draftPreview?.let { dp ->
            extraObj.put(
                "draftPreview",
                JSONObject()
                    .put("draftId", dp.draftId)
                    .put("to", JSONArray().apply { dp.to.forEach { put(it) } })
                    .put("subject", dp.subject)
                    .put("bodyPreview", dp.bodyPreview)
            )
        }
        preBrief?.let { pb ->
            extraObj.put(
                "preBrief",
                JSONObject()
                    .put("bullets", JSONArray().apply { pb.bullets.forEach { put(it) } })
                    .put("generatedBy", pb.generatedBy)
            )
        }
        return AssistantRichCardModel(
            cardId = cardId,
            kind = toRichCardKind(),
            title = title,
            subtitle = subtitle,
            status = "PENDING",
            extra = extraObj.toString()
        )
    }
}

object ProactiveChiefParser {
    private val PROACTIVE_RICH_CARD_KINDS = setOf(
        "chief_mail_alert",
        "chief_mail_digest",
        "chief_meeting_prep",
        "chief_drive_daily",
        "chief_custom_schedule",
        "chief_watcher_alert",
        "chief_heartbeat_insight",
        "chief_open_loop_review",
        "chief_workflow_checkpoint"
    )

    fun isProactiveRichCardKind(kind: String): Boolean = kind in PROACTIVE_RICH_CARD_KINDS

    fun parsePayload(raw: JSONObject?): ProactiveCardPayload? {
        if (raw == null) return null
        val obj = raw.optJSONObject("card") ?: raw
        val cardId = obj.optString("cardId", "").trim()
        val title = obj.optString("title", "").trim()
        val body = obj.optString("assistantMarkdown", "").trim()
        if (cardId.isBlank() || (title.isBlank() && body.isBlank())) return null

        val actionsList = ArrayList<ProactiveCardActionUi>()
        val actionsArr = obj.optJSONArray("actions")
        if (actionsArr != null) {
            for (i in 0 until actionsArr.length()) {
                val a = actionsArr.optJSONObject(i) ?: continue
                val id = a.optString("id", "act_$i").trim()
                val label = a.optString("label", "").trim()
                if (label.isBlank()) continue
                val toolArgsObj = a.optJSONObject("toolArgs")
                val toolArgsJson = toolArgsObj?.toString()
                    ?: a.optString("toolArgsJson", "{}").ifBlank { "{}" }
                actionsList.add(
                    ProactiveCardActionUi(
                        id = id,
                        label = label,
                        style = a.optString("style", "secondary").ifBlank { "secondary" },
                        mode = a.optString("mode", "chat_prompt").ifBlank { "chat_prompt" },
                        prompt = a.optString("prompt", ""),
                        toolName = a.optString("toolName", ""),
                        toolArgsJson = toolArgsJson,
                        resolvedLabel = a.optString("resolvedLabel", "已处理").ifBlank { "已处理" }
                    )
                )
            }
        }

        val effectiveTitle = title.ifBlank { "随行助理提醒" }
        val effectiveNotifTitle = obj.optString("notificationTitle", "").trim().ifBlank { effectiveTitle }
        val effectiveNotifBody = obj.optString("notificationBody", "").trim()
            .ifBlank { body.replace(Regex("[#*`>]+"), "").take(96) }

        val metaObj = obj.optJSONObject("metadata")
        val draftPreview = parseDraftPreview(metaObj?.optJSONObject("draftPreview") ?: obj.optJSONObject("draftPreview"))
        val preBrief = parsePreBrief(metaObj?.optJSONObject("preBrief") ?: obj.optJSONObject("preBrief"))
        val deliveryHint = raw.optString("deliveryHint", "")
            .ifBlank { obj.optString("deliveryHint", "") }
            .ifBlank { metaObj?.optString("deliveryHint", "").orEmpty() }
            .ifBlank { "standard" }
        val silentByHostDesktopActive = raw.optBoolean(
            "silentByHostDesktopActive",
            obj.optBoolean("silentByHostDesktopActive", deliveryHint == "desktop_silent")
        )

        return ProactiveCardPayload(
            cardId = cardId,
            kind = obj.optString("kind", "drive_daily").ifBlank { "drive_daily" },
            title = effectiveTitle,
            subtitle = obj.optString("subtitle", ""),
            assistantMarkdown = body.ifBlank { effectiveNotifBody },
            notificationTitle = effectiveNotifTitle,
            notificationBody = effectiveNotifBody,
            actions = actionsList,
            priority = obj.optString("priority", "normal").ifBlank { "normal" },
            respectQuietHours = obj.optBoolean("respectQuietHours", true),
            silentByHostQuietHours = raw.optBoolean("silentByHostQuietHours", obj.optBoolean("silentByHostQuietHours", false)),
            silentByHostDesktopActive = silentByHostDesktopActive,
            deliveryHint = deliveryHint,
            createdAtMs = obj.optLong("createdAtMs", System.currentTimeMillis()),
            draftPreview = draftPreview,
            preBrief = preBrief
        )
    }

    private fun parseDraftPreview(dp: JSONObject?): ProactiveDraftPreviewUi? {
        if (dp == null) return null
        val draftId = dp.optString("draftId", "").trim()
        val body = dp.optString("bodyPreview", "").trim()
        if (draftId.isBlank() || body.isBlank()) return null
        val toList = ArrayList<String>()
        val toArr = dp.optJSONArray("to")
        if (toArr != null) {
            for (i in 0 until toArr.length()) {
                val addr = toArr.optString(i, "").trim()
                if (addr.isNotBlank()) toList.add(addr)
            }
        }
        return ProactiveDraftPreviewUi(
            draftId = draftId,
            to = toList,
            subject = dp.optString("subject", "").trim(),
            bodyPreview = body
        )
    }

    private fun parsePreBrief(pb: JSONObject?): ProactivePreBriefUi? {
        if (pb == null) return null
        val arr = pb.optJSONArray("bullets") ?: return null
        val bullets = ArrayList<String>()
        for (i in 0 until arr.length()) {
            val b = arr.optString(i, "").trim()
            if (b.isNotBlank()) bullets.add(b)
        }
        if (bullets.isEmpty()) return null
        return ProactivePreBriefUi(
            bullets = bullets,
            generatedBy = pb.optString("generatedBy", "heuristic").ifBlank { "heuristic" }
        )
    }

    fun decodeDraftPreviewFromExtra(extraJson: String): ProactiveDraftPreviewUi? {
        if (extraJson.isBlank()) return null
        return runCatching { parseDraftPreview(JSONObject(extraJson).optJSONObject("draftPreview")) }.getOrNull()
    }

    fun decodePreBriefFromExtra(extraJson: String): ProactivePreBriefUi? {
        if (extraJson.isBlank()) return null
        return runCatching { parsePreBrief(JSONObject(extraJson).optJSONObject("preBrief")) }.getOrNull()
    }

    fun decodeActionsFromExtra(extraJson: String): List<ProactiveCardActionUi> {
        if (extraJson.isBlank()) return emptyList()
        return runCatching {
            val root = JSONObject(extraJson)
            val arr = root.optJSONArray("actions") ?: return emptyList()
            val out = ArrayList<ProactiveCardActionUi>()
            for (i in 0 until arr.length()) {
                val a = arr.optJSONObject(i) ?: continue
                val label = a.optString("label", "").trim()
                if (label.isBlank()) continue
                out.add(
                    ProactiveCardActionUi(
                        id = a.optString("id", "act_$i"),
                        label = label,
                        style = a.optString("style", "secondary"),
                        mode = a.optString("mode", "chat_prompt"),
                        prompt = a.optString("prompt", ""),
                        toolName = a.optString("toolName", ""),
                        toolArgsJson = a.optString("toolArgsJson", "{}"),
                        resolvedLabel = a.optString("resolvedLabel", "已处理")
                    )
                )
            }
            out
        }.getOrDefault(emptyList())
    }

    fun decodeResolvedLabelFromExtra(extraJson: String): String {
        if (extraJson.isBlank()) return ""
        return runCatching {
            JSONObject(extraJson).optString("resolvedText", "")
        }.getOrDefault("")
    }

    fun withResolvedLabelInExtra(extraJson: String, resolvedText: String): String {
        val root = runCatching { JSONObject(extraJson.ifBlank { "{}" }) }.getOrElse { JSONObject() }
        root.put("resolvedText", resolvedText)
        return root.toString()
    }
}

object ProactiveQuietHours {
    const val DEFAULT_START_HOUR = 22
    const val DEFAULT_START_MINUTE = 30
    const val DEFAULT_END_HOUR = 7
    const val DEFAULT_END_MINUTE = 30

    fun isQuiet(
        hourOfDay: Int,
        minute: Int,
        startHour: Int = DEFAULT_START_HOUR,
        startMinute: Int = DEFAULT_START_MINUTE,
        endHour: Int = DEFAULT_END_HOUR,
        endMinute: Int = DEFAULT_END_MINUTE
    ): Boolean {
        val cur = hourOfDay * 60 + minute
        val start = startHour * 60 + startMinute
        val end = endHour * 60 + endMinute
        if (start == end) return false
        return if (start > end) {
            cur >= start || cur < end
        } else {
            cur >= start && cur < end
        }
    }

    fun isQuietNow(nowMs: Long = System.currentTimeMillis()): Boolean {
        val cal = Calendar.getInstance().apply { timeInMillis = nowMs }
        return isQuiet(cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE))
    }

    fun isQuietForConfig(
        config: ProactiveChiefConfigUi,
        nowMs: Long = System.currentTimeMillis()
    ): Boolean {
        val (sh, sm) = parseHhMm(config.quietStart, DEFAULT_START_HOUR, DEFAULT_START_MINUTE)
        val (eh, em) = parseHhMm(config.quietEnd, DEFAULT_END_HOUR, DEFAULT_END_MINUTE)
        val cal = Calendar.getInstance().apply { timeInMillis = nowMs }
        return isQuiet(cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE), sh, sm, eh, em)
    }

    fun parseHhMm(raw: String, fallbackHour: Int, fallbackMinute: Int): Pair<Int, Int> {
        val parts = raw.trim().split(":")
        if (parts.size != 2) return fallbackHour to fallbackMinute
        val h = parts[0].toIntOrNull() ?: return fallbackHour to fallbackMinute
        val m = parts[1].toIntOrNull() ?: return fallbackHour to fallbackMinute
        if (h !in 0..23 || m !in 0..59) return fallbackHour to fallbackMinute
        return h to m
    }

    fun formatHhMm(hour: Int, minute: Int): String =
        "${hour.coerceIn(0, 23).toString().padStart(2, '0')}:${minute.coerceIn(0, 59).toString().padStart(2, '0')}"
}

data class PersonalScheduleUi(
    val id: String,
    val title: String,
    val kind: String = "once", // "once" | "cron" | "watcher"
    val scheduleSummary: String = "",
    val cronExpr: String = "",
    val runAtMs: Long = 0L,
    val intervalMinutes: Int = 60,
    val actionKind: String = "reminder",
    val enabled: Boolean = true,
    val completed: Boolean = false,
    val lastRunAtMs: Long = 0L,
    val nextRunAtMs: Long = 0L,
    val lastSummary: String = "",
    val runCount: Int = 0
) {
    companion object {
        fun fromJson(obj: JSONObject?): PersonalScheduleUi? {
            if (obj == null) return null
            val id = obj.optString("id", "").trim()
            val title = obj.optString("title", "").trim()
            if (id.isBlank() || title.isBlank()) return null
            return PersonalScheduleUi(
                id = id,
                title = title,
                kind = obj.optString("kind", "once").ifBlank { "once" },
                scheduleSummary = obj.optString("scheduleSummary", "").trim(),
                cronExpr = obj.optString("cronExpr", "").trim(),
                runAtMs = obj.optLong("runAtMs", 0L),
                intervalMinutes = obj.optInt("intervalMinutes", 60),
                actionKind = obj.optString("actionKind", "reminder").ifBlank { "reminder" },
                enabled = obj.optBoolean("enabled", true),
                completed = obj.optBoolean("completed", false),
                lastRunAtMs = obj.optLong("lastRunAtMs", 0L),
                nextRunAtMs = obj.optLong("nextRunAtMs", 0L),
                lastSummary = obj.optString("lastSummary", "").trim(),
                runCount = obj.optInt("runCount", 0)
            )
        }

        fun listFromJsonArray(arr: JSONArray?): List<PersonalScheduleUi> {
            if (arr == null) return emptyList()
            val out = ArrayList<PersonalScheduleUi>(arr.length())
            for (i in 0 until arr.length()) {
                fromJson(arr.optJSONObject(i))?.let { out.add(it) }
            }
            return out
        }
    }
}

data class WorkflowStepUi(
    val stepId: String,
    val stepIndex: Int,
    val name: String,
    val kind: String,
    val status: String,
    val summary: String = ""
)

data class DurableWorkflowUi(
    val workflowId: String,
    val title: String,
    val goal: String = "",
    val status: String = "running",
    val currentStepIndex: Int = 0,
    val totalSteps: Int = 0,
    val steps: List<WorkflowStepUi> = emptyList(),
    val lastError: String = "",
    val updatedAtMs: Long = 0L
) {
    companion object {
        fun fromJson(obj: JSONObject?): DurableWorkflowUi? {
            if (obj == null) return null
            val id = obj.optString("workflowId", "").trim()
            val title = obj.optString("title", "").trim()
            if (id.isBlank() || title.isBlank()) return null
            val stepsList = ArrayList<WorkflowStepUi>()
            obj.optJSONArray("steps")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val s = arr.optJSONObject(i) ?: continue
                    stepsList.add(
                        WorkflowStepUi(
                            stepId = s.optString("stepId", ""),
                            stepIndex = s.optInt("stepIndex", i),
                            name = s.optString("name", "步骤 ${i + 1}"),
                            kind = s.optString("kind", ""),
                            status = s.optString("status", "pending"),
                            summary = s.optString("summary", "")
                        )
                    )
                }
            }
            return DurableWorkflowUi(
                workflowId = id,
                title = title,
                goal = obj.optString("goal", ""),
                status = obj.optString("status", "running"),
                currentStepIndex = obj.optInt("currentStepIndex", 0),
                totalSteps = obj.optInt("totalSteps", stepsList.size),
                steps = stepsList,
                lastError = obj.optString("lastError", ""),
                updatedAtMs = obj.optLong("updatedAtMs", 0L)
            )
        }

        fun listFromJsonArray(arr: JSONArray?): List<DurableWorkflowUi> {
            if (arr == null) return emptyList()
            val out = ArrayList<DurableWorkflowUi>(arr.length())
            for (i in 0 until arr.length()) {
                fromJson(arr.optJSONObject(i))?.let { out.add(it) }
            }
            return out
        }
    }
}

data class WorkflowRoutineUi(
    val routineId: String,
    val name: String,
    val description: String = "",
    val stepCount: Int = 0,
    val runCount: Int = 0
) {
    companion object {
        fun fromJson(obj: JSONObject?): WorkflowRoutineUi? {
            if (obj == null) return null
            val id = obj.optString("routineId", "").trim()
            val name = obj.optString("name", "").trim()
            if (id.isBlank() || name.isBlank()) return null
            return WorkflowRoutineUi(
                routineId = id,
                name = name,
                description = obj.optString("description", ""),
                stepCount = obj.optInt("stepCount", 0),
                runCount = obj.optInt("runCount", 0)
            )
        }

        fun listFromJsonArray(arr: JSONArray?): List<WorkflowRoutineUi> {
            if (arr == null) return emptyList()
            val out = ArrayList<WorkflowRoutineUi>(arr.length())
            for (i in 0 until arr.length()) {
                fromJson(arr.optJSONObject(i))?.let { out.add(it) }
            }
            return out
        }
    }
}

data class ChiefAuditEventUi(
    val id: String,
    val category: String,
    val action: String,
    val title: String,
    val summary: String = "",
    val status: String = "ok",
    val model: String = "",
    val estimatedCostUsd: Double = 0.0,
    val createdAtMs: Long = 0L
) {
    companion object {
        fun fromJson(obj: JSONObject?): ChiefAuditEventUi? {
            if (obj == null) return null
            val title = obj.optString("title", "").trim()
            if (title.isBlank()) return null
            return ChiefAuditEventUi(
                id = obj.optString("id", ""),
                category = obj.optString("category", "event"),
                action = obj.optString("action", ""),
                title = title,
                summary = obj.optString("summary", ""),
                status = obj.optString("status", "ok"),
                model = obj.optString("model", ""),
                estimatedCostUsd = obj.optDouble("estimatedCostUsd", 0.0),
                createdAtMs = obj.optLong("createdAtMs", 0L)
            )
        }
    }
}

data class ChiefAuditSummaryUi(
    val windowHours: Int = 24,
    val totalEvents: Int = 0,
    val llmCalls: Int = 0,
    val llmFailures: Int = 0,
    val totalInputTokens: Long = 0L,
    val totalOutputTokens: Long = 0L,
    val estimatedCostUsd: Double = 0.0,
    val proactiveDelivered: Int = 0,
    val proactiveFolded: Int = 0,
    val schedulesFired: Int = 0,
    val workflowSteps: Int = 0,
    val skillInvocations: Int = 0,
    val recentEvents: List<ChiefAuditEventUi> = emptyList()
) {
    companion object {
        fun fromJson(obj: JSONObject?): ChiefAuditSummaryUi? {
            if (obj == null) return null
            val events = ArrayList<ChiefAuditEventUi>()
            obj.optJSONArray("recentEvents")?.let { arr ->
                for (i in 0 until arr.length()) {
                    ChiefAuditEventUi.fromJson(arr.optJSONObject(i))?.let { events.add(it) }
                }
            }
            return ChiefAuditSummaryUi(
                windowHours = obj.optInt("windowHours", 24),
                totalEvents = obj.optInt("totalEvents", 0),
                llmCalls = obj.optInt("llmCalls", 0),
                llmFailures = obj.optInt("llmFailures", 0),
                totalInputTokens = obj.optLong("totalInputTokens", 0L),
                totalOutputTokens = obj.optLong("totalOutputTokens", 0L),
                estimatedCostUsd = obj.optDouble("estimatedCostUsd", 0.0),
                proactiveDelivered = obj.optInt("proactiveDelivered", 0),
                proactiveFolded = obj.optInt("proactiveFolded", 0),
                schedulesFired = obj.optInt("schedulesFired", 0),
                workflowSteps = obj.optInt("workflowSteps", 0),
                skillInvocations = obj.optInt("skillInvocations", 0),
                recentEvents = events
            )
        }
    }
}

data class ProactiveChiefConfigUi(
    val enabled: Boolean = true,
    val mailRealtimeEnabled: Boolean = true,
    val mailMorningEnabled: Boolean = true,
    val mailMorningTime: String = "08:30",
    val mailEveningEnabled: Boolean = true,
    val mailEveningTime: String = "20:00",
    val meetingPrepEnabled: Boolean = true,
    val meetingLeadMinutes: Int = 90,
    val eveMeetingEnabled: Boolean = true,
    val eveMeetingTime: String = "20:30",
    val earlyMeetingHourThreshold: Int = 10,
    val driveDailyEnabled: Boolean = true,
    val driveDailyTime: String = "09:00",
    val quietStart: String = "22:30",
    val quietEnd: String = "07:30",
    val catchUpGraceMinutes: Int = 90,
    val heartbeatEnabled: Boolean = true,
    val heartbeatTimes: List<String> = listOf("10:30", "15:30", "21:00"),
    val heartbeatWeekdaysOnly: Boolean = true,
    val heartbeatMaxDailyCards: Int = 2,
    val autoPreBriefEnabled: Boolean = true,
    val autoMailDraftEnabled: Boolean = true,
    val openLoopTrackerEnabled: Boolean = true,
    val openLoopReviewTime: String = "17:30",
    val dailyNonUrgentBudget: Int = 8,
    val attentionLearningEnabled: Boolean = true
) {
    fun toJson(): JSONObject = JSONObject()
        .put("enabled", enabled)
        .put("mailRealtimeEnabled", mailRealtimeEnabled)
        .put("mailMorningEnabled", mailMorningEnabled)
        .put("mailMorningTime", mailMorningTime)
        .put("mailEveningEnabled", mailEveningEnabled)
        .put("mailEveningTime", mailEveningTime)
        .put("meetingPrepEnabled", meetingPrepEnabled)
        .put("meetingLeadMinutes", meetingLeadMinutes)
        .put("eveMeetingEnabled", eveMeetingEnabled)
        .put("eveMeetingTime", eveMeetingTime)
        .put("earlyMeetingHourThreshold", earlyMeetingHourThreshold)
        .put("driveDailyEnabled", driveDailyEnabled)
        .put("driveDailyTime", driveDailyTime)
        .put("quietStart", quietStart)
        .put("quietEnd", quietEnd)
        .put("catchUpGraceMinutes", catchUpGraceMinutes)
        .put("heartbeatEnabled", heartbeatEnabled)
        .put("heartbeatTimes", JSONArray().apply { heartbeatTimes.forEach { put(it) } })
        .put("heartbeatWeekdaysOnly", heartbeatWeekdaysOnly)
        .put("heartbeatMaxDailyCards", heartbeatMaxDailyCards)
        .put("autoPreBriefEnabled", autoPreBriefEnabled)
        .put("autoMailDraftEnabled", autoMailDraftEnabled)
        .put("openLoopTrackerEnabled", openLoopTrackerEnabled)
        .put("openLoopReviewTime", openLoopReviewTime)
        .put("dailyNonUrgentBudget", dailyNonUrgentBudget)
        .put("attentionLearningEnabled", attentionLearningEnabled)

    companion object {
        private val DEFAULT_HEARTBEAT_TIMES = listOf("10:30", "15:30", "21:00")

        fun fromJson(obj: JSONObject?): ProactiveChiefConfigUi {
            if (obj == null) return ProactiveChiefConfigUi()
            val timesArr = obj.optJSONArray("heartbeatTimes")
            val parsedTimes = ArrayList<String>()
            if (timesArr != null) {
                for (i in 0 until timesArr.length()) {
                    val t = timesArr.optString(i, "").trim()
                    if (Regex("^\\d{1,2}:\\d{2}$").matches(t) && t !in parsedTimes) {
                        parsedTimes.add(t)
                    }
                    if (parsedTimes.size >= 5) break
                }
            }
            return ProactiveChiefConfigUi(
                enabled = obj.optBoolean("enabled", true),
                mailRealtimeEnabled = obj.optBoolean("mailRealtimeEnabled", true),
                mailMorningEnabled = obj.optBoolean("mailMorningEnabled", true),
                mailMorningTime = obj.optString("mailMorningTime", "08:30").ifBlank { "08:30" },
                mailEveningEnabled = obj.optBoolean("mailEveningEnabled", true),
                mailEveningTime = obj.optString("mailEveningTime", "20:00").ifBlank { "20:00" },
                meetingPrepEnabled = obj.optBoolean("meetingPrepEnabled", true),
                meetingLeadMinutes = obj.optInt("meetingLeadMinutes", 90).coerceIn(15, 240),
                eveMeetingEnabled = obj.optBoolean("eveMeetingEnabled", true),
                eveMeetingTime = obj.optString("eveMeetingTime", "20:30").ifBlank { "20:30" },
                earlyMeetingHourThreshold = obj.optInt("earlyMeetingHourThreshold", 10).coerceIn(6, 13),
                driveDailyEnabled = obj.optBoolean("driveDailyEnabled", true),
                driveDailyTime = obj.optString("driveDailyTime", "09:00").ifBlank { "09:00" },
                quietStart = obj.optString("quietStart", "22:30").ifBlank { "22:30" },
                quietEnd = obj.optString("quietEnd", "07:30").ifBlank { "07:30" },
                catchUpGraceMinutes = obj.optInt("catchUpGraceMinutes", 90).coerceIn(15, 240),
                heartbeatEnabled = obj.optBoolean("heartbeatEnabled", true),
                heartbeatTimes = if (parsedTimes.isNotEmpty()) parsedTimes else DEFAULT_HEARTBEAT_TIMES,
                heartbeatWeekdaysOnly = obj.optBoolean("heartbeatWeekdaysOnly", true),
                heartbeatMaxDailyCards = obj.optInt("heartbeatMaxDailyCards", 2).coerceIn(1, 5),
                autoPreBriefEnabled = obj.optBoolean("autoPreBriefEnabled", true),
                autoMailDraftEnabled = obj.optBoolean("autoMailDraftEnabled", true),
                openLoopTrackerEnabled = obj.optBoolean("openLoopTrackerEnabled", true),
                openLoopReviewTime = obj.optString("openLoopReviewTime", "17:30").ifBlank { "17:30" },
                dailyNonUrgentBudget = obj.optInt("dailyNonUrgentBudget", 8).coerceIn(2, 30),
                attentionLearningEnabled = obj.optBoolean("attentionLearningEnabled", true)
            )
        }
    }
}

class ProactiveConfigStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("oms_proactive_chief_v1", Context.MODE_PRIVATE)
    private val keyConfig = "proactive_config_json_v1"
    private val keyPendingSync = "proactive_config_pending_sync_v1"

    fun load(): ProactiveChiefConfigUi {
        val raw = prefs.getString(keyConfig, null) ?: return ProactiveChiefConfigUi()
        return runCatching { ProactiveChiefConfigUi.fromJson(JSONObject(raw)) }
            .getOrDefault(ProactiveChiefConfigUi())
    }

    fun save(config: ProactiveChiefConfigUi, pendingSync: Boolean) {
        prefs.edit()
            .putString(keyConfig, config.toJson().toString())
            .putBoolean(keyPendingSync, pendingSync)
            .apply()
    }

    fun isPendingSync(): Boolean = prefs.getBoolean(keyPendingSync, false)

    fun markSynced() {
        prefs.edit().putBoolean(keyPendingSync, false).apply()
    }
}

interface ProactiveDedupeStore {
    fun markIfNew(cardId: String): Boolean
}

class InMemoryProactiveDedupeStore(private val maxSize: Int = 256) : ProactiveDedupeStore {
    private val seen = LinkedHashSet<String>()

    @Synchronized
    override fun markIfNew(cardId: String): Boolean {
        val clean = cardId.trim()
        if (clean.isEmpty()) return false
        if (seen.contains(clean)) return false
        seen.add(clean)
        while (seen.size > maxSize) {
            val first = seen.firstOrNull() ?: break
            seen.remove(first)
        }
        return true
    }
}

class SharedPreferencesProactiveDedupeStore(
    context: Context,
    private val maxSize: Int = 256
) : ProactiveDedupeStore {
    private val prefs = context.applicationContext.getSharedPreferences("oms_proactive_chief_v1", Context.MODE_PRIVATE)
    private val key = "seen_card_ids_v1"

    @Synchronized
    override fun markIfNew(cardId: String): Boolean {
        val clean = cardId.trim()
        if (clean.isEmpty()) return false
        val arr = runCatching { JSONArray(prefs.getString(key, "[]") ?: "[]") }.getOrElse { JSONArray() }
        val list = ArrayList<String>(arr.length() + 1)
        for (i in 0 until arr.length()) {
            val item = arr.optString(i, "")
            if (item == clean) return false
            if (item.isNotBlank()) list.add(item)
        }
        list.add(clean)
        val trimmed = if (list.size > maxSize) list.takeLast(maxSize) else list
        val nextArr = JSONArray()
        trimmed.forEach { nextArr.put(it) }
        prefs.edit().putString(key, nextArr.toString()).apply()
        return true
    }
}
