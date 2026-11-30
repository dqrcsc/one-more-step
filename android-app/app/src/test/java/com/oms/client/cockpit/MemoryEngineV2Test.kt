package com.oms.client.cockpit

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MemoryEngineV2Test {

    @Test
    fun detectsHighSignalSingleTurnsAndIgnoresSmallTalk() {
        assertTrue(MemorySignalDetector.shouldTriggerSingleTurnDistill("记住我以后周三晚上不排会"))
        assertTrue(MemorySignalDetector.shouldTriggerSingleTurnDistill("我现在主力换 Antigravity 了，别再派 Codex"))
        assertTrue(MemorySignalDetector.shouldTriggerSingleTurnDistill("别每次都写那么长，我偏好先给结论"))
        assertFalse(MemorySignalDetector.shouldTriggerSingleTurnDistill("今天天气怎么样"))
        assertFalse(MemorySignalDetector.shouldTriggerSingleTurnDistill("好的"))
    }

    @Test
    fun composesCoreAnchorsAndTopicRelevantRecallWithinBudget() {
        val entries = listOf(
            LivingMemoryEntryUi("m1", "主力 Agent 使用 Antigravity", "explicit_tool", "profile", "workflow", 0.98, true),
            LivingMemoryEntryUi("m2", "回复偏好先给结论再展开", "manual", "profile", "style", 0.95, false),
            LivingMemoryEntryUi("m3", "出差偏好高铁靠窗与静谧酒店", "auto", "profile", "habits", 0.72, false),
            LivingMemoryEntryUi("m4", "正在推进 one_more_step 路由与记忆 V2 架构", "auto", "profile", "projects", 0.75, false),
            LivingMemoryEntryUi("m5", "喜欢周末喝手冲浅烘咖啡", "auto", "profile", "habits", 0.65, false),
            LivingMemoryEntryUi("m6", "日常使用小米手机与 Mac 联动", "auto", "profile", "identity", 0.80, false),
            LivingMemoryEntryUi("m7", "每周三晚上尽量不安排会议", "auto", "profile", "habits", 0.70, false),
            LivingMemoryEntryUi("m8", "关注 AI Agent 记忆与本体工程", "auto", "profile", "identity", 0.85, false),
            LivingMemoryEntryUi("m9", "家里常用 3D 打印机为拓竹 Bambu", "auto", "profile", "projects", 0.68, false),
            LivingMemoryEntryUi("m10", "出差订票常去上海虹桥枢纽", "auto", "profile", "habits", 0.60, false)
        )

        val travelBlock = MemoryPromptComposer.compose(
            MemoryPromptInput(
                currentUserQuery = "帮我规划下周去上海虹桥出差的行程",
                profileEntries = entries,
                desktopFocusItems = listOf("[Antigravity · one_more_step] 多 Agent 路由改造")
            )
        )
        assertTrue(travelBlock.contains("主力 Agent 使用 Antigravity"))
        assertTrue(travelBlock.contains("上海虹桥") || travelBlock.contains("高铁靠窗"))
        assertTrue(travelBlock.contains("memory_manage"))
        assertTrue(travelBlock.length <= 1650)

        val cadBlock = MemoryPromptComposer.compose(
            MemoryPromptInput(
                currentUserQuery = "帮我改一下拓竹 Bambu 3D 打印外壳参数",
                profileEntries = entries
            )
        )
        assertTrue(cadBlock.contains("拓竹 Bambu"))
    }
}
