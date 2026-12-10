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

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28], application = Application::class)
class ProactiveChiefModelsTest {

    @Test
    fun parsesProactiveCardAndRoundTripsRichCardActions() {
        val raw = JSONObject()
            .put("cardId", "meeting:ev_42:pre_90m")
            .put("kind", "meeting_prep_ask")
            .put("title", "📅 会前沟通：架构评审")
            .put("subtitle", "即将开始 · 15:00-16:00")
            .put("assistantMarkdown", "距离会议还有 1.5 小时，需要我提前帮你准备材料吗？")
            .put("notificationTitle", "📅 会前准备提醒 · 15:00-16:00")
            .put("notificationBody", "架构评审 — 需要我提前准备材料吗？")
            .put("priority", "normal")
            .put("respectQuietHours", true)
            .put("createdAtMs", 1765260000000L)
            .put(
                "actions",
                JSONArray()
                    .put(
                        JSONObject()
                            .put("id", "prep_quick")
                            .put("label", "快速出提纲")
                            .put("style", "primary")
                            .put("mode", "chat_prompt")
                            .put("prompt", "帮我准备架构评审会前提纲")
                    )
                    .put(
                        JSONObject()
                            .put("id", "skip_prep")
                            .put("label", "不用准备")
                            .put("style", "ghost")
                            .put("mode", "chief_tool")
                            .put("toolName", "chief_proactive_dismiss")
                            .put("toolArgs", JSONObject().put("cardId", "meeting:ev_42:pre_90m"))
                            .put("resolvedLabel", "无需准备")
                    )
            )

        val payload = ProactiveChiefParser.parsePayload(raw)
        assertNotNull(payload)
        assertEquals("meeting:ev_42:pre_90m", payload!!.cardId)
        assertEquals("chief_meeting_prep", payload.toRichCardKind())
        assertEquals(2, payload.actions.size)

        val richCard = payload.toRichCardModel()
        assertEquals("chief_meeting_prep", richCard.kind)
        assertTrue(ProactiveChiefParser.isProactiveRichCardKind(richCard.kind))

        val decodedActions = ProactiveChiefParser.decodeActionsFromExtra(richCard.extra)
        assertEquals(2, decodedActions.size)
        assertEquals("prep_quick", decodedActions[0].id)
        assertEquals("chat_prompt", decodedActions[0].mode)
        assertEquals("chief_proactive_dismiss", decodedActions[1].toolName)
        assertEquals("无需准备", decodedActions[1].resolvedLabel)
    }

    @Test
    fun deduplicatesCardIdsAndEvaluatesQuietHoursCorrectly() {
        val store = InMemoryProactiveDedupeStore()
        assertTrue(store.markIfNew("mail:101"))
        assertFalse(store.markIfNew("mail:101"))
        assertTrue(store.markIfNew("drive:2026-12-09"))

        // Quiet hours 22:30 -> 07:30
        assertTrue(ProactiveQuietHours.isQuiet(22, 30))
        assertTrue(ProactiveQuietHours.isQuiet(23, 45))
        assertTrue(ProactiveQuietHours.isQuiet(0, 15))
        assertTrue(ProactiveQuietHours.isQuiet(7, 29))
        assertFalse(ProactiveQuietHours.isQuiet(7, 30))
        assertFalse(ProactiveQuietHours.isQuiet(14, 0))
        assertFalse(ProactiveQuietHours.isQuiet(22, 29))
    }

    @Test
    fun roundTripsProactiveConfigAndCustomQuietHours() {
        val custom = ProactiveChiefConfigUi(
            enabled = true,
            mailEveningEnabled = false,
            mailEveningTime = "20:00",
            eveMeetingEnabled = false,
            driveDailyTime = "08:45",
            quietStart = "21:00",
            quietEnd = "08:00"
        )
        val parsed = ProactiveChiefConfigUi.fromJson(custom.toJson())
        assertEquals(custom, parsed)
        assertFalse(parsed.mailEveningEnabled)
        assertFalse(parsed.eveMeetingEnabled)
        assertEquals("08:45", parsed.driveDailyTime)

        val cal2130 = java.util.Calendar.getInstance().apply {
            set(java.util.Calendar.HOUR_OF_DAY, 21)
            set(java.util.Calendar.MINUTE, 30)
        }
        assertTrue(ProactiveQuietHours.isQuietForConfig(parsed, cal2130.timeInMillis))
        val cal0900 = java.util.Calendar.getInstance().apply {
            set(java.util.Calendar.HOUR_OF_DAY, 9)
            set(java.util.Calendar.MINUTE, 0)
        }
        assertFalse(ProactiveQuietHours.isQuietForConfig(parsed, cal0900.timeInMillis))
    }

    @Test
    fun usesSuixingAssistantFallbackTitleAndMigratesLegacyThreadTitle() {
        val fallbackPayload = ProactiveChiefParser.parsePayload(
            JSONObject()
                .put("cardId", "drive:fallback:1")
                .put("kind", "drive_daily")
                .put("assistantMarkdown", "今日调研速览")
        )
        assertNotNull(fallbackPayload)
        assertEquals("随行助理提醒", fallbackPayload!!.title)

        val ctx = org.robolectric.RuntimeEnvironment.getApplication()
        val repo = ChatMemoryRepository(ctx)
        repo.ensureProactiveSecretaryThread()
        // Simulate legacy v4.6.0 thread title in SQLite and verify migration to 随行助理
        repo.renameThread(ChatMemoryRepository.PROACTIVE_SECRETARY_THREAD_ID, "随身秘书")
        val migrated = repo.ensureProactiveSecretaryThread()
        assertEquals(ChatMemoryRepository.PROACTIVE_SECRETARY_THREAD_ID, migrated.threadId)
        assertEquals("随行助理", migrated.title)
        repo.close()
    }
}
