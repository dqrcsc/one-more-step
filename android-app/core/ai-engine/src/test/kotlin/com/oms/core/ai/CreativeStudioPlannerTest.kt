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
            assertTrue(wire.contains("files/anchor123"))
            assertTrue(wire.contains("reference image"))
        } finally {
            server.stop(0)
        }
    }
}
