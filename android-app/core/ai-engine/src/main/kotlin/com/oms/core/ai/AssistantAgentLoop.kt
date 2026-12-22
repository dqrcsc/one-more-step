package com.oms.core.ai

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.withTimeout
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.UUID

data class AssistantToolSpec(
    val name: String,
    val description: String,
    val parametersSchema: Map<String, Any?>
)

data class AssistantToolInvocation(
    val callId: String,
    val name: String,
    val arguments: Map<String, Any?>
)

data class AssistantToolExecutionResult(
    val callId: String,
    val name: String,
    val outputJson: String,
    val stepBadge: String
)

sealed class AssistantLoopEvent {
    data class ToolStepStarted(val stepIndex: Int, val toolName: String, val hint: String) : AssistantLoopEvent()
    data class ToolStepCompleted(val stepIndex: Int, val toolName: String, val badge: String) : AssistantLoopEvent()
    data class StreamRetryReset(val hint: String, val clearReasoning: Boolean = false) : AssistantLoopEvent()
    data class TextDelta(val text: String) : AssistantLoopEvent()
    data class ReasoningDelta(val text: String) : AssistantLoopEvent()
    data class Grounding(val sources: List<GroundingSource>) : AssistantLoopEvent()
    data class Completed(
        val fullText: String,
        val fullReasoning: String,
        val modelUsed: String,
        val sources: List<GroundingSource> = emptyList(),
        val executedBadges: List<String> = emptyList()
    ) : AssistantLoopEvent()
}

/**
 * Native Multi-Step ReAct Function-Calling Agent Loop (`v4.0` Chief-of-Staff Core).
 *
 * Supports:
 * 1. OpenAI `/v1/responses` (`function` tools + `function_call` / `function_call_output` + SSE/JSON)
 * 2. Google Gemini `/v1beta/models/{model}:streamGenerateContent` (`functionDeclarations` + `thoughtSignature` preservation)
 * 3. OpenAI `/v1/chat/completions` (`tools` + `tool_calls` fallback)
 */
class AssistantAgentLoop(
    private val httpClientProvider: () -> OkHttpClient,
    private val llmEngine: DualLlmEngine,
    private val maxSteps: Int = 6,
    private val singleToolTimeoutMs: Long = 45_000L,
    private val streamRetryDelayMs: Long = 350L
) {
    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    fun runTurn(
        intent: RouteIntent,
        developerPrompt: String,
        turns: List<LlmTurnMessage>,
        tools: List<AssistantToolSpec>,
        forceWebSearch: Boolean = false,
        toolExecutor: suspend (AssistantToolInvocation) -> AssistantToolExecutionResult
    ): Flow<AssistantLoopEvent> = flow {
        val lastUser = turns.lastOrNull()?.content.orEmpty()
        val hasImgs = turns.any { it.images.isNotEmpty() }
        val candidates = llmEngine.resolveCandidateChain(intent, lastUser, hasImgs, forceWebSearch, jsonMode = false)
        var lastError: Throwable? = null

        for ((idx, candidate) in candidates.withIndex()) {
            var anyToolStarted = false
            var emittedText = false
            try {
                val emitWrapper: suspend (AssistantLoopEvent) -> Unit = { ev ->
                    when (ev) {
                        is AssistantLoopEvent.ToolStepStarted -> anyToolStarted = true
                        is AssistantLoopEvent.TextDelta -> if (ev.text.isNotEmpty()) emittedText = true
                        is AssistantLoopEvent.StreamRetryReset -> emittedText = false
                        else -> Unit
                    }
                    emit(ev)
                }
                when (candidate.protocol) {
                    "openai_responses" -> runOpenAiResponsesLoop(candidate, developerPrompt, turns, tools, toolExecutor, emitWrapper)
                    "gemini_native" -> runGeminiNativeLoop(candidate, developerPrompt, turns, tools, toolExecutor, emitWrapper)
                    else -> runOpenAiChatLoop(candidate, developerPrompt, turns, tools, toolExecutor, emitWrapper)
                }
                llmEngine.quotaTracker.recordSuccess(candidate.provider.providerId)
                return@flow
            } catch (err: Throwable) {
                if (err is CancellationException) throw err
                llmEngine.quotaTracker.recordFailure(candidate.provider.providerId, err)
                lastError = err
                val canFailover = !anyToolStarted &&
                    idx < candidates.lastIndex &&
                    (!emittedText || SseStreamResilience.isRetryableStreamError(err))
                if (!canFailover) {
                    throw err
                }
                if (emittedText) {
                    emit(
                        AssistantLoopEvent.StreamRetryReset(
                            hint = "📡 节点流中断，正在切换备用模型继续…",
                            clearReasoning = true
                        )
                    )
                }
            }
        }
        throw (lastError ?: IOException("All configured AI providers failed"))
    }.flowOn(Dispatchers.IO)

    private suspend fun executeToolSafely(
        stepIdx: Int,
        inv: AssistantToolInvocation,
        emitEvent: suspend (AssistantLoopEvent) -> Unit,
        toolExecutor: suspend (AssistantToolInvocation) -> AssistantToolExecutionResult
    ): AssistantToolExecutionResult {
        emitEvent(AssistantLoopEvent.ToolStepStarted(stepIdx, inv.name, humanizeToolStartHint(inv.name)))
        val res = try {
            withTimeout(singleToolTimeoutMs) {
                toolExecutor(inv)
            }
        } catch (ce: CancellationException) {
            throw ce
        } catch (err: Throwable) {
            AssistantToolExecutionResult(
                callId = inv.callId,
                name = inv.name,
                outputJson = MiniJson.stringify(linkedMapOf("ok" to false, "error" to (err.message ?: "tool failed"))),
                stepBadge = "${inv.name} 执行异常"
            )
        }
        emitEvent(AssistantLoopEvent.ToolStepCompleted(stepIdx, inv.name, res.stepBadge))
        return res
    }

    private fun humanizeToolStartHint(toolName: String): String = when (toolName) {
        "calendar_query" -> "正在核查手机真实日程…"
        "calendar_add" -> "正在检测冲突并编排日程…"
        "alarm_set" -> "正在设定系统闹钟…"
        "todo_manage" -> "正在同步待办事项…"
        "vault_and_chisu_search" -> "正在检索个人知识库与尺素…"
        "mac_list_workspaces" -> "正在获取家里 Mac 工作区与会话…"
        "mac_agent_dispatch" -> "正在向家里 Mac 派发智能体任务…"
        "mac_agent_inspect_diff" -> "正在拉取远程任务状态与代码 Diff…"
        "mac_device_control" -> "正在操控家里 Mac 设备…"
        "assistant_watch_task" -> "正在开启后台完工盯办…"
        "phone_launch_app" -> "正在唤起手机应用…"
        "phone_call_contact" -> "正在核对联系人呼叫信息…"
        "phone_navigate_map" -> "正在发起地图导航…"
        "studio_plan_video" -> "🎬 AI 导演正在拆解多镜头分镜与角色定妆…"
        "studio_plan_song" -> "🎵 AI 制作人正在编排分段歌词与曲风配器…"
        "chief_schedule_manage" -> "正在同步 Mac 个人定时与盯办计划…"
        "chief_heartbeat_run" -> "正在执行跨通道主动参谋巡检…"
        "chief_commitment_action" -> "正在更新个人未闭环承诺状态…"
        "chief_journal_done" -> "正在同步日历手账闭环状态…"
        "mac_skill_search" -> "正在按需检索 Mac Skills 与 MCP 能力目录…"
        "mac_skill_invoke" -> "正在通过 Mac 网关调用目标能力…"
        "chief_workflow_manage" -> "正在推进 Mac 持久化多步工作流…"
        else -> "正在执行助理工具 $toolName…"
    }

    @Suppress("UNCHECKED_CAST")
    private suspend fun runOpenAiResponsesLoop(
        decision: RouteDecision,
        developerPrompt: String,
        turns: List<LlmTurnMessage>,
        tools: List<AssistantToolSpec>,
        toolExecutor: suspend (AssistantToolInvocation) -> AssistantToolExecutionResult,
        emitEvent: suspend (AssistantLoopEvent) -> Unit
    ) {
        val url = "${decision.provider.baseUrl.trimEnd('/')}/responses"
        val inputItems = ArrayList<Map<String, Any?>>()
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

        val wireTools = ArrayList<Map<String, Any?>>()
        if (decision.useWebSearch) {
            wireTools.add(linkedMapOf("type" to "web_search"))
        }
        for (spec in tools) {
            wireTools.add(
                linkedMapOf(
                    "type" to "function",
                    "name" to spec.name,
                    "description" to spec.description,
                    "parameters" to spec.parametersSchema
                )
            )
        }

        val executedBadges = ArrayList<String>()
        val accumulatedReasoning = StringBuilder()
        val allSources = LinkedHashMap<String, GroundingSource>()
        var preferHttp11 = false

        for (stepIdx in 0 until maxSteps) {
            val allowToolsThisStep = tools.isNotEmpty() && stepIdx < maxSteps - 1
            val payload = linkedMapOf<String, Any?>(
                "model" to decision.model,
                "reasoning" to linkedMapOf("effort" to decision.effort.wireValue),
                "input" to inputItems,
                "stream" to true
            )
            if (allowToolsThisStep && wireTools.isNotEmpty()) {
                payload["tools"] = wireTools
            } else if (decision.useWebSearch) {
                payload["tools"] = listOf(linkedMapOf("type" to "web_search"))
            }

            val req = Request.Builder()
                .url(url)
                .header("Authorization", "Bearer ${decision.provider.apiKey}")
                .header("Accept", "text/event-stream, application/json")
                .header("Content-Type", "application/json")
                .post(MiniJson.stringify(payload).toRequestBody(jsonMediaType))
                .build()

            val stepText = StringBuilder()
            val echoedOutputItems = ArrayList<Map<String, Any?>>()
            val pendingCalls = ArrayList<AssistantToolInvocation>()
            val reasoningLenBeforeStep = accumulatedReasoning.length
            val sourcesBeforeStep = LinkedHashMap(allSources)

            for (attempt in 0..1) {
                stepText.clear()
                echoedOutputItems.clear()
                pendingCalls.clear()
                accumulatedReasoning.setLength(reasoningLenBeforeStep)
                allSources.clear()
                allSources.putAll(sourcesBeforeStep)
                var sawTerminalFinish = false

                try {
                    val client = SseStreamResilience.resolveClientForAttempt(httpClientProvider(), preferHttp11)
                    client.newCall(req).execute().use { resp ->
                        if (!resp.isSuccessful) {
                            throw IOException("OpenAI Responses HTTP ${resp.code} (${decision.model}): ${resp.body?.string()?.take(240)}")
                        }
                        val contentType = resp.header("Content-Type").orEmpty().lowercase()
                        if (contentType.contains("text/event-stream")) {
                            val source = resp.body?.source() ?: throw IOException("Missing SSE body")
                            val seenCallIds = HashSet<String>()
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
                                            if (delta.isNotEmpty()) {
                                                stepText.append(delta)
                                                emitEvent(AssistantLoopEvent.TextDelta(delta))
                                            }
                                        }
                                        "response.reasoning_summary_text.delta", "response.reasoning.delta" -> {
                                            val delta = evt["delta"]?.toString().orEmpty()
                                            if (delta.isNotEmpty()) {
                                                accumulatedReasoning.append(delta)
                                                emitEvent(AssistantLoopEvent.ReasoningDelta(delta))
                                            }
                                        }
                                        "response.output_text.annotation.added" -> {
                                            val ann = evt["annotation"] as? Map<String, Any?>
                                            if (ann?.get("type")?.toString() == "url_citation") {
                                                val uri = ann["url"]?.toString()?.trim().orEmpty()
                                                val title = ann["title"]?.toString()?.trim().orEmpty().ifBlank { uri }
                                                if (uri.isNotEmpty()) {
                                                    allSources[uri] = GroundingSource(title, uri)
                                                    emitEvent(AssistantLoopEvent.Grounding(allSources.values.toList()))
                                                }
                                            }
                                        }
                                        "response.output_item.done" -> {
                                            val item = evt["item"] as? Map<String, Any?> ?: continue
                                            val itemType = item["type"]?.toString()
                                            if (itemType == "reasoning") {
                                                echoedOutputItems.add(item)
                                            } else if (itemType == "function_call") {
                                                val callId = item["call_id"]?.toString().orEmpty().ifBlank { "call_${UUID.randomUUID()}" }
                                                if (seenCallIds.add(callId)) {
                                                    echoedOutputItems.add(item)
                                                    val fnName = item["name"]?.toString().orEmpty()
                                                    val argsStr = item["arguments"]?.toString().orEmpty()
                                                    val argsMap = runCatching { MiniJson.parseObject(argsStr) }.getOrDefault(emptyMap())
                                                    if (fnName.isNotBlank()) {
                                                        pendingCalls.add(AssistantToolInvocation(callId, fnName, argsMap))
                                                    }
                                                }
                                            }
                                        }
                                        "response.completed" -> {
                                            sawTerminalFinish = true
                                            val rObj = evt["response"] as? Map<String, Any?> ?: continue
                                            val (t, r, srcs) = llmEngine.extractOpenAiResponsesOutputWithSources(rObj)
                                            if (stepText.isEmpty() && t.isNotEmpty()) {
                                                stepText.append(t)
                                                emitEvent(AssistantLoopEvent.TextDelta(t))
                                            }
                                            if (r.isNotEmpty() && accumulatedReasoning.isEmpty()) {
                                                accumulatedReasoning.append(r)
                                            }
                                            srcs.forEach { allSources[it.uri] = it }
                                            val outArr = rObj["output"] as? List<*> ?: emptyList<Any?>()
                                            for (rawIt in outArr) {
                                                val om = rawIt as? Map<String, Any?> ?: continue
                                                if (om["type"]?.toString() == "function_call") {
                                                    val callId = om["call_id"]?.toString().orEmpty().ifBlank { "call_${UUID.randomUUID()}" }
                                                    if (seenCallIds.add(callId)) {
                                                        echoedOutputItems.add(om)
                                                        val fnName = om["name"]?.toString().orEmpty()
                                                        val argsMap = runCatching {
                                                            MiniJson.parseObject(om["arguments"]?.toString().orEmpty())
                                                        }.getOrDefault(emptyMap())
                                                        if (fnName.isNotBlank()) {
                                                            pendingCalls.add(AssistantToolInvocation(callId, fnName, argsMap))
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            } catch (ioe: IOException) {
                                if (!(sawTerminalFinish && (stepText.isNotEmpty() || pendingCalls.isNotEmpty()))) {
                                    throw ioe
                                }
                            }
                        } else {
                            val raw = resp.body?.string().orEmpty()
                            val parsed = MiniJson.parseObject(raw)
                            val (t, r, srcs) = llmEngine.extractOpenAiResponsesOutputWithSources(parsed)
                            if (r.isNotEmpty()) accumulatedReasoning.append(r)
                            srcs.forEach { allSources[it.uri] = it }
                            val outArr = parsed["output"] as? List<*> ?: emptyList<Any?>()
                            for (rawIt in outArr) {
                                val om = rawIt as? Map<String, Any?> ?: continue
                                val itType = om["type"]?.toString()
                                if (itType == "reasoning") {
                                    echoedOutputItems.add(om)
                                } else if (itType == "function_call") {
                                    echoedOutputItems.add(om)
                                    val callId = om["call_id"]?.toString().orEmpty().ifBlank { "call_${UUID.randomUUID()}" }
                                    val fnName = om["name"]?.toString().orEmpty()
                                    val argsMap = runCatching {
                                        MiniJson.parseObject(om["arguments"]?.toString().orEmpty())
                                    }.getOrDefault(emptyMap())
                                    if (fnName.isNotBlank()) {
                                        pendingCalls.add(AssistantToolInvocation(callId, fnName, argsMap))
                                    }
                                }
                            }
                            if (pendingCalls.isEmpty() && t.isNotEmpty()) {
                                stepText.append(t)
                                emitEvent(AssistantLoopEvent.TextDelta(t))
                            }
                        }
                    }
                    break
                } catch (err: Throwable) {
                    if (err is CancellationException) throw err
                    if (attempt == 0 && SseStreamResilience.isRetryableStreamError(err)) {
                        val hadVisibleOutput = stepText.isNotEmpty()
                        val hadNewReasoning = accumulatedReasoning.length > reasoningLenBeforeStep
                        if (hadVisibleOutput || (stepIdx == 0 && hadNewReasoning)) {
                            emitEvent(
                                AssistantLoopEvent.StreamRetryReset(
                                    hint = "📡 流连接重置，正在自动重连…",
                                    clearReasoning = stepIdx == 0 && hadNewReasoning
                                )
                            )
                        }
                        preferHttp11 = preferHttp11 || SseStreamResilience.isHttp2StreamError(err)
                        if (streamRetryDelayMs > 0L) delay(streamRetryDelayMs)
                        continue
                    }
                    throw err
                }
            }

            if (pendingCalls.isEmpty()) {
                val srcList = allSources.values.toList()
                val modelLabel = if (decision.useWebSearch || srcList.isNotEmpty()) "${decision.model} + Search" else decision.model
                emitEvent(
                    AssistantLoopEvent.Completed(
                        fullText = stepText.toString().trim(),
                        fullReasoning = accumulatedReasoning.toString().trim(),
                        modelUsed = modelLabel,
                        sources = srcList,
                        executedBadges = executedBadges.toList()
                    )
                )
                return
            }

            inputItems.addAll(echoedOutputItems)
            for (inv in pendingCalls) {
                val execRes = executeToolSafely(stepIdx + 1, inv, emitEvent, toolExecutor)
                executedBadges.add(execRes.stepBadge)
                inputItems.add(
                    linkedMapOf(
                        "type" to "function_call_output",
                        "call_id" to execRes.callId,
                        "output" to execRes.outputJson
                    )
                )
            }
        }
    }

    @Suppress("UNCHECKED_CAST")
    private suspend fun runGeminiNativeLoop(
        decision: RouteDecision,
        developerPrompt: String,
        turns: List<LlmTurnMessage>,
        tools: List<AssistantToolSpec>,
        toolExecutor: suspend (AssistantToolInvocation) -> AssistantToolExecutionResult,
        emitEvent: suspend (AssistantLoopEvent) -> Unit
    ) {
        val base = decision.provider.baseUrl.trimEnd('/').removeSuffix("/openai")
        val cleanModel = decision.model.removePrefix("models/")
        val contents = ArrayList<Map<String, Any?>>()
        for (t in turns) {
            val parts = ArrayList<Map<String, Any?>>()
            if (t.content.isNotBlank()) parts.add(linkedMapOf("text" to t.content))
            for (img in t.images) {
                parts.add(linkedMapOf("inlineData" to linkedMapOf("mimeType" to img.mimeType, "data" to img.base64Data)))
            }
            contents.add(linkedMapOf("role" to if (t.role == "assistant") "model" else "user", "parts" to parts))
        }

        val fnDecls = tools.map { spec ->
            linkedMapOf(
                "name" to spec.name,
                "description" to spec.description,
                "parameters" to spec.parametersSchema
            )
        }

        val executedBadges = ArrayList<String>()
        val accumulatedThought = StringBuilder()
        val allSources = LinkedHashMap<String, GroundingSource>()
        var preferHttp11 = false

        for (stepIdx in 0 until maxSteps) {
            val allowToolsThisStep = fnDecls.isNotEmpty() && stepIdx < maxSteps - 1
            val root = linkedMapOf<String, Any?>(
                "contents" to contents,
                "generationConfig" to linkedMapOf("temperature" to 0.35)
            )
            if (developerPrompt.isNotBlank()) {
                root["systemInstruction"] = linkedMapOf("parts" to listOf(linkedMapOf("text" to developerPrompt)))
            }
            val toolsBlock = ArrayList<Map<String, Any?>>()
            if (allowToolsThisStep) {
                toolsBlock.add(linkedMapOf("functionDeclarations" to fnDecls))
            } else if (decision.useGeminiSearchGrounding) {
                toolsBlock.add(linkedMapOf("google_search" to emptyMap<String, Any>()))
            }
            if (toolsBlock.isNotEmpty()) {
                root["tools"] = toolsBlock
            }

            val req = Request.Builder()
                .url("$base/models/$cleanModel:streamGenerateContent?alt=sse")
                .header("x-goog-api-key", decision.provider.apiKey)
                .header("Accept", "text/event-stream, application/json")
                .header("Content-Type", "application/json")
                .post(MiniJson.stringify(root).toRequestBody(jsonMediaType))
                .build()

            val stepText = StringBuilder()
            val modelRawParts = ArrayList<Map<String, Any?>>()
            val pendingCalls = ArrayList<AssistantToolInvocation>()
            val thoughtLenBeforeStep = accumulatedThought.length
            val sourcesBeforeStep = LinkedHashMap(allSources)

            fun processGeminiParsedChunk(chunkObj: Map<String, Any?>) {
                val first = (chunkObj["candidates"] as? List<*>)?.firstOrNull() as? Map<String, Any?> ?: return
                val parts = (first["content"] as? Map<String, Any?>)?.get("parts") as? List<*> ?: emptyList<Any?>()
                for (rawPart in parts) {
                    val pm = rawPart as? Map<String, Any?> ?: continue
                    modelRawParts.add(pm)
                    val fc = pm["functionCall"] as? Map<String, Any?>
                    if (fc != null) {
                        val fnName = fc["name"]?.toString().orEmpty()
                        val argsMap = (fc["args"] as? Map<String, Any?>) ?: emptyMap()
                        if (fnName.isNotBlank()) {
                            pendingCalls.add(
                                AssistantToolInvocation(
                                    callId = "gem_${UUID.randomUUID()}",
                                    name = fnName,
                                    arguments = argsMap
                                )
                            )
                        }
                        continue
                    }
                    val txt = pm["text"]?.toString().orEmpty()
                    if (pm["thought"] == true) {
                        if (txt.isNotEmpty()) {
                            accumulatedThought.append(txt)
                        }
                    } else if (txt.isNotEmpty()) {
                        stepText.append(txt)
                    }
                }
                val chunks = (first["groundingMetadata"] as? Map<String, Any?>)?.get("groundingChunks") as? List<*> ?: emptyList<Any?>()
                for (ch in chunks) {
                    val web = (ch as? Map<String, Any?>)?.get("web") as? Map<String, Any?> ?: continue
                    val title = web["title"]?.toString()?.trim().orEmpty()
                    val uri = web["uri"]?.toString()?.trim().orEmpty()
                    if (title.isNotEmpty() && uri.isNotEmpty()) {
                        allSources[uri] = GroundingSource(title, uri)
                    }
                }
            }

            for (attempt in 0..1) {
                stepText.clear()
                modelRawParts.clear()
                pendingCalls.clear()
                accumulatedThought.setLength(thoughtLenBeforeStep)
                allSources.clear()
                allSources.putAll(sourcesBeforeStep)
                var sawTerminalFinish = false

                try {
                    val client = SseStreamResilience.resolveClientForAttempt(httpClientProvider(), preferHttp11)
                    client.newCall(req).execute().use { resp ->
                        if (!resp.isSuccessful) {
                            throw IOException("Gemini HTTP ${resp.code} ($cleanModel): ${resp.body?.string()?.take(240)}")
                        }
                        val ct = resp.header("Content-Type").orEmpty().lowercase()
                        if (ct.contains("text/event-stream")) {
                            val source = resp.body?.source() ?: throw IOException("Missing Gemini SSE body")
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
                                    val prevLen = stepText.length
                                    processGeminiParsedChunk(evt)
                                    if (pendingCalls.isEmpty() && stepText.length > prevLen) {
                                        emitEvent(AssistantLoopEvent.TextDelta(stepText.substring(prevLen)))
                                    }
                                }
                            } catch (ioe: IOException) {
                                if (!(sawTerminalFinish && (stepText.isNotEmpty() || pendingCalls.isNotEmpty()))) {
                                    throw ioe
                                }
                            }
                        } else {
                            val raw = resp.body?.string().orEmpty()
                            val parsed = MiniJson.parseObject(raw)
                            processGeminiParsedChunk(parsed)
                            if (pendingCalls.isEmpty() && stepText.isNotEmpty()) {
                                emitEvent(AssistantLoopEvent.TextDelta(stepText.toString()))
                            }
                        }
                    }
                    break
                } catch (err: Throwable) {
                    if (err is CancellationException) throw err
                    if (attempt == 0 && SseStreamResilience.isRetryableStreamError(err)) {
                        val hadVisibleOutput = stepText.isNotEmpty()
                        val hadNewThought = accumulatedThought.length > thoughtLenBeforeStep
                        if (hadVisibleOutput || (stepIdx == 0 && hadNewThought)) {
                            emitEvent(
                                AssistantLoopEvent.StreamRetryReset(
                                    hint = "📡 流连接重置，正在自动重连…",
                                    clearReasoning = stepIdx == 0 && hadNewThought
                                )
                            )
                        }
                        preferHttp11 = preferHttp11 || SseStreamResilience.isHttp2StreamError(err)
                        if (streamRetryDelayMs > 0L) delay(streamRetryDelayMs)
                        continue
                    }
                    throw err
                }
            }

            if (pendingCalls.isEmpty()) {
                val srcList = allSources.values.toList()
                if (srcList.isNotEmpty()) emitEvent(AssistantLoopEvent.Grounding(srcList))
                emitEvent(
                    AssistantLoopEvent.Completed(
                        fullText = stepText.toString().trim(),
                        fullReasoning = accumulatedThought.toString().trim(),
                        modelUsed = if (srcList.isNotEmpty()) "$cleanModel + Search" else cleanModel,
                        sources = srcList,
                        executedBadges = executedBadges.toList()
                    )
                )
                return
            }

            // Preserve full model parts (including `thoughtSignature` on functionCall parts)
            contents.add(linkedMapOf("role" to "model", "parts" to modelRawParts))
            val responseParts = ArrayList<Map<String, Any?>>(pendingCalls.size)
            for (inv in pendingCalls) {
                val execRes = executeToolSafely(stepIdx + 1, inv, emitEvent, toolExecutor)
                executedBadges.add(execRes.stepBadge)
                val parsedResp = runCatching { MiniJson.parseObject(execRes.outputJson) }
                    .getOrDefault(linkedMapOf("output" to execRes.outputJson))
                responseParts.add(
                    linkedMapOf(
                        "functionResponse" to linkedMapOf(
                            "name" to execRes.name,
                            "response" to parsedResp
                        )
                    )
                )
            }
            contents.add(linkedMapOf("role" to "user", "parts" to responseParts))
        }
    }

    @Suppress("UNCHECKED_CAST")
    private suspend fun runOpenAiChatLoop(
        decision: RouteDecision,
        developerPrompt: String,
        turns: List<LlmTurnMessage>,
        tools: List<AssistantToolSpec>,
        toolExecutor: suspend (AssistantToolInvocation) -> AssistantToolExecutionResult,
        emitEvent: suspend (AssistantLoopEvent) -> Unit
    ) {
        val url = "${decision.provider.baseUrl.trimEnd('/')}/chat/completions"
        val messages = ArrayList<Map<String, Any?>>()
        if (developerPrompt.isNotBlank()) {
            messages.add(linkedMapOf("role" to "system", "content" to developerPrompt))
        }
        for (t in turns) {
            messages.add(linkedMapOf("role" to t.role, "content" to t.content))
        }
        val wireTools = tools.map { spec ->
            linkedMapOf(
                "type" to "function",
                "function" to linkedMapOf(
                    "name" to spec.name,
                    "description" to spec.description,
                    "parameters" to spec.parametersSchema
                )
            )
        }
        val executedBadges = ArrayList<String>()

        for (stepIdx in 0 until maxSteps) {
            val payload = linkedMapOf<String, Any?>(
                "model" to decision.model,
                "temperature" to 0.3,
                "messages" to messages
            )
            if (wireTools.isNotEmpty() && stepIdx < maxSteps - 1) {
                payload["tools"] = wireTools
            }
            val req = Request.Builder()
                .url(url)
                .header("Authorization", "Bearer ${decision.provider.apiKey}")
                .header("Content-Type", "application/json")
                .post(MiniJson.stringify(payload).toRequestBody(jsonMediaType))
                .build()

            var assistantMsg: Map<String, Any?>? = null
            httpClientProvider().newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) throw IOException("ChatCompletions HTTP ${resp.code}: ${raw.take(240)}")
                val parsed = MiniJson.parseObject(raw)
                assistantMsg = ((parsed["choices"] as? List<*>)?.firstOrNull() as? Map<String, Any?>)?.get("message") as? Map<String, Any?>
            }
            val msg = assistantMsg ?: throw IOException("Empty ChatCompletions message")
            val toolCalls = (msg["tool_calls"] as? List<*>)?.mapNotNull { it as? Map<String, Any?> }.orEmpty()
            if (toolCalls.isEmpty()) {
                val content = msg["content"]?.toString().orEmpty().trim()
                val reasoning = msg["reasoning_content"]?.toString().orEmpty().trim()
                if (content.isNotEmpty()) emitEvent(AssistantLoopEvent.TextDelta(content))
                emitEvent(
                    AssistantLoopEvent.Completed(
                        fullText = content,
                        fullReasoning = reasoning,
                        modelUsed = decision.model,
                        executedBadges = executedBadges.toList()
                    )
                )
                return
            }

            messages.add(msg)
            for (tc in toolCalls) {
                val id = tc["id"]?.toString().orEmpty().ifBlank { "call_${UUID.randomUUID()}" }
                val fn = tc["function"] as? Map<String, Any?> ?: continue
                val fnName = fn["name"]?.toString().orEmpty()
                val argsMap = runCatching { MiniJson.parseObject(fn["arguments"]?.toString().orEmpty()) }.getOrDefault(emptyMap())
                if (fnName.isBlank()) continue
                val execRes = executeToolSafely(stepIdx + 1, AssistantToolInvocation(id, fnName, argsMap), emitEvent, toolExecutor)
                executedBadges.add(execRes.stepBadge)
                messages.add(linkedMapOf("role" to "tool", "tool_call_id" to id, "content" to execRes.outputJson))
            }
        }
    }
}
