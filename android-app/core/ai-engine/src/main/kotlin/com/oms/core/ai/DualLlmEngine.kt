package com.oms.core.ai

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

enum class RouteIntent {
    AUTO,
    DEEP_THINKING,
    WEB_SEARCH_GROUNDED,
    BOTANICAL_VISION,
    WECHAT_ARTICLE_TRIAGE
}

data class RouteDecision(
    val provider: ProviderEndpointConfig,
    val model: String,
    val effort: ReasoningEffort,
    val useWebSearch: Boolean,
    val protocol: String // "openai_responses" | "gemini_native" | "openai_chat"
) {
    val useGeminiSearchGrounding: Boolean
        get() = useWebSearch && protocol == "gemini_native"
}

class DualLlmEngine(
    private val httpClientProvider: () -> OkHttpClient,
    @Volatile var runtimeConfig: EdgeAiRuntimeConfig = EdgeAiRuntimeConfig(),
    @Volatile var roleOverrides: Map<ModelRoleCategory, String> = emptyMap(),
    @Volatile var roleRoutes: Map<ModelRoleCategory, ModelRoleRoute> = emptyMap(),
    val quotaTracker: ProviderQuotaHealthTracker = ProviderQuotaHealthTracker(),
    private val streamRetryDelayMs: Long = 350L
) {
    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()
    private val searchTriggerRegex = Regex(
        """(今天|今日|最新|最近|今年|昨天|明天|后天|新闻|股价|汇率|天气|气温|下雨|比分|查一下|搜一下|核实|官网|发布了吗|多少钱|2026)""",
        RegexOption.IGNORE_CASE
    )

    fun resolveRoleRoute(category: ModelRoleCategory): ModelRoleRoute {
        roleRoutes[category]?.takeIf { it.primary.isNotBlank() }?.let { return it }
        val legacyPrimary = roleOverrides[category]?.trim()?.takeIf { it.isNotEmpty() }
        if (legacyPrimary != null) {
            return ModelRoleRoute(
                primary = legacyPrimary,
                fallback = category.defaultFallback?.takeIf { it != legacyPrimary }
            )
        }
        return category.defaultRoute()
    }

    private fun selectionToDecision(
        selectionKey: String,
        effort: ReasoningEffort,
        enableWebSearch: Boolean
    ): RouteDecision? {
        val raw = selectionKey.trim().takeIf { it.isNotEmpty() } ?: return null
        val providerId = raw.substringBefore(':', "").lowercase()
        val modelId = raw.substringAfter(':', raw).trim()
        if (modelId.isEmpty()) return null
        val cfg = runtimeConfig
        return when (providerId) {
            "openai" -> cfg.openai?.takeIf { it.apiKey.isNotBlank() }?.let { oai ->
                val proto = resolveOpenAiProtocol(oai, modelId)
                RouteDecision(oai, modelId, effort, enableWebSearch && proto == "openai_responses", proto)
            }
            "gemini" -> cfg.gemini?.takeIf { it.apiKey.isNotBlank() }?.let { gem ->
                RouteDecision(gem, modelId, effort, enableWebSearch, "gemini_native")
            }
            else -> null
        }
    }

    private fun resolveRouteDecisions(
        category: ModelRoleCategory,
        effort: ReasoningEffort,
        enableWebSearch: Boolean,
        requireWebSearchCapable: Boolean = false
    ): List<RouteDecision> {
        val route = resolveRoleRoute(category)
        val out = mutableListOf<RouteDecision>()
        for (sel in route.orderedSelections(quotaTracker)) {
            val dec = selectionToDecision(sel, effort, enableWebSearch) ?: continue
            if (requireWebSearchCapable && !dec.useWebSearch) continue
            out.add(dec)
        }
        return out
    }

    private fun hasExplicitRoute(category: ModelRoleCategory): Boolean =
        roleRoutes.containsKey(category) || !roleOverrides[category].isNullOrBlank()

    private fun prioritizeByQuotaHealth(candidates: List<RouteDecision>): List<RouteDecision> {
        val dedup = LinkedHashMap<String, RouteDecision>()
        for (c in candidates) {
            val key = "${c.provider.providerId.lowercase()}:${c.model}"
            if (!dedup.containsKey(key)) dedup[key] = c
        }
        val list = dedup.values.toList()
        if (list.size <= 1) return list
        val healthy = list.filterNot { quotaTracker.isInCooldown(it.provider.providerId) }
        val cooled = list.filter { quotaTracker.isInCooldown(it.provider.providerId) }
        return healthy + cooled
    }

    fun resolveCandidateChain(
        intent: RouteIntent,
        userText: String = "",
        hasImages: Boolean = false,
        forceWebSearch: Boolean = false,
        jsonMode: Boolean = false
    ): List<RouteDecision> {
        val cfg = runtimeConfig
        val oai = cfg.openai?.takeIf { it.apiKey.isNotBlank() }
        val gem = cfg.gemini?.takeIf { it.apiKey.isNotBlank() }
        val dom = cfg.domesticFallback?.takeIf { it.apiKey.isNotBlank() }
        val autoNeedsSearch = !hasImages && searchTriggerRegex.containsMatchIn(userText)
        val wantSearch = !jsonMode && (
            forceWebSearch ||
                intent == RouteIntent.WEB_SEARCH_GROUNDED ||
                (intent == RouteIntent.AUTO && autoNeedsSearch)
            )

        val candidates = mutableListOf<RouteDecision>()

        when (intent) {
            RouteIntent.BOTANICAL_VISION -> {
                candidates.addAll(resolveRouteDecisions(ModelRoleCategory.VISION_UNDERSTANDING, ReasoningEffort.MEDIUM, !jsonMode))
                if (gem != null) candidates.add(RouteDecision(gem, gem.flagshipModel.ifBlank { AiModelCatalog.GEMINI_ARGON }, ReasoningEffort.MEDIUM, !jsonMode, "gemini_native"))
                if (oai != null) {
                    val m = oai.flagshipModel.ifBlank { AiModelCatalog.OPENAI_SOL }
                    val proto = resolveOpenAiProtocol(oai, m)
                    candidates.add(RouteDecision(oai, m, ReasoningEffort.MEDIUM, !jsonMode && proto == "openai_responses", proto))
                }
            }

            RouteIntent.WECHAT_ARTICLE_TRIAGE -> {
                candidates.addAll(resolveRouteDecisions(ModelRoleCategory.WECHAT_TRIAGE, ReasoningEffort.MEDIUM, false))
                if (oai != null) {
                    val m = oai.flagshipModel.ifBlank { AiModelCatalog.OPENAI_SOL }
                    candidates.add(RouteDecision(oai, m, ReasoningEffort.MEDIUM, false, resolveOpenAiProtocol(oai, m)))
                }
                if (gem != null) candidates.add(RouteDecision(gem, gem.flagshipModel.ifBlank { AiModelCatalog.GEMINI_ARGON }, ReasoningEffort.MEDIUM, false, "gemini_native"))
                if (dom != null) candidates.add(RouteDecision(dom, dom.flagshipModel, ReasoningEffort.MEDIUM, false, "openai_chat"))
            }

            RouteIntent.DEEP_THINKING -> {
                candidates.addAll(resolveRouteDecisions(ModelRoleCategory.DEEP_REASONING, ReasoningEffort.HIGH, wantSearch))
                if (oai != null) {
                    val m = oai.reasoningModel.ifBlank { AiModelCatalog.OPENAI_ASTRA }
                    val proto = resolveOpenAiProtocol(oai, m)
                    candidates.add(RouteDecision(oai, m, ReasoningEffort.HIGH, wantSearch && proto == "openai_responses", proto))
                }
                if (gem != null) candidates.add(RouteDecision(gem, gem.flagshipModel.ifBlank { AiModelCatalog.GEMINI_ARGON }, ReasoningEffort.HIGH, wantSearch, "gemini_native"))
                if (dom != null) candidates.add(RouteDecision(dom, dom.reasoningModel.ifBlank { dom.flagshipModel }, ReasoningEffort.HIGH, false, "openai_chat"))
            }

            RouteIntent.WEB_SEARCH_GROUNDED -> {
                if (hasExplicitRoute(ModelRoleCategory.CHAT_PRIMARY)) {
                    candidates.addAll(
                        resolveRouteDecisions(
                            ModelRoleCategory.CHAT_PRIMARY,
                            ReasoningEffort.LOW,
                            !jsonMode,
                            requireWebSearchCapable = !jsonMode
                        )
                    )
                }
                if (gem != null) candidates.add(RouteDecision(gem, gem.fastModel.ifBlank { AiModelCatalog.GEMINI_FLASH }, ReasoningEffort.LOW, !jsonMode, "gemini_native"))
                if (oai != null) {
                    val m = oai.fastModel.ifBlank { AiModelCatalog.OPENAI_SOL }
                    val proto = resolveOpenAiProtocol(oai, m)
                    candidates.add(RouteDecision(oai, m, ReasoningEffort.LOW, !jsonMode && proto == "openai_responses", proto))
                }
                if (dom != null) candidates.add(RouteDecision(dom, dom.fastModel, ReasoningEffort.LOW, false, "openai_chat"))
            }

            RouteIntent.AUTO -> {
                if (hasImages) {
                    candidates.addAll(resolveRouteDecisions(ModelRoleCategory.VISION_UNDERSTANDING, ReasoningEffort.LOW, wantSearch))
                } else if (!autoNeedsSearch && !forceWebSearch) {
                    candidates.addAll(resolveRouteDecisions(ModelRoleCategory.CHAT_PRIMARY, ReasoningEffort.LOW, false))
                }
                if (wantSearch && gem != null) {
                    candidates.add(RouteDecision(gem, gem.fastModel.ifBlank { AiModelCatalog.GEMINI_FLASH }, ReasoningEffort.LOW, true, "gemini_native"))
                }
                if (oai != null) {
                    val m = oai.fastModel.ifBlank { AiModelCatalog.OPENAI_SOL }
                    val proto = resolveOpenAiProtocol(oai, m)
                    candidates.add(RouteDecision(oai, m, ReasoningEffort.LOW, wantSearch && proto == "openai_responses", proto))
                }
                if (gem != null) candidates.add(RouteDecision(gem, gem.fastModel.ifBlank { AiModelCatalog.GEMINI_FLASH }, ReasoningEffort.LOW, wantSearch, "gemini_native"))
                if (dom != null) candidates.add(RouteDecision(dom, dom.fastModel, ReasoningEffort.LOW, false, "openai_chat"))
            }
        }

        val ordered = prioritizeByQuotaHealth(candidates)
        if (ordered.isEmpty()) {
            when (intent) {
                RouteIntent.BOTANICAL_VISION -> error("未配置多模态模型密钥")
                RouteIntent.WECHAT_ARTICLE_TRIAGE -> error("未配置初筛模型密钥")
                RouteIntent.DEEP_THINKING -> error("未配置深度推理模型密钥")
                else -> error("尚未配置 OpenAI 或 Gemini API Key")
            }
        }
        return ordered
    }

    fun decideRoute(
        intent: RouteIntent,
        userText: String = "",
        hasImages: Boolean = false,
        forceWebSearch: Boolean = false
    ): RouteDecision = resolveCandidateChain(intent, userText, hasImages, forceWebSearch, jsonMode = false).first()

    private fun resolveOpenAiProtocol(p: ProviderEndpointConfig, model: String): String {
        return if (AiModelCatalog.isOpenAiResponsesModel(model) &&
            !p.baseUrl.lowercase().contains("generativelanguage.googleapis.com")
        ) "openai_responses" else "openai_chat"
    }

    suspend fun completeSync(
        intent: RouteIntent,
        developerPrompt: String,
        turns: List<LlmTurnMessage>,
        jsonMode: Boolean = false,
        forceWebSearch: Boolean = false
    ): LlmStreamEvent.Completed = withContext(Dispatchers.IO) {
        val lastUser = turns.lastOrNull()?.content.orEmpty()
        val hasImgs = turns.any { it.images.isNotEmpty() }
        val candidates = resolveCandidateChain(intent, lastUser, hasImgs, forceWebSearch, jsonMode)
        var firstError: Throwable? = null
        for (candidate in candidates) {
            try {
                val res = executeSyncDecision(candidate, developerPrompt, turns, jsonMode)
                quotaTracker.recordSuccess(candidate.provider.providerId)
                return@withContext res
            } catch (err: Throwable) {
                if (err is kotlinx.coroutines.CancellationException) throw err
                quotaTracker.recordFailure(candidate.provider.providerId, err)
                if (firstError == null) firstError = err
            }
        }
        throw (firstError ?: IOException("All configured AI providers failed"))
    }

    private fun executeSyncDecision(
        decision: RouteDecision,
        developerPrompt: String,
        turns: List<LlmTurnMessage>,
        jsonMode: Boolean
    ): LlmStreamEvent.Completed = when (decision.protocol) {
        "openai_responses" -> callOpenAiResponsesSync(decision, developerPrompt, turns, jsonMode)
        "gemini_native" -> callGeminiNativeSync(decision, developerPrompt, turns, jsonMode)
        else -> callOpenAiChatSync(decision, developerPrompt, turns, jsonMode)
    }

    fun streamTurn(
        intent: RouteIntent,
        developerPrompt: String,
        turns: List<LlmTurnMessage>,
        forceWebSearch: Boolean = false
    ): Flow<LlmStreamEvent> = flow {
        val lastUser = turns.lastOrNull()?.content.orEmpty()
        val hasImgs = turns.any { it.images.isNotEmpty() }
        val candidates = resolveCandidateChain(intent, lastUser, hasImgs, forceWebSearch, jsonMode = false)
        var lastError: Throwable? = null

        for ((idx, candidate) in candidates.withIndex()) {
            var emittedSubstantialText = false
            try {
                val emitWrapper: suspend (LlmStreamEvent) -> Unit = { ev ->
                    if (ev is LlmStreamEvent.TextDelta && ev.text.isNotEmpty()) {
                        emittedSubstantialText = true
                    }
                    emit(ev)
                }
                when (candidate.protocol) {
                    "openai_responses" -> streamOpenAiResponses(candidate, developerPrompt, turns, emitWrapper)
                    "gemini_native" -> streamGeminiNative(candidate, developerPrompt, turns, emitWrapper)
                    else -> {
                        val res = callOpenAiChatSync(candidate, developerPrompt, turns, false)
                        if (res.fullReasoning.isNotEmpty()) emit(LlmStreamEvent.ReasoningDelta(res.fullReasoning))
                        if (res.fullText.isNotEmpty()) {
                            emittedSubstantialText = true
                            emit(LlmStreamEvent.TextDelta(res.fullText))
                        }
                        emit(res)
                    }
                }
                quotaTracker.recordSuccess(candidate.provider.providerId)
                return@flow
            } catch (err: Throwable) {
                if (err is kotlinx.coroutines.CancellationException) throw err
                quotaTracker.recordFailure(candidate.provider.providerId, err)
                lastError = err
                if (emittedSubstantialText || idx == candidates.lastIndex) {
                    throw err
                }
            }
        }
        throw (lastError ?: IOException("All configured AI providers failed"))
    }.flowOn(Dispatchers.IO)

    fun buildOpenAiResponsesPayload(
        decision: RouteDecision,
        developerPrompt: String,
        turns: List<LlmTurnMessage>,
        jsonMode: Boolean,
        stream: Boolean
    ): Map<String, Any?> {
        val inputItems = ArrayList<Map<String, Any?>>(turns.size + 1)
        if (developerPrompt.isNotBlank()) {
            inputItems.add(linkedMapOf("role" to "developer", "content" to developerPrompt))
        }
        for (t in turns) {
            if (t.images.isEmpty()) {
                inputItems.add(linkedMapOf("role" to t.role, "content" to t.content))
            } else {
                val parts = ArrayList<Map<String, Any?>>()
                if (t.content.isNotBlank()) parts.add(linkedMapOf("type" to "input_text", "text" to t.content))
                for (img in t.images) {
                    parts.add(linkedMapOf("type" to "input_image", "image_url" to "data:${img.mimeType};base64,${img.base64Data}"))
                }
                inputItems.add(linkedMapOf("role" to t.role, "content" to parts))
            }
        }
        val payload = linkedMapOf<String, Any?>(
            "model" to decision.model,
            "reasoning" to linkedMapOf("effort" to decision.effort.wireValue),
            "input" to inputItems
        )
        if (decision.useWebSearch && !jsonMode) {
            payload["tools"] = listOf(linkedMapOf("type" to "web_search"))
        }
        if (jsonMode) payload["text"] = linkedMapOf("format" to linkedMapOf("type" to "json_object"))
        if (stream) payload["stream"] = true
        return payload
    }

    fun extractOpenAiResponsesOutput(parsed: Map<String, Any?>): Pair<String, String> {
        val (t, r, _) = extractOpenAiResponsesOutputWithSources(parsed)
        return t to r
    }

    @Suppress("UNCHECKED_CAST")
    fun extractOpenAiResponsesOutputWithSources(parsed: Map<String, Any?>): Triple<String, String, List<GroundingSource>> {
        val topOutputText = parsed["output_text"]?.toString().orEmpty()
        val textSb = StringBuilder()
        val reasoningSb = StringBuilder()
        val sources = ArrayList<GroundingSource>()
        val seenUris = HashSet<String>()
        val outputArr = parsed["output"] as? List<*> ?: emptyList<Any?>()
        for (item in outputArr) {
            val m = item as? Map<String, Any?> ?: continue
            when (m["type"]?.toString()) {
                "reasoning" -> {
                    val summaryArr = m["summary"] as? List<*> ?: emptyList<Any?>()
                    for (s in summaryArr) {
                        val st = (s as? Map<String, Any?>)?.get("text")?.toString().orEmpty()
                        if (st.isNotEmpty()) {
                            if (reasoningSb.isNotEmpty()) reasoningSb.append('\n')
                            reasoningSb.append(st)
                        }
                    }
                }
                "message" -> {
                    val contentArr = m["content"] as? List<*> ?: emptyList<Any?>()
                    for (c in contentArr) {
                        val cm = c as? Map<String, Any?> ?: continue
                        val ct = cm["type"]?.toString()
                        if (ct == "output_text" || ct == "text") {
                            textSb.append(cm["text"]?.toString().orEmpty())
                            val annArr = cm["annotations"] as? List<*> ?: emptyList<Any?>()
                            for (ann in annArr) {
                                val am = ann as? Map<String, Any?> ?: continue
                                if (am["type"]?.toString() == "url_citation") {
                                    val uri = am["url"]?.toString()?.trim().orEmpty()
                                    val title = am["title"]?.toString()?.trim().orEmpty().ifBlank { uri }
                                    if (uri.isNotEmpty() && seenUris.add(uri)) {
                                        sources.add(GroundingSource(title, uri))
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        return Triple(if (textSb.isNotEmpty()) textSb.toString() else topOutputText, reasoningSb.toString(), sources)
    }

    private fun callOpenAiResponsesSync(
        decision: RouteDecision,
        developerPrompt: String,
        turns: List<LlmTurnMessage>,
        jsonMode: Boolean
    ): LlmStreamEvent.Completed {
        val url = "${decision.provider.baseUrl.trimEnd('/')}/responses"
        val body = MiniJson.stringify(buildOpenAiResponsesPayload(decision, developerPrompt, turns, jsonMode, false))
        val req = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer ${decision.provider.apiKey}")
            .header("Content-Type", "application/json")
            .post(body.toRequestBody(jsonMediaType))
            .build()
        httpClientProvider().newCall(req).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) throw IOException("OpenAI Responses HTTP ${resp.code} (${decision.model}): ${raw.take(280)}")
            val (text, reasoning, sources) = extractOpenAiResponsesOutputWithSources(MiniJson.parseObject(raw))
            if (text.isBlank()) throw IOException("Empty output_text from OpenAI Responses (${decision.model})")
            val modelLabel = if (decision.useWebSearch || sources.isNotEmpty()) "${decision.model} + Search" else decision.model
            return LlmStreamEvent.Completed(text.trim(), reasoning.trim(), modelLabel, sources)
        }
    }

    @Suppress("UNCHECKED_CAST")
    private suspend fun streamOpenAiResponses(
        decision: RouteDecision,
        developerPrompt: String,
        turns: List<LlmTurnMessage>,
        emitEvent: suspend (LlmStreamEvent) -> Unit
    ) {
        val url = "${decision.provider.baseUrl.trimEnd('/')}/responses"
        val body = MiniJson.stringify(buildOpenAiResponsesPayload(decision, developerPrompt, turns, false, true))
        val req = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer ${decision.provider.apiKey}")
            .header("Accept", "text/event-stream")
            .header("Content-Type", "application/json")
            .post(body.toRequestBody(jsonMediaType))
            .build()

        val textAcc = StringBuilder()
        val reasoningAcc = StringBuilder()
        val allSources = LinkedHashMap<String, GroundingSource>()
        var forceHttp11 = false
        for (attempt in 0..1) {
            textAcc.clear()
            reasoningAcc.clear()
            allSources.clear()
            var sawTerminalFinish = false
            try {
                val client = SseStreamResilience.resolveClientForAttempt(httpClientProvider(), forceHttp11)
                client.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) throw IOException("OpenAI SSE HTTP ${resp.code}: ${resp.body?.string()?.take(240)}")
                    val source = resp.body?.source() ?: throw IOException("Missing SSE body")
                    try {
                        while (!source.exhausted()) {
                            val line = source.readUtf8Line() ?: break
                            if (!line.startsWith("data:")) continue
                            val dataStr = line.substring(5).trim()
                            if (dataStr.isEmpty()) continue
                            if (dataStr == "[DONE]") {
                                sawTerminalFinish = true
                                break
                            }
                            val evt = runCatching { MiniJson.parseObject(dataStr) }.getOrNull() ?: continue
                            when (evt["type"]?.toString()) {
                                "response.output_text.delta" -> {
                                    val delta = evt["delta"]?.toString().orEmpty()
                                    if (delta.isNotEmpty()) { textAcc.append(delta); emitEvent(LlmStreamEvent.TextDelta(delta)) }
                                }
                                "response.reasoning_summary_text.delta", "response.reasoning.delta" -> {
                                    val delta = evt["delta"]?.toString().orEmpty()
                                    if (delta.isNotEmpty()) { reasoningAcc.append(delta); emitEvent(LlmStreamEvent.ReasoningDelta(delta)) }
                                }
                                "response.output_text.annotation.added" -> {
                                    val ann = evt["annotation"] as? Map<String, Any?>
                                    if (ann?.get("type")?.toString() == "url_citation") {
                                        val uri = ann["url"]?.toString()?.trim().orEmpty()
                                        val title = ann["title"]?.toString()?.trim().orEmpty().ifBlank { uri }
                                        if (uri.isNotEmpty()) {
                                            allSources[uri] = GroundingSource(title, uri)
                                            emitEvent(LlmStreamEvent.Grounding(allSources.values.toList(), emptyList()))
                                        }
                                    }
                                }
                                "response.completed" -> {
                                    sawTerminalFinish = true
                                    val rObj = evt["response"] as? Map<String, Any?>
                                    if (rObj != null) {
                                        val (t, r, srcs) = extractOpenAiResponsesOutputWithSources(rObj)
                                        if (textAcc.isEmpty() && t.isNotEmpty()) {
                                            textAcc.append(t)
                                            emitEvent(LlmStreamEvent.TextDelta(t))
                                        }
                                        if (r.isNotEmpty() && reasoningAcc.isEmpty()) reasoningAcc.append(r)
                                        if (srcs.isNotEmpty()) {
                                            srcs.forEach { allSources[it.uri] = it }
                                            emitEvent(LlmStreamEvent.Grounding(allSources.values.toList(), emptyList()))
                                        }
                                    }
                                }
                            }
                        }
                    } catch (ioe: IOException) {
                        if (!(sawTerminalFinish && textAcc.isNotEmpty())) {
                            throw ioe
                        }
                    }
                }
                break
            } catch (err: Throwable) {
                if (err is CancellationException) throw err
                if (attempt == 0 && textAcc.isEmpty() && SseStreamResilience.isRetryableStreamError(err)) {
                    forceHttp11 = forceHttp11 || SseStreamResilience.isHttp2StreamError(err)
                    if (streamRetryDelayMs > 0L) delay(streamRetryDelayMs)
                    continue
                }
                throw err
            }
        }
        val srcList = allSources.values.toList()
        val modelLabel = if (decision.useWebSearch || srcList.isNotEmpty()) "${decision.model} + Search" else decision.model
        emitEvent(LlmStreamEvent.Completed(textAcc.toString().trim(), reasoningAcc.toString().trim(), modelLabel, srcList))
    }

    private fun buildGeminiPayload(
        decision: RouteDecision,
        developerPrompt: String,
        turns: List<LlmTurnMessage>,
        jsonMode: Boolean
    ): Map<String, Any?> {
        val contents = turns.map { t ->
            val parts = ArrayList<Map<String, Any?>>()
            if (t.content.isNotBlank()) parts.add(linkedMapOf("text" to t.content))
            for (img in t.images) {
                parts.add(linkedMapOf("inlineData" to linkedMapOf("mimeType" to img.mimeType, "data" to img.base64Data)))
            }
            linkedMapOf("role" to if (t.role == "assistant") "model" else "user", "parts" to parts)
        }
        val genCfg = linkedMapOf<String, Any?>("temperature" to if (jsonMode) 0.2 else 0.4)
        if (jsonMode) genCfg["responseMimeType"] = "application/json"
        val root = linkedMapOf<String, Any?>("contents" to contents, "generationConfig" to genCfg)
        if (developerPrompt.isNotBlank()) {
            root["systemInstruction"] = linkedMapOf("parts" to listOf(linkedMapOf("text" to developerPrompt)))
        }
        if (decision.useGeminiSearchGrounding && !jsonMode) {
            root["tools"] = listOf(linkedMapOf("google_search" to emptyMap<String, Any>()))
        }
        return root
    }

    @Suppress("UNCHECKED_CAST")
    private fun extractGeminiCandidate(parsed: Map<String, Any?>): Triple<String, String, List<GroundingSource>> {
        val first = (parsed["candidates"] as? List<*>)?.firstOrNull() as? Map<String, Any?> ?: return Triple("", "", emptyList())
        val parts = (first["content"] as? Map<String, Any?>)?.get("parts") as? List<*> ?: emptyList<Any?>()
        val textSb = StringBuilder()
        val thoughtSb = StringBuilder()
        for (p in parts) {
            val pm = p as? Map<String, Any?> ?: continue
            val t = pm["text"]?.toString().orEmpty()
            if (pm["thought"] == true) thoughtSb.append(t) else textSb.append(t)
        }
        val sources = ArrayList<GroundingSource>()
        val seen = HashSet<String>()
        val chunks = (first["groundingMetadata"] as? Map<String, Any?>)?.get("groundingChunks") as? List<*> ?: emptyList<Any?>()
        for (ch in chunks) {
            val web = (ch as? Map<String, Any?>)?.get("web") as? Map<String, Any?> ?: continue
            val title = web["title"]?.toString()?.trim().orEmpty()
            val uri = web["uri"]?.toString()?.trim().orEmpty()
            if (title.isNotEmpty() && uri.isNotEmpty() && seen.add(uri)) sources.add(GroundingSource(title, uri))
        }
        return Triple(textSb.toString(), thoughtSb.toString(), sources)
    }

    private fun callGeminiNativeSync(
        decision: RouteDecision,
        developerPrompt: String,
        turns: List<LlmTurnMessage>,
        jsonMode: Boolean
    ): LlmStreamEvent.Completed {
        val base = decision.provider.baseUrl.trimEnd('/').removeSuffix("/openai")
        val cleanModel = decision.model.removePrefix("models/")
        val req = Request.Builder()
            .url("$base/models/$cleanModel:generateContent")
            .header("x-goog-api-key", decision.provider.apiKey)
            .header("Content-Type", "application/json")
            .post(MiniJson.stringify(buildGeminiPayload(decision, developerPrompt, turns, jsonMode)).toRequestBody(jsonMediaType))
            .build()
        httpClientProvider().newCall(req).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) throw IOException("Gemini HTTP ${resp.code} ($cleanModel): ${raw.take(280)}")
            val (text, thoughts, sources) = extractGeminiCandidate(MiniJson.parseObject(raw))
            if (text.isBlank()) throw IOException("Empty Gemini response ($cleanModel)")
            return LlmStreamEvent.Completed(text.trim(), thoughts.trim(), if (sources.isNotEmpty()) "$cleanModel + Search" else cleanModel, sources)
        }
    }

    private suspend fun streamGeminiNative(
        decision: RouteDecision,
        developerPrompt: String,
        turns: List<LlmTurnMessage>,
        emitEvent: suspend (LlmStreamEvent) -> Unit
    ) {
        val base = decision.provider.baseUrl.trimEnd('/').removeSuffix("/openai")
        val cleanModel = decision.model.removePrefix("models/")
        val req = Request.Builder()
            .url("$base/models/$cleanModel:streamGenerateContent?alt=sse")
            .header("x-goog-api-key", decision.provider.apiKey)
            .header("Accept", "text/event-stream")
            .header("Content-Type", "application/json")
            .post(MiniJson.stringify(buildGeminiPayload(decision, developerPrompt, turns, false)).toRequestBody(jsonMediaType))
            .build()
        val textAcc = StringBuilder()
        val thoughtAcc = StringBuilder()
        val allSources = LinkedHashMap<String, GroundingSource>()
        var forceHttp11 = false
        for (attempt in 0..1) {
            textAcc.clear()
            thoughtAcc.clear()
            allSources.clear()
            var sawTerminalFinish = false
            try {
                val client = SseStreamResilience.resolveClientForAttempt(httpClientProvider(), forceHttp11)
                client.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) throw IOException("Gemini SSE HTTP ${resp.code}: ${resp.body?.string()?.take(240)}")
                    val source = resp.body?.source() ?: throw IOException("Missing SSE body")
                    try {
                        while (!source.exhausted()) {
                            val line = source.readUtf8Line() ?: break
                            if (!line.startsWith("data:")) continue
                            val dataStr = line.substring(5).trim()
                            if (dataStr.isEmpty()) continue
                            if (dataStr == "[DONE]") {
                                sawTerminalFinish = true
                                break
                            }
                            val evt = runCatching { MiniJson.parseObject(dataStr) }.getOrNull() ?: continue
                            if (SseStreamResilience.hasGeminiTerminalFinishReason(evt)) {
                                sawTerminalFinish = true
                            }
                            val (tDelta, rDelta, sources) = extractGeminiCandidate(evt)
                            if (rDelta.isNotEmpty()) { thoughtAcc.append(rDelta); emitEvent(LlmStreamEvent.ReasoningDelta(rDelta)) }
                            if (tDelta.isNotEmpty()) { textAcc.append(tDelta); emitEvent(LlmStreamEvent.TextDelta(tDelta)) }
                            if (sources.isNotEmpty()) {
                                sources.forEach { allSources[it.uri] = it }
                                emitEvent(LlmStreamEvent.Grounding(allSources.values.toList(), emptyList()))
                            }
                        }
                    } catch (ioe: IOException) {
                        if (!(sawTerminalFinish && textAcc.isNotEmpty())) {
                            throw ioe
                        }
                    }
                }
                break
            } catch (err: Throwable) {
                if (err is CancellationException) throw err
                if (attempt == 0 && textAcc.isEmpty() && SseStreamResilience.isRetryableStreamError(err)) {
                    forceHttp11 = forceHttp11 || SseStreamResilience.isHttp2StreamError(err)
                    if (streamRetryDelayMs > 0L) delay(streamRetryDelayMs)
                    continue
                }
                throw err
            }
        }
        val srcList = allSources.values.toList()
        emitEvent(LlmStreamEvent.Completed(textAcc.toString().trim(), thoughtAcc.toString().trim(), if (srcList.isNotEmpty()) "$cleanModel + Search" else cleanModel, srcList))
    }

    @Suppress("UNCHECKED_CAST")
    private fun callOpenAiChatSync(
        decision: RouteDecision,
        developerPrompt: String,
        turns: List<LlmTurnMessage>,
        jsonMode: Boolean
    ): LlmStreamEvent.Completed {
        val url = "${decision.provider.baseUrl.trimEnd('/')}/chat/completions"
        val messages = ArrayList<Map<String, Any?>>(turns.size + 1)
        if (developerPrompt.isNotBlank()) messages.add(linkedMapOf("role" to "system", "content" to developerPrompt))
        for (t in turns) messages.add(linkedMapOf("role" to t.role, "content" to t.content))
        val payload = linkedMapOf<String, Any?>("model" to decision.model, "temperature" to 0.2, "messages" to messages)
        if (jsonMode) payload["response_format"] = linkedMapOf("type" to "json_object")
        val req = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer ${decision.provider.apiKey}")
            .header("Content-Type", "application/json")
            .post(MiniJson.stringify(payload).toRequestBody(jsonMediaType))
            .build()
        httpClientProvider().newCall(req).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) throw IOException("ChatCompletions HTTP ${resp.code}: ${raw.take(240)}")
            val parsed = MiniJson.parseObject(raw)
            val msg = ((parsed["choices"] as? List<*>)?.firstOrNull() as? Map<String, Any?>)?.get("message") as? Map<String, Any?>
            val content = msg?.get("content")?.toString().orEmpty()
            val reasoning = msg?.get("reasoning_content")?.toString().orEmpty()
            if (content.isBlank()) throw IOException("Empty ChatCompletions content")
            return LlmStreamEvent.Completed(content.trim(), reasoning.trim(), decision.model)
        }
    }

    @Suppress("UNCHECKED_CAST")
    suspend fun fetchAvailableModels(provider: ProviderEndpointConfig): List<String> = withContext(Dispatchers.IO) {
        val req = Request.Builder()
            .url("${provider.baseUrl.trimEnd('/')}/models")
            .header("Authorization", "Bearer ${provider.apiKey}")
            .get().build()
        httpClientProvider().newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return@withContext emptyList()
            val data = MiniJson.parseObject(resp.body?.string().orEmpty())["data"] as? List<*> ?: return@withContext emptyList()
            data.mapNotNull { (it as? Map<String, Any?>)?.get("id")?.toString()?.removePrefix("models/") }
        }
    }
}
