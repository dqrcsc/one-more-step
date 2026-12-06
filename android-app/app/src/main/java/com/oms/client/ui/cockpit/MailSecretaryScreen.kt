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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.oms.client.cockpit.CockpitRuntimeCoordinator
import com.oms.client.cockpit.MailDetailUi
import com.oms.client.cockpit.MailDraftUi
import com.oms.client.cockpit.MailSummaryUi
import com.oms.client.ui.theme.OmsCircleIconButton
import com.oms.client.ui.theme.OmsFeedbackController
import com.oms.client.ui.theme.OmsIcons
import com.oms.client.ui.theme.OmsPrimaryButton
import com.oms.client.ui.theme.OmsSecondaryButton
import com.oms.client.ui.theme.OmsSurfaceCard
import com.oms.client.ui.theme.OmsTheme
import com.oms.client.ui.theme.OmsToastKind
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private fun formatMailTime(ms: Long): String {
    if (ms <= 0L) return ""
    return runCatching {
        SimpleDateFormat("MM-dd HH:mm", Locale.CHINA).format(Date(ms))
    }.getOrDefault("")
}

private fun mailCategoryBadge(category: String): Pair<String, Color> = when (category) {
    "urgent" -> "紧急" to Color(0xFFDC2626)
    "action" -> "待办" to Color(0xFFD97706)
    "digest" -> "资讯" to Color(0xFF2563EB)
    "noise" -> "噪音" to Color(0xFF6B7280)
    else -> "邮件" to Color(0xFF6B7280)
}

@Composable
fun MailSecretaryModal(
    coordinator: CockpitRuntimeCoordinator,
    macConnected: Boolean,
    onDismiss: () -> Unit
) {
    val palette = OmsTheme.colors
    val overview by coordinator.mailOverviewFlow.collectAsState()
    val selectedDetail by coordinator.selectedMailDetailFlow.collectAsState()
    val isLoading by coordinator.isLoadingMailFlow.collectAsState()
    val isSyncing by coordinator.isSyncingMailFlow.collectAsState()

    var filterTab by remember { mutableStateOf("all") } // all | urgent | action | digest | noise | drafts | brief
    var pendingConfirmDraft by remember { mutableStateOf<MailDraftUi?>(null) }

    LaunchedEffect(Unit, macConnected) {
        if (macConnected) {
            coordinator.refreshMailOverview()
        }
    }

    Dialog(
        onDismissRequest = {
            if (selectedDetail != null) {
                coordinator.closeMailDetail()
            } else {
                onDismiss()
            }
        },
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(palette.canvas)
                .statusBarsPadding()
                .navigationBarsPadding()
        ) {
            val activeDetail = selectedDetail
            if (activeDetail != null) {
                MailDetailView(
                    detail = activeDetail,
                    isBusy = isSyncing,
                    onBack = { coordinator.closeMailDetail() },
                    onMarkRead = {
                        coordinator.markMailRead(activeDetail.id) { ok, msg ->
                            OmsFeedbackController.show(msg, if (ok) OmsToastKind.SUCCESS else OmsToastKind.WARNING)
                        }
                    },
                    onArchive = {
                        coordinator.archiveNoiseMails(listOf(activeDetail.id)) { ok, msg ->
                            OmsFeedbackController.show(msg, if (ok) OmsToastKind.SUCCESS else OmsToastKind.WARNING)
                        }
                    },
                    onCreateDraft = { intent ->
                        coordinator.createMailReplyDraft(activeDetail.id, intent) { draft, msg ->
                            OmsFeedbackController.show(msg, if (draft != null) OmsToastKind.SUCCESS else OmsToastKind.WARNING)
                            if (draft != null) {
                                coordinator.closeMailDetail()
                                filterTab = "drafts"
                            }
                        }
                    }
                )
            } else {
                Column(modifier = Modifier.fillMaxSize()) {
                    // Header
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            OmsCircleIconButton(
                                icon = OmsIcons.Close,
                                contentDescription = "关闭邮箱秘书",
                                size = 34.dp,
                                iconSize = 16.dp,
                                containerColor = palette.subtleSurface,
                                contentColor = palette.textPrimary,
                                borderColor = palette.hairline,
                                onClick = onDismiss
                            )
                            Column {
                                Text(
                                    text = "邮箱秘书",
                                    color = palette.textPrimary,
                                    fontSize = 18.sp,
                                    fontWeight = FontWeight.Bold
                                )
                                Text(
                                    text = if (!macConnected) {
                                        "未连接 Mac · 连上后自动同步"
                                    } else if (overview.accountCount == 0 && overview.loaded) {
                                        "尚未在 Mac 接入邮箱"
                                    } else {
                                        "已接管 ${overview.accountCount} 个邮箱 · 活跃 ${overview.totalActive} 封"
                                    },
                                    color = palette.textTertiary,
                                    fontSize = 12.sp
                                )
                            }
                        }
                        OmsCircleIconButton(
                            icon = OmsIcons.Refresh,
                            contentDescription = "同步邮箱",
                            size = 34.dp,
                            iconSize = 16.dp,
                            containerColor = palette.subtleSurface,
                            contentColor = if (isSyncing || isLoading) palette.accent else palette.textPrimary,
                            borderColor = palette.hairline,
                            onClick = {
                                coordinator.syncMailNow { ok, msg ->
                                    OmsFeedbackController.show(msg, if (ok) OmsToastKind.SUCCESS else OmsToastKind.WARNING)
                                }
                            }
                        )
                    }

                    // Quick Action Strip
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState())
                            .padding(horizontal = 16.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        OmsPrimaryButton(
                            label = if (isSyncing) "处理中…" else "语音听简报",
                            icon = OmsIcons.Volume,
                            height = 34.dp,
                            enabled = macConnected && !isSyncing,
                            onClick = {
                                coordinator.generateMailBrief(speakTts = true, pushToPhone = false) { ok, msg ->
                                    OmsFeedbackController.show(msg, if (ok) OmsToastKind.SUCCESS else OmsToastKind.WARNING)
                                    if (ok) filterTab = "brief"
                                }
                            }
                        )
                        OmsSecondaryButton(
                            label = "立即同步",
                            icon = OmsIcons.Refresh,
                            height = 34.dp,
                            enabled = macConnected && !isSyncing,
                            onClick = {
                                coordinator.syncMailNow { ok, msg ->
                                    OmsFeedbackController.show(msg, if (ok) OmsToastKind.SUCCESS else OmsToastKind.WARNING)
                                }
                            }
                        )
                        OmsSecondaryButton(
                            label = "一键清噪 (${overview.noiseCount})",
                            icon = OmsIcons.Check,
                            height = 34.dp,
                            enabled = macConnected && !isSyncing && overview.noiseCount > 0,
                            onClick = {
                                coordinator.archiveNoiseMails { ok, msg ->
                                    OmsFeedbackController.show(msg, if (ok) OmsToastKind.SUCCESS else OmsToastKind.WARNING)
                                }
                            }
                        )
                    }

                    Spacer(modifier = Modifier.height(10.dp))

                    // Category Filter Tabs
                    val tabs = listOf(
                        "all" to "全部 ${overview.totalActive}",
                        "urgent" to "紧急 ${overview.urgentCount}",
                        "action" to "待办 ${overview.actionCount}",
                        "digest" to "资讯 ${overview.digestCount}",
                        "noise" to "噪音 ${overview.noiseCount}",
                        "drafts" to "草稿 ${overview.pendingDraftsCount}",
                        "brief" to "简报"
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState())
                            .padding(horizontal = 16.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        tabs.forEach { (key, label) ->
                            val active = filterTab == key
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(if (active) palette.accent else palette.subtleSurface)
                                    .border(
                                        0.7.dp,
                                        if (active) palette.accent else palette.hairline,
                                        RoundedCornerShape(999.dp)
                                    )
                                    .clickable { filterTab = key }
                                    .padding(horizontal = 12.dp, vertical = 6.dp)
                            ) {
                                Text(
                                    text = label,
                                    color = if (active) Color.White else palette.textSecondary,
                                    fontSize = 12.sp,
                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium
                                )
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(10.dp))

                    // Body Content
                    when (filterTab) {
                        "brief" -> {
                            val brief = overview.latestBrief
                            Column(
                                modifier = Modifier
                                    .weight(1f)
                                    .fillMaxWidth()
                                    .verticalScroll(rememberScrollState())
                                    .padding(horizontal = 16.dp, vertical = 6.dp),
                                verticalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                if (brief == null) {
                                    OmsSurfaceCard(cornerRadius = 16.dp) {
                                        Column(
                                            modifier = Modifier.fillMaxWidth().padding(18.dp),
                                            horizontalAlignment = Alignment.CenterHorizontally,
                                            verticalArrangement = Arrangement.spacedBy(8.dp)
                                        ) {
                                            Text("尚未生成最新简报", color = palette.textPrimary, fontWeight = FontWeight.SemiBold)
                                            Text("点击上方「语音听简报」立即汇总过去 24 小时邮件要点。", color = palette.textTertiary, fontSize = 12.5.sp)
                                        }
                                    }
                                } else {
                                    OmsSurfaceCard(cornerRadius = 16.dp) {
                                        Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                            Text(
                                                text = "简报时段：${brief.slotKey} · ${formatMailTime(brief.generatedAtMs)}",
                                                color = palette.textTertiary,
                                                fontSize = 12.sp
                                            )
                                            Text(
                                                text = brief.markdown,
                                                color = palette.textPrimary,
                                                fontSize = 13.5.sp,
                                                lineHeight = 20.sp
                                            )
                                        }
                                    }
                                    if (brief.ttsScript.isNotBlank()) {
                                        OmsSurfaceCard(cornerRadius = 16.dp) {
                                            Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                                Text("通勤语音播报稿", color = palette.accent, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                                Text(brief.ttsScript, color = palette.textSecondary, fontSize = 13.sp, lineHeight = 19.sp)
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        "drafts" -> {
                            val drafts = overview.drafts
                            LazyColumn(
                                modifier = Modifier.weight(1f).fillMaxWidth(),
                                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
                                verticalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                if (drafts.isEmpty()) {
                                    item {
                                        OmsSurfaceCard(cornerRadius = 16.dp) {
                                            Text(
                                                text = "暂无待审批草稿。打开任意邮件点击「AI 起草回复」即可生成草稿。",
                                                color = palette.textTertiary,
                                                fontSize = 13.sp,
                                                modifier = Modifier.padding(16.dp)
                                            )
                                        }
                                    }
                                } else {
                                    items(drafts, key = { it.draftId }) { draft ->
                                        MailDraftCard(
                                            draft = draft,
                                            busy = isSyncing,
                                            onDiscard = {
                                                coordinator.discardMailDraft(draft.draftId) { ok, msg ->
                                                    OmsFeedbackController.show(msg, if (ok) OmsToastKind.SUCCESS else OmsToastKind.WARNING)
                                                }
                                            },
                                            onRequestSend = { pendingConfirmDraft = draft }
                                        )
                                    }
                                }
                            }
                        }

                        else -> {
                            val filtered = remember(overview.messages, filterTab) {
                                if (filterTab == "all") overview.messages
                                else overview.messages.filter { it.category == filterTab }
                            }
                            LazyColumn(
                                modifier = Modifier.weight(1f).fillMaxWidth(),
                                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
                                verticalArrangement = Arrangement.spacedBy(9.dp)
                            ) {
                                if (filtered.isEmpty()) {
                                    item {
                                        OmsSurfaceCard(cornerRadius = 16.dp) {
                                            Column(
                                                modifier = Modifier.fillMaxWidth().padding(18.dp),
                                                verticalArrangement = Arrangement.spacedBy(6.dp)
                                            ) {
                                                Text(
                                                    text = if (overview.accountCount == 0 && overview.loaded) {
                                                        "Mac 尚未接入邮箱"
                                                    } else {
                                                        "当前分类下没有未归档邮件"
                                                    },
                                                    color = palette.textPrimary,
                                                    fontWeight = FontWeight.SemiBold,
                                                    fontSize = 14.sp
                                                )
                                                Text(
                                                    text = if (overview.accountCount == 0 && overview.loaded) {
                                                        "请在 Mac 终端执行 `oms mail add --email 你的邮箱@163.com --stdin` 接入 163 / 126 / QQ 邮箱。"
                                                    } else {
                                                        "可以点击上方「立即同步」拉取最新邮件。"
                                                    },
                                                    color = palette.textTertiary,
                                                    fontSize = 12.5.sp
                                                )
                                            }
                                        }
                                    }
                                } else {
                                    items(filtered, key = { it.id }) { item ->
                                        MailSummaryCard(
                                            item = item,
                                            onClick = { coordinator.openMailDetail(item.id) }
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    pendingConfirmDraft?.let { target ->
        AlertDialog(
            onDismissRequest = { pendingConfirmDraft = null },
            containerColor = palette.composer,
            title = {
                Text("确认通过 SMTP 发送邮件？", color = palette.textPrimary, fontSize = 16.sp, fontWeight = FontWeight.Bold)
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("收件人：${target.to.joinToString(", ")}", color = palette.textSecondary, fontSize = 12.5.sp)
                    Text("主题：${target.subject}", color = palette.textPrimary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    Text(
                        target.bodyText.take(260),
                        color = palette.textSecondary,
                        fontSize = 12.5.sp,
                        maxLines = 6,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val id = target.draftId
                        pendingConfirmDraft = null
                        coordinator.sendMailDraft(id) { ok, msg ->
                            OmsFeedbackController.show(msg, if (ok) OmsToastKind.SUCCESS else OmsToastKind.WARNING)
                        }
                    }
                ) {
                    Text("确认发送", color = Color(0xFFDC2626), fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingConfirmDraft = null }) {
                    Text("取消", color = palette.textSecondary)
                }
            }
        )
    }
}

@Composable
private fun MailSummaryCard(
    item: MailSummaryUi,
    onClick: () -> Unit
) {
    val palette = OmsTheme.colors
    val (badgeLabel, badgeColor) = mailCategoryBadge(item.category)
    OmsSurfaceCard(
        cornerRadius = 15.dp,
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick)
    ) {
        Column(modifier = Modifier.fillMaxWidth().padding(13.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (!item.isReadRemote) {
                        Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(badgeColor))
                    }
                    Text(badgeLabel, color = badgeColor, fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
                    if (item.needsReply) {
                        Text("· 需回复", color = palette.accent, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
                Text(formatMailTime(item.dateMs), color = palette.textTertiary, fontSize = 11.sp)
            }
            Text(
                text = item.oneLineSummary.ifBlank { item.subject },
                color = palette.textPrimary,
                fontSize = 14.sp,
                fontWeight = if (item.isReadRemote) FontWeight.Medium else FontWeight.SemiBold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = "${item.fromName.ifBlank { item.fromEmail }} · ${item.subject}",
                color = palette.textTertiary,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (item.actionItems.isNotEmpty()) {
                Text(
                    text = "待办：${item.actionItems.first().title}",
                    color = palette.accent,
                    fontSize = 11.5.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

@Composable
private fun MailDraftCard(
    draft: MailDraftUi,
    busy: Boolean,
    onDiscard: () -> Unit,
    onRequestSend: () -> Unit
) {
    val palette = OmsTheme.colors
    OmsSurfaceCard(cornerRadius = 15.dp) {
        Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(draft.subject, color = palette.textPrimary, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                Text(draft.status, color = palette.accent, fontSize = 11.5.sp)
            }
            Text("收件人：${draft.to.joinToString(", ")}", color = palette.textTertiary, fontSize = 12.sp)
            Text(draft.bodyText, color = palette.textSecondary, fontSize = 13.sp, lineHeight = 19.sp)
            if (draft.status == "draft") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OmsPrimaryButton(
                        label = "审批并发送",
                        icon = OmsIcons.Send,
                        height = 33.dp,
                        enabled = !busy,
                        onClick = onRequestSend
                    )
                    OmsSecondaryButton(
                        label = "丢弃",
                        icon = OmsIcons.Trash,
                        height = 33.dp,
                        enabled = !busy,
                        onClick = onDiscard
                    )
                }
            }
        }
    }
}

@Composable
private fun MailDetailView(
    detail: MailDetailUi,
    isBusy: Boolean,
    onBack: () -> Unit,
    onMarkRead: () -> Unit,
    onArchive: () -> Unit,
    onCreateDraft: (String) -> Unit
) {
    val palette = OmsTheme.colors
    val (badgeLabel, badgeColor) = mailCategoryBadge(detail.category)
    var replyIntent by remember(detail.id) { mutableStateOf("") }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OmsCircleIconButton(
                    icon = OmsIcons.ArrowLeft,
                    contentDescription = "返回列表",
                    size = 34.dp,
                    iconSize = 16.dp,
                    containerColor = palette.subtleSurface,
                    contentColor = palette.textPrimary,
                    borderColor = palette.hairline,
                    onClick = onBack
                )
                Text(badgeLabel, color = badgeColor, fontSize = 13.sp, fontWeight = FontWeight.Bold)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (!detail.isReadRemote) {
                    OmsSecondaryButton(label = "标已读", icon = OmsIcons.Check, height = 31.dp, enabled = !isBusy, onClick = onMarkRead)
                }
                OmsSecondaryButton(label = "归档", icon = OmsIcons.Folder, height = 31.dp, enabled = !isBusy, onClick = onArchive)
            }
        }

        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 6.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Text(detail.subject, color = palette.textPrimary, fontSize = 17.sp, fontWeight = FontWeight.Bold, lineHeight = 23.sp)
            Text(
                text = "发件人：${detail.fromName.ifBlank { detail.fromEmail }} <${detail.fromEmail}> · ${formatMailTime(detail.dateMs)}",
                color = palette.textTertiary,
                fontSize = 12.sp
            )

            OmsSurfaceCard(cornerRadius = 15.dp) {
                Column(modifier = Modifier.fillMaxWidth().padding(13.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("秘书一句话结论", color = palette.accent, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                    Text(detail.oneLineSummary, color = palette.textPrimary, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    if (detail.actionItems.isNotEmpty()) {
                        Spacer(modifier = Modifier.height(2.dp))
                        detail.actionItems.forEach { act ->
                            Text(
                                text = "• 待办：${act.title}${if (act.dueHint.isNotBlank()) "（${act.dueHint}）" else ""}",
                                color = palette.textSecondary,
                                fontSize = 12.5.sp
                            )
                        }
                    }
                    if (detail.attachments.isNotEmpty()) {
                        Text(
                            text = "附件：${detail.attachments.joinToString("、") { it.filename }}",
                            color = palette.textTertiary,
                            fontSize = 12.sp
                        )
                    }
                }
            }

            OmsSurfaceCard(cornerRadius = 15.dp) {
                Column(modifier = Modifier.fillMaxWidth().padding(13.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("AI 起草回复（仅存草稿，审批后才发）", color = palette.textSecondary, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(palette.subtleSurface)
                            .border(0.7.dp, palette.hairline, RoundedCornerShape(10.dp))
                            .padding(horizontal = 11.dp, vertical = 9.dp)
                    ) {
                        if (replyIntent.isEmpty()) {
                            Text("可选：输入回复要点（如：周三上午可以）", color = palette.textTertiary, fontSize = 13.sp)
                        }
                        BasicTextField(
                            value = replyIntent,
                            onValueChange = { replyIntent = it },
                            textStyle = TextStyle(color = palette.textPrimary, fontSize = 13.sp),
                            cursorBrush = SolidColor(palette.accent),
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                    OmsPrimaryButton(
                        label = if (isBusy) "起草中…" else "AI 起草回复草稿",
                        icon = OmsIcons.Sparkles,
                        height = 34.dp,
                        enabled = !isBusy,
                        onClick = { onCreateDraft(replyIntent) }
                    )
                }
            }

            OmsSurfaceCard(cornerRadius = 15.dp) {
                Text(
                    text = detail.textBody.ifBlank { "（无纯文本正文）" },
                    color = palette.textPrimary,
                    fontSize = 13.5.sp,
                    lineHeight = 20.sp,
                    modifier = Modifier.fillMaxWidth().padding(14.dp)
                )
            }
            Spacer(modifier = Modifier.height(16.dp))
        }
    }
}
