package com.oms.core.ai

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetSocketAddress
import java.util.Base64
import java.util.concurrent.atomic.AtomicReference

class CreativeStudioPlannerTest {

    @Test
    fun roundTripsVideoAndSongSpecsAndConvertsSongToMvSpec() {
        val song = SongProjectSpec(
            projectId = "song_01",
            title = "海风代码",
            genreStyle = "City Pop, Electric Piano, Funky Bass",
            bpm = 112,
            vocalProfile = "清澈松弛女声",
            moodSummary = "周末海边度假",
            coverPrompt = "Minimalist seaside sunset vinyl cover",
            coverImagePath = "/tmp/cover.png",
            takeAPath = "/tmp/takeA.mp3",
            sections = listOf(
                SongLyricSection("[Verse 1]", "把电脑留在书房\n去追逐金色的浪"),
                SongLyricSection("[Chorus]", "海风吹过耳畔\n灵感自由生长")
            )
        )
        val decodedSong = SongProjectSpec.fromJson(song.toJson())
        assertNotNull(decodedSong)
        assertEquals("海风代码", decodedSong!!.title)
        assertEquals(112, decodedSong.bpm)
        assertTrue(decodedSong.buildProducerPrompt(false).contains("112 BPM"))
        assertTrue(decodedSong.buildProducerPrompt(true).contains("dynamic rhythmic variation"))

        val planner = CreativeStudioPlanner(DualLlmEngine({ OkHttpClient() }))
        val mvSpec = planner.convertSongToMvSpec(decodedSong, "/tmp/takeA.mp3")
        assertEquals("《海风代码》官方 MV", mvSpec.title)
        assertEquals("/tmp/takeA.mp3", mvSpec.bgmAudioPath)
        assertEquals("/tmp/cover.png", mvSpec.anchorImagePath)
        assertEquals(2, mvSpec.shots.size)

        val decodedVid = VideoProjectSpec.fromJson(mvSpec.toJson())
        assertNotNull(decodedVid)
        assertEquals(12, decodedVid!!.totalPlannedDurationSec)
    }

    @Test
    fun generateVideoShotSendsVariableDurationPortraitAspectAndReferenceUri() = runBlocking {
        val capturedBody = AtomicReference("")
        val fakeMp4 = byteArrayOf(0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/v1beta/interactions") { ex ->
            capturedBody.set(ex.requestBody.bufferedReader().readText())
            val respJson = """
                {
                  "id": "inter_shot_01",
                  "status": "completed",
                  "outputs": [
                    {
                      "type": "video",
                      "mime_type": "video/mp4",
                      "data": "${Base64.getEncoder().encodeToString(fakeMp4)}"
                    }
                  ]
                }
            """.trimIndent()
            val bytes = respJson.toByteArray()
            ex.responseHeaders.add("Content-Type", "application/json")
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        server.start()
        val port = server.address.port

        try {
            val client = OkHttpClient()
            val engine = CreativeMediaEngine(
                httpClientProvider = { client },
                runtimeConfigProvider = {
                    EdgeAiRuntimeConfig(
                        gemini = ProviderEndpointConfig(
                            providerId = "gemini",
                            baseUrl = "http://127.0.0.1:$port/v1beta",
                            apiKey = "gem-key",
                            fastModel = "gemini-3-flash-preview",
                            flagshipModel = "gemini-3.1-pro-preview"
                        )
                    )
                },
                roleSelectionProvider = { "gemini:gemini-omni-1.2-flash" }
            )

            val res = engine.generateVideoShot(
                prompt = "A developer walking along a sunny beach",
                aspectRatio = "9:16",
                durationSec = 8,
                resolution = "720p",
                referenceImageUri = "https://generativelanguage.googleapis.com/v1beta/files/anchor123"
            )
            assertEquals("video", res.mediaKind)
            assertEquals(8, res.bytes.size)
            val wire = capturedBody.get()
            assertTrue(wire.contains("\"aspect_ratio\":\"9:16\""))
            assertTrue(wire.contains("\"duration\":\"8s\""))
            assertTrue(wire.contains("\"delivery\":\"uri\""))
            assertTrue(wire.contains("https://generativelanguage.googleapis.com/files/anchor123"))
            assertTrue(wire.contains("reference image"))
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun generateVideoShotPollsFileActiveAndDownloadsFromV1BetaPath() = runBlocking {
        val fakeMp4 = byteArrayOf(0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6F, 0x6D)
        val pollHits = java.util.concurrent.atomic.AtomicInteger(0)
        val downloadPath = AtomicReference("")
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)

        server.createContext("/v1beta/interactions") { ex ->
            val respJson = """
                {
                  "id": "inter_uri_01",
                  "status": "completed",
                  "steps": [
                    {
                      "type": "model_output",
                      "content": [
                        {
                          "type": "video",
                          "mime_type": "video/mp4",
                          "uri": "https://generativelanguage.googleapis.com/files/vid999"
                        }
                      ]
                    }
                  ]
                }
            """.trimIndent()
            val bytes = respJson.toByteArray()
            ex.responseHeaders.add("Content-Type", "application/json")
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }

        server.createContext("/v1beta/files/vid999:download") { ex ->
            downloadPath.set(ex.requestURI.toString())
            ex.responseHeaders.add("Content-Type", "video/mp4")
            ex.sendResponseHeaders(200, fakeMp4.size.toLong())
            ex.responseBody.use { it.write(fakeMp4) }
        }

        server.createContext("/v1beta/files/vid999") { ex ->
            val hit = pollHits.incrementAndGet()
            val state = if (hit == 1) "PROCESSING" else "ACTIVE"
            val body = """{"name":"files/vid999","state":"$state"}""".toByteArray()
            ex.responseHeaders.add("Content-Type", "application/json")
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }

        server.start()
        val port = server.address.port
        try {
            val engine = CreativeMediaEngine(
                httpClientProvider = { OkHttpClient() },
                runtimeConfigProvider = {
                    EdgeAiRuntimeConfig(
                        gemini = ProviderEndpointConfig(
                            providerId = "gemini",
                            baseUrl = "http://127.0.0.1:$port/v1beta",
                            apiKey = "gem-key",
                            fastModel = "gemini-4-hydrogen",
                            flagshipModel = "gemini-4-argon"
                        )
                    )
                },
                roleSelectionProvider = { "gemini:gemini-omni-1.2-flash" }
            )

            val res = engine.generateVideoShot(
                prompt = "A golden retriever chasing a ball on sunny grass",
                aspectRatio = "16:9",
                durationSec = 10,
                resolution = "720p"
            )
            assertEquals("video", res.mediaKind)
            assertEquals(fakeMp4.size, res.bytes.size)
            assertTrue(pollHits.get() >= 2)
            assertEquals("/v1beta/files/vid999:download?alt=media", downloadPath.get())
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun planVideoStoryboardFallsBackCleanlyWhenLlmUnavailable() = runBlocking {
        val planner = CreativeStudioPlanner(DualLlmEngine({ OkHttpClient() }))
        val spec = planner.planVideoStoryboard("五岁红披风小男孩和金毛小狗草坪奔跑", "16:9")
        assertEquals("16:9", spec.aspectRatio)
        assertEquals("BLUEPRINT", spec.overallStatus)
        assertTrue(spec.shots.size >= 3)
    }

    @Test
    fun imageGenerationFailsOverFromOpenAiQuotaErrorSkipsDuringCooldownAndRecoversNextCycle() = runBlocking {
        assertEquals("openai:gpt-image-2.6-sunburst", ModelRoleCategory.IMAGE_GENERATION.defaultSelection)
        assertEquals("gemini:gemini-3-pro-image", ModelRoleCategory.IMAGE_GENERATION.defaultFallback)

        val fakePng = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
        val openAiHits = java.util.concurrent.atomic.AtomicInteger(0)
        val geminiHits = java.util.concurrent.atomic.AtomicInteger(0)
        val openAiQuotaRestored = java.util.concurrent.atomic.AtomicBoolean(false)
        val capturedGeminiBody = AtomicReference("")
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)

        server.createContext("/v1/images/generations") { ex ->
            openAiHits.incrementAndGet()
            if (!openAiQuotaRestored.get()) {
                val err = """{"error":{"message":"You exceeded your current quota","type":"insufficient_quota"}}""".toByteArray()
                ex.responseHeaders.add("Content-Type", "application/json")
                ex.sendResponseHeaders(429, err.size.toLong())
                ex.responseBody.use { it.write(err) }
            } else {
                val ok = """{"data":[{"b64_json":"${Base64.getEncoder().encodeToString(fakePng)}","revised_prompt":"Erhu"}]}""".toByteArray()
                ex.responseHeaders.add("Content-Type", "application/json")
                ex.sendResponseHeaders(200, ok.size.toLong())
                ex.responseBody.use { it.write(ok) }
            }
        }

        server.createContext("/v1beta/models/gemini-3-pro-image:generateContent") { ex ->
            geminiHits.incrementAndGet()
            capturedGeminiBody.set(ex.requestBody.bufferedReader().readText())
            val respJson = """
                {
                  "candidates": [
                    {
                      "content": {
                        "parts": [
                          {"text": "Scientific exploded view of Chinese Erhu"},
                          {"inlineData": {"mimeType": "image/png", "data": "${Base64.getEncoder().encodeToString(fakePng)}"}}
                        ]
                      }
                    }
                  ]
                }
            """.trimIndent()
            val bytes = respJson.toByteArray()
            ex.responseHeaders.add("Content-Type", "application/json")
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }

        server.start()
        val port = server.address.port

        try {
            var fakeNowMs = 1_800_000_000_000L
            val tracker = ProviderQuotaHealthTracker(clockMs = { fakeNowMs })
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
                    apiKey = "gem-key",
                    fastModel = "gemini-3.8-flash",
                    flagshipModel = "gemini-4-argon"
                )
            )
            val engine = CreativeMediaEngine(
                httpClientProvider = { OkHttpClient() },
                runtimeConfigProvider = { cfg },
                roleRouteProvider = { it.defaultRoute() },
                quotaTracker = tracker
            )

            // 1. Primary (OpenAI) hits 429 quota -> seamlessly falls back to Gemini & trips OpenAI cooldown
            val res1 = engine.generateCreativeMedia(ModelRoleCategory.IMAGE_GENERATION, "二胡结构分解示意图")
            assertEquals("image", res1.mediaKind)
            assertEquals("gemini-3-pro-image", res1.modelUsed)
            assertEquals(1, openAiHits.get())
            assertEquals(1, geminiHits.get())
            assertTrue(tracker.isInCooldown("openai"))
            assertTrue(capturedGeminiBody.get().contains("\"IMAGE\""))

            // 2. While OpenAI is in cooldown -> skips OpenAI completely (0 extra OpenAI hits!)
            fakeNowMs += 30L * 60L * 1000L
            val res2 = engine.generateCreativeMedia(ModelRoleCategory.IMAGE_GENERATION, "古琴分解图")
            assertEquals("gemini-3-pro-image", res2.modelUsed)
            assertEquals(1, openAiHits.get())
            assertEquals(2, geminiHits.get())

            // 3. Cooldown elapses (next cycle / 12h) and OpenAI quota is restored -> auto-probes & recovers Primary!
            openAiQuotaRestored.set(true)
            fakeNowMs += ProviderQuotaHealthTracker.DEFAULT_QUOTA_COOLDOWN_MS + 1_000L
            val res3 = engine.generateCreativeMedia(ModelRoleCategory.IMAGE_GENERATION, "琵琶分解图")
            assertEquals("gpt-image-2.6-sunburst", res3.modelUsed)
            assertEquals(2, openAiHits.get())
            assertEquals(2, geminiHits.get())
            assertTrue(!tracker.isInCooldown("openai"))
        } finally {
            server.stop(0)
        }
    }
}
