package com.oms.client.cockpit

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

data class ProactiveCardActionUi(
    val id: String,
    val label: String,
    val style: String = "secondary", // "primary" | "secondary" | "ghost"
    val mode: String = "chat_prompt", // "chat_prompt" | "chief_tool" | "live_voice"
    val prompt: String = "",
    val toolName: String = "",
    val toolArgsJson: String = "{}",
    val resolvedLabel: String = "已处理"
)

data class ProactiveCardPayload(
    val cardId: String,
    val kind: String, // "mail_alert" | "mail_digest" | "meeting_prep_ask" | "drive_daily"
    val title: String,
    val subtitle: String,
    val assistantMarkdown: String,
    val notificationTitle: String,
    val notificationBody: String,
    val actions: List<ProactiveCardActionUi>,
    val priority: String = "normal",
    val respectQuietHours: Boolean = true,
    val silentByHostQuietHours: Boolean = false,
    val createdAtMs: Long = System.currentTimeMillis()
) {
    fun toRichCardKind(): String = when (kind.trim().lowercase()) {
        "mail_alert" -> "chief_mail_alert"
        "mail_digest" -> "chief_mail_digest"
        "meeting_prep_ask", "meeting_prep" -> "chief_meeting_prep"
        "drive_daily" -> "chief_drive_daily"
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
            .put("actions", actionsArr)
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
        "chief_drive_daily"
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
            createdAtMs = obj.optLong("createdAtMs", System.currentTimeMillis())
        )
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
    val quietEnd: String = "07:30"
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

    companion object {
        fun fromJson(obj: JSONObject?): ProactiveChiefConfigUi {
            if (obj == null) return ProactiveChiefConfigUi()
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
                quietEnd = obj.optString("quietEnd", "07:30").ifBlank { "07:30" }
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
