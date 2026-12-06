package com.oms.client.cockpit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SituationalAndWatchdogTest {

    @Test
    fun buildsCompactSituationalHeaderWithinBudgetAcrossTiers() {
        val header = SituationalCapsuleBuilder.buildHeader(
            SituationalSnapshotInput(
                nowFormatted = "2026-11-29 21:00 星期日",
                activeTier = "WAN_WEBRTC",
                wanRelayConfigured = true,
                pairedMacName = "MacBook-Pro",
                headsetLabel = "AirPods Pro 已佩戴",
                upcomingCalendarLines = listOf("21:30 架构复盘 (30m)"),
                openTodos = listOf("验证云服务器跨网信箱", "给妈妈买礼物"),
                activeRemoteAgents = listOf("[Codex · 运行中] 修复超时 (one_more_step)")
            )
        )

        assertTrue(header.length <= 685)
        assertTrue(header.contains("户外跨网云端加密连回「MacBook-Pro」"))
        assertTrue(header.contains("AirPods Pro 已佩戴"))
        assertTrue(header.contains("21:30 架构复盘"))
        assertTrue(header.contains("给妈妈买礼物"))
        assertTrue(header.contains("[Codex · 运行中] 修复超时"))
    }

    @Test
    fun watchdogIgnoresRunningUpdatesReconcilesSessionIdAndFiresExactlyOnceOnCompletion() {
        val store = InMemoryWatchStore()
        val engine = AssistantWatchdogEngine(store)

        engine.registerAgentWatch(
            threadId = "thr_chat_01",
            backend = "codex",
            sessionId = "temp_req_01",
            taskTitle = "修复超时并跑测试",
            workspacePath = "/Users/dqrcsc/x_project/one_more_step",
            speakOnHeadset = true
        )
        assertEquals(1, engine.listActiveWatches().size)

        // Running update reconciles temp_req_01 -> real_codex_88 without firing
        val runningReports = engine.evaluateAgentEvent(
            backend = "codex",
            sessionId = "real_codex_88",
            previousSessionId = "temp_req_01",
            rawStatus = "running",
            stepSummary = "Running bun test"
        )
        assertTrue(runningReports.isEmpty())
        assertEquals("real_codex_88", engine.listActiveWatches().single().sessionId)

        // Reload engine on same store to prove persistence across process restarts
        val reloaded = AssistantWatchdogEngine(store)
        val completedReports = reloaded.evaluateAgentEvent(
            backend = "codex",
            sessionId = "real_codex_88",
            rawStatus = "COMPLETED",
            sessionTitle = "修复超时并跑测试",
            workspacePath = "/Users/dqrcsc/x_project/one_more_step",
            stepSummary = "All 34 tests passed"
        )
        assertEquals(1, completedReports.size)
        assertEquals("thr_chat_01", completedReports[0].watch.threadId)
        assertTrue(completedReports[0].assistantMarkdown.contains("one_more_step"))
        assertTrue(completedReports[0].assistantMarkdown.contains("All 34 tests passed"))

        // Second duplicate COMPLETED event must NOT double-fire
        val dupReports = reloaded.evaluateAgentEvent(
            backend = "codex",
            sessionId = "real_codex_88",
            rawStatus = "COMPLETED"
        )
        assertTrue(dupReports.isEmpty())
        assertTrue(reloaded.listActiveWatches().isEmpty())
    }

    @Test
    fun matchesWorkspacePathsByAliasBasenameAndDisplayName() {
        val projects = listOf(
            RemoteAgentProjectUi("/Users/dqrcsc/x_project/cad", "3D 参数化硬件外壳", "硬件", 3, 0, 1L),
            RemoteAgentProjectUi("/Users/dqrcsc/x_project/one_more_step", "青简协同底座", "主力", 12, 1, 2L)
        )
        assertEquals(
            "/Users/dqrcsc/x_project/one_more_step",
            AssistantToolCatalog.matchWorkspacePath("oms", projects, emptyList())
        )
        assertEquals(
            "/Users/dqrcsc/x_project/one_more_step",
            AssistantToolCatalog.matchWorkspacePath("青简", projects, emptyList())
        )
        assertEquals(
            "/Users/dqrcsc/x_project/cad",
            AssistantToolCatalog.matchWorkspacePath("3D外壳", listOf(projects[0]), emptyList())
        )
    }

    @Test
    fun assistantToolCatalogExposesChiefOfStaffTools() {
        val names = AssistantToolCatalog.ALL_TOOLS.map { it.name }.toSet()
        assertTrue("chief_check_mail" in names)
        assertTrue("chief_mail_action" in names)
        assertTrue("chief_check_schedule" in names)
        assertTrue("chief_prepare_meeting" in names)
        assertTrue("chief_hf_radar" in names)
        assertTrue("chief_daily_brief" in names)
    }
}
