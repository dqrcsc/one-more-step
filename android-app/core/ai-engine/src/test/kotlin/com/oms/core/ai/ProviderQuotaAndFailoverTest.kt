package com.oms.core.ai

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.net.InetSocketAddress
import java.util.Calendar
import java.util.TimeZone
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class ProviderQuotaAndFailoverTest {

    @Test
    fun classifiesQuotaExhaustedRateLimitAndTransientErrorsAccurately() {
        assertEquals(
            QuotaFailureKind.QUOTA_EXHAUSTED,
            ProviderQuotaHealthTracker.classifyError("OpenAI HTTP 429: {\"error\":{\"type\":\"insufficient_quota\",\"message\":\"You exceeded your current quota\"}}")
        )
        assertEquals(
            QuotaFailureKind.QUOTA_EXHAUSTED,
            ProviderQuotaHealthTracker.classifyError("Gemini HTTP 429: RESOURCE_EXHAUSTED")
        )
        assertEquals(
            QuotaFailureKind.RATE_LIMITED,
            ProviderQuotaHealthTracker.classifyError("OpenAI HTTP 429: rate_limit_exceeded requests per min")
        )
        assertEquals(
            QuotaFailureKind.RATE_LIMITED,
            ProviderQuotaHealthTracker.classifyError("Gemini HTTP 429: RESOURCE_EXHAUSTED per minute quota")
        )
        assertEquals(
            QuotaFailureKind.TRANSIENT_ERROR,
            ProviderQuotaHealthTracker.classifyError("OpenAI HTTP 502: Bad Gateway")
        )
    }

    @Test
    fun billingResetDayImmediatelyUnblocksPrimaryOnNextSubscriptionCycle() {
        val tz = TimeZone.getTimeZone("Asia/Shanghai")
        fun epoch(year: Int, month1Based: Int, day: Int, hour: Int = 0, min: Int = 0): Long {
            val cal = Calendar.getInstance(tz).apply {
                set(Calendar.YEAR, year)
                set(Calendar.MONTH, month1Based - 1)
                set(Calendar.DAY_OF_MONTH, day)
                set(Calendar.HOUR_OF_DAY, hour)
                set(Calendar.MINUTE, min)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
            }
            return cal.timeInMillis
        }

        // Trip OpenAI on Nov 30 at 20:00 with monthly billing reset day = 1st of month
        var nowMs = epoch(2026, 11, 30, 20, 0)
        val tracker = ProviderQuotaHealthTracker(clockMs = { nowMs }, timeZone = tz)
        tracker.setBillingResetDay("openai", 1)
        tracker.recordFailure("openai", IOException("OpenAI HTTP 429: insufficient_quota"))

        assertTrue(tracker.isInCooldown("openai"))
        // Cooldown should be clamped to Dec 1 00:00 (4h) instead of full 12h!
        assertEquals(epoch(2026, 12, 1, 0, 0), tracker.stateFor("openai").cooldownUntilMs)

        // Still in cooldown at Nov 30 23:55
        nowMs = epoch(2026, 11, 30, 23, 55)
        assertTrue(tracker.isInCooldown("openai"))

        // Crosses Dec 1 00:01 -> new subscription cycle! Automatically half-open (not in cooldown)
        nowMs = epoch(2026, 12, 1, 0, 1)
        assertFalse(tracker.isInCooldown("openai"))

        // Snapshot JSON round-trip preserves states and billing reset days
        nowMs = epoch(2026, 12, 1, 10, 0)
        tracker.recordFailure("gemini", IOException("Gemini HTTP 402: credit balance exhausted"))
        val json = MiniJson.stringify(ProviderQuotaHealthTracker.snapshotToJsonMap(tracker.snapshot()))
        val restored = ProviderQuotaHealthTracker(clockMs = { nowMs }, timeZone = tz)
        restored.restore(ProviderQuotaHealthTracker.snapshotFromJsonMap(MiniJson.parseObject(json)))
        assertEquals(1, restored.getBillingResetDay("openai"))
        assertTrue(restored.isInCooldown("gemini"))

        // Manual reset clears cooldown immediately
        restored.resetProvider("gemini")
        assertFalse(restored.isInCooldown("gemini"))
    }

    @Test
    fun dualLlmEngineFailsOverToUserFallbackSkipsCooledPrimaryAndAutoRecovers() = runBlocking {
        val openAiHits = AtomicInteger(0)
        val geminiHits = AtomicInteger(0)
        val openAiHealthy = AtomicBoolean(false)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)

        server.createContext("/v1/responses") { ex ->
            openAiHits.incrementAndGet()
            if (!openAiHealthy.get()) {
                val err = """{"error":{"type":"insufficient_quota","message":"You exceeded your current quota"}}""".toByteArray()
                ex.responseHeaders.add("Content-Type", "application/json")
                ex.sendResponseHeaders(429, err.size.toLong())
                ex.responseBody.use { it.write(err) }
            } else {
                val ok = """{"output":[{"type":"message","content":[{"type":"output_text","text":"来自主模型 GPT-6.2"}]}]}""".toByteArray()
                ex.responseHeaders.add("Content-Type", "application/json")
                ex.sendResponseHeaders(200, ok.size.toLong())
                ex.responseBody.use { it.write(ok) }
            }
        }

        server.createContext("/v1beta/models/gemini-4-hydrogen:generateContent") { ex ->
            geminiHits.incrementAndGet()
            val ok = """{"candidates":[{"content":{"parts":[{"text":"来自备选模型 Gemini 4 Hydrogen"}]}}]}""".toByteArray()
            ex.responseHeaders.add("Content-Type", "application/json")
            ex.sendResponseHeaders(200, ok.size.toLong())
            ex.responseBody.use { it.write(ok) }
        }

        server.start()
        val port = server.address.port

        try {
            var nowMs = 1_800_000_000_000L
            val tracker = ProviderQuotaHealthTracker(clockMs = { nowMs })
            val cfg = EdgeAiRuntimeConfig(
                openai = ProviderEndpointConfig(
                    providerId = "openai",
                    baseUrl = "http://127.0.0.1:$port/v1",
                    apiKey = "sk-test",
                    fastModel = "gpt-6.2-sol",
                    flagshipModel = "gpt-6.2-sol",
                    reasoningModel = "gpt-6.2-astra"
                ),
                gemini = ProviderEndpointConfig(
                    providerId = "gemini",
                    baseUrl = "http://127.0.0.1:$port/v1beta",
                    apiKey = "gem-test",
                    fastModel = "gemini-3.8-flash",
                    flagshipModel = "gemini-4-argon"
                )
            )
            val engine = DualLlmEngine(
                httpClientProvider = { OkHttpClient() },
                runtimeConfig = cfg,
                roleRoutes = mapOf(
                    ModelRoleCategory.CHAT_PRIMARY to ModelRoleRoute(
                        primary = "openai:gpt-6.2-sol",
                        fallback = "gemini:gemini-4-hydrogen"
                    )
                ),
                quotaTracker = tracker
            )

            // 1. First turn: OpenAI 429 -> seamlessly completes on configured fallback Gemini 4 Hydrogen
            val r1 = engine.completeSync(RouteIntent.AUTO, "Dev", listOf(LlmTurnMessage("user", "解释量子纠缠")))
            assertEquals("gemini-4-hydrogen", r1.modelUsed)
            assertEquals(1, openAiHits.get())
            assertEquals(1, geminiHits.get())
            assertTrue(tracker.isInCooldown("openai"))

            // 2. Second turn during cooldown: skips OpenAI completely (0 wasted 429 calls)
            nowMs += 60L * 60L * 1000L
            val r2 = engine.completeSync(RouteIntent.AUTO, "Dev", listOf(LlmTurnMessage("user", "继续讲讲")))
            assertEquals("gemini-4-hydrogen", r2.modelUsed)
            assertEquals(1, openAiHits.get())
            assertEquals(2, geminiHits.get())

            // 3. After cooldown expires and OpenAI quota returns: half-open probe succeeds & restores Primary!
            openAiHealthy.set(true)
            nowMs += ProviderQuotaHealthTracker.DEFAULT_QUOTA_COOLDOWN_MS + 1_000L
            val r3 = engine.completeSync(RouteIntent.AUTO, "Dev", listOf(LlmTurnMessage("user", "再总结一下")))
            assertEquals("gpt-6.2-sol", r3.modelUsed)
            assertEquals(2, openAiHits.get())
            assertEquals(2, geminiHits.get())
            assertFalse(tracker.isInCooldown("openai"))
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun speechTranscribeFailsOverToGeminiAndSkipsCooledOpenAi() = runBlocking {
        val openAiHits = AtomicInteger(0)
        val geminiHits = AtomicInteger(0)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)

        server.createContext("/v1/audio/transcriptions") { ex ->
            openAiHits.incrementAndGet()
            val err = """{"error":{"type":"insufficient_quota","message":"You exceeded your current quota"}}""".toByteArray()
            ex.responseHeaders.add("Content-Type", "application/json")
            ex.sendResponseHeaders(429, err.size.toLong())
            ex.responseBody.use { it.write(err) }
        }

        server.createContext("/v1beta/models/gemini-3.5-transcribe:generateContent") { ex ->
            geminiHits.incrementAndGet()
            val ok = """{"candidates":[{"content":{"parts":[{"text":"测试语音转写成功"}]}}]}""".toByteArray()
            ex.responseHeaders.add("Content-Type", "application/json")
            ex.sendResponseHeaders(200, ok.size.toLong())
            ex.responseBody.use { it.write(ok) }
        }

        server.start()
        val port = server.address.port
        val tmpAudio = File.createTempFile("oms_transcribe_test", ".m4a").apply { writeBytes(byteArrayOf(1, 2, 3, 4)) }

        try {
            val tracker = ProviderQuotaHealthTracker()
            val cfg = EdgeAiRuntimeConfig(
                openai = ProviderEndpointConfig(
                    providerId = "openai",
                    baseUrl = "http://127.0.0.1:$port/v1",
                    apiKey = "sk-test",
                    fastModel = "gpt-6.2-sol",
                    flagshipModel = "gpt-6.2-sol",
                    transcribeModel = "gpt-live-transcribe"
                ),
                gemini = ProviderEndpointConfig(
                    providerId = "gemini",
                    baseUrl = "http://127.0.0.1:$port/v1beta",
                    apiKey = "gem-test",
                    fastModel = "gemini-3.8-flash",
                    flagshipModel = "gemini-4-argon"
                )
            )
            val llm = DualLlmEngine(
                httpClientProvider = { OkHttpClient() },
                runtimeConfig = cfg,
                roleRoutes = ModelCatalogRegistry.defaultRoleRoutes(),
                quotaTracker = tracker
            )
            val svc = CockpitAiServices({ OkHttpClient() }, llm)

            // First call: OpenAI hits 429 once (does NOT burn retries on 3 OpenAI models!) and fails over to Gemini
            val t1 = svc.transcribeAudioFile(tmpAudio)
            assertEquals("测试语音转写成功", t1)
            assertEquals(1, openAiHits.get())
            assertEquals(1, geminiHits.get())
            assertTrue(tracker.isInCooldown("openai"))

            // Second call: skips OpenAI directly
            val t2 = svc.transcribeAudioFile(tmpAudio)
            assertEquals("测试语音转写成功", t2)
            assertEquals(1, openAiHits.get())
            assertEquals(2, geminiHits.get())
        } finally {
            tmpAudio.delete()
            server.stop(0)
        }
    }
}
