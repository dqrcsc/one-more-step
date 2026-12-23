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

    @Test
    fun parsesV5ScheduleWatcherAndHeartbeatCardsAndExtendedConfig() {
        val cases = listOf(
            "custom_schedule" to "chief_custom_schedule",
            "watcher_alert" to "chief_watcher_alert",
            "heartbeat_insight" to "chief_heartbeat_insight"
        )
        for ((wireKind, richKind) in cases) {
            val payload = ProactiveChiefParser.parsePayload(
                JSONObject()
                    .put("cardId", "test:$wireKind:1")
                    .put("kind", wireKind)
                    .put("title", "测试标题 $wireKind")
                    .put("subtitle", "副标题")
                    .put("assistantMarkdown", "测试内容")
            )
            assertNotNull(payload)
            assertEquals(richKind, payload!!.toRichCardKind())
            assertTrue(ProactiveChiefParser.isProactiveRichCardKind(richKind))
        }

        val cfg = ProactiveChiefConfigUi(
            catchUpGraceMinutes = 120,
            heartbeatEnabled = true,
            heartbeatTimes = listOf("09:45", "16:00"),
            heartbeatWeekdaysOnly = false,
            heartbeatMaxDailyCards = 3
        )
        val roundTripped = ProactiveChiefConfigUi.fromJson(cfg.toJson())
        assertEquals(cfg, roundTripped)
        assertEquals(120, roundTripped.catchUpGraceMinutes)
        assertEquals(listOf("09:45", "16:00"), roundTripped.heartbeatTimes)
        assertFalse(roundTripped.heartbeatWeekdaysOnly)
        assertEquals(3, roundTripped.heartbeatMaxDailyCards)

        val schedArr = JSONArray().put(
            JSONObject()
                .put("id", "sched_a1b2")
                .put("title", "周五复盘本周邮件")
                .put("kind", "cron")
                .put("scheduleSummary", "每周五 16:00")
                .put("cronExpr", "0 16 * * 5")
                .put("actionKind", "chief_prompt")
                .put("enabled", true)
                .put("runCount", 4)
        )
        val parsedList = PersonalScheduleUi.listFromJsonArray(schedArr)
        assertEquals(1, parsedList.size)
        assertEquals("sched_a1b2", parsedList[0].id)
        assertEquals("每周五 16:00", parsedList[0].scheduleSummary)
        assertEquals(4, parsedList[0].runCount)
    }

    @Test
    fun parsesV51DraftPreviewPreBriefOpenLoopCardAndConfig() {
        val mailRaw = JSONObject()
            .put("cardId", "mail:m_100")
            .put("kind", "mail_alert")
            .put("title", "⚡ 紧急邮件：方案确认")
            .put("subtitle", "发件人：王总 · 已备好草稿")
            .put("assistantMarkdown", "已预起草回复")
            .put(
                "actions",
                JSONArray().put(
                    JSONObject()
                        .put("id", "confirm_send_draft")
                        .put("label", "审阅并发送草稿")
                        .put("style", "primary")
                        .put("mode", "confirm_draft_send")
                        .put("toolName", "chief_mail_action")
                        .put("toolArgs", JSONObject().put("action", "send_draft").put("draftId", "dr_100").put("confirmed", true))
                )
            )
            .put(
                "metadata",
                JSONObject().put(
                    "draftPreview",
                    JSONObject()
                        .put("draftId", "dr_100")
                        .put("to", JSONArray().put("wang@partner.com"))
                        .put("subject", "Re: 方案确认")
                        .put("bodyPreview", "王总您好，方案已确认。")
                )
            )

        val mailPayload = ProactiveChiefParser.parsePayload(mailRaw)!!
        assertEquals("confirm_draft_send", mailPayload.actions[0].mode)
        assertNotNull(mailPayload.draftPreview)
        assertEquals("dr_100", mailPayload.draftPreview!!.draftId)

        val mailRich = mailPayload.toRichCardModel()
        val decodedDraft = ProactiveChiefParser.decodeDraftPreviewFromExtra(mailRich.extra)
        assertNotNull(decodedDraft)
        assertEquals(listOf("wang@partner.com"), decodedDraft!!.to)
        assertEquals("王总您好，方案已确认。", decodedDraft.bodyPreview)

        val meetingRaw = JSONObject()
            .put("cardId", "meeting:ev_1:pre_90m")
            .put("kind", "meeting_prep_ask")
            .put("title", "📋 会前简报已备好：架构评审")
            .put("assistantMarkdown", "简报要点")
            .put(
                "metadata",
                JSONObject().put(
                    "preBrief",
                    JSONObject()
                        .put("bullets", JSONArray().put("要点一").put("要点二"))
                        .put("generatedBy", "llm")
                )
            )
        val meetingRich = ProactiveChiefParser.parsePayload(meetingRaw)!!.toRichCardModel()
        val decodedBrief = ProactiveChiefParser.decodePreBriefFromExtra(meetingRich.extra)
        assertNotNull(decodedBrief)
        assertEquals(listOf("要点一", "要点二"), decodedBrief!!.bullets)
        assertEquals("llm", decodedBrief.generatedBy)

        val loopPayload = ProactiveChiefParser.parsePayload(
            JSONObject()
                .put("cardId", "open_loop:review:2026-12-22")
                .put("kind", "open_loop_review")
                .put("title", "🔄 未闭环事项清理")
                .put("assistantMarkdown", "请确认 2 项未闭环事项")
        )!!
        assertEquals("chief_open_loop_review", loopPayload.toRichCardKind())
        assertTrue(ProactiveChiefParser.isProactiveRichCardKind("chief_open_loop_review"))

        val cfg = ProactiveChiefConfigUi(
            autoPreBriefEnabled = false,
            autoMailDraftEnabled = true,
            openLoopTrackerEnabled = true,
            openLoopReviewTime = "18:15",
            dailyNonUrgentBudget = 12,
            attentionLearningEnabled = false
        )
        val parsedCfg = ProactiveChiefConfigUi.fromJson(cfg.toJson())
        assertEquals(cfg, parsedCfg)
        assertFalse(parsedCfg.autoPreBriefEnabled)
        assertEquals("18:15", parsedCfg.openLoopReviewTime)
        assertEquals(12, parsedCfg.dailyNonUrgentBudget)
        assertFalse(parsedCfg.attentionLearningEnabled)
    }

    @Test
    fun verifiesV53OnDemandToolReductionAndWorkflowModels() {
        val fullChars = AssistantToolCatalog.estimateSchemaChars(AssistantToolCatalog.ALL_TOOLS)
        val coreChars = AssistantToolCatalog.estimateSchemaChars(AssistantToolCatalog.CORE_TOOLS)
        val reductionRatio = 1.0 - (coreChars.toDouble() / fullChars.toDouble())
        // Roadmap v5.3 acceptance: always-on tool schema tokens reduced by >= 40%
        assertTrue(
            "Expected >= 40% reduction, got ${(reductionRatio * 100).toInt()}% (core=$coreChars, full=$fullChars)",
            reductionRatio >= 0.40
        )

        // Default generic turn stays lean on CORE_TOOLS
        val genericTools = AssistantToolCatalog.selectToolsForTurn("帮我整理一下思路")
        assertEquals(AssistantToolCatalog.CORE_TOOLS.size, genericTools.size)
        assertTrue(genericTools.any { it.name == "mac_skill_search" })
        assertTrue(genericTools.any { it.name == "mac_skill_invoke" })
        assertTrue(genericTools.any { it.name == "chief_workflow_manage" })

        // Intent-specific turn mounts matching long-tail tools dynamically
        val videoTools = AssistantToolCatalog.selectToolsForTurn("帮我拍一个关于咖啡馆的短片视频")
        assertTrue(videoTools.any { it.name == "studio_plan_video" })
        assertFalse(videoTools.any { it.name == "studio_plan_song" })

        // Workflow checkpoint card & summary parsing
        val ckptPayload = ProactiveChiefParser.parsePayload(
            JSONObject()
                .put("cardId", "workflow:ckpt:wf_1:s1")
                .put("kind", "workflow_checkpoint")
                .put("title", "🧩 工作流待拍板：周报整理")
                .put("assistantMarkdown", "请批准继续")
        )!!
        assertEquals("chief_workflow_checkpoint", ckptPayload.toRichCardKind())
        assertTrue(ProactiveChiefParser.isProactiveRichCardKind("chief_workflow_checkpoint"))

        val wfList = DurableWorkflowUi.listFromJsonArray(
            JSONArray().put(
                JSONObject()
                    .put("workflowId", "wf_abc")
                    .put("title", "调研并起草邮件")
                    .put("status", "waiting_user")
                    .put("currentStepIndex", 1)
                    .put("totalSteps", 3)
            )
        )
        assertEquals(1, wfList.size)
        assertEquals("waiting_user", wfList[0].status)
        assertEquals(3, wfList[0].totalSteps)

        val rtnList = WorkflowRoutineUi.listFromJsonArray(
            JSONArray().put(
                JSONObject()
                    .put("routineId", "rtn_1")
                    .put("name", "每日拍板模板")
                    .put("stepCount", 3)
                    .put("runCount", 2)
            )
        )
        assertEquals(1, rtnList.size)
        assertEquals("每日拍板模板", rtnList[0].name)
        assertEquals(2, rtnList[0].runCount)
    }

    @Test
    @Suppress("UNCHECKED_CAST")
    fun verifiesV54DeliveryHintLiveVoiceParityAndAuditTool() {
        val desktopSilentPayload = ProactiveChiefParser.parsePayload(
            JSONObject()
                .put("cardId", "mail:desktop:1")
                .put("kind", "mail_alert")
                .put("title", "重要邮件")
                .put("assistantMarkdown", "请查看")
                .put("deliveryHint", "desktop_silent")
                .put("silentByHostDesktopActive", true)
        )!!
        assertEquals("desktop_silent", desktopSilentPayload.deliveryHint)
        assertTrue(desktopSilentPayload.silentByHostDesktopActive)

        val commutePayload = ProactiveChiefParser.parsePayload(
            JSONObject()
                .put("cardId", "meet:commute:1")
                .put("kind", "meeting_prep_ask")
                .put("title", "会前提醒")
                .put("assistantMarkdown", "还有 15 分钟开会")
                .put("metadata", JSONObject().put("deliveryHint", "commute_audio"))
        )!!
        assertEquals("commute_audio", commutePayload.deliveryHint)
        assertFalse(commutePayload.silentByHostDesktopActive)

        val openAiUpdate = com.oms.core.ai.RealtimeVoiceSessionEngine.buildOpenAiSessionUpdatePayload(
            instructions = "test",
            voice = "alloy",
            enableChiefTools = true
        )
        val openAiSession = openAiUpdate["session"] as Map<String, Any?>
        val openAiTools = openAiSession["tools"] as List<Map<String, Any?>>
        val openAiNames = openAiTools.mapNotNull { it["name"]?.toString() }.toSet()
        for (requiredName in listOf(
            "chief_schedule_manage",
            "chief_heartbeat_run",
            "chief_commitment_action",
            "chief_workflow_manage",
            "mac_skill_search",
            "mac_skill_invoke",
            "chief_audit_summary"
        )) {
            assertTrue("OpenAI Live Voice missing $requiredName", requiredName in openAiNames)
        }
        assertTrue(com.oms.core.ai.RealtimeVoiceSessionEngine.isLiveChiefOrSkillTool("mac_skill_invoke"))
        assertTrue(com.oms.core.ai.RealtimeVoiceSessionEngine.isLiveChiefOrSkillTool("chief_workflow_manage"))
        assertFalse(com.oms.core.ai.RealtimeVoiceSessionEngine.isLiveChiefOrSkillTool("web_search"))

        val auditTools = AssistantToolCatalog.selectToolsForTurn("你今天在后台干了什么，花了多少钱？")
        assertTrue(auditTools.any { it.name == "chief_audit_summary" })
    }

    @Test
    fun verifiesV55ChiefAuditModelsParsing() {
        val raw = JSONObject()
            .put("windowHours", 24)
            .put("totalEvents", 14)
            .put("llmCalls", 6)
            .put("llmFailures", 1)
            .put("totalInputTokens", 4200)
            .put("totalOutputTokens", 1300)
            .put("estimatedCostUsd", 0.0021)
            .put("proactiveDelivered", 4)
            .put("proactiveFolded", 2)
            .put("schedulesFired", 2)
            .put("workflowSteps", 3)
            .put("skillInvocations", 1)
            .put(
                "recentEvents",
                JSONArray().put(
                    JSONObject()
                        .put("id", "aud_1")
                        .put("category", "llm_call")
                        .put("action", "text")
                        .put("title", "schedule_chief_prompt (gpt-4o-mini)")
                        .put("summary", "in:400 out:120")
                        .put("status", "ok")
                        .put("createdAtMs", 1735000000000L)
                )
            )
        val parsed = ChiefAuditSummaryUi.fromJson(raw)!!
        assertEquals(24, parsed.windowHours)
        assertEquals(14, parsed.totalEvents)
        assertEquals(6, parsed.llmCalls)
        assertEquals(4200L, parsed.totalInputTokens)
        assertEquals(4, parsed.proactiveDelivered)
        assertEquals(2, parsed.proactiveFolded)
        assertEquals(1, parsed.recentEvents.size)
        assertEquals("aud_1", parsed.recentEvents[0].id)
        assertEquals("llm_call", parsed.recentEvents[0].category)
    }
}
