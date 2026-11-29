package com.oms.core.ai

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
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
}
