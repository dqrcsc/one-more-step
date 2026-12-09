package com.oms.core.ai

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.internal.http2.ConnectionShutdownException
import okhttp3.internal.http2.ErrorCode
import okhttp3.internal.http2.StreamResetException
import okio.Buffer
import okio.BufferedSource
import okio.Source
import okio.Timeout
import okio.buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

class AssistantAgentLoopTest {

    @Test
    fun executesMultiStepOpenAiResponsesFunctionCallingLoopAndStreamsFinalAnswer() = runBlocking {
        val callCounter = AtomicInteger(0)
        val capturedRequestBodies = CopyOnWriteArrayList<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/v1/responses") { ex ->
            val reqBody = ex.requestBody.bufferedReader().readText()
            capturedRequestBodies.add(reqBody)
            val turnIdx = callCounter.incrementAndGet()
            when (turnIdx) {
                1 -> {
                    val body = """
                        {
                          "id": "resp_1",
                          "output": [
                            {
                              "type": "function_call",
                              "call_id": "call_cal_01",
                              "name": "calendar_query",
                              "arguments": "{\"hours\":4}"
                            },
                            {
                              "type": "function_call",
                              "call_id": "call_mac_01",
                              "name": "mac_list_workspaces",
                              "arguments": "{}"
                            }
                          ]
                        }
                    """.trimIndent()
                    val bytes = body.toByteArray()
                    ex.responseHeaders.add("Content-Type", "application/json")
                    ex.sendResponseHeaders(200, bytes.size.toLong())
                    ex.responseBody.use { it.write(bytes) }
                }
                2 -> {
                    val body = """
                        {
                          "id": "resp_2",
                          "output": [
                            {
                              "type": "function_call",
                              "call_id": "call_dispatch_02",
                              "name": "mac_agent_dispatch",
                              "arguments": "{\"backend\":\"codex\",\"projectQuery\":\"one_more_step\",\"prompt\":\"Fix timeout\"}"
                            }
                          ]
                        }
                    """.trimIndent()
                    val bytes = body.toByteArray()
                    ex.responseHeaders.add("Content-Type", "application/json")
                    ex.sendResponseHeaders(200, bytes.size.toLong())
                    ex.responseBody.use { it.write(bytes) }
                }
                else -> {
                    val sse = buildString {
                        appendLine("""data: {"type":"response.output_text.delta","delta":"已核查下午无日程冲突，"}""")
                        appendLine()
                        appendLine("""data: {"type":"response.output_text.delta","delta":"并已派发给家里 Mac 的 Codex 执行。"}""")
                        appendLine()
                        appendLine("""data: [DONE]""")
                    }
                    val bytes = sse.toByteArray()
                    ex.responseHeaders.add("Content-Type", "text/event-stream")
                    ex.sendResponseHeaders(200, bytes.size.toLong())
                    ex.responseBody.use { it.write(bytes) }
                }
            }
        }
        server.start()
        val port = server.address.port

        try {
            val client = OkHttpClient()
            val engine = DualLlmEngine(
                httpClientProvider = { client },
                runtimeConfig = EdgeAiRuntimeConfig(
                    openai = ProviderEndpointConfig(
                        providerId = "openai",
                        baseUrl = "http://127.0.0.1:$port/v1",
                        apiKey = "sk-test-loop",
                        fastModel = "gpt-6.2-sol",
                        flagshipModel = "gpt-6.2-sol",
                        reasoningModel = "gpt-6.2-astra"
                    )
                )
            )
            val loop = AssistantAgentLoop(httpClientProvider = { client }, llmEngine = engine, maxSteps = 6)

            val tools = listOf(
                AssistantToolSpec(
                    name = "calendar_query",
                    description = "Read upcoming calendar",
                    parametersSchema = linkedMapOf(
                        "type" to "object",
                        "properties" to linkedMapOf("hours" to linkedMapOf("type" to "integer"))
                    )
                ),
                AssistantToolSpec(
                    name = "mac_list_workspaces",
                    description = "List Mac workspaces",
                    parametersSchema = linkedMapOf("type" to "object", "properties" to emptyMap<String, Any>())
                ),
                AssistantToolSpec(
                    name = "mac_agent_dispatch",
                    description = "Dispatch Mac agent task",
                    parametersSchema = linkedMapOf(
                        "type" to "object",
                        "properties" to linkedMapOf(
                            "backend" to linkedMapOf("type" to "string"),
                            "projectQuery" to linkedMapOf("type" to "string"),
                            "prompt" to linkedMapOf("type" to "string")
                        )
                    )
                )
            )

            val events = loop.runTurn(
                intent = RouteIntent.AUTO,
                developerPrompt = "You are Chief of Staff.",
                turns = listOf(LlmTurnMessage("user", "看看下午有没有空，顺便让家里Codex修一下oms的超时")),
                tools = tools,
                forceWebSearch = false
            ) { inv ->
                when (inv.name) {
                    "calendar_query" -> AssistantToolExecutionResult(
                        callId = inv.callId,
                        name = inv.name,
                        outputJson = """{"conflicts":0,"summary":"下午无日程"}""",
                        stepBadge = "已核查下午日程无冲突"
                    )
                    "mac_list_workspaces" -> AssistantToolExecutionResult(
                        callId = inv.callId,
                        name = inv.name,
                        outputJson = """{"workspaces":["/Users/dqrcsc/x_project/one_more_step"]}""",
                        stepBadge = "已读取 Mac 项目列表"
                    )
                    "mac_agent_dispatch" -> AssistantToolExecutionResult(
                        callId = inv.callId,
                        name = inv.name,
                        outputJson = """{"ok":true,"sessionId":"thr_codex_99"}""",
                        stepBadge = "已向家里 Codex 派发任务"
                    )
                    else -> AssistantToolExecutionResult(inv.callId, inv.name, """{"ok":false}""", "未知工具")
                }
            }.toList()

            val completed = events.filterIsInstance<AssistantLoopEvent.Completed>().single()
            assertEquals("已核查下午无日程冲突，并已派发给家里 Mac 的 Codex 执行。", completed.fullText)
            assertEquals(
                listOf("已核查下午日程无冲突", "已读取 Mac 项目列表", "已向家里 Codex 派发任务"),
                completed.executedBadges
            )
            assertTrue(capturedRequestBodies[1].contains("function_call_output"))
            assertTrue(capturedRequestBodies[1].contains("call_cal_01"))
            assertTrue(capturedRequestBodies[2].contains("call_dispatch_02"))
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun executesGeminiNativeFunctionDeclarationsAndPreservesThoughtSignature() = runBlocking {
        val callCounter = AtomicInteger(0)
        val capturedRequestBodies = CopyOnWriteArrayList<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/v1beta/models/") { ex ->
            val reqBody = ex.requestBody.bufferedReader().readText()
            capturedRequestBodies.add(reqBody)
            val turnIdx = callCounter.incrementAndGet()
            if (turnIdx == 1) {
                val body = """
                    {
                      "candidates": [
                        {
                          "content": {
                            "role": "model",
                            "parts": [
                              {
                                "functionCall": {
                                  "name": "todo_manage",
                                  "args": {"action": "add", "title": "给妈妈买礼物"}
                                },
                                "thoughtSignature": "sig_gemini4_abc123"
                              }
                            ]
                          }
                        }
                      ]
                    }
                """.trimIndent()
                val bytes = body.toByteArray()
                ex.responseHeaders.add("Content-Type", "application/json")
                ex.sendResponseHeaders(200, bytes.size.toLong())
                ex.responseBody.use { it.write(bytes) }
            } else {
                val sse = buildString {
                    appendLine("""data: {"candidates":[{"content":{"role":"model","parts":[{"text":"已经帮你把「给妈妈买礼物」记入待办事项了。"}]}}]}""")
                    appendLine()
                }
                val bytes = sse.toByteArray()
                ex.responseHeaders.add("Content-Type", "text/event-stream")
                ex.sendResponseHeaders(200, bytes.size.toLong())
                ex.responseBody.use { it.write(bytes) }
            }
        }
        server.start()
        val port = server.address.port

        try {
            val client = OkHttpClient()
            val engine = DualLlmEngine(
                httpClientProvider = { client },
                runtimeConfig = EdgeAiRuntimeConfig(
                    gemini = ProviderEndpointConfig(
                        providerId = "gemini",
                        baseUrl = "http://127.0.0.1:$port/v1beta",
                        apiKey = "gem-test-key",
                        fastModel = "gemini-4-hydrogen",
                        flagshipModel = "gemini-4-argon"
                    )
                )
            )
            val loop = AssistantAgentLoop(httpClientProvider = { client }, llmEngine = engine, maxSteps = 6)
            val events = loop.runTurn(
                intent = RouteIntent.AUTO,
                developerPrompt = "You are Chief of Staff.",
                turns = listOf(LlmTurnMessage("user", "帮我记个待办：给妈妈买礼物")),
                tools = listOf(
                    AssistantToolSpec(
                        name = "todo_manage",
                        description = "Manage user todos",
                        parametersSchema = linkedMapOf("type" to "object", "properties" to emptyMap<String, Any>())
                    )
                )
            ) { inv ->
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = """{"ok":true,"id":"todo_1"}""",
                    stepBadge = "已添加待办：${inv.arguments["title"]}"
                )
            }.toList()

            val completed = events.filterIsInstance<AssistantLoopEvent.Completed>().single()
            assertEquals("已经帮你把「给妈妈买礼物」记入待办事项了。", completed.fullText)
            assertEquals(listOf("已添加待办：给妈妈买礼物"), completed.executedBadges)
            assertTrue(capturedRequestBodies[1].contains("sig_gemini4_abc123"))
            assertTrue(capturedRequestBodies[1].contains("functionResponse"))
        } finally {
            server.stop(0)
        }
    }

    private fun sseResponseBody(
        chunks: List<String>,
        trailingError: IOException? = null
    ): ResponseBody {
        val queue = ArrayDeque(chunks.map { it.toByteArray(Charsets.UTF_8) })
        val rawSource = object : Source {
            override fun read(sink: Buffer, byteCount: Long): Long {
                val next = queue.removeFirstOrNull()
                if (next != null) {
                    sink.write(next)
                    return next.size.toLong()
                }
                if (trailingError != null) {
                    throw trailingError
                }
                return -1L
            }

            override fun timeout(): Timeout = Timeout.NONE
            override fun close() = Unit
        }
        val buffered: BufferedSource = rawSource.buffer()
        val mediaType: MediaType = "text/event-stream; charset=utf-8".toMediaType()
        return object : ResponseBody() {
            override fun contentType(): MediaType = mediaType
            override fun contentLength(): Long = -1L
            override fun source(): BufferedSource = buffered
        }
    }

    private fun fakeSseResponse(
        chain: Interceptor.Chain,
        chunks: List<String>,
        trailingError: IOException? = null
    ): Response = Response.Builder()
        .request(chain.request())
        .protocol(Protocol.HTTP_2)
        .code(200)
        .message("OK")
        .header("Content-Type", "text/event-stream; charset=utf-8")
        .body(sseResponseBody(chunks, trailingError))
        .build()

    @Test
    fun geminiSseToleratesPostFinishStreamResetCancelWithoutRetry() = runBlocking {
        val calls = AtomicInteger(0)
        val client = OkHttpClient.Builder()
            .addInterceptor { chain ->
                calls.incrementAndGet()
                fakeSseResponse(
                    chain = chain,
                    chunks = listOf(
                        """data: {"candidates":[{"content":{"role":"model","parts":[{"text":"已经为你整理好会议纪要。"}]},"finishReason":"STOP"}]}""" + "\n\n"
                    ),
                    trailingError = StreamResetException(ErrorCode.CANCEL)
                )
            }
            .build()

        val engine = DualLlmEngine(
            httpClientProvider = { client },
            runtimeConfig = EdgeAiRuntimeConfig(
                gemini = ProviderEndpointConfig(
                    providerId = "gemini",
                    baseUrl = "https://generativelanguage.googleapis.com/v1beta",
                    apiKey = "gem-test-key",
                    fastModel = "gemini-4-hydrogen",
                    flagshipModel = "gemini-4-argon"
                )
            ),
            streamRetryDelayMs = 0L
        )
        val loop = AssistantAgentLoop(
            httpClientProvider = { client },
            llmEngine = engine,
            maxSteps = 6,
            streamRetryDelayMs = 0L
        )

        val events = loop.runTurn(
            intent = RouteIntent.AUTO,
            developerPrompt = "You are Chief of Staff.",
            turns = listOf(LlmTurnMessage("user", "整理会议纪要")),
            tools = emptyList()
        ) { inv ->
            AssistantToolExecutionResult(inv.callId, inv.name, """{"ok":true}""", inv.name)
        }.toList()

        val completed = events.filterIsInstance<AssistantLoopEvent.Completed>().single()
        assertEquals("已经为你整理好会议纪要。", completed.fullText)
        assertEquals(1, calls.get())
        assertTrue(events.filterIsInstance<AssistantLoopEvent.StreamRetryReset>().isEmpty())
    }

    @Test
    fun geminiSseRecoversMidStreamResetCancelAfterPartialTextAndPreservesPriorTools() = runBlocking {
        val httpCalls = AtomicInteger(0)
        val toolCalls = AtomicInteger(0)
        val client = OkHttpClient.Builder()
            .addInterceptor { chain ->
                when (httpCalls.incrementAndGet()) {
                    // Step 1: functionCall + finishReason STOP followed by HTTP/2 tail reset CANCEL
                    1 -> fakeSseResponse(
                        chain = chain,
                        chunks = listOf(
                            """data: {"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"todo_manage","args":{"action":"add","title":"准备周报"}},"thoughtSignature":"sig_step1"}]},"finishReason":"STOP"}]}""" + "\n\n"
                        ),
                        trailingError = StreamResetException(ErrorCode.CANCEL)
                    )
                    // Step 2 attempt 1: streams partial text without finishReason, then resets mid-stream
                    2 -> fakeSseResponse(
                        chain = chain,
                        chunks = listOf(
                            """data: {"candidates":[{"content":{"role":"model","parts":[{"text":"好的，已经帮你"}]}}]}""" + "\n\n"
                        ),
                        trailingError = StreamResetException(ErrorCode.CANCEL)
                    )
                    // Step 2 attempt 2 (retried): completes cleanly
                    else -> fakeSseResponse(
                        chain = chain,
                        chunks = listOf(
                            """data: {"candidates":[{"content":{"role":"model","parts":[{"text":"好的，已经帮你"}]}}]}""" + "\n\n",
                            """data: {"candidates":[{"content":{"role":"model","parts":[{"text":"把「准备周报」加入待办了。"}]},"finishReason":"STOP"}]}""" + "\n\n"
                        )
                    )
                }
            }
            .build()

        val engine = DualLlmEngine(
            httpClientProvider = { client },
            runtimeConfig = EdgeAiRuntimeConfig(
                gemini = ProviderEndpointConfig(
                    providerId = "gemini",
                    baseUrl = "https://generativelanguage.googleapis.com/v1beta",
                    apiKey = "gem-test-key",
                    fastModel = "gemini-4-hydrogen",
                    flagshipModel = "gemini-4-argon"
                )
            ),
            streamRetryDelayMs = 0L
        )
        val loop = AssistantAgentLoop(
            httpClientProvider = { client },
            llmEngine = engine,
            maxSteps = 6,
            streamRetryDelayMs = 0L
        )

        val events = loop.runTurn(
            intent = RouteIntent.AUTO,
            developerPrompt = "You are Chief of Staff.",
            turns = listOf(LlmTurnMessage("user", "帮我记个待办：准备周报")),
            tools = listOf(
                AssistantToolSpec(
                    name = "todo_manage",
                    description = "Manage todos",
                    parametersSchema = linkedMapOf("type" to "object", "properties" to emptyMap<String, Any>())
                )
            )
        ) { inv ->
            toolCalls.incrementAndGet()
            AssistantToolExecutionResult(
                callId = inv.callId,
                name = inv.name,
                outputJson = """{"ok":true}""",
                stepBadge = "已添加待办：准备周报"
            )
        }.toList()

        // Reconstruct UI text buffer just like CockpitRuntimeCoordinator
        val uiBuf = StringBuilder()
        for (ev in events) {
            when (ev) {
                is AssistantLoopEvent.StreamRetryReset -> uiBuf.clear()
                is AssistantLoopEvent.TextDelta -> uiBuf.append(ev.text)
                else -> Unit
            }
        }

        val completed = events.filterIsInstance<AssistantLoopEvent.Completed>().single()
        assertEquals(1, toolCalls.get())
        assertEquals(3, httpCalls.get())
        assertEquals(1, events.filterIsInstance<AssistantLoopEvent.StreamRetryReset>().size)
        assertEquals("好的，已经帮你把「准备周报」加入待办了。", uiBuf.toString())
        assertEquals("好的，已经帮你把「准备周报」加入待办了。", completed.fullText)
        assertEquals(listOf("已添加待办：准备周报"), completed.executedBadges)
    }

    @Test
    fun geminiSseFailsOverToFallbackProviderWhenStreamResetPersistsBeforeTools() = runBlocking {
        val geminiCalls = AtomicInteger(0)
        val openAiCalls = AtomicInteger(0)
        val client = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val url = chain.request().url.toString()
                if (url.contains("generativelanguage.googleapis.com")) {
                    geminiCalls.incrementAndGet()
                    fakeSseResponse(
                        chain = chain,
                        chunks = listOf(
                            """data: {"candidates":[{"content":{"role":"model","parts":[{"text":"半截回复"}]}}]}""" + "\n\n"
                        ),
                        trailingError = StreamResetException(ErrorCode.CANCEL)
                    )
                } else {
                    openAiCalls.incrementAndGet()
                    fakeSseResponse(
                        chain = chain,
                        chunks = listOf(
                            """data: {"type":"response.output_text.delta","delta":"备用模型完整回复。"}""" + "\n\n",
                            """data: [DONE]""" + "\n\n"
                        )
                    )
                }
            }
            .build()

        val engine = DualLlmEngine(
            httpClientProvider = { client },
            runtimeConfig = EdgeAiRuntimeConfig(
                gemini = ProviderEndpointConfig(
                    providerId = "gemini",
                    baseUrl = "https://generativelanguage.googleapis.com/v1beta",
                    apiKey = "gem-test-key",
                    fastModel = "gemini-4-hydrogen",
                    flagshipModel = "gemini-4-argon"
                ),
                openai = ProviderEndpointConfig(
                    providerId = "openai",
                    baseUrl = "https://api.openai.com/v1",
                    apiKey = "sk-test-key",
                    fastModel = "gpt-6.2-sol",
                    flagshipModel = "gpt-6.2-sol",
                    reasoningModel = "gpt-6.2-astra"
                )
            ),
            roleRoutes = mapOf(
                ModelRoleCategory.CHAT_PRIMARY to ModelRoleRoute(
                    primary = "gemini:gemini-4-hydrogen",
                    fallback = "openai:gpt-6.2-sol"
                )
            ),
            streamRetryDelayMs = 0L
        )
        val loop = AssistantAgentLoop(
            httpClientProvider = { client },
            llmEngine = engine,
            maxSteps = 6,
            streamRetryDelayMs = 0L
        )

        val events = loop.runTurn(
            intent = RouteIntent.AUTO,
            developerPrompt = "You are Chief of Staff.",
            turns = listOf(LlmTurnMessage("user", "给我一个总结")),
            tools = emptyList()
        ) { inv ->
            AssistantToolExecutionResult(inv.callId, inv.name, """{"ok":true}""", inv.name)
        }.toList()

        val uiBuf = StringBuilder()
        for (ev in events) {
            when (ev) {
                is AssistantLoopEvent.StreamRetryReset -> uiBuf.clear()
                is AssistantLoopEvent.TextDelta -> uiBuf.append(ev.text)
                else -> Unit
            }
        }

        val completed = events.filterIsInstance<AssistantLoopEvent.Completed>().single()
        assertEquals(2, geminiCalls.get())
        assertEquals(1, openAiCalls.get())
        assertEquals("gpt-6.2-sol", completed.modelUsed)
        assertEquals("备用模型完整回复。", completed.fullText)
        assertEquals("备用模型完整回复。", uiBuf.toString())
    }

    @Test
    fun dualLlmEngineGeminiSseRecoversFromPostFinishAndZeroTextStreamResetCancel() = runBlocking {
        val postFinishCalls = AtomicInteger(0)
        val postFinishClient = OkHttpClient.Builder()
            .addInterceptor { chain ->
                postFinishCalls.incrementAndGet()
                fakeSseResponse(
                    chain = chain,
                    chunks = listOf(
                        """data: {"candidates":[{"content":{"role":"model","parts":[{"text":"单轮完整输出。"}]},"finishReason":"STOP"}]}""" + "\n\n"
                    ),
                    trailingError = StreamResetException(ErrorCode.CANCEL)
                )
            }
            .build()

        val geminiCfg = EdgeAiRuntimeConfig(
            gemini = ProviderEndpointConfig(
                providerId = "gemini",
                baseUrl = "https://generativelanguage.googleapis.com/v1beta",
                apiKey = "gem-test-key",
                fastModel = "gemini-4-hydrogen",
                flagshipModel = "gemini-4-argon"
            )
        )
        val engineA = DualLlmEngine(
            httpClientProvider = { postFinishClient },
            runtimeConfig = geminiCfg,
            streamRetryDelayMs = 0L
        )
        val eventsA = engineA.streamTurn(RouteIntent.AUTO, "Dev", listOf(LlmTurnMessage("user", "你好"))).toList()
        val completedA = eventsA.filterIsInstance<LlmStreamEvent.Completed>().single()
        assertEquals("单轮完整输出。", completedA.fullText)
        assertEquals(1, postFinishCalls.get())

        val zeroTextCalls = AtomicInteger(0)
        val zeroTextClient = OkHttpClient.Builder()
            .addInterceptor { chain ->
                if (zeroTextCalls.incrementAndGet() == 1) {
                    fakeSseResponse(
                        chain = chain,
                        chunks = emptyList(),
                        trailingError = StreamResetException(ErrorCode.CANCEL)
                    )
                } else {
                    fakeSseResponse(
                        chain = chain,
                        chunks = listOf(
                            """data: {"candidates":[{"content":{"role":"model","parts":[{"text":"重试后成功。"}]},"finishReason":"STOP"}]}""" + "\n\n"
                        )
                    )
                }
            }
            .build()
        val engineB = DualLlmEngine(
            httpClientProvider = { zeroTextClient },
            runtimeConfig = geminiCfg,
            streamRetryDelayMs = 0L
        )
        val eventsB = engineB.streamTurn(RouteIntent.AUTO, "Dev", listOf(LlmTurnMessage("user", "你好"))).toList()
        val completedB = eventsB.filterIsInstance<LlmStreamEvent.Completed>().single()
        assertEquals("重试后成功。", completedB.fullText)
        assertEquals(2, zeroTextCalls.get())
    }

    @Test
    fun sseStreamResilienceClassifiesErrorsAndDowngradesRetryClientToHttp11() {
        val cancelReset = StreamResetException(ErrorCode.CANCEL)
        assertTrue(SseStreamResilience.isHttp2StreamError(cancelReset))
        assertTrue(SseStreamResilience.isRetryableStreamError(cancelReset))
        assertTrue(SseStreamResilience.isHttp2StreamError(ConnectionShutdownException()))
        assertTrue(SseStreamResilience.isRetryableStreamError(IOException("unexpected end of stream")))

        assertFalse(SseStreamResilience.isHttp2StreamError(IOException("Gemini HTTP 429: RESOURCE_EXHAUSTED")))
        assertFalse(SseStreamResilience.isRetryableStreamError(IOException("Gemini HTTP 429: RESOURCE_EXHAUSTED")))
        assertFalse(SseStreamResilience.isRetryableStreamError(CancellationException("user cancelled")))

        val baseClient = OkHttpClient.Builder().build()
        assertTrue(baseClient.protocols.contains(Protocol.HTTP_2))
        val retryClient = SseStreamResilience.resolveClientForAttempt(baseClient, forceHttp11 = true)
        assertEquals(listOf(Protocol.HTTP_1_1), retryClient.protocols)
        assertEquals(baseClient.protocols, SseStreamResilience.resolveClientForAttempt(baseClient, forceHttp11 = false).protocols)
    }
}
