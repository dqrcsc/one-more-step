package com.oms.client.cockpit

data class SituationalSnapshotInput(
    val nowFormatted: String,
    val activeTier: String,
    val wanRelayConfigured: Boolean = false,
    val pairedMacName: String = "Mac",
    val headsetLabel: String = "",
    val upcomingCalendarLines: List<String> = emptyList(),
    val openTodos: List<String> = emptyList(),
    val activeRemoteAgents: List<String> = emptyList()
)

/**
 * Zero-latency (<5ms) Situational Awareness Header builder (`< 280 tokens`).
 * Gives the Personal Assistant natural awareness of where the user is, whether home Mac is reachable,
 * upcoming 4h schedule, open commitments, and background Mac agent tasks without wasting a tool call.
 */
object SituationalCapsuleBuilder {
    private const val MAX_CHAR_BUDGET = 680

    fun buildHeader(input: SituationalSnapshotInput): String {
        val linkDesc = when (input.activeTier) {
            "LAN_WS" -> "在家/工位局域网直连「${input.pairedMacName}」（极速在线）"
            "BT_RFCOMM" -> "近场蓝牙直连「${input.pairedMacName}」"
            "WAN_WEBRTC" -> "户外跨网云端加密连回「${input.pairedMacName}」（远程在线）"
            else -> if (input.wanRelayConfigured) {
                "户外移动状态（云端密文信箱已就绪，可异步向「${input.pairedMacName}」派单）"
            } else {
                "手机独立离线状态（未连接 Mac）"
            }
        }
        val audioDesc = input.headsetLabel.trim().ifBlank { "手机扬声器/听筒模式" }

        val raw = buildString {
            appendLine("【当下实时情境快照（系统自动感知，无需重复询问用户）】")
            appendLine("- 时间：${input.nowFormatted}")
            appendLine("- 连接与空间：$linkDesc | 音频：$audioDesc")
            if (input.upcomingCalendarLines.isEmpty()) {
                appendLine("- 未来4小时日程：暂无已登记日程")
            } else {
                val joined = input.upcomingCalendarLines.take(3).joinToString("；") { it.trim().take(56) }
                appendLine("- 未来4小时日程：$joined")
            }
            if (input.openTodos.isNotEmpty()) {
                val todos = input.openTodos.take(3).joinToString("；") { it.trim().take(44) }
                appendLine("- 待跟进事项：$todos")
            }
            if (input.activeRemoteAgents.isNotEmpty()) {
                val agents = input.activeRemoteAgents.take(3).joinToString("；") { it.trim().take(60) }
                appendLine("- Mac 后台智能体任务：$agents")
            }
        }.trim()

        return if (raw.length <= MAX_CHAR_BUDGET) raw else raw.take(MAX_CHAR_BUDGET) + "…"
    }
}
