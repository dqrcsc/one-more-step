package com.oms.client.ui.cockpit

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import com.oms.client.cockpit.AgentRoutingPolicy
import com.oms.client.cockpit.AgentWorkspaceDiffUi
import com.oms.client.cockpit.AssistantRichCardModel
import com.oms.client.cockpit.ProactiveCardActionUi
import com.oms.client.cockpit.ProactiveChiefParser
import com.oms.client.cockpit.CockpitRuntimeCoordinator
import com.oms.client.cockpit.OmsDiagnosticSnapshot
import com.oms.client.cockpit.RemoteAgentSessionUi
import com.oms.client.ui.theme.OmsFeedbackController
import com.oms.client.ui.theme.OmsIcons
import com.oms.client.ui.theme.OmsPrimaryButton
import com.oms.client.ui.theme.OmsSecondaryButton
import com.oms.client.ui.theme.OmsSurfaceCard
import com.oms.client.ui.theme.OmsTheme
import com.oms.client.ui.theme.OmsToastKind
import kotlinx.coroutines.launch

@Composable
fun ExecutiveToolBadgesStrip(
    badges: List<String>,
    modifier: Modifier = Modifier
) {
    if (badges.isEmpty()) return
    val palette = OmsTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        badges.forEach { badge ->
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
                modifier = Modifier
                    .clip(RoundedCornerShape(10.dp))
                    .background(palette.subtleSurface)
                    .border(0.6.dp, palette.hairline, RoundedCornerShape(10.dp))
                    .padding(horizontal = 8.dp, vertical = 4.dp)
            ) {
                Icon(
                    imageVector = OmsIcons.Check,
                    contentDescription = null,
                    tint = palette.accent,
                    modifier = Modifier.size(12.dp)
                )
                Text(
                    text = badge,
                    color = palette.textSecondary,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1
                )
            }
        }
    }
}

@Composable
fun InlineAssistantRichCardView(
    threadId: String,
    messageId: String,
    card: AssistantRichCardModel,
    coordinator: CockpitRuntimeCoordinator,
    onOpenInMissionHub: (RemoteAgentSessionUi) -> Unit,
    onLaunchLiveVoice: (String) -> Unit = {}
) {
    when (card.kind) {
        "chief_mail_alert",
        "chief_mail_digest",
        "chief_meeting_prep",
        "chief_drive_daily",
        "chief_custom_schedule",
        "chief_watcher_alert",
        "chief_heartbeat_insight",
        "chief_open_loop_review",
        "chief_workflow_checkpoint" -> InlineProactiveChiefCard(
            threadId = threadId,
            messageId = messageId,
            card = card,
            coordinator = coordinator,
            onLaunchLiveVoice = onLaunchLiveVoice
        )
        "remote_agent" -> InlineRemoteAgentLiveCard(
            card = card,
            coordinator = coordinator,
            onOpenInMissionHub = onOpenInMissionHub
        )
        "todo_commitment" -> InlineTodoRichCard(
            card = card,
            coordinator = coordinator
        )
        "watch_registered" -> InlineWatchStatusPill(card = card)
        "studio_video" -> VideoStoryboardStudioCard(
            threadId = threadId,
            messageId = messageId,
            card = card,
            coordinator = coordinator
        )
        "studio_song" -> SongProducerStudioCard(
            threadId = threadId,
            messageId = messageId,
            card = card,
            coordinator = coordinator
        )
        "oms_diagnostic" -> InlineOmsDiagnosticCard(
            card = card,
            coordinator = coordinator
        )
        "memory_saved" -> InlineMemorySavedPill(
            card = card,
            coordinator = coordinator
        )
    }
}

@Composable
private fun InlineRemoteAgentLiveCard(
    card: AssistantRichCardModel,
    coordinator: CockpitRuntimeCoordinator,
    onOpenInMissionHub: (RemoteAgentSessionUi) -> Unit
) {
    val palette = OmsTheme.colors
    val scope = rememberCoroutineScope()
    val sessions by coordinator.agentSessionsFlow.collectAsState()
    val liveSession = remember(sessions, card.backend, card.sessionId) {
        sessions.firstOrNull {
            it.backend == card.backend && it.sessionId == card.sessionId
        }
    }

    val statusRaw = (liveSession?.status ?: card.status).lowercase()
    val isRunning = statusRaw == "running" || statusRaw == "queued_mailbox"
    val isError = statusRaw == "error" || statusRaw == "failed"
    val statusLabel = when {
        statusRaw == "queued_mailbox" -> "☁️ 云端密文待发"
        isRunning -> "运行中"
        isError -> "执行异常"
        statusRaw in setOf("completed", "done", "idle") -> "已就绪"
        else -> statusRaw.ifBlank { "已派发" }
    }
    val statusColor = when {
        isRunning -> palette.accent
        isError -> palette.danger
        else -> Color(0xFF10B981)
    }
    val agentLabel = when (card.backend.lowercase()) {
        "agy", "antigravity" -> "Antigravity"
        "workbuddy" -> "WorkBuddy"
        "opencode" -> "OpenCode"
        else -> "Codex"
    }
    val workspacePath = liveSession?.workspacePath?.ifBlank { card.workspacePath } ?: card.workspacePath
    val repoName = workspacePath.substringAfterLast('/').ifBlank { "Mac 工作区" }
    val summaryLine = liveSession?.lastSummary?.takeIf { it.isNotBlank() } ?: card.subtitle

    var showInlineDiff by remember(card.cardId) { mutableStateOf(false) }
    var isLoadingDiff by remember(card.cardId) { mutableStateOf(false) }
    var diffSnap by remember(card.cardId) { mutableStateOf<AgentWorkspaceDiffUi?>(null) }
    var showReassignMenu by remember(card.cardId) { mutableStateOf(false) }

    OmsSurfaceCard(
        cornerRadius = 16.dp,
        contentPadding = PaddingValues(13.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 6.dp)
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .clip(CircleShape)
                            .background(statusColor)
                    )
                    Text(
                        text = "$agentLabel · $repoName",
                        color = palette.textPrimary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                Text(
                    text = statusLabel,
                    color = statusColor,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }

            Text(
                text = liveSession?.title?.ifBlank { card.title } ?: card.title,
                color = palette.textPrimary,
                fontSize = 13.5.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )

            if (summaryLine.isNotBlank()) {
                Text(
                    text = summaryLine,
                    color = palette.textSecondary,
                    fontSize = 12.sp,
                    lineHeight = 17.sp,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (workspacePath.isNotBlank()) {
                    OmsSecondaryButton(
                        label = "查看 Diff",
                        icon = OmsIcons.Terminal,
                        height = 30.dp,
                        onClick = {
                            showInlineDiff = true
                            isLoadingDiff = true
                            scope.launch {
                                val target = liveSession ?: RemoteAgentSessionUi(
                                    sessionId = card.sessionId,
                                    backend = card.backend.ifBlank { "codex" },
                                    origin = "mobile",
                                    title = card.title,
                                    workspacePath = workspacePath,
                                    status = statusRaw,
                                    lastSummary = summaryLine,
                                    updatedAtMs = System.currentTimeMillis(),
                                    canContinue = true
                                )
                                diffSnap = runCatching { coordinator.fetchAgentWorkspaceDiff(target) }.getOrNull()
                                isLoadingDiff = false
                            }
                        }
                    )
                }

                if (card.sessionId.isNotBlank() && !card.sessionId.startsWith("mailbox_")) {
                    OmsSecondaryButton(
                        label = "进协同舱",
                        icon = OmsIcons.Laptop,
                        height = 30.dp,
                        onClick = {
                            val target = liveSession ?: RemoteAgentSessionUi(
                                sessionId = card.sessionId,
                                backend = card.backend.ifBlank { "codex" },
                                origin = "mobile",
                                title = card.title,
                                workspacePath = workspacePath,
                                status = statusRaw,
                                lastSummary = summaryLine,
                                updatedAtMs = System.currentTimeMillis(),
                                canContinue = true
                            )
                            onOpenInMissionHub(target)
                        }
                    )
                }

                if (isRunning && card.sessionId.isNotBlank() && !card.sessionId.startsWith("mailbox_")) {
                    OmsSecondaryButton(
                        label = "中止",
                        icon = OmsIcons.StopSquare,
                        height = 30.dp,
                        contentColor = palette.danger,
                        onClick = {
                            coordinator.cancelRemoteAgentSession(card.backend.ifBlank { "agy" }, card.sessionId)
                        }
                    )
                }

                Box {
                    OmsSecondaryButton(
                        label = "改派",
                        height = 30.dp,
                        onClick = { showReassignMenu = true }
                    )
                    DropdownMenu(
                        expanded = showReassignMenu,
                        onDismissRequest = { showReassignMenu = false },
                        modifier = Modifier.background(palette.composer)
                    ) {
                        AgentRoutingPolicy.ALL_BACKENDS.forEach { targetBackend ->
                            if (targetBackend != AgentRoutingPolicy.normalizeBackend(card.backend, "agy")) {
                                DropdownMenuItem(
                                    text = {
                                        Text(
                                            text = "改派给 ${AgentRoutingPolicy.backendDisplayLabel(targetBackend)}",
                                            color = palette.textPrimary,
                                            fontSize = 13.sp
                                        )
                                    },
                                    onClick = {
                                        showReassignMenu = false
                                        coordinator.reassignAgentCard(card, targetBackend) { ok, msg ->
                                            OmsFeedbackController.show(
                                                msg,
                                                if (ok) OmsToastKind.SUCCESS else OmsToastKind.WARNING
                                            )
                                        }
                                    }
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (showInlineDiff) {
        InlineChatDiffModal(
            workspacePath = workspacePath,
            isLoading = isLoadingDiff,
            diff = diffSnap,
            onDismiss = { showInlineDiff = false }
        )
    }
}

@Composable
private fun InlineOmsDiagnosticCard(
    card: AssistantRichCardModel,
    coordinator: CockpitRuntimeCoordinator
) {
    val palette = OmsTheme.colors
    var dispatched by remember(card.cardId) { mutableStateOf(card.status == "dispatched") }
    var dispatching by remember(card.cardId) { mutableStateOf(false) }

    OmsSurfaceCard(
        cornerRadius = 16.dp,
        borderColor = palette.warning.copy(alpha = 0.45f),
        contentPadding = PaddingValues(13.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 6.dp)
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                text = "🩺 ${card.title}",
                color = palette.textPrimary,
                fontSize = 13.5.sp,
                fontWeight = FontWeight.SemiBold
            )
            if (card.subtitle.isNotBlank()) {
                Text(
                    text = card.subtitle,
                    color = palette.textSecondary,
                    fontSize = 12.sp,
                    lineHeight = 17.sp,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis
                )
            }
            OmsPrimaryButton(
                label = when {
                    dispatched -> "✓ 已转交 Antigravity · one_more_step"
                    dispatching -> "正在打包诊断上下文…"
                    else -> "🩺 一键转交 Antigravity 诊断修复"
                },
                enabled = !dispatched && !dispatching,
                height = 34.dp,
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    val snap = OmsDiagnosticSnapshot.fromJsonString(card.extra)
                        ?: OmsDiagnosticRecorderFallback.fromCard(card)
                    dispatching = true
                    coordinator.dispatchDiagnosticToAntigravity(snap) { ok, msg ->
                        dispatching = false
                        if (ok) dispatched = true
                        OmsFeedbackController.show(
                            msg,
                            if (ok) OmsToastKind.SUCCESS else OmsToastKind.WARNING
                        )
                    }
                }
            )
        }
    }
}

private object OmsDiagnosticRecorderFallback {
    fun fromCard(card: AssistantRichCardModel): OmsDiagnosticSnapshot = OmsDiagnosticSnapshot(
        snapshotId = card.cardId,
        capturedAtMs = System.currentTimeMillis(),
        appVersion = "4.0.0",
        transportTier = "UNKNOWN",
        source = "chat_error",
        errorType = card.title.removePrefix("检测到异常：").ifBlank { "RuntimeError" },
        errorMessage = card.subtitle,
        stackTraceHead = ""
    )
}

@Composable
private fun InlineMemorySavedPill(
    card: AssistantRichCardModel,
    coordinator: CockpitRuntimeCoordinator
) {
    val palette = OmsTheme.colors
    var undone by remember(card.cardId) { mutableStateOf(false) }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 6.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(palette.subtleSurface)
            .border(0.6.dp, palette.hairline, RoundedCornerShape(14.dp))
            .padding(horizontal = 12.dp, vertical = 9.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = if (undone) "已撤销该记忆" else "🧠 ${card.title}",
                color = if (undone) palette.textTertiary else palette.accent,
                fontSize = 11.5.sp,
                fontWeight = FontWeight.SemiBold
            )
            if (card.subtitle.isNotBlank()) {
                Text(
                    text = card.subtitle,
                    color = if (undone) palette.textTertiary else palette.textPrimary,
                    fontSize = 12.5.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
        if (!undone) {
            OmsSecondaryButton(
                label = "撤销",
                height = 28.dp,
                contentColor = palette.textSecondary,
                onClick = {
                    undone = true
                    coordinator.deleteMemoryCenterEntry(
                        com.oms.client.cockpit.LivingMemoryEntryUi(
                            id = card.sessionId.ifBlank { card.cardId },
                            text = card.subtitle,
                            source = "explicit_tool",
                            category = "profile",
                            dimension = card.status.ifBlank { "identity" }
                        )
                    )
                    OmsFeedbackController.show("已撤销并屏蔽该记忆", OmsToastKind.INFO)
                }
            )
        }
    }
}

@Composable
private fun InlineTodoRichCard(
    card: AssistantRichCardModel,
    coordinator: CockpitRuntimeCoordinator
) {
    val palette = OmsTheme.colors
    val brief by coordinator.secretaryBriefFlow.collectAsState()
    val matchedLoop = remember(brief, card.sessionId, card.title) {
        brief?.openLoops?.firstOrNull {
            (card.sessionId.isNotBlank() && it.id == card.sessionId) || it.title == card.title
        }
    }
    var localDone by remember(card.cardId) { mutableStateOf(card.status == "done") }
    val isDone = if (matchedLoop != null) matchedLoop.status == "done" else localDone

    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 6.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(palette.subtleSurface)
            .border(0.7.dp, palette.hairline, RoundedCornerShape(14.dp))
            .clickable {
                if (matchedLoop != null) {
                    coordinator.toggleCommitment(matchedLoop.id)
                } else {
                    localDone = !localDone
                }
            }
            .padding(horizontal = 12.dp, vertical = 10.dp)
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(18.dp)
                .clip(CircleShape)
                .background(if (isDone) palette.accent else Color.Transparent)
                .border(1.4.dp, palette.accent, CircleShape)
        ) {
            if (isDone) {
                Icon(OmsIcons.Check, contentDescription = null, tint = Color.White, modifier = Modifier.size(11.dp))
            }
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = card.title,
                color = if (isDone) palette.textTertiary else palette.textPrimary,
                fontSize = 13.5.sp,
                fontWeight = FontWeight.Medium
            )
            if (card.subtitle.isNotBlank()) {
                Text(
                    text = card.subtitle,
                    color = palette.accent,
                    fontSize = 11.5.sp
                )
            }
        }
    }
}

@Composable
private fun InlineWatchStatusPill(card: AssistantRichCardModel) {
    val palette = OmsTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier
            .padding(top = 6.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(palette.accentSoft)
            .padding(horizontal = 10.dp, vertical = 6.dp)
    ) {
        Icon(OmsIcons.Check, contentDescription = null, tint = palette.accent, modifier = Modifier.size(13.dp))
        Text(
            text = card.title.ifBlank { "已开启后台盯办 · 任务完工将主动通知汇报" },
            color = palette.accent,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium
        )
    }
}

@Composable
private fun InlineChatDiffModal(
    workspacePath: String,
    isLoading: Boolean,
    diff: AgentWorkspaceDiffUi?,
    onDismiss: () -> Unit
) {
    val palette = OmsTheme.colors
    val expanded = remember { mutableStateListOf<String>() }

    Dialog(onDismissRequest = onDismiss) {
        OmsSurfaceCard(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 220.dp, max = 560.dp)
        ) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "代码变更审阅 · ${workspacePath.substringAfterLast('/')}",
                        color = palette.textPrimary,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    OmsSecondaryButton(label = "关闭", height = 28.dp, onClick = onDismiss)
                }
                when {
                    isLoading -> Box(Modifier.fillMaxWidth().padding(vertical = 32.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = palette.accent, strokeWidth = 2.dp, modifier = Modifier.size(20.dp))
                    }
                    diff == null || !diff.isGitRepo -> Text("暂时无法拉取该目录 Git Diff（请确认 Mac 在线）。", color = palette.textSecondary, fontSize = 13.sp)
                    diff.files.isEmpty() -> Text("分支 ${diff.branch} 当前工作区干净，暂无未提交改动。", color = palette.textSecondary, fontSize = 13.sp)
                    else -> {
                        Text(
                            text = "分支 ${diff.branch} · ${diff.totalFiles} 个文件 (+${diff.totalAdditions} / -${diff.totalDeletions})",
                            color = palette.accent,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                        LazyColumn(
                            modifier = Modifier.fillMaxWidth().weight(1f, fill = false),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            items(diff.files, key = { it.path }) { f ->
                                val open = expanded.contains(f.path) || diff.files.size <= 3
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(palette.subtleSurface)
                                        .clickable {
                                            if (expanded.contains(f.path)) expanded.remove(f.path) else expanded.add(f.path)
                                        }
                                        .padding(9.dp),
                                    verticalArrangement = Arrangement.spacedBy(5.dp)
                                ) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text("[${f.status}] ${f.path}", color = palette.textPrimary, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                                        Text("+${f.additions} -${f.deletions}", color = palette.textSecondary, fontSize = 11.sp)
                                    }
                                    if (open && f.patchExcerpt.isNotBlank()) {
                                        Column(
                                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp)).background(palette.canvas).padding(7.dp)
                                        ) {
                                            f.patchExcerpt.lineSequence().take(60).forEach { ln ->
                                                val c = when {
                                                    ln.startsWith("+") && !ln.startsWith("+++") -> Color(0xFF10B981)
                                                    ln.startsWith("-") && !ln.startsWith("---") -> palette.danger
                                                    ln.startsWith("@@") -> palette.accent
                                                    else -> palette.textSecondary
                                                }
                                                Text(ln, color = c, fontSize = 10.5.sp, lineHeight = 14.5.sp)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun InlineProactiveChiefCard(
    threadId: String,
    messageId: String,
    card: AssistantRichCardModel,
    coordinator: CockpitRuntimeCoordinator,
    onLaunchLiveVoice: (String) -> Unit
) {
    val palette = OmsTheme.colors
    val actions = remember(card.extra) { ProactiveChiefParser.decodeActionsFromExtra(card.extra) }
    val draftPreview = remember(card.extra) { ProactiveChiefParser.decodeDraftPreviewFromExtra(card.extra) }
    val preBrief = remember(card.extra) { ProactiveChiefParser.decodePreBriefFromExtra(card.extra) }
    val resolvedText = remember(card.extra, card.status) {
        ProactiveChiefParser.decodeResolvedLabelFromExtra(card.extra).ifBlank { "已处理" }
    }
    val isResolved = card.status.equals("RESOLVED", ignoreCase = true)
    var draftExpanded by remember(card.cardId) { mutableStateOf(false) }
    var preBriefExpanded by remember(card.cardId) { mutableStateOf(true) }
    var pendingConfirmDraftAction by remember(card.cardId) { mutableStateOf<ProactiveCardActionUi?>(null) }

    val (badgeLabel, badgeTint) = when (card.kind) {
        "chief_mail_alert" -> "重要邮件" to palette.warning
        "chief_mail_digest" -> "邮箱摘要" to palette.accent
        "chief_meeting_prep" -> "会前沟通" to Color(0xFF0EA5E9)
        "chief_drive_daily" -> "Drive 知识雷达" to Color(0xFF10B981)
        "chief_custom_schedule" -> "个人定时任务" to Color(0xFF6366F1)
        "chief_watcher_alert" -> "条件监控提醒" to Color(0xFFF59E0B)
        "chief_heartbeat_insight" -> "参谋主动巡检" to Color(0xFF8B5CF6)
        "chief_open_loop_review" -> "未闭环追踪" to Color(0xFFEC4899)
        "chief_workflow_checkpoint" -> "工作流审批" to Color(0xFF4F46E5)
        else -> "随行助理" to palette.accent
    }

    OmsSurfaceCard(
        cornerRadius = 14.dp,
        contentPadding = PaddingValues(12.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 6.dp)
    ) {
        Column(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.weight(1f)
            ) {
                Text(
                    text = badgeLabel,
                    color = badgeTint,
                    fontSize = 10.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .background(badgeTint.copy(alpha = 0.14f))
                        .padding(horizontal = 7.dp, vertical = 2.dp)
                )
                if (card.subtitle.isNotBlank()) {
                    Text(
                        text = card.subtitle,
                        color = palette.textTertiary,
                        fontSize = 11.5.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
            if (isResolved) {
                Text(
                    text = "✓ $resolvedText",
                    color = Color(0xFF10B981),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Medium,
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(Color(0xFF10B981).copy(alpha = 0.14f))
                        .padding(horizontal = 8.dp, vertical = 2.dp)
                )
            }
        }

        if (card.title.isNotBlank()) {
            Text(
                text = card.title,
                color = palette.textPrimary,
                fontSize = 13.5.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
        }

        if (draftPreview != null) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(palette.subtleSurface)
                    .border(1.dp, palette.hairline, RoundedCornerShape(10.dp))
                    .clickable { draftExpanded = !draftExpanded }
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "✍️ 已预起草回复（未发送）",
                        color = palette.accent,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    Text(
                        text = if (draftExpanded) "收起" else "展开全文",
                        color = palette.textTertiary,
                        fontSize = 11.sp
                    )
                }
                if (draftPreview.to.isNotEmpty()) {
                    Text(
                        text = "收件人：${draftPreview.to.joinToString("、")}",
                        color = palette.textTertiary,
                        fontSize = 11.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                Text(
                    text = draftPreview.bodyPreview,
                    color = palette.textSecondary,
                    fontSize = 12.sp,
                    lineHeight = 17.sp,
                    maxLines = if (draftExpanded) 24 else 3,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }

        if (preBrief != null && preBrief.bullets.isNotEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(palette.subtleSurface)
                    .border(1.dp, palette.hairline, RoundedCornerShape(10.dp))
                    .clickable { preBriefExpanded = !preBriefExpanded }
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "📋 已预生成会前要点 (${preBrief.bullets.size})",
                        color = Color(0xFF0EA5E9),
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    Text(
                        text = if (preBriefExpanded) "收起" else "展开",
                        color = palette.textTertiary,
                        fontSize = 11.sp
                    )
                }
                if (preBriefExpanded) {
                    preBrief.bullets.take(6).forEach { bullet ->
                        Text(
                            text = "• $bullet",
                            color = palette.textSecondary,
                            fontSize = 12.sp,
                            lineHeight = 17.sp
                        )
                    }
                }
            }
        }

        if (actions.isNotEmpty()) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(7.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                actions.take(3).forEach { act ->
                    val isPrimary = act.style == "primary" && !isResolved
                    val isGhost = act.style == "ghost"
                    val bgColor = when {
                        isPrimary -> palette.accent
                        isGhost -> Color.Transparent
                        else -> palette.subtleSurface
                    }
                    val txtColor = when {
                        isPrimary -> Color.White
                        isGhost -> palette.textTertiary
                        else -> palette.textPrimary
                    }
                    val borderMod = if (isPrimary || isGhost) {
                        Modifier
                    } else {
                        Modifier.border(1.dp, palette.hairline, RoundedCornerShape(9.dp))
                    }
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(9.dp))
                            .background(bgColor)
                            .then(borderMod)
                            .clickable {
                                coordinator.vibrateTick()
                                if (act.mode == "confirm_draft_send") {
                                    pendingConfirmDraftAction = act
                                } else {
                                    coordinator.executeProactiveCardAction(
                                        threadId = threadId,
                                        messageId = messageId,
                                        card = card,
                                        action = act,
                                        onLaunchLiveVoice = onLaunchLiveVoice
                                    )
                                }
                            }
                            .padding(horizontal = 11.dp, vertical = 7.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = act.label,
                            color = txtColor,
                            fontSize = 12.sp,
                            fontWeight = if (isPrimary) FontWeight.SemiBold else FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
        }
        }
    }

    val confirmAct = pendingConfirmDraftAction
    if (confirmAct != null) {
        AlertDialog(
            onDismissRequest = { pendingConfirmDraftAction = null },
            containerColor = palette.cardSurface,
            title = {
                Text(
                    text = "确认发送这封回复草稿？",
                    color = palette.textPrimary,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold
                )
            },
            text = {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 320.dp)
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    if (draftPreview != null) {
                        if (draftPreview.to.isNotEmpty()) {
                            Text(
                                text = "收件人：${draftPreview.to.joinToString("、")}",
                                color = palette.textSecondary,
                                fontSize = 12.5.sp,
                                fontWeight = FontWeight.Medium
                            )
                        }
                        if (draftPreview.subject.isNotBlank()) {
                            Text(
                                text = "主题：${draftPreview.subject}",
                                color = palette.textSecondary,
                                fontSize = 12.5.sp
                            )
                        }
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(8.dp))
                                .background(palette.subtleSurface)
                                .border(1.dp, palette.hairline, RoundedCornerShape(8.dp))
                                .padding(10.dp)
                        ) {
                            Text(
                                text = draftPreview.bodyPreview,
                                color = palette.textPrimary,
                                fontSize = 12.5.sp,
                                lineHeight = 18.sp
                            )
                        }
                    } else {
                        Text(
                            text = "确认后将通过你的 Mac 邮箱正式发送这封回复草稿。",
                            color = palette.textSecondary,
                            fontSize = 13.sp
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        pendingConfirmDraftAction = null
                        coordinator.executeProactiveCardAction(
                            threadId = threadId,
                            messageId = messageId,
                            card = card,
                            action = confirmAct,
                            onLaunchLiveVoice = onLaunchLiveVoice,
                            draftSendConfirmed = true
                        )
                    }
                ) {
                    Text("确认发送", color = palette.accent, fontWeight = FontWeight.SemiBold)
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingConfirmDraftAction = null }) {
                    Text("取消", color = palette.textTertiary)
                }
            }
        )
    }
}
