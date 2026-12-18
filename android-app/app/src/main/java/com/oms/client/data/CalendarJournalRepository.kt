package com.oms.client.data

import com.oms.client.transport.OmsFrameProtocol
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Calendar
import java.util.Locale

data class CalendarJournalEntryModel(
    val id: String,
    val date: String, // YYYY-MM-DD
    val timeHint: String? = null, // Optional HH:mm
    val content: String,
    val category: String = "life",
    val done: Boolean? = null,
    val source: String = "manual", // manual | assistant
    val createdAtMs: Long = System.currentTimeMillis(),
    val updatedAtMs: Long = createdAtMs,
    val deletedAtMs: Long? = null
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("date", date)
        if (!timeHint.isNullOrBlank()) put("timeHint", timeHint)
        put("content", content)
        put("category", category)
        if (done != null) put("done", done)
        put("source", source)
        put("createdAtMs", createdAtMs)
        put("updatedAtMs", updatedAtMs)
        if (deletedAtMs != null && deletedAtMs > 0L) put("deletedAtMs", deletedAtMs)
    }

    companion object {
        val VALID_CATEGORIES = setOf("work", "life", "important", "study", "health", "other")
        private val DATE_REGEX = Regex("^\\d{4}-\\d{2}-\\d{2}$")
        private val TIME_REGEX = Regex("^([01]\\d|2[0-3]):[0-5]\\d$")

        fun normalizeCategory(raw: String?): String {
            val s = raw?.trim()?.lowercase().orEmpty()
            return when {
                s in VALID_CATEGORIES -> s
                s.contains("工作") || s.contains("会议") || s.contains("项目") -> "work"
                s.contains("重要") || s.contains("紧急") || s.contains("纪念") -> "important"
                s.contains("学习") || s.contains("阅读") || s.contains("研究") -> "study"
                s.contains("健康") || s.contains("运动") || s.contains("医院") -> "health"
                s.contains("其他") -> "other"
                else -> "life"
            }
        }

        fun normalizeTimeHint(raw: String?): String? {
            val clean = raw?.trim().orEmpty()
            if (clean.isEmpty()) return null
            val m = Regex("^(\\d{1,2})[:：](\\d{2})$").matchEntire(clean) ?: return null
            val hh = m.groupValues[1].padStart(2, '0')
            val mm = m.groupValues[2]
            val candidate = "$hh:$mm"
            return if (TIME_REGEX.matches(candidate)) candidate else null
        }

        fun todayYmd(cal: Calendar = Calendar.getInstance()): String {
            val y = cal.get(Calendar.YEAR)
            val m = cal.get(Calendar.MONTH) + 1
            val d = cal.get(Calendar.DAY_OF_MONTH)
            return String.format(Locale.US, "%04d-%02d-%02d", y, m, d)
        }

        /**
         * Resolves ISO date (`YYYY-MM-DD`) or natural-language hints (`今天`/`明天`/`后天`/`昨天`/`12月20日`/`12-20`).
         */
        fun normalizeDateYmd(raw: String?, baseCal: Calendar = Calendar.getInstance()): String {
            val s = raw?.trim().orEmpty()
            if (s.isEmpty() || s.equals("today", true) || s == "今天" || s == "今日") {
                return todayYmd(baseCal)
            }
            if (DATE_REGEX.matches(s)) return s
            val cal = baseCal.clone() as Calendar
            when (s.lowercase()) {
                "tomorrow", "明天", "明日" -> {
                    cal.add(Calendar.DAY_OF_MONTH, 1)
                    return todayYmd(cal)
                }
                "后天" -> {
                    cal.add(Calendar.DAY_OF_MONTH, 2)
                    return todayYmd(cal)
                }
                "yesterday", "昨天", "昨日" -> {
                    cal.add(Calendar.DAY_OF_MONTH, -1)
                    return todayYmd(cal)
                }
            }
            val fullDate = Regex("(\\d{4})[-/.年](\\d{1,2})[-/.月](\\d{1,2})[日号]?").find(s)
            if (fullDate != null) {
                val y = fullDate.groupValues[1].toIntOrNull()
                val m = fullDate.groupValues[2].toIntOrNull()
                val d = fullDate.groupValues[3].toIntOrNull()
                if (y != null && m != null && d != null && m in 1..12 && d in 1..31) {
                    return String.format(Locale.US, "%04d-%02d-%02d", y, m, d)
                }
            }
            val mdOnly = Regex("(\\d{1,2})[-/.月](\\d{1,2})[日号]?").find(s)
            if (mdOnly != null) {
                val m = mdOnly.groupValues[1].toIntOrNull()
                val d = mdOnly.groupValues[2].toIntOrNull()
                if (m != null && d != null && m in 1..12 && d in 1..31) {
                    val y = cal.get(Calendar.YEAR)
                    return String.format(Locale.US, "%04d-%02d-%02d", y, m, d)
                }
            }
            return todayYmd(baseCal)
        }

        fun fromJson(obj: JSONObject, nowMs: Long = System.currentTimeMillis()): CalendarJournalEntryModel? {
            val id = obj.optString("id", "").trim()
            val date = obj.optString("date", "").trim()
            if (id.isEmpty() || id.length > 80 || !DATE_REGEX.matches(date)) return null
            val delRaw = obj.optLong("deletedAtMs", 0L)
            val deletedAtMs = if (delRaw > 0L) delRaw else null
            val content = obj.optString("content", "").trim().take(4000)
            if (content.isEmpty() && deletedAtMs == null) return null
            val createdAt = obj.optLong("createdAtMs", 0L).takeIf { it > 0L } ?: nowMs
            val updatedAt = obj.optLong("updatedAtMs", 0L).takeIf { it > 0L } ?: createdAt
            val done = if (obj.has("done") && !obj.isNull("done")) obj.optBoolean("done") else null
            return CalendarJournalEntryModel(
                id = id,
                date = date,
                timeHint = normalizeTimeHint(obj.optString("timeHint", "")),
                content = content.ifEmpty { "(已删除)" },
                category = normalizeCategory(obj.optString("category", "life")),
                done = done,
                source = if (obj.optString("source", "manual") == "assistant") "assistant" else "manual",
                createdAtMs = createdAt,
                updatedAtMs = updatedAt,
                deletedAtMs = deletedAtMs
            )
        }
    }
}

/**
 * Local-first atomic JSON repository for Calendar Journal entries on Android.
 * Supports multiple entries per date, monthly grid / timeline / cross-month search,
 * assistant quick-logging, and LWW tombstone bidirectional sync with Mac.
 */
class CalendarJournalRepository(private val filesDir: File) {
    companion object {
        private const val FILE_NAME = "calendar_journal_v1.json"
        private const val TOMBSTONE_TTL_MS = 30L * 24L * 60L * 60L * 1000L
    }

    private val file = File(filesDir, FILE_NAME)
    private val lock = Any()
    private val entriesMap = LinkedHashMap<String, CalendarJournalEntryModel>()

    private val _entriesFlow = MutableStateFlow<List<CalendarJournalEntryModel>>(emptyList())
    val entriesFlow: StateFlow<List<CalendarJournalEntryModel>> = _entriesFlow.asStateFlow()

    private val _lastSyncedAtFlow = MutableStateFlow(0L)
    val lastSyncedAtFlow: StateFlow<Long> = _lastSyncedAtFlow.asStateFlow()

    init {
        loadFromDisk()
    }

    private fun loadFromDisk() {
        synchronized(lock) {
            entriesMap.clear()
            if (file.exists()) {
                runCatching {
                    val root = JSONObject(file.readText(Charsets.UTF_8))
                    _lastSyncedAtFlow.value = root.optLong("lastSyncedAtMs", 0L)
                    val arr = root.optJSONArray("entries") ?: JSONArray()
                    for (i in 0 until arr.length()) {
                        val obj = arr.optJSONObject(i) ?: continue
                        val entry = CalendarJournalEntryModel.fromJson(obj) ?: continue
                        entriesMap[entry.id] = entry
                    }
                }
            }
            publishActiveLocked()
        }
    }

    private fun persistLocked() {
        val now = System.currentTimeMillis()
        val arr = JSONArray()
        val it = entriesMap.entries.iterator()
        while (it.hasNext()) {
            val e = it.next().value
            if (e.deletedAtMs != null && now - e.deletedAtMs > TOMBSTONE_TTL_MS) {
                it.remove()
                continue
            }
            arr.put(e.toJson())
        }
        filesDir.mkdirs()
        val payload = JSONObject()
            .put("v", 1)
            .put("lastSyncedAtMs", _lastSyncedAtFlow.value)
            .put("entries", arr)
            .toString()
        val tmp = File(filesDir, "$FILE_NAME.${System.nanoTime()}.tmp")
        tmp.writeText(payload, Charsets.UTF_8)
        if (!tmp.renameTo(file)) {
            file.writeText(payload, Charsets.UTF_8)
            tmp.delete()
        }
        publishActiveLocked()
    }

    private fun sortEntries(list: List<CalendarJournalEntryModel>, descendingDate: Boolean = false): List<CalendarJournalEntryModel> {
        val cmp = compareBy<CalendarJournalEntryModel> { if (descendingDate) "" else it.date }
            .thenByDescending { if (descendingDate) it.date else "" }
            .thenBy { if (it.timeHint.isNullOrBlank()) 1 else 0 }
            .thenBy { it.timeHint.orEmpty() }
            .thenBy { it.createdAtMs }
        return list.sortedWith(cmp)
    }

    private fun publishActiveLocked() {
        val active = entriesMap.values.filter { it.deletedAtMs == null }
        _entriesFlow.value = sortEntries(active, descendingDate = false)
    }

    fun entriesForMonth(yearMonth: String, category: String = "all", status: String = "all"): List<CalendarJournalEntryModel> {
        val prefix = "${yearMonth.trim()}-"
        val cat = category.trim().lowercase()
        return _entriesFlow.value.filter { e ->
            if (!e.date.startsWith(prefix)) return@filter false
            if (cat.isNotEmpty() && cat != "all" && e.category != cat) return@filter false
            if (status == "done" && e.done != true) return@filter false
            if (status == "open" && e.done == true) return@filter false
            true
        }
    }

    fun entriesForDate(dateYmd: String): List<CalendarJournalEntryModel> {
        return _entriesFlow.value.filter { it.date == dateYmd }
    }

    fun searchEntries(
        query: String = "",
        category: String = "all",
        status: String = "all",
        month: String? = null
    ): List<CalendarJournalEntryModel> {
        val q = query.trim().lowercase()
        val cat = category.trim().lowercase()
        val prefix = month?.trim()?.takeIf { it.matches(Regex("^\\d{4}-\\d{2}$")) }?.let { "$it-" }
        val matched = _entriesFlow.value.filter { e ->
            if (prefix != null && !e.date.startsWith(prefix)) return@filter false
            if (cat.isNotEmpty() && cat != "all" && e.category != cat) return@filter false
            if (status == "done" && e.done != true) return@filter false
            if (status == "open" && e.done == true) return@filter false
            if (q.isNotEmpty()) {
                val hay = "${e.content} ${e.date} ${e.timeHint.orEmpty()}".lowercase()
                if (!hay.contains(q)) return@filter false
            }
            true
        }
        return sortEntries(matched, descendingDate = true)
    }

    fun upsert(
        id: String? = null,
        date: String,
        timeHint: String? = null,
        content: String,
        category: String = "life",
        done: Boolean? = null,
        source: String = "manual"
    ): CalendarJournalEntryModel {
        val cleanContent = content.trim()
        require(cleanContent.isNotEmpty()) { "记录内容不能为空" }
        val normDate = CalendarJournalEntryModel.normalizeDateYmd(date)
        synchronized(lock) {
            val now = System.currentTimeMillis()
            val targetId = id?.trim()?.ifEmpty { null } ?: OmsFrameProtocol.generateUuidV7()
            val existing = entriesMap[targetId]
            val saved = CalendarJournalEntryModel(
                id = targetId,
                date = normDate,
                timeHint = CalendarJournalEntryModel.normalizeTimeHint(timeHint),
                content = cleanContent.take(4000),
                category = CalendarJournalEntryModel.normalizeCategory(category),
                done = done ?: existing?.done,
                source = if (source == "assistant") "assistant" else (existing?.source ?: "manual"),
                createdAtMs = existing?.createdAtMs ?: now,
                updatedAtMs = maxOf(now, (existing?.updatedAtMs ?: 0L) + 1L),
                deletedAtMs = null
            )
            entriesMap[targetId] = saved
            persistLocked()
            return saved
        }
    }

    fun toggleDone(id: String, explicitDone: Boolean? = null): CalendarJournalEntryModel? {
        synchronized(lock) {
            val existing = entriesMap[id]?.takeIf { it.deletedAtMs == null } ?: return null
            val nextDone = explicitDone ?: (existing.done != true)
            val now = maxOf(System.currentTimeMillis(), existing.updatedAtMs + 1L)
            val updated = existing.copy(done = nextDone, updatedAtMs = now)
            entriesMap[id] = updated
            persistLocked()
            return updated
        }
    }

    fun delete(id: String): Boolean {
        synchronized(lock) {
            val existing = entriesMap[id]?.takeIf { it.deletedAtMs == null } ?: return false
            val now = maxOf(System.currentTimeMillis(), existing.updatedAtMs + 1L)
            entriesMap[id] = existing.copy(updatedAtMs = now, deletedAtMs = now)
            persistLocked()
            return true
        }
    }

    fun exportAllForSync(): JSONArray {
        synchronized(lock) {
            val now = System.currentTimeMillis()
            val arr = JSONArray()
            for (e in entriesMap.values) {
                if (e.deletedAtMs != null && now - e.deletedAtMs > TOMBSTONE_TTL_MS) continue
                arr.put(e.toJson())
            }
            return arr
        }
    }

    fun mergeFromRemote(remoteArray: JSONArray, serverTimeMs: Long = System.currentTimeMillis()): Int {
        synchronized(lock) {
            val now = System.currentTimeMillis()
            var changed = false
            var merged = 0
            for (i in 0 until remoteArray.length()) {
                val obj = remoteArray.optJSONObject(i) ?: continue
                val incoming = CalendarJournalEntryModel.fromJson(obj, now) ?: continue
                if (incoming.deletedAtMs != null && now - incoming.deletedAtMs > TOMBSTONE_TTL_MS) continue
                val local = entriesMap[incoming.id]
                if (
                    local == null ||
                    incoming.updatedAtMs > local.updatedAtMs ||
                    (incoming.updatedAtMs == local.updatedAtMs && incoming.deletedAtMs != null && local.deletedAtMs == null)
                ) {
                    entriesMap[incoming.id] = incoming
                    changed = true
                    merged += 1
                }
            }
            val syncAt = if (serverTimeMs > 0L) serverTimeMs else now
            _lastSyncedAtFlow.value = syncAt
            if (changed || !file.exists()) {
                persistLocked()
            } else {
                persistLocked()
            }
            return merged
        }
    }
}
