package com.oms.client.ui.cockpit

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.oms.client.cockpit.AttentionSnapshotUi
import com.oms.client.cockpit.ChiefAuditEventUi
import com.oms.client.cockpit.CockpitRuntimeCoordinator
import com.oms.client.cockpit.DurableWorkflowUi
import com.oms.client.cockpit.PersonalScheduleUi
import com.oms.client.cockpit.WorkflowRoutineUi
import com.oms.client.transport.PowerKeepAliveDiagnostics
import com.oms.client.transport.WanMailboxWakeJobService
import androidx.compose.ui.platform.LocalContext
import com.oms.client.ui.theme.OmsCircleIconButton
import com.oms.client.ui.theme.OmsIcons
import com.oms.client.ui.theme.OmsPrimaryButton
import com.oms.client.ui.theme.OmsSecondaryButton
import com.oms.client.ui.theme.OmsTheme
import com.oms.client.ui.theme.omsBounceClick
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private enum class ChiefHubTab(val label: String) {
    WORKFLOWS("工作流与例程"),
    SCHEDULES("定时与盯办"),
    ATTENTION("注意力与巡检"),
    AUDIT("审计与成本")
}

private fun formatHubTime(ms: Long): String {
    if (ms <= 0L) return "--"
    return SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(ms))
}

/**
 * v5.5 First-Class Mobile Chief Hub (主动参谋台).
 * Elevates Workflows, Saved Routines, Personal Schedules, Attention Budget, Heartbeat Patrol,
 * and the 24h Background Action & LLM Cost Audit Ledger into a 1-tap command center outside Settings.
 */
@Composable
fun ChiefHubModal(
    coordinator: CockpitRuntimeCoordinator,
    macConnected: Boolean,
    onOpenMemoryCenter: () -> Unit,
    onOpenProactiveSettings: () -> Unit,
    onQuickAskChief: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val palette = OmsTheme.colors
    val workflows by coordinator.workflowsFlow.collectAsState()
    val routines by coordinator.workflowRoutinesFlow.collectAsState()
    val schedules by coordinator.personalSchedulesFlow.collectAsState()
    val proactiveCfg by coordinator.proactiveConfigFlow.collectAsState()
    val memorySnapshot by coordinator.memoryCenterFlow.collectAsState()
    val auditSummary by coordinator.chiefAuditSummaryFlow.collectAsState()
    val isRefreshing by coordinator.isRefreshingChiefHubFlow.collectAsState()

    var selectedTab by remember { mutableStateOf(ChiefHubTab.WORKFLOWS) }

    LaunchedEffect(Unit, macConnected) {
        if (macConnected) {
            coordinator.refreshChiefHubOverview()
        }
    }

    val pendingApprovals = remember(workflows) { workflows.count { it.status == "waiting_user" } }
    val activeSchedules = remember(schedules) { schedules.count { it.enabled && !it.completed } }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(palette.canvas)
                .statusBarsPadding()
                .navigationBarsPadding()
        ) {
            // Top Bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(palette.topBar)
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(OmsIcons.Sparkles, null, tint = palette.accent, modifier = Modifier.size(20.dp))
                    Column {
                        Text(
                            text = "主动参谋台",
                            color = palette.textPrimary,
                            fontSize = 16.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                        Text(
                            text = if (macConnected) "已直连 Mac 参谋中枢" else "Mac 未连接 · 显示最近缓存",
                            color = if (macConnected) palette.success else palette.textTertiary,
                            fontSize = 11.sp
                        )
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    OmsSecondaryButton(
                        label = "巡检",
                        icon = OmsIcons.Bolt,
                        height = 32.dp,
                        onClick = { coordinator.runHeartbeatPatrolFromHub() }
                    )
                    OmsCircleIconButton(
                        icon = OmsIcons.Refresh,
                        contentDescription = "刷新参谋台",
                        size = 32.dp,
                        iconSize = 15.dp,
                        containerColor = palette.subtleSurface,
                        contentColor = if (isRefreshing) palette.accent else palette.textSecondary,
                        borderColor = palette.hairline,
                        onClick = { coordinator.refreshChiefHubOverview() }
                    )
                    OmsCircleIconButton(
                        icon = OmsIcons.Close,
                        contentDescription = "关闭",
                        size = 32.dp,
                        iconSize = 15.dp,
                        containerColor = palette.subtleSurface,
                        contentColor = palette.textSecondary,
                        borderColor = palette.hairline,
                        onClick = onDismiss
                    )
                }
            }

            // Compact KPI Strip
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                HubKpiPill(
                    label = "待拍板",
                    value = "$pendingApprovals",
                    highlight = pendingApprovals > 0,
                    modifier = Modifier.weight(1f)
                )
                HubKpiPill(
                    label = "定时/盯办",
                    value = "$activeSchedules",
                    highlight = false,
                    modifier = Modifier.weight(1f)
                )
                val usedBudget = memorySnapshot.attentionSnapshot?.todayNonUrgentUsed ?: 0
                val maxBudget = memorySnapshot.attentionSnapshot?.dailyNonUrgentBudget ?: proactiveCfg.dailyNonUrgentBudget
                HubKpiPill(
                    label = "今日配额",
                    value = "$usedBudget/$maxBudget",
                    highlight = false,
                    modifier = Modifier.weight(1f)
                )
                HubKpiPill(
                    label = "24h 费用",
                    value = "$${String.format(Locale.US, "%.3f", auditSummary?.estimatedCostUsd ?: 0.0)}",
                    highlight = false,
                    modifier = Modifier.weight(1f)
                )
            }

            // Tab Bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 14.dp, vertical = 2.dp),
                horizontalArrangement = Arrangement.spacedBy(7.dp)
            ) {
                ChiefHubTab.entries.forEach { tab ->
                    val selected = selectedTab == tab
                    val badge = when (tab) {
                        ChiefHubTab.WORKFLOWS -> if (pendingApprovals > 0) " ($pendingApprovals)" else ""
                        ChiefHubTab.SCHEDULES -> if (schedules.isNotEmpty()) " (${schedules.size})" else ""
                        ChiefHubTab.AUDIT -> if ((auditSummary?.totalEvents ?: 0) > 0) " (${auditSummary?.totalEvents})" else ""
                        else -> ""
                    }
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .background(if (selected) palette.accent else palette.subtleSurface)
                            .border(
                                0.7.dp,
                                if (selected) palette.accent else palette.hairline,
                                RoundedCornerShape(10.dp)
                            )
                            .omsBounceClick(shape = RoundedCornerShape(10.dp)) { selectedTab = tab }
                            .padding(horizontal = 12.dp, vertical = 7.dp)
                    ) {
                        Text(
                            text = "${tab.label}$badge",
                            color = if (selected) palette.onAccent else palette.textPrimary,
                            fontSize = 12.5.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium
                        )
                    }
                }
            }

            Spacer(Modifier.height(8.dp))

            // Main Content
            when (selectedTab) {
                ChiefHubTab.WORKFLOWS -> WorkflowsHubContent(
                    workflows = workflows,
                    routines = routines,
                    onApprove = { wfId -> coordinator.performWorkflowAction("approve", workflowId = wfId) },
                    onCancel = { wfId -> coordinator.performWorkflowAction("cancel", workflowId = wfId) },
                    onSaveRoutine = { wf ->
                        coordinator.performWorkflowAction("save_routine", workflowId = wf.workflowId, routineName = wf.title)
                    },
                    onRunRoutine = { rId -> coordinator.performWorkflowAction("run_routine", routineId = rId) },
                    onCreateViaChat = {
                        onDismiss()
                        onQuickAskChief("帮我创建一个多步骤持久化工作流：")
                    }
                )

                ChiefHubTab.SCHEDULES -> SchedulesHubContent(
                    schedules = schedules,
                    onToggle = { id, enabled -> coordinator.togglePersonalScheduleEnabled(id, enabled) },
                    onRunNow = { id -> coordinator.runPersonalScheduleNow(id) },
                    onDelete = { id -> coordinator.deletePersonalSchedule(id) },
                    onCreateViaChat = {
                        onDismiss()
                        onQuickAskChief("帮我新建一个个人定时任务或网页盯办：")
                    }
                )

                ChiefHubTab.ATTENTION -> AttentionHubContent(
                    proactiveCfg = proactiveCfg,
                    attention = memorySnapshot.attentionSnapshot,
                    entitiesCount = memorySnapshot.entities.size,
                    onRunHeartbeat = { coordinator.runHeartbeatPatrolFromHub() },
                    onOpenMemoryCenter = {
                        onDismiss()
                        onOpenMemoryCenter()
                    },
                    onOpenSettings = {
                        onDismiss()
                        onOpenProactiveSettings()
                    }
                )

                ChiefHubTab.AUDIT -> AuditHubContent(
                    audit = auditSummary,
                    onRefresh = { coordinator.refreshChiefAuditSummary() }
                )
            }
        }
    }
}

@Composable
private fun HubKpiPill(
    label: String,
    value: String,
    highlight: Boolean,
    modifier: Modifier = Modifier
) {
    val palette = OmsTheme.colors
    Column(
        modifier = modifier
            .background(if (highlight) palette.warningSoft else palette.subtleSurface, RoundedCornerShape(12.dp))
            .border(
                0.7.dp,
                if (highlight) palette.warning.copy(alpha = 0.55f) else palette.hairline,
                RoundedCornerShape(12.dp)
            )
            .padding(horizontal = 10.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.Start
    ) {
        Text(text = label, color = palette.textTertiary, fontSize = 10.5.sp, maxLines = 1)
        Spacer(Modifier.height(2.dp))
        Text(
            text = value,
            color = if (highlight) palette.warning else palette.textPrimary,
            fontSize = 15.sp,
            fontWeight = FontWeight.Bold,
            maxLines = 1
        )
    }
}

@Composable
private fun WorkflowsHubContent(
    workflows: List<DurableWorkflowUi>,
    routines: List<WorkflowRoutineUi>,
    onApprove: (String) -> Unit,
    onCancel: (String) -> Unit,
    onSaveRoutine: (DurableWorkflowUi) -> Unit,
    onRunRoutine: (String) -> Unit,
    onCreateViaChat: () -> Unit
) {
    val palette = OmsTheme.colors
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("持久化工作流 (${workflows.size})", color = palette.textSecondary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                OmsSecondaryButton(label = "新建工作流", icon = OmsIcons.Plus, height = 28.dp, onClick = onCreateViaChat)
            }
        }
        if (workflows.isEmpty()) {
            item {
                HubEmptyCard("暂无运行中或待拍板工作流。可随时在对话或语音中让助理发起跨步骤审批任务。")
            }
        } else {
            items(workflows, key = { it.workflowId }) { wf ->
                val isWaiting = wf.status == "waiting_user"
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(if (isWaiting) palette.warningSoft.copy(alpha = 0.45f) else palette.subtleSurface, RoundedCornerShape(14.dp))
                        .border(0.75.dp, if (isWaiting) palette.warning.copy(alpha = 0.6f) else palette.hairline, RoundedCornerShape(14.dp))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = wf.title,
                            color = palette.textPrimary,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            text = when (wf.status) {
                                "waiting_user" -> "待拍板"
                                "waiting_external" -> "等待外部事件"
                                "running" -> "运行中"
                                "completed" -> "已完成"
                                "cancelled" -> "已取消"
                                "failed" -> "异常"
                                else -> wf.status
                            },
                            color = if (isWaiting) palette.warning else palette.accent,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                    if (wf.goal.isNotBlank()) {
                        Text(wf.goal, color = palette.textSecondary, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    Text(
                        text = "进度：第 ${(wf.currentStepIndex + 1).coerceAtMost(wf.totalSteps.coerceAtLeast(1))} / ${wf.totalSteps.coerceAtLeast(1)} 步 · ${formatHubTime(wf.updatedAtMs)}",
                        color = palette.textTertiary,
                        fontSize = 11.sp
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (isWaiting) {
                            OmsPrimaryButton(label = "批准继续", height = 30.dp, onClick = { onApprove(wf.workflowId) })
                        }
                        if (isWaiting || wf.status == "running" || wf.status == "waiting_external") {
                            OmsSecondaryButton(label = "取消", height = 30.dp, onClick = { onCancel(wf.workflowId) })
                        }
                        if (wf.status == "completed") {
                            OmsSecondaryButton(label = "存为常用例程", height = 30.dp, onClick = { onSaveRoutine(wf) })
                        }
                    }
                }
            }
        }

        item {
            Spacer(Modifier.height(4.dp))
            Text("常用例程 (${routines.size})", color = palette.textSecondary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
        }
        if (routines.isEmpty()) {
            item {
                HubEmptyCard("暂无保存的常用例程。将跑通的工作流保存为模板后即可在此 1 键复用。")
            }
        } else {
            items(routines, key = { it.routineId }) { r ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(palette.subtleSurface, RoundedCornerShape(12.dp))
                        .border(0.7.dp, palette.hairline, RoundedCornerShape(12.dp))
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(r.name, color = palette.textPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                        Text("${r.stepCount} 步 · 已运行 ${r.runCount} 次", color = palette.textTertiary, fontSize = 11.sp)
                    }
                    OmsPrimaryButton(label = "一键运行", height = 30.dp, onClick = { onRunRoutine(r.routineId) })
                }
            }
        }
    }
}

@Composable
private fun SchedulesHubContent(
    schedules: List<PersonalScheduleUi>,
    onToggle: (String, Boolean) -> Unit,
    onRunNow: (String) -> Unit,
    onDelete: (String) -> Unit,
    onCreateViaChat: () -> Unit
) {
    val palette = OmsTheme.colors
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("个人定时与网页/邮件盯办 (${schedules.size})", color = palette.textSecondary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                OmsSecondaryButton(label = "新建定时", icon = OmsIcons.Plus, height = 28.dp, onClick = onCreateViaChat)
            }
        }
        if (schedules.isEmpty()) {
            item {
                HubEmptyCard("暂无定时或盯办规则。可直接说「每周五下午 4 点帮我汇总本周进展」或「帮我盯着某网页更新」。")
            }
        } else {
            items(schedules, key = { it.id }) { s ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(palette.subtleSurface, RoundedCornerShape(14.dp))
                        .border(0.7.dp, palette.hairline, RoundedCornerShape(14.dp))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = s.title,
                            color = palette.textPrimary,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.weight(1f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = if (s.enabled) "启用" else "已暂停",
                            color = if (s.enabled) palette.success else palette.textTertiary,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                    Text(
                        text = "${s.scheduleSummary.ifBlank { s.cronExpr.ifBlank { s.kind } }} · 下次 ${formatHubTime(s.nextRunAtMs)} · 已触发 ${s.runCount} 次",
                        color = palette.textTertiary,
                        fontSize = 11.5.sp
                    )
                    if (s.lastSummary.isNotBlank()) {
                        Text("最近：${s.lastSummary}", color = palette.textSecondary, fontSize = 12.sp, maxLines = 2)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OmsSecondaryButton(label = "试跑", height = 28.dp, onClick = { onRunNow(s.id) })
                        OmsSecondaryButton(
                            label = if (s.enabled) "暂停" else "恢复",
                            height = 28.dp,
                            onClick = { onToggle(s.id, !s.enabled) }
                        )
                        OmsSecondaryButton(label = "删除", height = 28.dp, onClick = { onDelete(s.id) })
                    }
                }
            }
        }
    }
}

@Composable
private fun AttentionHubContent(
    proactiveCfg: com.oms.client.cockpit.ProactiveChiefConfigUi,
    attention: AttentionSnapshotUi?,
    entitiesCount: Int,
    onRunHeartbeat: () -> Unit,
    onOpenMemoryCenter: () -> Unit,
    onOpenSettings: () -> Unit
) {
    val palette = OmsTheme.colors
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        item {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(palette.subtleSurface, RoundedCornerShape(14.dp))
                    .border(0.7.dp, palette.hairline, RoundedCornerShape(14.dp))
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text("注意力治理与主动策略", color = palette.textPrimary, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                Text(
                    text = "静默时段：${proactiveCfg.quietStart} - ${proactiveCfg.quietEnd} · 每日非紧急预算：${attention?.todayNonUrgentUsed ?: 0} / ${proactiveCfg.dailyNonUrgentBudget}",
                    color = palette.textSecondary,
                    fontSize = 12.sp
                )
                Text(
                    text = "已自动折叠低优提醒：${attention?.foldedCount ?: 0} 条 · 自动静默例会规则：${attention?.mutedMeetings?.size ?: 0} 条 · 实体知识节点：$entitiesCount 个",
                    color = palette.textTertiary,
                    fontSize = 11.5.sp
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OmsPrimaryButton(label = "立即全盘巡检", height = 32.dp, onClick = onRunHeartbeat)
                    OmsSecondaryButton(label = "实体与自学习规则", height = 32.dp, onClick = onOpenMemoryCenter)
                }
            }
        }
        item {
            val ctx = LocalContext.current
            var keepAlive by remember { mutableStateOf(PowerKeepAliveDiagnostics.inspect(ctx)) }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(palette.subtleSurface, RoundedCornerShape(14.dp))
                    .border(
                        0.7.dp,
                        if (keepAlive.isOptimal) palette.success.copy(alpha = 0.45f) else palette.warning.copy(alpha = 0.55f),
                        RoundedCornerShape(14.dp)
                    )
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = if (keepAlive.isOptimal) "后台强触达状态良好" else "后台防杀与唤醒自检",
                        color = palette.textPrimary,
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    Text(
                        text = if (keepAlive.isOptimal) "已就绪" else "待优化",
                        color = if (keepAlive.isOptimal) palette.success else palette.warning,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                }
                Text(
                    text = buildString {
                        append(if (keepAlive.ignoringBatteryOptimizations) "✓ 已关闭系统电池优化限制" else "✗ 尚未关闭电池优化（HyperOS 熄屏可能延迟推送）")
                        append("\n")
                        append(if (keepAlive.wakeJobScheduled) "✓ 15 分钟 OS 周期邮箱补收任务运行中" else "✗ 周期邮箱补收任务未调度")
                        append("\n")
                        append(if (keepAlive.notificationsGranted) "✓ 系统通知权限已授予" else "✗ 尚未授予系统通知权限")
                    },
                    color = palette.textSecondary,
                    fontSize = 11.5.sp,
                    lineHeight = 18.sp
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (!keepAlive.ignoringBatteryOptimizations) {
                        OmsPrimaryButton(
                            label = "去关闭电池限制",
                            height = 30.dp,
                            onClick = { PowerKeepAliveDiagnostics.openBatteryOptimizationSettings(ctx) }
                        )
                    }
                    OmsSecondaryButton(
                        label = "重新自检",
                        height = 30.dp,
                        onClick = {
                            WanMailboxWakeJobService.schedulePeriodicWake(ctx)
                            keepAlive = PowerKeepAliveDiagnostics.inspect(ctx)
                        }
                    )
                }
            }
        }
        item {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(palette.subtleSurface, RoundedCornerShape(14.dp))
                    .border(0.7.dp, palette.hairline, RoundedCornerShape(14.dp))
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Text("当前已开启的主动能力", color = palette.textPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                Text(
                    text = listOfNotNull(
                        if (proactiveCfg.heartbeatEnabled) "✓ 跨通道智能巡检 (${proactiveCfg.heartbeatTimes.joinToString("/")})" else null,
                        if (proactiveCfg.autoPreBriefEnabled) "✓ 会前 15 分钟 1 页预加工简报" else null,
                        if (proactiveCfg.autoMailDraftEnabled) "✓ 需回邮件自动起草（二次确认发信）" else null,
                        if (proactiveCfg.openLoopTrackerEnabled) "✓ 傍晚开放承诺清账 (${proactiveCfg.openLoopReviewTime})" else null,
                        if (proactiveCfg.attentionLearningEnabled) "✓ 注意力自适应降噪学习" else null
                    ).joinToString("\n").ifBlank { "当前主动策略均为关闭状态" },
                    color = palette.textSecondary,
                    fontSize = 12.sp,
                    lineHeight = 19.sp
                )
                Spacer(Modifier.height(4.dp))
                OmsSecondaryButton(label = "调整时间窗与详细参数", height = 30.dp, onClick = onOpenSettings)
            }
        }
    }
}

@Composable
private fun AuditHubContent(
    audit: com.oms.client.cockpit.ChiefAuditSummaryUi?,
    onRefresh: () -> Unit
) {
    val palette = OmsTheme.colors
    val events = audit?.recentEvents ?: emptyList()
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        item {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(palette.subtleSurface, RoundedCornerShape(14.dp))
                    .border(0.7.dp, palette.hairline, RoundedCornerShape(14.dp))
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "近 ${audit?.windowHours ?: 24} 小时后台审计与成本",
                        color = palette.textPrimary,
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    OmsSecondaryButton(label = "刷新", height = 26.dp, onClick = onRefresh)
                }
                Text(
                    text = "主动推送 ${audit?.proactiveDelivered ?: 0} · 折叠降噪 ${audit?.proactiveFolded ?: 0} · 定时 ${audit?.schedulesFired ?: 0} · 工作流 ${audit?.workflowSteps ?: 0} · 技能 ${audit?.skillInvocations ?: 0}",
                    color = palette.textSecondary,
                    fontSize = 11.5.sp
                )
                Text(
                    text = "Mac LLM：${audit?.llmCalls ?: 0} 次（失败 ${audit?.llmFailures ?: 0}） · Token ${((audit?.totalInputTokens ?: 0L) + (audit?.totalOutputTokens ?: 0L))} · 约 $${String.format(Locale.US, "%.4f", audit?.estimatedCostUsd ?: 0.0)}",
                    color = palette.textTertiary,
                    fontSize = 11.5.sp
                )
            }
        }
        if (events.isEmpty()) {
            item {
                HubEmptyCard("最近 24 小时暂无后台审计记录。连接 Mac 后会自动同步后台行动流水。")
            }
        } else {
            items(events, key = { it.id.ifBlank { "${it.createdAtMs}_${it.title}" } }) { ev: ChiefAuditEventUi ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(palette.subtleSurface, RoundedCornerShape(12.dp))
                        .border(0.65.dp, palette.hairline, RoundedCornerShape(12.dp))
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalArrangement = Arrangement.spacedBy(3.dp)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "[${ev.category}] ${ev.title}",
                            color = palette.textPrimary,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.weight(1f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(formatHubTime(ev.createdAtMs), color = palette.textTertiary, fontSize = 10.5.sp)
                    }
                    if (ev.summary.isNotBlank()) {
                        Text(ev.summary, color = palette.textSecondary, fontSize = 11.5.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
}

@Composable
private fun HubEmptyCard(text: String) {
    val palette = OmsTheme.colors
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .background(palette.subtleSurface, RoundedCornerShape(14.dp))
            .border(0.7.dp, palette.hairline, RoundedCornerShape(14.dp))
            .padding(16.dp)
    ) {
        Text(text = text, color = palette.textTertiary, fontSize = 12.5.sp, lineHeight = 19.sp)
    }
}
