package com.oms.client.cockpit

import kotlin.math.ln

enum class MemoryDimensionUi(val key: String, val label: String) {
    IDENTITY("identity", "身份背景"),
    STYLE("style", "表达偏好"),
    WORKFLOW("workflow", "工具工作流"),
    PROJECTS("projects", "核心项目"),
    HABITS("habits", "作息习惯"),
    PEOPLE("people", "重要人际");

    companion object {
        fun fromKey(raw: String?, fallbackText: String = ""): MemoryDimensionUi {
            val s = raw.orEmpty().trim().lowercase()
            return entries.firstOrNull { it.key == s } ?: infer(fallbackText)
        }

        fun infer(text: String): MemoryDimensionUi {
            val t = text.lowercase()
            return when {
                Regex("(先给结论|简洁|少废话|语音|播报|回复|语气|风格|排版|详细|直接)").containsMatchIn(t) -> STYLE
                Regex("(antigravity|codex|workbuddy|opencode|agent|主力|派单|路由|工具|ide|工作流|cli|钉钉)").containsMatchIn(t) -> WORKFLOW
                Regex("(one_more_step|青简|咫尺|oms|项目|仓库|架构|知识库|vault|本体|cad|3d)").containsMatchIn(t) -> PROJECTS
                Regex("(作息|通勤|排会|日程|闹钟|习惯|出差|酒店|饮食|咖啡|运动|周[一二三四五六日天]|晚上|早上)").containsMatchIn(t) -> HABITS
                Regex("(老婆|妈妈|爸爸|女儿|儿子|老板|同事|家人|称呼|联系人)").containsMatchIn(t) -> PEOPLE
                else -> IDENTITY
            }
        }
    }
}

/**
 * Zero-latency single-turn detector for durable preference / correction / decision signals,
 * so short 1-2 turn chats don't have to wait for 3 turns to trigger memory evolution.
 */
object MemorySignalDetector {
    private val HIGH_SIGNAL_REGEX = Regex(
        "(记住|以后都|以后别|别再|不要再|我习惯|我一般|我更喜欢|我偏好|我的主力|主力换|主力用|改成用|我叫|我在做|我正在做|我负责|我决定|固定派给|不要给我排|每周[一二三四五六日天])"
    )
    private val TRIVIAL_REGEX = Regex(
        "^(今天|明天)?(天气|气温|几点|定个闹钟|设个闹钟|查一下天气|你好|在吗|谢谢|好的|ok|收到)[!！。.,，?？\\s]*$",
        RegexOption.IGNORE_CASE
    )

    fun shouldTriggerSingleTurnDistill(userText: String, assistantText: String = ""): Boolean {
        val u = userText.trim()
        if (u.length < 6) return false
        if (TRIVIAL_REGEX.matches(u)) return false
        if (HIGH_SIGNAL_REGEX.containsMatchIn(u)) return true
        if (u.length >= 60 && (u.contains("项目") || u.contains("架构") || u.contains("习惯") || u.contains("偏好"))) {
            return true
        }
        return assistantText.contains("[COMMITMENT:")
    }
}

data class MemoryPromptInput(
    val currentUserQuery: String,
    val recentUserTurns: List<String> = emptyList(),
    val profileEntries: List<LivingMemoryEntryUi> = emptyList(),
    val workingItems: List<String> = emptyList(),
    val desktopFocusItems: List<String> = emptyList(),
    val openLoops: List<SecretaryCommitmentUi> = emptyList(),
    val vaultFocusTitles: List<String> = emptyList()
)

/**
 * Two-tier dynamic memory injector (~350 tokens budget):
 * 1) Core Anchors (<= 8): pinned + manual/explicit + top confidence identity/style/workflow entries.
 * 2) Topic-Relevant Recall (<= 5): keyword-matched remaining profile entries + working focus + Mac desktop focus.
 */
object MemoryPromptComposer {
    private const val MAX_CORE_ANCHORS = 8
    private const val MAX_TOPIC_RECALL = 5
    private const val MAX_TOTAL_CHARS = 1280

    fun compose(input: MemoryPromptInput): String {
        val profile = input.profileEntries.filter { it.text.isNotBlank() }
        val openTodos = input.openLoops.filter { it.status == "open" }.take(5)
        if (profile.isEmpty() && input.workingItems.isEmpty() && input.desktopFocusItems.isEmpty() && openTodos.isEmpty() && input.vaultFocusTitles.isEmpty()) {
            return ""
        }

        // 1. Score & select Core Anchors
        val coreSorted = profile.sortedByDescending { entry ->
            val dim = MemoryDimensionUi.fromKey(entry.dimension, entry.text)
            val pinBonus = if (entry.pinned) 12.0 else 0.0
            val srcBonus = when (entry.source) {
                "manual", "explicit_tool" -> 4.0
                "behavior" -> 1.5
                else -> 0.0
            }
            val dimBonus = when (dim) {
                MemoryDimensionUi.STYLE, MemoryDimensionUi.WORKFLOW, MemoryDimensionUi.IDENTITY -> 2.2
                else -> 0.5
            }
            val conf = entry.confidence.coerceIn(0.35, 1.0)
            pinBonus + srcBonus + dimBonus + conf * ln(entry.observations.coerceAtLeast(1) + 1.5)
        }
        val coreAnchors = coreSorted.take(MAX_CORE_ANCHORS)
        val coreIds = coreAnchors.map { it.id }.toHashSet()

        // 2. Extract topic keywords from current query + last 2 user turns
        val queryContext = (listOf(input.currentUserQuery) + input.recentUserTurns.takeLast(2))
            .joinToString(" ")
        val keywords = extractKeywords(queryContext)

        // 3. Score remaining profile entries, working focus, and Mac desktop focus
        data class ScoredRecall(val label: String, val score: Double)
        val candidates = ArrayList<ScoredRecall>()

        for (entry in profile) {
            if (entry.id in coreIds) continue
            val hitScore = keywordOverlapScore(entry.text, keywords)
            if (hitScore > 0.0) {
                val dimLabel = MemoryDimensionUi.fromKey(entry.dimension, entry.text).label
                candidates.add(ScoredRecall("[$dimLabel] ${entry.text}", hitScore * 3.0 + entry.confidence))
            }
        }
        input.desktopFocusItems.forEachIndexed { idx, item ->
            val clean = item.trim()
            if (clean.isNotEmpty()) {
                val hitScore = keywordOverlapScore(clean, keywords)
                // Always allow top 2 recent Mac desktop focus items as light context if slots remain
                val baseScore = if (hitScore > 0.0) hitScore * 2.8 + 1.4 else if (idx < 2) 0.7 - idx * 0.1 else 0.0
                if (baseScore > 0.0) candidates.add(ScoredRecall("桌面近期：$clean", baseScore))
            }
        }
        input.workingItems.forEachIndexed { idx, item ->
            val clean = item.trim()
            if (clean.isNotEmpty()) {
                val hitScore = keywordOverlapScore(clean, keywords)
                val baseScore = if (hitScore > 0.0) hitScore * 2.5 + 1.0 else if (idx < 2) 0.55 - idx * 0.1 else 0.0
                if (baseScore > 0.0) candidates.add(ScoredRecall("近期焦点：$clean", baseScore))
            }
        }

        val topicRecalls = candidates
            .sortedByDescending { it.score }
            .distinctBy { it.label.lowercase() }
            .take(MAX_TOPIC_RECALL)
            .map { it.label }

        val body = buildString {
            if (coreAnchors.isNotEmpty()) {
                appendLine("核心个人画像（常驻）：")
                coreAnchors.forEach { e ->
                    val dimLabel = MemoryDimensionUi.fromKey(e.dimension, e.text).label
                    appendLine("- [$dimLabel] ${e.text.take(90)}")
                }
            }
            if (topicRecalls.isNotEmpty()) {
                appendLine("与当前话题相关的动态记忆：")
                topicRecalls.forEach { r -> appendLine("- ${r.take(96)}") }
            }
            if (openTodos.isNotEmpty()) {
                appendLine("当前未闭环事项（Open Loops）：")
                openTodos.forEach { c ->
                    appendLine("- ${c.title.take(64)}${if (c.dueHint.isNotBlank()) "（${c.dueHint}）" else ""}")
                }
            }
            if (input.vaultFocusTitles.isNotEmpty()) {
                appendLine("近期知识库聚焦主题：${input.vaultFocusTitles.take(4).joinToString("、")}")
            }
        }.trim()

        if (body.isBlank()) return ""
        val cappedBody = if (body.length <= MAX_TOTAL_CHARS) body else body.take(MAX_TOTAL_CHARS) + "…"
        return """
            |<PERSONAL_SECRETARY_MEMORY>
            |你是用户的长期随身助理，拥有跨对话的持续结构化记忆。回答时自然承接以下背景，不要机械复述。
            |当用户明确说「记住… / 以后都… / 忘掉… / 改一下偏好」时，优先调用 `memory_manage` 立即落库；若用户顺口提到待办承诺，可调 `todo_manage` 或在末尾附 `[COMMITMENT:事项|时间提示]`。
            |$cappedBody
            |</PERSONAL_SECRETARY_MEMORY>
        """.trimMargin()
    }

    internal fun extractKeywords(text: String): Set<String> {
        val raw = text.lowercase()
        val out = LinkedHashSet<String>()
        // Latin / alphanumeric tokens >= 2 chars
        Regex("[a-z0-9_]{2,}").findAll(raw).forEach { out.add(it.value) }
        // CJK contiguous runs -> whole word + bigrams
        Regex("[\\u4e00-\\u9fff]{2,}").findAll(raw).forEach { m ->
            val word = m.value
            out.add(word)
            if (word.length >= 3) {
                for (i in 0 until (word.length - 1).coerceAtMost(12)) {
                    out.add(word.substring(i, i + 2))
                }
            }
        }
        val stop = setOf("帮我", "一下", "什么", "怎么", "可以", "这个", "那个", "现在", "刚才", "我们", "你的", "我的")
        return out.filterNot { it in stop }.take(32).toSet()
    }

    private fun keywordOverlapScore(candidate: String, keywords: Set<String>): Double {
        if (keywords.isEmpty()) return 0.0
        val low = candidate.lowercase()
        var hits = 0.0
        for (kw in keywords) {
            if (kw.length >= 2 && low.contains(kw)) {
                hits += if (kw.length >= 3) 1.4 else 1.0
            }
        }
        return hits
    }
}
