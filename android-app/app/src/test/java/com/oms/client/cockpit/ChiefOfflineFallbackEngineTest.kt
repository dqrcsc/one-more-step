package com.oms.client.cockpit

import android.app.Application
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.nio.file.Files

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28], application = Application::class)
class ChiefOfflineFallbackEngineTest {

    @Test
    fun parsesDirectHfTrendingModelsDeduplicatesQuantMirrorsAndRespondsOffline() {
        val rawHf = JSONArray()
            .put(
                JSONObject()
                    .put("id", "Qwen/Qwen4-35B-A3B")
                    .put("pipeline_tag", "image-text-to-text")
                    .put("likes", 5500)
                    .put("downloads", 102000)
                    .put("trendingScore", 4800)
                    .put("tags", JSONArray().put("vlm"))
            )
            .put(
                JSONObject()
                    .put("id", "bartowski/Qwen4-35B-A3B-GGUF")
                    .put("pipeline_tag", "text-generation")
                    .put("likes", 300)
                    .put("downloads", 9000)
                    .put("trendingScore", 900)
                    .put("tags", JSONArray().put("gguf"))
            )
            .put(
                JSONObject()
                    .put("id", "Amazon-FMR/Ergo-Agent")
                    .put("pipeline_tag", "text-generation")
                    .put("likes", 2400)
                    .put("downloads", 22500)
                    .put("trendingScore", 1900)
                    .put("tags", JSONArray().put("agent"))
            )
            .toString()

        val parsed = ChiefOfflineFallbackEngine.parseAndCurateHfModelsJson(rawHf, track = "all", limit = 5)
        assertTrue(parsed.optBoolean("ok"))
        assertEquals("phone_direct_hf", parsed.optString("source"))
        val items = parsed.optJSONObject("data")!!.optJSONArray("items")!!
        assertEquals(2, items.length())
        assertEquals("Qwen/Qwen4-35B-A3B", items.getJSONObject(0).optString("id"))
        assertEquals("Amazon-FMR/Ergo-Agent", items.getJSONObject(1).optString("id"))

        val tmpDir = Files.createTempDirectory("oms-chief-offline-test-").toFile()
        try {
            val engine = ChiefOfflineFallbackEngine(tmpDir)
            val cloudSnap = JSONObject()
                .put("v", 1)
                .put("generatedAtMs", System.currentTimeMillis() - 600_000L)
                .put(
                    "mail",
                    JSONObject()
                        .put("counts", JSONObject().put("urgent", 1).put("action", 2))
                        .put(
                            "messages",
                            JSONArray().put(
                                JSONObject()
                                    .put("fromName", "张三")
                                    .put("subject", "Q4 架构评审纪要")
                                    .put("oneLineSummary", "需确认上线排期")
                            )
                        )
                )
                .put(
                    "schedule",
                    JSONObject()
                        .put(
                            "today",
                            JSONArray().put(
                                JSONObject()
                                    .put("title", "产品评审会")
                                    .put("timeWindow", "15:00-16:00")
                            )
                        )
                        .put("dueTodayTodos", JSONArray().put(JSONObject().put("title", "准备 PPT")))
                )
                .put(
                    "drive",
                    JSONObject()
                        .put("ok", true)
                        .put("totalDocs", 5)
                        .put("totalIndexPapers", 23)
                        .put(
                            "recentTitles",
                            JSONArray()
                                .put("论文雷达: arXiv 每日论文雷达 2026-12-08")
                                .put("RSI 文献索引: 达尔文哥德尔机")
                        )
                )
            engine.saveCloudSnapshot(cloudSnap)
            val loaded = engine.loadSnapshot()
            assertNotNull(loaded)

            val mailRes = engine.buildOfflineResponse("chief_check_mail", emptyMap(), loaded)
            assertTrue(mailRes.optBoolean("ok"))
            assertTrue(mailRes.optBoolean("offlineFallback"))
            assertTrue(mailRes.optString("spokenSummary").contains("腾讯云加密快照"))
            assertTrue(mailRes.optString("spokenSummary").contains("张三"))

            val schedRes = engine.buildOfflineResponse(
                toolName = "chief_check_schedule",
                argsMap = mapOf("range" to "today"),
                snapshot = loaded,
                phoneCalendarSummary = "18:00 家庭晚餐"
            )
            assertTrue(schedRes.optBoolean("ok"))
            assertTrue(schedRes.optString("spokenSummary").contains("产品评审会"))
            assertTrue(schedRes.optString("spokenSummary").contains("家庭晚餐"))

            val briefRes = engine.buildOfflineResponse(
                toolName = "chief_daily_brief",
                argsMap = emptyMap(),
                snapshot = loaded,
                phoneCalendarSummary = "18:00 家庭晚餐",
                directRadar = parsed
            )
            assertTrue(briefRes.optBoolean("ok"))
            assertTrue(briefRes.optString("spokenSummary").contains("Qwen/Qwen4-35B-A3B"))

            val writeRes = engine.buildOfflineResponse("chief_mail_action", mapOf("action" to "send_draft"), loaded)
            assertFalse(writeRes.optBoolean("ok"))
            assertTrue(writeRes.optString("spokenSummary").contains("休眠"))

            val driveRes = engine.buildOfflineResponse("chief_drive_search", mapOf("query" to "达尔文"), loaded)
            assertTrue(driveRes.optBoolean("ok"))
            assertTrue(driveRes.optString("spokenSummary").contains("达尔文哥德尔机"))
        } finally {
            tmpDir.deleteRecursively()
        }
    }

    @Test
    fun watchdogDefaultsToSilentNoProactiveHeadsetSpeech() {
        val engine = AssistantWatchdogEngine(InMemoryWatchStore())
        val entry = engine.registerAgentWatch(
            threadId = "t1",
            backend = "agy",
            sessionId = "s1",
            taskTitle = "后台测试任务"
        )
        assertFalse(entry.speakOnHeadset)
    }
}
