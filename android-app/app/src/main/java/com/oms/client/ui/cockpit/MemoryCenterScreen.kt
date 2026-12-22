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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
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
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.oms.client.cockpit.CockpitRuntimeCoordinator
import com.oms.client.cockpit.EntityMemoryUi
import com.oms.client.cockpit.LivingMemoryEntryUi
import com.oms.client.cockpit.MemoryDimensionUi
import com.oms.client.ui.theme.OmsCircleIconButton
import com.oms.client.ui.theme.OmsFeedbackController
import com.oms.client.ui.theme.OmsIcons
import com.oms.client.ui.theme.OmsPrimaryButton
import com.oms.client.ui.theme.OmsSecondaryButton
import com.oms.client.ui.theme.OmsSurfaceCard
import com.oms.client.ui.theme.OmsTheme
import com.oms.client.ui.theme.OmsToastKind
import com.oms.client.ui.theme.OmsTogglePill
import java.util.Locale

@Composable
fun MemoryCenterModal(
    coordinator: CockpitRuntimeCoordinator,
    macConnected: Boolean,
    onOpenVaultDoc: (relPath: String) -> Unit,
    onDismiss: () -> Unit
) {
    val palette = OmsTheme.colors
    val snapshot by coordinator.memoryCenterFlow.collectAsState()
    val isRefreshing by coordinator.isRefreshingMemoryCenterFlow.collectAsState()

    var filterTab by remember { mutableStateOf("ALL") }
    var searchQuery by remember { mutableStateOf("") }
    var editingEntry by remember { mutableStateOf<LivingMemoryEntryUi?>(null) }
    var showAddOrEditDialog by remember { mutableStateOf(false) }
    var editorText by remember { mutableStateOf("") }
    var editorDimension by remember { mutableStateOf(MemoryDimensionUi.WORKFLOW) }
    var editorPinned by remember { mutableStateOf(false) }
    var aliasTargetEntity by remember { mutableStateOf<EntityMemoryUi?>(null) }
    var aliasInputText by remember { mutableStateOf("") }

    LaunchedEffect(Unit, macConnected) {
        coordinator.refreshMemoryCenter()
    }

    val allCombined = remember(snapshot) {
        snapshot.profileEntries.sortedWith(
            compareByDescending<LivingMemoryEntryUi> { it.pinned }
                .thenByDescending { it.confidence }
                .thenByDescending { it.lastSeenAtMs }
        ) + snapshot.workingEntries + snapshot.vaultAnchors
    }
    val manualCount = remember(snapshot) {
        snapshot.profileEntries.count { it.source == "manual" || it.source == "explicit_tool" }
    }
    val autoDialogueCount = remember(snapshot) {
        snapshot.profileEntries.count { it.source == "auto" || it.source == "behavior" } + snapshot.workingEntries.size
    }
    val vaultCount = snapshot.vaultAnchors.size
    val pinnedCount = remember(snapshot) {
        snapshot.profileEntries.count { it.pinned }
    }
    val entityCount = snapshot.entities.size
    val attentionRulesCount = remember(snapshot.attentionSnapshot) {
        val a = snapshot.attentionSnapshot
        if (a == null) 0 else a.mutedMeetings.size + a.throttledKinds.size
    }
    val filteredEntities = remember(snapshot.entities, searchQuery) {
        val q = searchQuery.trim().lowercase(Locale.ROOT)
        if (q.isEmpty()) snapshot.entities
        else snapshot.entities.filter { e ->
            e.canonicalName.lowercase(Locale.ROOT).contains(q) ||
                e.aliases.any { it.lowercase(Locale.ROOT).contains(q) } ||
                e.summary.lowercase(Locale.ROOT).contains(q) ||
                e.topEdges.any { it.snippet.lowercase(Locale.ROOT).contains(q) }
        }
    }

    val filteredList = remember(allCombined, filterTab, searchQuery) {
        val q = searchQuery.trim().lowercase(Locale.ROOT)
        allCombined.filter { item ->
            val matchFilter = when (filterTab) {
                "PINNED" -> item.category == "profile" && item.pinned
                "MANUAL" -> item.source == "manual" || item.source == "explicit_tool"
                "AUTO" -> (item.source == "auto" || item.source == "behavior") && item.category != "vault"
                "WORKING" -> item.category == "working"
                "VAULT" -> item.category == "vault"
                "DIM_identity", "DIM_style", "DIM_workflow", "DIM_projects", "DIM_habits", "DIM_people" -> {
                    val targetDim = filterTab.removePrefix("DIM_")
                    item.category == "profile" && MemoryDimensionUi.fromKey(item.dimension, item.text).key == targetDim
                }
                else -> true
            }
            if (!matchFilter) return@filter false
            if (q.isEmpty()) return@filter true
            item.text.lowercase(Locale.ROOT).contains(q) ||
                item.originDetail.lowercase(Locale.ROOT).contains(q) ||
                MemoryDimensionUi.fromKey(item.dimension, item.text).label.contains(q)
        }
    }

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
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    OmsCircleIconButton(
                        icon = OmsIcons.ArrowLeft,
                        contentDescription = "返回",
                        onClick = onDismiss
                    )
                    Column {
                        Text(
                            text = "随行助理 · 记忆中心",
                            color = palette.textPrimary,
                            fontSize = 17.sp,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            text = if (macConnected) "已与 Mac 记忆中枢及个人知识库实时同步" else "离线缓存视图 · 连上 Mac 自动同步",
                            color = palette.textTertiary,
                            fontSize = 11.5.sp
                        )
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    OmsCircleIconButton(
                        icon = OmsIcons.Refresh,
                        contentDescription = "刷新记忆",
                        size = 34.dp,
                        iconSize = 16.dp,
                        contentColor = if (isRefreshing) palette.accent else palette.textSecondary,
                        onClick = { coordinator.refreshMemoryCenter() }
                    )
                    OmsPrimaryButton(
                        label = "手动添加",
                        icon = OmsIcons.Plus,
                        height = 34.dp,
                        onClick = {
                            editingEntry = null
                            editorText = ""
                            editorDimension = MemoryDimensionUi.WORKFLOW
                            editorPinned = true
                            showAddOrEditDialog = true
                        }
                    )
                }
            }

            Box(modifier = Modifier.fillMaxWidth().height(0.5.dp).background(palette.hairline))

            // Overview Stats Card
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                MemoryStatChip(
                    label = "手动添加",
                    value = "$manualCount",
                    tint = palette.accent,
                    modifier = Modifier.weight(1f)
                )
                MemoryStatChip(
                    label = "对话自动提取",
                    value = "$autoDialogueCount",
                    tint = palette.success,
                    modifier = Modifier.weight(1f)
                )
                MemoryStatChip(
                    label = "知识库脉络",
                    value = "$vaultCount",
                    tint = palette.textPrimary,
                    modifier = Modifier.weight(1f)
                )
                MemoryStatChip(
                    label = "已遗忘屏蔽",
                    value = "${snapshot.forgottenCount}",
                    tint = palette.textTertiary,
                    modifier = Modifier.weight(1f)
                )
            }

            // Search Box
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
                    .height(38.dp)
                    .clip(RoundedCornerShape(19.dp))
                    .background(palette.subtleSurface)
                    .border(0.6.dp, palette.hairline, RoundedCornerShape(19.dp))
                    .padding(horizontal = 12.dp)
            ) {
                Icon(OmsIcons.Search, contentDescription = null, tint = palette.textTertiary, modifier = Modifier.size(15.dp))
                Box(modifier = Modifier.weight(1f)) {
                    if (searchQuery.isEmpty()) {
                        Text("搜索已保存的偏好、近期焦点或知识库记忆…", color = palette.textTertiary, fontSize = 12.8.sp)
                    }
                    BasicTextField(
                        value = searchQuery,
                        onValueChange = { searchQuery = it },
                        singleLine = true,
                        textStyle = TextStyle(color = palette.textPrimary, fontSize = 13.2.sp),
                        cursorBrush = SolidColor(palette.accent),
                        modifier = Modifier.fillMaxWidth()
                    )
                }
                if (searchQuery.isNotEmpty()) {
                    OmsCircleIconButton(
                        icon = OmsIcons.Close,
                        contentDescription = "清空",
                        size = 22.dp,
                        iconSize = 12.dp,
                        onClick = { searchQuery = "" }
                    )
                }
            }

            Spacer(modifier = Modifier.height(8.dp))

            // Filter Strip (Sources + 6 Structured Dimensions)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(7.dp)
            ) {
                OmsTogglePill("全部 (${allCombined.size})", filterTab == "ALL", onClick = { filterTab = "ALL" })
                OmsTogglePill("人物与项目 ($entityCount)", filterTab == "ENTITIES", onClick = { filterTab = "ENTITIES" })
                OmsTogglePill("主动自学习 ($attentionRulesCount)", filterTab == "ATTENTION", onClick = { filterTab = "ATTENTION" })
                if (pinnedCount > 0) {
                    OmsTogglePill("核心置顶 ($pinnedCount)", filterTab == "PINNED", onClick = { filterTab = "PINNED" })
                }
                MemoryDimensionUi.entries.forEach { dim ->
                    val cnt = snapshot.profileEntries.count { MemoryDimensionUi.fromKey(it.dimension, it.text) == dim }
                    OmsTogglePill("${dim.label} ($cnt)", filterTab == "DIM_${dim.key}", onClick = { filterTab = "DIM_${dim.key}" })
                }
                OmsTogglePill("近期焦点 (${snapshot.workingEntries.size})", filterTab == "WORKING", onClick = { filterTab = "WORKING" })
                OmsTogglePill("知识库 ($vaultCount)", filterTab == "VAULT", onClick = { filterTab = "VAULT" })
            }

            // Memory List / Entity Graph / Attention Self-Learning Views
            LazyColumn(
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(9.dp)
            ) {
                if (filterTab == "ENTITIES") {
                    if (filteredEntities.isEmpty()) {
                        item(key = "empty_entities") {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(vertical = 44.dp, horizontal = 24.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                Text("暂未建立人物与项目关联图谱", color = palette.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                                Text(
                                    text = "连接 Mac 后会自动从邮件、钉钉会议、Mac 项目、待办承诺与 Vault 笔记中构建跨源实体关联，支持别名查询。",
                                    color = palette.textTertiary,
                                    fontSize = 12.5.sp,
                                    lineHeight = 18.sp
                                )
                            }
                        }
                    } else {
                        items(items = filteredEntities, key = { "ent_${it.entityId}" }) { ent ->
                            EntityMemoryCard(
                                entity = ent,
                                onAddAlias = {
                                    aliasTargetEntity = ent
                                    aliasInputText = ""
                                },
                                onDelete = {
                                    coordinator.deleteMemoryEntity(ent.entityId)
                                    OmsFeedbackController.show("已移除实体「${ent.canonicalName}」", OmsToastKind.INFO)
                                }
                            )
                        }
                    }
                } else if (filterTab == "ATTENTION") {
                    val att = snapshot.attentionSnapshot
                    item(key = "attention_budget_summary") {
                        OmsSurfaceCard(modifier = Modifier.fillMaxWidth(), contentPadding = PaddingValues(14.dp)) {
                            Text("今日主动注意力预算", color = palette.textPrimary, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text = if (att != null) {
                                    "今日非紧急卡片已用 ${att.todayNonUrgentUsed} / ${att.dailyNonUrgentBudget} 条 · 当前折叠待汇总 ${att.foldedCount} 条"
                                } else {
                                    "连上 Mac 后可查看今日非紧急推送预算与自动学习规则"
                                },
                                color = palette.textSecondary,
                                fontSize = 12.5.sp
                            )
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = "紧急邮件与你显式设定的定时任务不占预算；超出预算的低优卡片会自动折叠进早晚摘要，绝不刷屏。",
                                color = palette.textTertiary,
                                fontSize = 11.5.sp,
                                lineHeight = 16.5.sp
                            )
                        }
                    }
                    if (att == null || (att.mutedMeetings.isEmpty() && att.throttledKinds.isEmpty())) {
                        item(key = "attention_empty_rules") {
                            OmsSurfaceCard(modifier = Modifier.fillMaxWidth(), contentPadding = PaddingValues(14.dp)) {
                                Text("暂无自动静默或降频规则", color = palette.textPrimary, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = "当你对同一周期性例会连续 2 次点击「不用准备」，或某类非紧急卡片连续 4 次超过 6 小时未理会，系统会自动收敛并在这里透明展示，随时可一键恢复。",
                                    color = palette.textTertiary,
                                    fontSize = 12.sp,
                                    lineHeight = 17.5.sp
                                )
                            }
                        }
                    } else {
                        items(items = att.mutedMeetings, key = { "muted_${it.pattern}" }) { muted ->
                            OmsSurfaceCard(modifier = Modifier.fillMaxWidth(), contentPadding = PaddingValues(13.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column(modifier = Modifier.weight(1f).padding(end = 10.dp)) {
                                        Text("已静默例会：${muted.titleSample}", color = palette.textPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                                        Text(muted.reason, color = palette.textTertiary, fontSize = 11.5.sp)
                                    }
                                    OmsSecondaryButton(
                                        label = "恢复提醒",
                                        height = 30.dp,
                                        onClick = {
                                            coordinator.unmuteAttentionMeeting(muted.pattern)
                                            OmsFeedbackController.show("已恢复「${muted.titleSample}」会前提醒", OmsToastKind.SUCCESS)
                                        }
                                    )
                                }
                            }
                        }
                        items(items = att.throttledKinds, key = { "throt_${it.kind}" }) { throt ->
                            OmsSurfaceCard(modifier = Modifier.fillMaxWidth(), contentPadding = PaddingValues(13.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column(modifier = Modifier.weight(1f).padding(end = 10.dp)) {
                                        Text("已折叠类别：${throt.kind}", color = palette.textPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                                        Text(throt.reason, color = palette.textTertiary, fontSize = 11.5.sp)
                                    }
                                    OmsSecondaryButton(
                                        label = "恢复直推",
                                        height = 30.dp,
                                        onClick = {
                                            coordinator.unthrottleAttentionKind(throt.kind)
                                            OmsFeedbackController.show("已恢复「${throt.kind}」正常推送", OmsToastKind.SUCCESS)
                                        }
                                    )
                                }
                            }
                        }
                    }
                } else if (filteredList.isEmpty()) {
                    item(key = "empty_memory") {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 48.dp, horizontal = 24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier.size(50.dp).clip(CircleShape).background(palette.subtleSurface)
                            ) {
                                Icon(OmsIcons.Bookmark, contentDescription = null, tint = palette.textTertiary, modifier = Modifier.size(22.dp))
                            }
                            Text("当前分类下暂无记忆片段", color = palette.textPrimary, fontSize = 15.5.sp, fontWeight = FontWeight.SemiBold)
                            Text(
                                text = "随行助理会在日常非无痕对话中自动沉淀高价值偏好，你也可以点右上角「手动添加」随时录入。",
                                color = palette.textTertiary,
                                fontSize = 12.5.sp,
                                lineHeight = 19.sp
                            )
                        }
                    }
                } else {
                    items(items = filteredList, key = { "${it.category}_${it.id}" }) { entry ->
                        MemoryEntryCard(
                            entry = entry,
                            onEdit = {
                                editingEntry = entry
                                editorText = entry.text
                                editorDimension = MemoryDimensionUi.fromKey(entry.dimension, entry.text)
                                editorPinned = entry.pinned
                                showAddOrEditDialog = true
                            },
                            onTogglePin = {
                                coordinator.togglePinMemoryCenterEntry(entry)
                                OmsFeedbackController.show(
                                    if (!entry.pinned) "已置顶为核心常驻记忆" else "已取消置顶",
                                    OmsToastKind.SUCCESS
                                )
                            },
                            onPromoteToManual = {
                                coordinator.upsertMemoryCenterEntry(
                                    text = entry.text,
                                    source = "manual",
                                    originDetail = if (entry.category == "vault") "从知识库固化为常驻记忆" else "从近期焦点固化为常驻记忆",
                                    dimension = MemoryDimensionUi.infer(entry.text).key,
                                    pinned = true
                                )
                                OmsFeedbackController.show("已固化为常驻手动记忆（永不自动淘汰）", OmsToastKind.SUCCESS)
                            },
                            onOpenVaultSource = {
                                val rel = entry.originDetail.substringAfter("· ", "").trim()
                                if (rel.endsWith(".md")) {
                                    onDismiss()
                                    onOpenVaultDoc(rel)
                                }
                            },
                            onForget = {
                                coordinator.deleteMemoryCenterEntry(entry)
                                OmsFeedbackController.show("已遗忘该记忆片段（后台不再重复提取）", OmsToastKind.INFO)
                            }
                        )
                    }
                }
            }
        }
    }

    val aliasEnt = aliasTargetEntity
    if (aliasEnt != null) {
        AlertDialog(
            onDismissRequest = { aliasTargetEntity = null },
            containerColor = palette.composer,
            title = {
                Text(
                    text = "为「${aliasEnt.canonicalName}」添加别名",
                    color = palette.textPrimary,
                    fontSize = 15.5.sp,
                    fontWeight = FontWeight.SemiBold
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = "添加常用称呼或缩写后（如「老王」「OMS」），提问时会自动跨邮件/会议/项目/知识库召回关联内容。",
                        color = palette.textTertiary,
                        fontSize = 12.sp
                    )
                    BasicTextField(
                        value = aliasInputText,
                        onValueChange = { aliasInputText = it },
                        singleLine = true,
                        textStyle = TextStyle(color = palette.textPrimary, fontSize = 13.5.sp),
                        cursorBrush = SolidColor(palette.accent),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(palette.subtleSurface)
                            .border(1.dp, palette.hairline, RoundedCornerShape(10.dp))
                            .padding(horizontal = 12.dp, vertical = 10.dp)
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val clean = aliasInputText.trim()
                        if (clean.isNotEmpty()) {
                            coordinator.addMemoryEntityAlias(aliasEnt.entityId, clean)
                            OmsFeedbackController.show("已添加别名「$clean」", OmsToastKind.SUCCESS)
                        }
                        aliasTargetEntity = null
                    }
                ) {
                    Text("保存", color = palette.accent, fontWeight = FontWeight.SemiBold)
                }
            },
            dismissButton = {
                TextButton(onClick = { aliasTargetEntity = null }) {
                    Text("取消", color = palette.textTertiary)
                }
            }
        )
    }

    if (showAddOrEditDialog) {
        AlertDialog(
            onDismissRequest = { showAddOrEditDialog = false },
            containerColor = palette.composer,
            title = {
                Text(
                    text = if (editingEntry == null) "手动添加随行助理记忆" else "编辑记忆片段",
                    color = palette.textPrimary,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = "手动添加或修改后的记忆支持按维度归类与置顶，断网时先本地生效、连上 Mac 自动同步。",
                        color = palette.textTertiary,
                        fontSize = 12.sp,
                        lineHeight = 17.5.sp
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        MemoryDimensionUi.entries.forEach { dim ->
                            OmsTogglePill(
                                label = dim.label,
                                active = editorDimension == dim,
                                onClick = { editorDimension = dim }
                            )
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("核心置顶（优先常驻每次对话上下文）", color = palette.textSecondary, fontSize = 12.sp)
                        OmsTogglePill(
                            label = if (editorPinned) "已置顶" else "普通",
                            active = editorPinned,
                            onClick = { editorPinned = !editorPinned }
                        )
                    }
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(110.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .background(palette.subtleSurface)
                            .border(0.6.dp, palette.hairline, RoundedCornerShape(12.dp))
                            .padding(12.dp)
                    ) {
                        if (editorText.isEmpty()) {
                            Text(
                                text = "例如：回答技术方案时先给结论再展开；偏好极简无冗余代码风格…",
                                color = palette.textTertiary,
                                fontSize = 13.sp
                            )
                        }
                        BasicTextField(
                            value = editorText,
                            onValueChange = { editorText = it },
                            textStyle = TextStyle(color = palette.textPrimary, fontSize = 14.sp, lineHeight = 20.sp),
                            cursorBrush = SolidColor(palette.accent),
                            modifier = Modifier.fillMaxSize()
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    val clean = editorText.trim()
                    if (clean.isNotBlank()) {
                        coordinator.upsertMemoryCenterEntry(
                            id = editingEntry?.id,
                            text = clean,
                            source = "manual",
                            originDetail = if (editingEntry == null) "手动添加" else "手动编辑",
                            dimension = editorDimension.key,
                            pinned = editorPinned
                        )
                        showAddOrEditDialog = false
                        OmsFeedbackController.show("已保存记忆", OmsToastKind.SUCCESS)
                    }
                }) {
                    Text("保存", color = palette.accent, fontWeight = FontWeight.SemiBold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showAddOrEditDialog = false }) {
                    Text("取消", color = palette.textTertiary)
                }
            }
        )
    }
}

@Composable
private fun MemoryStatChip(
    label: String,
    value: String,
    tint: androidx.compose.ui.graphics.Color,
    modifier: Modifier = Modifier
) {
    val palette = OmsTheme.colors
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(13.dp))
            .background(palette.cardSurface)
            .border(0.6.dp, palette.hairline, RoundedCornerShape(13.dp))
            .padding(horizontal = 8.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(value, color = tint, fontSize = 16.sp, fontWeight = FontWeight.Bold)
        Text(label, color = palette.textTertiary, fontSize = 10.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun MemoryEntryCard(
    entry: LivingMemoryEntryUi,
    onEdit: () -> Unit,
    onTogglePin: () -> Unit,
    onPromoteToManual: () -> Unit,
    onOpenVaultSource: () -> Unit,
    onForget: () -> Unit
) {
    val palette = OmsTheme.colors
    val isManual = entry.source == "manual" || entry.source == "explicit_tool"
    val isVault = entry.category == "vault"
    val isWorking = entry.category == "working"
    val dimLabel = MemoryDimensionUi.fromKey(entry.dimension, entry.text).label

    val badgeText = when {
        isVault -> "知识库脉络"
        isWorking -> "近期焦点 · 自动提取"
        entry.pinned -> "★ $dimLabel · 核心置顶"
        entry.source == "explicit_tool" -> "$dimLabel · 对话记住"
        entry.source == "behavior" -> "$dimLabel · 行为沉淀"
        isManual -> "$dimLabel · 手动添加"
        entry.observations > 1 -> "$dimLabel · 强化 ${entry.observations} 次"
        else -> "$dimLabel · 自动提取"
    }
    val badgeBg = when {
        entry.pinned || isManual -> palette.accentSoft
        isVault -> palette.subtleSurface
        else -> palette.successSoft
    }
    val badgeFg = when {
        entry.pinned || isManual -> palette.accent
        isVault -> palette.textSecondary
        else -> palette.success
    }
    val timeStr = remember(entry.lastSeenAtMs) {
        if (entry.lastSeenAtMs > 0L) formatCompactRelativeTime(entry.lastSeenAtMs) else ""
    }

    OmsSurfaceCard(
        cornerRadius = 15.dp,
        borderColor = if (entry.pinned) palette.accent.copy(alpha = 0.4f) else palette.hairline,
        contentPadding = PaddingValues(13.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.weight(1f)
            ) {
                Text(
                    text = badgeText,
                    color = badgeFg,
                    fontSize = 10.8.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .background(badgeBg)
                        .padding(horizontal = 7.dp, vertical = 2.dp)
                )
                if (timeStr.isNotBlank()) {
                    Text(timeStr, color = palette.textTertiary, fontSize = 11.sp)
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                if (entry.category == "profile") {
                    OmsCircleIconButton(
                        icon = OmsIcons.Pin,
                        contentDescription = if (entry.pinned) "取消置顶" else "置顶核心记忆",
                        size = 28.dp,
                        iconSize = 14.dp,
                        contentColor = if (entry.pinned) palette.accent else palette.textTertiary,
                        onClick = onTogglePin
                    )
                    OmsCircleIconButton(
                        icon = OmsIcons.NewChat,
                        contentDescription = "编辑",
                        size = 28.dp,
                        iconSize = 14.dp,
                        contentColor = palette.textSecondary,
                        onClick = onEdit
                    )
                } else {
                    OmsSecondaryButton(
                        label = "固化常驻",
                        icon = OmsIcons.Pin,
                        height = 26.dp,
                        onClick = onPromoteToManual
                    )
                }
                if (isVault && entry.originDetail.contains(".md")) {
                    OmsCircleIconButton(
                        icon = OmsIcons.BookOpen,
                        contentDescription = "查看原笔记",
                        size = 28.dp,
                        iconSize = 14.dp,
                        contentColor = palette.accent,
                        onClick = onOpenVaultSource
                    )
                }
                OmsCircleIconButton(
                    icon = OmsIcons.Trash,
                    contentDescription = "遗忘此记忆",
                    size = 28.dp,
                    iconSize = 14.dp,
                    contentColor = palette.danger,
                    onClick = onForget
                )
            }
        }

        Spacer(modifier = Modifier.height(8.dp))

        Text(
            text = entry.text,
            color = palette.textPrimary,
            fontSize = 14.5.sp,
            lineHeight = 21.5.sp,
            fontWeight = FontWeight.Medium
        )

        if (entry.originDetail.isNotBlank()) {
            Spacer(modifier = Modifier.height(5.dp))
            Text(
                text = "来源：${entry.originDetail}",
                color = palette.textTertiary,
                fontSize = 11.5.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
private fun EntityMemoryCard(
    entity: EntityMemoryUi,
    onAddAlias: () -> Unit,
    onDelete: () -> Unit
) {
    val palette = OmsTheme.colors
    val typeLabel = when (entity.type) {
        "person" -> "人物"
        "project" -> "项目"
        "organization" -> "组织"
        else -> "主题"
    }
    val typeTint = when (entity.type) {
        "person" -> palette.accent
        "project" -> palette.success
        else -> palette.textSecondary
    }
    OmsSurfaceCard(modifier = Modifier.fillMaxWidth(), contentPadding = PaddingValues(13.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(7.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.weight(1f)
            ) {
                Text(
                    text = typeLabel,
                    color = typeTint,
                    fontSize = 10.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .background(typeTint.copy(alpha = 0.14f))
                        .padding(horizontal = 7.dp, vertical = 2.dp)
                )
                Text(
                    text = entity.canonicalName,
                    color = palette.textPrimary,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = "${entity.edgeCount} 条关联",
                    color = palette.textTertiary,
                    fontSize = 11.sp
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                OmsSecondaryButton(label = "加别名", height = 26.dp, onClick = onAddAlias)
                OmsCircleIconButton(
                    icon = OmsIcons.Trash,
                    contentDescription = "删除实体",
                    size = 26.dp,
                    iconSize = 13.dp,
                    contentColor = palette.danger,
                    onClick = onDelete
                )
            }
        }
        if (entity.aliases.isNotEmpty()) {
            Spacer(modifier = Modifier.height(5.dp))
            Text(
                text = "别名：${entity.aliases.take(6).joinToString(" · ")}",
                color = palette.textTertiary,
                fontSize = 11.5.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        if (entity.summary.isNotBlank()) {
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = entity.summary,
                color = palette.textSecondary,
                fontSize = 12.5.sp,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
        }
        if (entity.topEdges.isNotEmpty()) {
            Spacer(modifier = Modifier.height(6.dp))
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                entity.topEdges.take(3).forEach { edge ->
                    val relLabel = when (edge.relation) {
                        "sent_mail" -> "邮件"
                        "attended_meeting" -> "会议"
                        "owns_project" -> "项目"
                        "mentioned_in_vault" -> "知识库"
                        "has_commitment" -> "待办"
                        else -> edge.relation
                    }
                    Text(
                        text = "· [$relLabel] ${edge.snippet}",
                        color = palette.textTertiary,
                        fontSize = 11.5.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
    }
}
