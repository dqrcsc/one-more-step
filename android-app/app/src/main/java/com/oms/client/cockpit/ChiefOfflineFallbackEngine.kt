package com.oms.client.cockpit

import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Resilient Offline & Backup Chief-of-Staff Engine (L1 + L2):
 *  - Phone-direct HuggingFace trending model radar (zero Mac dependency)
 *  - Persistent local snapshot cache hydrated from BOTH live Mac calls and Tencent Cloud E2E encrypted snapshots
 *  - Graceful degradation for Mail, DingTalk Schedule/Todos, Meeting Prep, and Daily Brief when Mac is asleep
 */
class ChiefOfflineFallbackEngine(
    storageDir: File
) {
    private val cacheFile = File(storageDir, "chief_snapshot_cache_v1.json")
    private val lock = Any()

    fun loadSnapshot(): JSONObject? = synchronized(lock) {
        if (!cacheFile.exists()) return null
        runCatching { JSONObject(cacheFile.readText(Charsets.UTF_8)) }.getOrNull()
    }

    fun saveCloudSnapshot(decryptedSnapshot: JSONObject) = synchronized(lock) {
        val incomingTs = decryptedSnapshot.optLong("generatedAtMs", 0L)
        val existing = loadSnapshot()
        val existingTs = existing?.optLong("generatedAtMs", 0L) ?: 0L
        if (existing != null && incomingTs > 0L && incomingTs < existingTs) {
            return@synchronized
        }
        val copy = JSONObject(decryptedSnapshot.toString())
        if (copy.optLong("generatedAtMs", 0L) <= 0L) {
            copy.put("generatedAtMs", System.currentTimeMillis())
        }
        copy.put("_cachedSource", "cloud_e2e_snapshot")
        writeAtomic(copy)
    }

    fun mergeLiveMacResult(toolName: String, response: JSONObject) = synchronized(lock) {
        if (!response.optBoolean("ok", false)) return@synchronized
        val data = response.optJSONObject("data") ?: return@synchronized
        val base = loadSnapshot() ?: JSONObject().put("v", 1)
        val now = System.currentTimeMillis()
        base.put("generatedAtMs", now)
        base.put("_cachedSource", "mac_live_cache")
        when (toolName) {
            "chief_check_mail" -> {
                val mailObj = base.optJSONObject("mail") ?: JSONObject()
                data.optJSONObject("counts")?.let { mailObj.put("counts", it) }
                data.optJSONArray("messages")?.let { mailObj.put("messages", it) }
                data.optJSONArray("pendingDrafts")?.let { mailObj.put("pendingDrafts", it) }
                mailObj.put("updatedAtMs", now)
                base.put("mail", mailObj)
            }
            "chief_check_schedule" -> {
                val schedObj = base.optJSONObject("schedule") ?: JSONObject()
                val range = data.optString("range", "today")
                val events = data.optJSONObject("schedule")?.optJSONArray("events")
                if (events != null) {
                    if (range == "tomorrow") schedObj.put("tomorrow", events)
                    else schedObj.put("today", events)
                }
                data.optJSONArray("dueTodayTodos")?.let { schedObj.put("dueTodayTodos", it) }
                data.optJSONArray("overdueTodos")?.let { schedObj.put("overdueTodos", it) }
                schedObj.put("dingtalkOk", true)
                schedObj.put("updatedAtMs", now)
                base.put("schedule", schedObj)
            }
            "chief_hf_radar" -> {
                val items = data.optJSONArray("items")
                if (items != null) {
                    val radarObj = JSONObject()
                        .put("dateKey", data.optString("dateKey", todayDateKey(now)))
                        .put("generatedAtMs", now)
                        .put("items", items)
                    base.put("radar", radarObj)
                }
            }
            "chief_drive_radar" -> {
                val items = data.optJSONArray("items")
                if (items != null && items.length() > 0) {
                    val titles = JSONArray()
                    for (i in 0 until items.length()) {
                        val it = items.optJSONObject(i) ?: continue
                        val t = it.optString("title", "").trim()
                        val folder = it.optString("folder", "").trim()
                        if (t.isNotBlank()) {
                            titles.put(if (folder.isNotBlank()) "$folder: $t" else t)
                        }
                    }
                    val driveObj = base.optJSONObject("drive") ?: JSONObject()
                    driveObj.put("ok", true)
                    driveObj.put("recentTitles", titles)
                    driveObj.put("lastDailyDateKey", data.optString("dateKey", todayDateKey(now)))
                    base.put("drive", driveObj)
                }
            }

            "chief_daily_brief" -> {
                data.optJSONObject("mail")?.let { m ->
                    val mailObj = base.optJSONObject("mail") ?: JSONObject()
                    m.optJSONObject("counts")?.let { mailObj.put("counts", it) }
                    m.optJSONArray("messages")?.let { mailObj.put("messages", it) }
                    mailObj.put("updatedAtMs", now)
                    base.put("mail", mailObj)
                }
                data.optJSONObject("schedule")?.let { s ->
                    val schedObj = base.optJSONObject("schedule") ?: JSONObject()
                    s.optJSONObject("schedule")?.optJSONArray("events")?.let { schedObj.put("today", it) }
                    s.optJSONArray("dueTodayTodos")?.let { schedObj.put("dueTodayTodos", it) }
                    s.optJSONArray("overdueTodos")?.let { schedObj.put("overdueTodos", it) }
                    schedObj.put("dingtalkOk", true)
                    schedObj.put("updatedAtMs", now)
                    base.put("schedule", schedObj)
                }
            }
        }
        writeAtomic(base)
    }

    private fun writeAtomic(obj: JSONObject) {
        runCatching {
            cacheFile.parentFile?.mkdirs()
            val tmp = File(cacheFile.parentFile, "${cacheFile.name}.tmp")
            tmp.writeText(obj.toString(), Charsets.UTF_8)
            if (!tmp.renameTo(cacheFile)) {
                cacheFile.writeText(obj.toString(), Charsets.UTF_8)
                tmp.delete()
            }
        }
    }

    fun fetchDirectHfRadar(
        httpClient: OkHttpClient,
        track: String = "all",
        limit: Int = 6,
        apiUrl: String = HF_TRENDING_API_URL
    ): JSONObject? {
        return runCatching {
            val req = Request.Builder()
                .url(apiUrl)
                .header("Accept", "application/json")
                .header("User-Agent", "OMS-Chief-Android/4.5")
                .build()
            httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return null
                val raw = resp.body?.string().orEmpty()
                if (raw.isBlank()) return null
                parseAndCurateHfModelsJson(raw, track = track, limit = limit)
            }
        }.getOrNull()
    }

    fun buildOfflineResponse(
        toolName: String,
        argsMap: Map<String, Any?>,
        snapshot: JSONObject?,
        phoneCalendarSummary: String = "",
        localVaultContext: String = "",
        directRadar: JSONObject? = null
    ): JSONObject {
        val snapTs = snapshot?.optLong("generatedAtMs", 0L) ?: 0L
        val snapTimeLabel = if (snapTs > 0L) formatTimeLabel(snapTs) else ""
        val snapSourceNote = when {
            snapTs <= 0L -> "家里 Mac 当前休眠离线，且本地/云端尚未缓存历史快照。"
            snapshot?.optString("_cachedSource") == "cloud_e2e_snapshot" ->
                "家里 Mac 当前休眠离线，以下为 $snapTimeLabel 从腾讯云加密快照同步的数据。"
            else ->
                "家里 Mac 当前休眠离线，以下为 $snapTimeLabel 缓存的最近快照。"
        }

        return when (toolName) {
            "chief_hf_radar" -> {
                if (directRadar != null && directRadar.optBoolean("ok", false)) {
                    // Save phone-direct radar to local cache as well
                    mergeLiveMacResult("chief_hf_radar", directRadar)
                    return directRadar
                }
                val cachedItems = snapshot?.optJSONObject("radar")?.optJSONArray("items")
                if (cachedItems != null && cachedItems.length() > 0) {
                    val topNames = (0 until minOf(4, cachedItems.length())).mapNotNull { i ->
                        cachedItems.optJSONObject(i)?.optString("id")?.takeIf { it.isNotBlank() }
                    }
                    JSONObject()
                        .put("ok", true)
                        .put("tool", toolName)
                        .put("offlineFallback", true)
                        .put(
                            "spokenSummary",
                            "当前手机直连 HuggingFace 暂未成功，我为你读取了 $snapTimeLabel 缓存的榜单，排在前列的有：${topNames.joinToString("、")}。"
                        )
                        .put("data", JSONObject().put("items", cachedItems).put("snapshotAtMs", snapTs))
                } else {
                    JSONObject()
                        .put("ok", false)
                        .put("tool", toolName)
                        .put("offlineFallback", true)
                        .put("spokenSummary", "家里 Mac 当前休眠，且手机直连 HuggingFace 暂时超时，请稍后再试。")
                }
            }

            "chief_check_mail" -> {
                val mailObj = snapshot?.optJSONObject("mail")
                val msgs = mailObj?.optJSONArray("messages")
                val query = argsMap["query"]?.toString()?.trim()?.lowercase().orEmpty()
                if (mailObj == null || msgs == null) {
                    return JSONObject()
                        .put("ok", false)
                        .put("tool", toolName)
                        .put("offlineFallback", true)
                        .put("spokenSummary", "$snapSourceNote Mac 唤醒后即可自动拉取最新邮件。")
                }
                val filtered = JSONArray()
                for (i in 0 until msgs.length()) {
                    val m = msgs.optJSONObject(i) ?: continue
                    if (query.isNotBlank()) {
                        val hay = "${m.optString("subject")} ${m.optString("fromName")} ${m.optString("oneLineSummary")}".lowercase()
                        if (!hay.contains(query)) continue
                    }
                    filtered.put(m)
                }
                val spoken = if (filtered.length() == 0) {
                    "$snapSourceNote 快照里没有需要特别关注的重点邮件。"
                } else {
                    val highlights = (0 until minOf(3, filtered.length())).mapNotNull { i ->
                        val m = filtered.optJSONObject(i) ?: return@mapNotNull null
                        val from = m.optString("fromName").ifBlank { m.optString("fromEmail") }
                        val summary = m.optString("oneLineSummary").ifBlank { m.optString("subject") }
                        "$from 发来「${m.optString("subject").take(24)}」：$summary"
                    }.joinToString("；")
                    "$snapSourceNote 快照里共有 ${filtered.length()} 封值得关注的邮件，重点包括：$highlights。"
                }
                JSONObject()
                    .put("ok", true)
                    .put("tool", toolName)
                    .put("offlineFallback", true)
                    .put("spokenSummary", spoken)
                    .put(
                        "data",
                        JSONObject()
                            .put("snapshotAtMs", snapTs)
                            .put("counts", mailObj.optJSONObject("counts") ?: JSONObject())
                            .put("messages", filtered)
                            .put("pendingDrafts", mailObj.optJSONArray("pendingDrafts") ?: JSONArray())
                    )
            }

            "chief_check_schedule" -> {
                val range = argsMap["range"]?.toString()?.trim()?.lowercase().orEmpty().ifBlank { "today" }
                val schedObj = snapshot?.optJSONObject("schedule")
                val dingEvents = if (range == "tomorrow") {
                    schedObj?.optJSONArray("tomorrow")
                } else {
                    schedObj?.optJSONArray("today")
                }
                val dueTodos = schedObj?.optJSONArray("dueTodayTodos") ?: JSONArray()
                val overdueTodos = schedObj?.optJSONArray("overdueTodos") ?: JSONArray()

                val parts = ArrayList<String>()
                if (schedObj != null && dingEvents != null) {
                    parts.add(snapSourceNote)
                    if (dingEvents.length() == 0) {
                        parts.add("钉钉快照中${if (range == "tomorrow") "明天" else "今天"}没有排期会议。")
                    } else {
                        val evSummary = (0 until minOf(4, dingEvents.length())).mapNotNull { i ->
                            val e = dingEvents.optJSONObject(i) ?: return@mapNotNull null
                            val tw = e.optString("timeWindow").ifBlank { e.optString("startTime").take(16) }
                            "$tw ${e.optString("title")}"
                        }.joinToString("；")
                        parts.add("钉钉快照里有 ${dingEvents.length()} 场会议：$evSummary。")
                    }
                    val todoTotal = dueTodos.length() + overdueTodos.length()
                    if (todoTotal > 0) {
                        parts.add("另外有 $todoTotal 项待办/逾期待跟进。")
                    }
                } else {
                    parts.add("家里 Mac 当前休眠离线，暂无钉钉日程快照。")
                }
                if (phoneCalendarSummary.isNotBlank()) {
                    parts.add("手机本地日历实况：${phoneCalendarSummary.replace("\n", "；").take(260)}。")
                }
                JSONObject()
                    .put("ok", true)
                    .put("tool", toolName)
                    .put("offlineFallback", true)
                    .put("spokenSummary", parts.joinToString(" "))
                    .put(
                        "data",
                        JSONObject()
                            .put("snapshotAtMs", snapTs)
                            .put("range", range)
                            .put("dingtalkEvents", dingEvents ?: JSONArray())
                            .put("dueTodayTodos", dueTodos)
                            .put("overdueTodos", overdueTodos)
                            .put("phoneLocalCalendar", phoneCalendarSummary)
                    )
            }

            "chief_prepare_meeting" -> {
                val query = argsMap["meetingQuery"]?.toString()?.trim().orEmpty()
                val schedObj = snapshot?.optJSONObject("schedule")
                val mailObj = snapshot?.optJSONObject("mail")
                val parts = ArrayList<String>()
                parts.add("家里 Mac 当前休眠，我先基于最新云端快照与手机本地资料帮你梳理会前要点：")
                if (query.isNotBlank()) parts.add("目标会议「$query」。")
                if (localVaultContext.isNotBlank()) {
                    parts.add("关联知识库背景：${localVaultContext.take(360)}")
                }
                val mailCount = mailObj?.optJSONArray("messages")?.length() ?: 0
                if (mailCount > 0) {
                    parts.add("快照中有 $mailCount 封近期活跃邮件可供参考。")
                }
                if (phoneCalendarSummary.isNotBlank()) {
                    parts.add("手机日历：${phoneCalendarSummary.take(180)}")
                }
                parts.add("等 Mac 唤醒后，如需深度写稿或拉取钉钉全文附件，我再为你补齐完整备会文档。")
                JSONObject()
                    .put("ok", true)
                    .put("tool", toolName)
                    .put("offlineFallback", true)
                    .put("spokenSummary", parts.joinToString(" "))
                    .put(
                        "data",
                        JSONObject()
                            .put("snapshotAtMs", snapTs)
                            .put("meetingQuery", query)
                            .put("dingtalkToday", schedObj?.optJSONArray("today") ?: JSONArray())
                            .put("mailMessages", mailObj?.optJSONArray("messages") ?: JSONArray())
                            .put("localVaultContext", localVaultContext.take(1500))
                            .put("phoneLocalCalendar", phoneCalendarSummary)
                    )
            }

            "chief_drive_radar", "chief_drive_search" -> {
                val driveObj = snapshot?.optJSONObject("drive")
                val titles = driveObj?.optJSONArray("recentTitles")
                val query = argsMap["query"]?.toString()?.trim()?.lowercase().orEmpty()
                if (driveObj == null || titles == null || titles.length() == 0) {
                    JSONObject()
                        .put("ok", false)
                        .put("tool", toolName)
                        .put("offlineFallback", true)
                        .put("spokenSummary", "$snapSourceNote 离线快照里暂时还没有 Google Drive 调研缓存，等 Mac 唤醒后就能实时检索。")
                } else {
                    val matched = ArrayList<String>()
                    for (i in 0 until titles.length()) {
                        val t = titles.optString(i, "").trim()
                        if (t.isBlank()) continue
                        if (query.isBlank() || t.lowercase().contains(query)) {
                            matched.add(t)
                        }
                    }
                    val spoken = if (matched.isEmpty()) {
                        "$snapSourceNote 离线快照的 Google Drive 近期目录里暂未找到与「$query」匹配的条目，共缓存了 ${driveObj.optInt("totalDocs", 0)} 份文档与 ${driveObj.optInt("totalIndexPapers", 0)} 篇索引论文。"
                    } else {
                        "$snapSourceNote 你的 Google Drive 快照里共有 ${driveObj.optInt("totalDocs", 0)} 份文档和 ${driveObj.optInt("totalIndexPapers", 0)} 篇索引论文，近期条目包括：${matched.take(4).joinToString("；")}。"
                    }
                    JSONObject()
                        .put("ok", true)
                        .put("tool", toolName)
                        .put("offlineFallback", true)
                        .put("spokenSummary", spoken)
                        .put("data", driveObj)
                }
            }

            "chief_daily_brief" -> {
                val mailPart = buildOfflineResponse("chief_check_mail", emptyMap(), snapshot)
                val schedPart = buildOfflineResponse("chief_check_schedule", mapOf("range" to "today"), snapshot, phoneCalendarSummary)
                val hfPart = buildOfflineResponse("chief_hf_radar", emptyMap(), snapshot, directRadar = directRadar)
                val combined = listOf(
                    schedPart.optString("spokenSummary"),
                    mailPart.optString("spokenSummary"),
                    hfPart.optString("spokenSummary")
                ).filter { it.isNotBlank() }.joinToString(" ")
                JSONObject()
                    .put("ok", true)
                    .put("tool", toolName)
                    .put("offlineFallback", true)
                    .put("spokenSummary", combined.take(900))
                    .put(
                        "data",
                        JSONObject()
                            .put("snapshotAtMs", snapTs)
                            .put("schedule", schedPart.optJSONObject("data"))
                            .put("mail", mailPart.optJSONObject("data"))
                            .put("hfRadar", hfPart.optJSONObject("data"))
                    )
            }

            else -> JSONObject()
                .put("ok", false)
                .put("tool", toolName)
                .put("offlineFallback", true)
                .put(
                    "spokenSummary",
                    "家里 Mac 当前处于休眠离线状态，发邮件或启动 Mac 后台智能体需要等 Mac 唤醒后再执行；不过查 HuggingFace 热门模型、看最近缓存的邮件与日程快照都可以直接问我。"
                )
                .put("error", "mac_asleep_write_requires_host")
        }
    }

    companion object {
        const val HF_TRENDING_API_URL =
            "https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=40&full=true"

        private val QUANT_SUFFIX_RE = Regex(
            """-(gguf|awq|gptq|fp8|fp4|int4|int8|nf4|bnb|mlx|exl2|exl3|4bit|8bit|q4|q8).*$""",
            RegexOption.IGNORE_CASE
        )

        private fun todayDateKey(nowMs: Long = System.currentTimeMillis()): String =
            SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(nowMs))

        private fun formatTimeLabel(tsMs: Long): String {
            val today = todayDateKey()
            val d = Date(tsMs)
            val key = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(d)
            val hm = SimpleDateFormat("HH:mm", Locale.CHINA).format(d)
            return if (key == today) "今天 $hm" else SimpleDateFormat("M月d日 HH:mm", Locale.CHINA).format(d)
        }

        fun classifyTrack(id: String, pipelineTag: String, tags: List<String>): String {
            val hay = "$id $pipelineTag ${tags.joinToString(" ")}".lowercase()
            return when {
                pipelineTag.contains("video") || hay.contains("text-to-video") || hay.contains("wan2") || hay.contains("kling") -> "video"
                pipelineTag.contains("audio") || pipelineTag.contains("speech") || hay.contains("tts") || hay.contains("asr") || hay.contains("whisper") -> "audio"
                pipelineTag.contains("image") || hay.contains("vision") || hay.contains("-vl") || hay.contains("vlm") || hay.contains("docling") -> "vlm"
                hay.contains("coder") || hay.contains("code") || hay.contains("agent") || hay.contains("tool") -> "agent"
                hay.contains("mini") || hay.contains("nano") || hay.contains("1b") || hay.contains("2b") || hay.contains("3b") || hay.contains("e4b") -> "edge"
                else -> "llm"
            }
        }

        private fun trackLabelZh(track: String): String = when (track) {
            "vlm" -> "多模态/视觉"
            "video" -> "视频生成"
            "audio" -> "语音/音频"
            "agent" -> "Agent/编程"
            "edge" -> "端侧轻量"
            else -> "LLM/推理"
        }

        private fun isQuantMirror(id: String, tags: List<String>): Boolean {
            val low = id.lowercase()
            if (low.startsWith("bartowski/") || low.startsWith("unsloth/") || low.startsWith("lmstudio-community/") || low.startsWith("mlx-community/")) {
                return true
            }
            if (QUANT_SUFFIX_RE.containsMatchIn(low)) return true
            return tags.any { it.equals("gguf", ignoreCase = true) || it.equals("awq", ignoreCase = true) || it.equals("gptq", ignoreCase = true) }
        }

        fun parseAndCurateHfModelsJson(
            rawJsonArray: String,
            track: String = "all",
            limit: Int = 6,
            nowMs: Long = System.currentTimeMillis()
        ): JSONObject {
            val arr = JSONArray(rawJsonArray)
            val seenBases = LinkedHashSet<String>()
            val items = JSONArray()
            val filterTrack = track.trim().lowercase().ifBlank { "all" }
            val maxItems = limit.coerceIn(1, 12)

            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val id = obj.optString("id").trim()
                if (id.isBlank()) continue
                val pipelineTag = obj.optString("pipeline_tag").trim()
                val tagsArr = obj.optJSONArray("tags")
                val tags = ArrayList<String>()
                if (tagsArr != null) {
                    for (j in 0 until tagsArr.length()) {
                        tags.add(tagsArr.optString(j))
                    }
                }
                if (isQuantMirror(id, tags)) continue

                val baseKey = id.substringAfterLast('/').lowercase().replace(QUANT_SUFFIX_RE, "")
                if (!seenBases.add(baseKey)) continue

                val classified = classifyTrack(id, pipelineTag, tags)
                if (filterTrack != "all" && classified != filterTrack && !(filterTrack == "code" && classified == "agent")) {
                    continue
                }

                val likes = obj.optInt("likes", 0)
                val downloads = obj.optInt("downloads", 0)
                val trending = obj.optInt("trendingScore", 0)
                items.put(
                    JSONObject()
                        .put("id", id)
                        .put("track", classified)
                        .put("trackLabel", trackLabelZh(classified))
                        .put("pipelineTag", pipelineTag)
                        .put("likes", likes)
                        .put("downloads", downloads)
                        .put("trendingScore", trending)
                        .put("url", "https://huggingface.co/$id")
                        .put("whyCare", "热度分 $trending，获赞 $likes、下载 $downloads（${trackLabelZh(classified)}）")
                )
                if (items.length() >= maxItems) break
            }

            val topSpeech = (0 until minOf(4, items.length())).mapNotNull { i ->
                val it = items.optJSONObject(i) ?: return@mapNotNull null
                "${it.optString("id")}（${it.optString("trackLabel")}，${it.optInt("likes")}赞）"
            }.joinToString("；")
            val spoken = if (items.length() == 0) {
                "刚刚通过手机直连 HuggingFace 扫描了热门榜，当前赛道暂未筛选出新模型。"
            } else {
                "我刚用手机直接从 HuggingFace 拉取了最新实时热门榜，最值得关注的包括：$topSpeech。"
            }

            return JSONObject()
                .put("ok", true)
                .put("tool", "chief_hf_radar")
                .put("source", "phone_direct_hf")
                .put("spokenSummary", spoken)
                .put(
                    "data",
                    JSONObject()
                        .put("dateKey", todayDateKey(nowMs))
                        .put("generatedAtMs", nowMs)
                        .put("scannedCount", arr.length())
                        .put("items", items)
                )
        }
    }
}
