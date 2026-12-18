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
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.oms.client.cockpit.CockpitRuntimeCoordinator
import com.oms.client.data.CalendarJournalEntryModel
import com.oms.client.ui.theme.OmsCircleIconButton
import com.oms.client.ui.theme.OmsFeedbackController
import com.oms.client.ui.theme.OmsIcons
import com.oms.client.ui.theme.OmsPrimaryButton
import com.oms.client.ui.theme.OmsSecondaryButton
import com.oms.client.ui.theme.OmsSurfaceCard
import com.oms.client.ui.theme.OmsTheme
import com.oms.client.ui.theme.OmsToastKind
import com.oms.client.ui.theme.OmsTogglePill
import java.util.Calendar
import java.util.Locale

private data class CalCatUi(val id: String, val label: String, val color: Color)

private val CAL_CATS = listOf(
    CalCatUi("work", "工作", Color(0xFF3B82F6)),
    CalCatUi("life", "生活", Color(0xFF10B981)),
    CalCatUi("important", "重要", Color(0xFFEF4444)),
    CalCatUi("study", "学习", Color(0xFF8B5CF6)),
    CalCatUi("health", "健康", Color(0xFFF59E0B)),
    CalCatUi("other", "其他", Color(0xFF64748B))
)

private val WEEKDAY_HEADERS = listOf("一", "二", "三", "四", "五", "六", "日")

private fun calCatUi(id: String): CalCatUi = CAL_CATS.firstOrNull { it.id == id } ?: CAL_CATS.last()

private data class MonthGridCell(
    val ymd: String,
    val dayNum: Int,
    val inMonth: Boolean,
    val isToday: Boolean
)

private fun shiftYearMonth(ym: String, deltaMonths: Int): String {
    val parts = ym.split("-")
    val y = parts.getOrNull(0)?.toIntOrNull() ?: 2026
    val m = parts.getOrNull(1)?.toIntOrNull() ?: 1
    val cal = Calendar.getInstance().apply {
        set(Calendar.YEAR, y)
        set(Calendar.MONTH, m - 1)
        set(Calendar.DAY_OF_MONTH, 1)
        add(Calendar.MONTH, deltaMonths)
    }
    return String.format(Locale.US, "%04d-%02d", cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1)
}

private fun formatMonthTitle(ym: String): String {
    val parts = ym.split("-")
    val y = parts.getOrNull(0)?.toIntOrNull() ?: 2026
    val m = parts.getOrNull(1)?.toIntOrNull() ?: 1
    return "${y}年${m}月"
}

private fun formatDateLabel(ymd: String): String {
    val parts = ymd.split("-")
    val y = parts.getOrNull(0)?.toIntOrNull() ?: return ymd
    val m = parts.getOrNull(1)?.toIntOrNull() ?: return ymd
    val d = parts.getOrNull(2)?.toIntOrNull() ?: return ymd
    val cal = Calendar.getInstance().apply { set(y, m - 1, d) }
    val wdIdx = (cal.get(Calendar.DAY_OF_WEEK) + 5) % 7 // Monday = 0
    val today = CalendarJournalEntryModel.todayYmd()
    val suffix = if (ymd == today) " · 今天" else ""
    return "${m}月${d}日 周${WEEKDAY_HEADERS[wdIdx]}$suffix"
}

private fun buildMonthCells(ym: String): List<MonthGridCell> {
    val parts = ym.split("-")
    val y = parts.getOrNull(0)?.toIntOrNull() ?: 2026
    val m = parts.getOrNull(1)?.toIntOrNull() ?: 1
    val today = CalendarJournalEntryModel.todayYmd()
    val cal = Calendar.getInstance().apply {
        set(Calendar.YEAR, y)
        set(Calendar.MONTH, m - 1)
        set(Calendar.DAY_OF_MONTH, 1)
    }
    val startOffset = (cal.get(Calendar.DAY_OF_WEEK) + 5) % 7
    val daysInMonth = cal.getActualMaximum(Calendar.DAY_OF_MONTH)
    val totalCells = ((startOffset + daysInMonth + 6) / 7) * 7
    val out = ArrayList<MonthGridCell>(totalCells)
    for (i in 0 until totalCells) {
        val c = Calendar.getInstance().apply {
            set(Calendar.YEAR, y)
            set(Calendar.MONTH, m - 1)
            set(Calendar.DAY_OF_MONTH, 1 - startOffset + i)
        }
        val ymd = CalendarJournalEntryModel.todayYmd(c)
        out.add(
            MonthGridCell(
                ymd = ymd,
                dayNum = c.get(Calendar.DAY_OF_MONTH),
                inMonth = c.get(Calendar.MONTH) == m - 1,
                isToday = ymd == today
            )
        )
    }
    return out
}

@Composable
fun CalendarJournalModal(
    coordinator: CockpitRuntimeCoordinator,
    macConnected: Boolean,
    onDismiss: () -> Unit
) {
    val palette = OmsTheme.colors
    val allEntries by coordinator.calendarJournalRepo.entriesFlow.collectAsState()
    val isSyncing by coordinator.calendarSyncBusyFlow.collectAsState()

    val today = remember { CalendarJournalEntryModel.todayYmd() }
    var viewMode by remember { mutableStateOf("MONTH") } // MONTH | TIMELINE | SEARCH
    var currentMonth by remember { mutableStateOf(today.take(7)) }
    var selectedDate by remember { mutableStateOf(today) }
    var categoryFilter by remember { mutableStateOf("all") }
    var statusFilter by remember { mutableStateOf("all") } // all | open | done
    var searchQuery by remember { mutableStateOf("") }

    // Quick add state
    var draftContent by remember { mutableStateOf("") }
    var draftTime by remember { mutableStateOf("") }
    var draftCategory by remember { mutableStateOf("life") }

    // Edit dialog state
    var editingEntry by remember { mutableStateOf<CalendarJournalEntryModel?>(null) }
    var editDate by remember { mutableStateOf("") }
    var editTime by remember { mutableStateOf("") }
    var editCategory by remember { mutableStateOf("life") }
    var editContent by remember { mutableStateOf("") }
    var editDone by remember { mutableStateOf(false) }

    LaunchedEffect(Unit, macConnected) {
        if (macConnected) coordinator.syncCalendarJournal()
    }

    val monthEntries = remember(allEntries, currentMonth, categoryFilter, statusFilter) {
        val prefix = "$currentMonth-"
        allEntries.filter { e ->
            if (!e.date.startsWith(prefix)) return@filter false
            if (categoryFilter != "all" && e.category != categoryFilter) return@filter false
            if (statusFilter == "done" && e.done != true) return@filter false
            if (statusFilter == "open" && e.done == true) return@filter false
            true
        }
    }

    val byDateInMonth = remember(monthEntries) { monthEntries.groupBy { it.date } }
    val selectedDayEntries = byDateInMonth[selectedDate].orEmpty()

    val searchResults = remember(allEntries, searchQuery, categoryFilter, statusFilter) {
        val q = searchQuery.trim().lowercase()
        allEntries.filter { e ->
            if (categoryFilter != "all" && e.category != categoryFilter) return@filter false
            if (statusFilter == "done" && e.done != true) return@filter false
            if (statusFilter == "open" && e.done == true) return@filter false
            if (q.isNotEmpty()) {
                val hay = "${e.content} ${e.date} ${e.timeHint.orEmpty()}".lowercase()
                if (!hay.contains(q)) return@filter false
            }
            true
        }.sortedByDescending { it.date }
    }

    fun submitQuickEntry() {
        val clean = draftContent.trim()
        if (clean.isEmpty()) {
            OmsFeedbackController.show("请先输入记录内容", OmsToastKind.WARNING)
            return
        }
        runCatching {
            coordinator.upsertCalendarEntry(
                date = selectedDate,
                timeHint = draftTime.trim().ifBlank { null },
                content = clean,
                category = draftCategory,
                source = "manual"
            )
            draftContent = ""
            draftTime = ""
            OmsFeedbackController.show("已记入 $selectedDate", OmsToastKind.SUCCESS)
        }.onFailure {
            OmsFeedbackController.show(it.message ?: "保存失败", OmsToastKind.WARNING)
        }
    }

    fun openEditDialog(entry: CalendarJournalEntryModel) {
        editingEntry = entry
        editDate = entry.date
        editTime = entry.timeHint.orEmpty()
        editCategory = entry.category
        editContent = entry.content
        editDone = entry.done == true
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)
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
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                OmsCircleIconButton(
                    icon = OmsIcons.ArrowLeft,
                    contentDescription = "返回",
                    size = 36.dp,
                    iconSize = 18.dp,
                    containerColor = palette.subtleSurface,
                    contentColor = palette.textPrimary,
                    borderColor = palette.hairline,
                    onClick = onDismiss
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "日历记事",
                        color = palette.textPrimary,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = if (macConnected) "本月 ${monthEntries.size} 条 · 已连接 Mac 双向同步" else "本月 ${monthEntries.size} 条 · 离线本地保存",
                        color = palette.textTertiary,
                        fontSize = 11.5.sp
                    )
                }
                if (macConnected) {
                    OmsCircleIconButton(
                        icon = OmsIcons.Refresh,
                        contentDescription = "同步日历",
                        size = 34.dp,
                        iconSize = 15.dp,
                        containerColor = palette.subtleSurface,
                        contentColor = if (isSyncing) palette.accent else palette.textSecondary,
                        borderColor = palette.hairline,
                        onClick = { coordinator.syncCalendarJournal() }
                    )
                }
            }

            // View Mode Switcher + Month Nav
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf("MONTH" to "月历", "TIMELINE" to "列表", "SEARCH" to "检索").forEach { (id, label) ->
                            val active = viewMode == id
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(99.dp))
                                    .background(if (active) palette.accent else palette.subtleSurface)
                                    .border(0.6.dp, if (active) palette.accent else palette.hairline, RoundedCornerShape(99.dp))
                                    .clickable { viewMode = id }
                                    .padding(horizontal = 12.dp, vertical = 5.dp)
                            ) {
                                Text(
                                    text = label,
                                    color = if (active) palette.onAccent else palette.textSecondary,
                                    fontSize = 12.sp,
                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal
                                )
                            }
                        }
                    }

                    if (viewMode != "SEARCH") {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Text(
                                text = "‹",
                                color = palette.textPrimary,
                                fontSize = 18.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable {
                                        currentMonth = shiftYearMonth(currentMonth, -1)
                                        if (!selectedDate.startsWith(currentMonth)) selectedDate = "$currentMonth-01"
                                    }
                                    .padding(horizontal = 8.dp, vertical = 2.dp)
                            )
                            Text(
                                text = formatMonthTitle(currentMonth),
                                color = palette.textPrimary,
                                fontSize = 13.5.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                            Text(
                                text = "›",
                                color = palette.textPrimary,
                                fontSize = 18.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable {
                                        currentMonth = shiftYearMonth(currentMonth, 1)
                                        if (!selectedDate.startsWith(currentMonth)) selectedDate = "$currentMonth-01"
                                    }
                                    .padding(horizontal = 8.dp, vertical = 2.dp)
                            )
                            Text(
                                text = "今",
                                color = palette.accent,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(palette.accentSoft)
                                    .clickable {
                                        val td = CalendarJournalEntryModel.todayYmd()
                                        selectedDate = td
                                        currentMonth = td.take(7)
                                    }
                                    .padding(horizontal = 7.dp, vertical = 3.dp)
                            )
                        }
                    }
                }

                // Category & Status Filter Strip
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    OmsTogglePill(
                        label = "全部分类",
                        active = categoryFilter == "all",
                        onClick = { categoryFilter = "all" }
                    )
                    CAL_CATS.forEach { cat ->
                        val active = categoryFilter == cat.id
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(99.dp))
                                .background(if (active) cat.color.copy(alpha = 0.18f) else palette.subtleSurface)
                                .border(0.6.dp, if (active) cat.color else palette.hairline, RoundedCornerShape(99.dp))
                                .clickable { categoryFilter = if (active) "all" else cat.id }
                                .padding(horizontal = 9.dp, vertical = 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(cat.color))
                            Text(
                                text = cat.label,
                                color = if (active) cat.color else palette.textSecondary,
                                fontSize = 11.5.sp,
                                fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal
                            )
                        }
                    }
                    OmsTogglePill(
                        label = when (statusFilter) {
                            "open" -> "仅未完成"
                            "done" -> "仅已完成"
                            else -> "全部状态"
                        },
                        active = statusFilter != "all",
                        onClick = {
                            statusFilter = when (statusFilter) {
                                "all" -> "open"
                                "open" -> "done"
                                else -> "all"
                            }
                        }
                    )
                }
            }

            Spacer(modifier = Modifier.height(8.dp))

            // Main Content by View Mode
            when (viewMode) {
                "MONTH" -> {
                    val cells = remember(currentMonth) { buildMonthCells(currentMonth) }
                    val rows = remember(cells) { cells.chunked(7) }

                    LazyColumn(
                        modifier = Modifier.weight(1f).fillMaxWidth(),
                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 4.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        // Month Grid Card
                        item {
                            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Row(modifier = Modifier.fillMaxWidth()) {
                                        WEEKDAY_HEADERS.forEach { wd ->
                                            Text(
                                                text = wd,
                                                color = palette.textTertiary,
                                                fontSize = 11.5.sp,
                                                fontWeight = FontWeight.SemiBold,
                                                textAlign = TextAlign.Center,
                                                modifier = Modifier.weight(1f)
                                            )
                                        }
                                    }
                                    Spacer(modifier = Modifier.height(2.dp))
                                    rows.forEach { week ->
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.spacedBy(3.dp)
                                        ) {
                                            week.forEach { cell ->
                                                val dayItems = byDateInMonth[cell.ymd].orEmpty()
                                                val isSelected = cell.ymd == selectedDate
                                                val distinctCats = dayItems.map { it.category }.distinct().take(3)
                                                Box(
                                                    modifier = Modifier
                                                        .weight(1f)
                                                        .height(48.dp)
                                                        .clip(RoundedCornerShape(10.dp))
                                                        .background(
                                                            when {
                                                                isSelected -> palette.accentSoft
                                                                else -> Color.Transparent
                                                            }
                                                        )
                                                        .border(
                                                            width = if (isSelected || cell.isToday) 1.dp else 0.dp,
                                                            color = when {
                                                                isSelected -> palette.accent
                                                                cell.isToday -> palette.accent.copy(alpha = 0.55f)
                                                                else -> Color.Transparent
                                                            },
                                                            shape = RoundedCornerShape(10.dp)
                                                        )
                                                        .clickable {
                                                            selectedDate = cell.ymd
                                                            if (!cell.inMonth) {
                                                                currentMonth = cell.ymd.take(7)
                                                            }
                                                        }
                                                        .padding(vertical = 4.dp, horizontal = 2.dp),
                                                    contentAlignment = Alignment.TopCenter
                                                ) {
                                                    Column(
                                                        horizontalAlignment = Alignment.CenterHorizontally,
                                                        verticalArrangement = Arrangement.spacedBy(3.dp)
                                                    ) {
                                                        Text(
                                                            text = cell.dayNum.toString(),
                                                            color = when {
                                                                !cell.inMonth -> palette.textTertiary.copy(alpha = 0.4f)
                                                                isSelected || cell.isToday -> palette.accent
                                                                else -> palette.textPrimary
                                                            },
                                                            fontSize = 13.sp,
                                                            fontWeight = if (isSelected || cell.isToday) FontWeight.Bold else FontWeight.Medium
                                                        )
                                                        if (dayItems.isNotEmpty()) {
                                                            Row(
                                                                horizontalArrangement = Arrangement.spacedBy(2.dp),
                                                                verticalAlignment = Alignment.CenterVertically
                                                            ) {
                                                                distinctCats.forEach { cId ->
                                                                    Box(
                                                                        modifier = Modifier
                                                                            .size(5.dp)
                                                                            .clip(CircleShape)
                                                                            .background(calCatUi(cId).color)
                                                                    )
                                                                }
                                                                if (dayItems.size > 1) {
                                                                    Text(
                                                                        text = "${dayItems.size}",
                                                                        color = palette.textTertiary,
                                                                        fontSize = 9.sp,
                                                                        fontWeight = FontWeight.SemiBold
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
                            }
                        }

                        // Selected Day Header + Multi-Entry Quick Composer
                        item {
                            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Text(
                                            text = formatDateLabel(selectedDate),
                                            color = palette.textPrimary,
                                            fontSize = 15.sp,
                                            fontWeight = FontWeight.Bold
                                        )
                                        Text(
                                            text = "$selectedDate · ${selectedDayEntries.size} 条",
                                            color = palette.textTertiary,
                                            fontSize = 11.5.sp,
                                            fontFamily = FontFamily.Monospace
                                        )
                                    }

                                    // Category picker for quick add
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .horizontalScroll(rememberScrollState()),
                                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        CAL_CATS.forEach { cat ->
                                            val active = draftCategory == cat.id
                                            Row(
                                                modifier = Modifier
                                                    .clip(RoundedCornerShape(99.dp))
                                                    .background(if (active) cat.color.copy(alpha = 0.2f) else palette.subtleSurface)
                                                    .border(0.6.dp, if (active) cat.color else palette.hairline, RoundedCornerShape(99.dp))
                                                    .clickable { draftCategory = cat.id }
                                                    .padding(horizontal = 8.dp, vertical = 4.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(4.dp)
                                            ) {
                                                Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(cat.color))
                                                Text(cat.label, color = if (active) cat.color else palette.textSecondary, fontSize = 11.sp)
                                            }
                                        }
                                        // Optional time field
                                        Box(
                                            modifier = Modifier
                                                .width(66.dp)
                                                .clip(RoundedCornerShape(8.dp))
                                                .background(palette.subtleSurface)
                                                .border(0.6.dp, palette.hairline, RoundedCornerShape(8.dp))
                                                .padding(horizontal = 6.dp, vertical = 4.dp)
                                        ) {
                                            if (draftTime.isEmpty()) {
                                                Text("14:30", color = palette.textTertiary, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                                            }
                                            BasicTextField(
                                                value = draftTime,
                                                onValueChange = { if (it.length <= 5) draftTime = it },
                                                singleLine = true,
                                                textStyle = TextStyle(color = palette.textPrimary, fontSize = 11.sp, fontFamily = FontFamily.Monospace),
                                                cursorBrush = SolidColor(palette.accent),
                                                modifier = Modifier.fillMaxWidth()
                                            )
                                        }
                                    }

                                    // Quick Input + Add Button
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .weight(1f)
                                                .clip(RoundedCornerShape(10.dp))
                                                .background(palette.subtleSurface)
                                                .border(0.6.dp, palette.hairline, RoundedCornerShape(10.dp))
                                                .padding(horizontal = 10.dp, vertical = 9.dp)
                                        ) {
                                            if (draftContent.isEmpty()) {
                                                Text("给这一天记一条事（可连续添加多条）…", color = palette.textTertiary, fontSize = 12.5.sp)
                                            }
                                            BasicTextField(
                                                value = draftContent,
                                                onValueChange = { draftContent = it },
                                                singleLine = true,
                                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                                                keyboardActions = KeyboardActions(onSend = { submitQuickEntry() }),
                                                textStyle = TextStyle(color = palette.textPrimary, fontSize = 13.sp),
                                                cursorBrush = SolidColor(palette.accent),
                                                modifier = Modifier.fillMaxWidth()
                                            )
                                        }
                                        OmsPrimaryButton(
                                            label = "添加",
                                            height = 36.dp,
                                            onClick = { submitQuickEntry() }
                                        )
                                    }
                                }
                            }
                        }

                        if (selectedDayEntries.isEmpty()) {
                            item {
                                Text(
                                    text = "这一天还没有记录，直接在上方添加，或对随行助理说「帮我记在今天日历上…」",
                                    color = palette.textTertiary,
                                    fontSize = 12.5.sp,
                                    textAlign = TextAlign.Center,
                                    modifier = Modifier.fillMaxWidth().padding(vertical = 18.dp, horizontal = 12.dp)
                                )
                            }
                        } else {
                            items(selectedDayEntries, key = { it.id }) { entry ->
                                CalendarEntryCard(
                                    entry = entry,
                                    showDatePill = false,
                                    onToggleDone = { coordinator.toggleCalendarEntryDone(entry.id) },
                                    onEdit = { openEditDialog(entry) },
                                    onDelete = {
                                        coordinator.deleteCalendarEntry(entry.id)
                                        OmsFeedbackController.show("已删除记录", OmsToastKind.INFO)
                                    },
                                    onJumpDate = {}
                                )
                            }
                        }
                    }
                }

                "TIMELINE" -> {
                    val groupedDates = remember(byDateInMonth) { byDateInMonth.keys.sorted() }
                    LazyColumn(
                        modifier = Modifier.weight(1f).fillMaxWidth(),
                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 4.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        if (groupedDates.isEmpty()) {
                            item {
                                OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                                    Text(
                                        text = "${formatMonthTitle(currentMonth)} 暂无匹配记录",
                                        color = palette.textTertiary,
                                        fontSize = 13.5.sp,
                                        textAlign = TextAlign.Center,
                                        modifier = Modifier.fillMaxWidth().padding(vertical = 26.dp)
                                    )
                                }
                            }
                        } else {
                            groupedDates.forEach { d ->
                                val dayList = byDateInMonth[d].orEmpty()
                                item(key = "hdr_$d") {
                                    Row(
                                        modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Text(
                                            text = "${formatDateLabel(d)} · ${dayList.size} 条",
                                            color = palette.textPrimary,
                                            fontSize = 13.5.sp,
                                            fontWeight = FontWeight.Bold
                                        )
                                        Text(
                                            text = "月历查看 / 追加",
                                            color = palette.accent,
                                            fontSize = 12.sp,
                                            modifier = Modifier.clickable {
                                                selectedDate = d
                                                currentMonth = d.take(7)
                                                viewMode = "MONTH"
                                            }
                                        )
                                    }
                                }
                                items(dayList, key = { it.id }) { entry ->
                                    CalendarEntryCard(
                                        entry = entry,
                                        showDatePill = false,
                                        onToggleDone = { coordinator.toggleCalendarEntryDone(entry.id) },
                                        onEdit = { openEditDialog(entry) },
                                        onDelete = { coordinator.deleteCalendarEntry(entry.id) },
                                        onJumpDate = {}
                                    )
                                }
                            }
                        }
                    }
                }

                else -> {
                    // SEARCH across all months
                    Column(
                        modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(palette.subtleSurface)
                                .border(0.6.dp, palette.hairline, RoundedCornerShape(12.dp))
                                .padding(horizontal = 11.dp, vertical = 9.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(OmsIcons.Search, null, tint = palette.textTertiary, modifier = Modifier.size(16.dp))
                            Box(modifier = Modifier.weight(1f)) {
                                if (searchQuery.isEmpty()) {
                                    Text("跨月搜索日历记录关键词或日期…", color = palette.textTertiary, fontSize = 13.sp)
                                }
                                BasicTextField(
                                    value = searchQuery,
                                    onValueChange = { searchQuery = it },
                                    singleLine = true,
                                    textStyle = TextStyle(color = palette.textPrimary, fontSize = 13.sp),
                                    cursorBrush = SolidColor(palette.accent),
                                    modifier = Modifier.fillMaxWidth()
                                )
                            }
                            if (searchQuery.isNotEmpty()) {
                                Icon(
                                    OmsIcons.Close,
                                    contentDescription = "清空",
                                    tint = palette.textTertiary,
                                    modifier = Modifier.size(16.dp).clickable { searchQuery = "" }
                                )
                            }
                        }

                        Text(
                            text = "跨月命中 ${searchResults.size} 条（点击日期跳转到月历）",
                            color = palette.textTertiary,
                            fontSize = 11.5.sp
                        )

                        LazyColumn(
                            modifier = Modifier.weight(1f).fillMaxWidth(),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                            contentPadding = PaddingValues(bottom = 12.dp)
                        ) {
                            if (searchResults.isEmpty()) {
                                item {
                                    Text(
                                        text = "暂无匹配记录",
                                        color = palette.textTertiary,
                                        fontSize = 13.sp,
                                        textAlign = TextAlign.Center,
                                        modifier = Modifier.fillMaxWidth().padding(vertical = 28.dp)
                                    )
                                }
                            } else {
                                items(searchResults, key = { it.id }) { entry ->
                                    CalendarEntryCard(
                                        entry = entry,
                                        showDatePill = true,
                                        onToggleDone = { coordinator.toggleCalendarEntryDone(entry.id) },
                                        onEdit = { openEditDialog(entry) },
                                        onDelete = { coordinator.deleteCalendarEntry(entry.id) },
                                        onJumpDate = { d ->
                                            selectedDate = d
                                            currentMonth = d.take(7)
                                            viewMode = "MONTH"
                                        }
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Edit Dialog
    editingEntry?.let { target ->
        AlertDialog(
            onDismissRequest = { editingEntry = null },
            containerColor = palette.composer,
            title = { Text("编辑日历记录", color = palette.textPrimary, fontSize = 16.sp, fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(modifier = Modifier.weight(1.3f)) {
                            CalField("日期 (YYYY-MM-DD)", editDate, { editDate = it }, "2026-12-18", mono = true)
                        }
                        Box(modifier = Modifier.weight(0.7f)) {
                            CalField("时间", editTime, { if (it.length <= 5) editTime = it }, "14:30", mono = true)
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(5.dp)
                    ) {
                        CAL_CATS.forEach { cat ->
                            OmsTogglePill(
                                label = cat.label,
                                active = editCategory == cat.id,
                                onClick = { editCategory = cat.id }
                            )
                        }
                    }
                    CalField("记录内容 *", editContent, { editContent = it }, "记录详情…", singleLine = false)
                    OmsTogglePill(
                        label = if (editDone) "已完成" else "标为已完成",
                        active = editDone,
                        onClick = { editDone = !editDone }
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        if (editContent.isBlank()) {
                            OmsFeedbackController.show("记录内容不能为空", OmsToastKind.WARNING)
                            return@TextButton
                        }
                        coordinator.upsertCalendarEntry(
                            id = target.id,
                            date = editDate,
                            timeHint = editTime.trim().ifBlank { null },
                            content = editContent,
                            category = editCategory,
                            done = editDone,
                            source = target.source
                        )
                        editingEntry = null
                        OmsFeedbackController.show("已保存修改", OmsToastKind.SUCCESS)
                    }
                ) {
                    Text("保存", color = palette.accent, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { editingEntry = null }) {
                    Text("取消", color = palette.textSecondary)
                }
            }
        )
    }
}

@Composable
private fun CalendarEntryCard(
    entry: CalendarJournalEntryModel,
    showDatePill: Boolean,
    onToggleDone: () -> Unit,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
    onJumpDate: (String) -> Unit
) {
    val palette = OmsTheme.colors
    val cat = calCatUi(entry.category)
    val isDone = entry.done == true

    OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            // Done checkbox
            Box(
                modifier = Modifier
                    .padding(top = 2.dp)
                    .size(20.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .background(if (isDone) palette.success else Color.Transparent)
                    .border(1.4.dp, if (isDone) palette.success else palette.hairline, RoundedCornerShape(6.dp))
                    .clickable(onClick = onToggleDone),
                contentAlignment = Alignment.Center
            ) {
                if (isDone) {
                    Icon(OmsIcons.Check, null, tint = Color.White, modifier = Modifier.size(13.dp))
                }
            }

            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(cat.color))
                    Text(cat.label, color = cat.color, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                    if (showDatePill) {
                        Text(
                            text = entry.date,
                            color = palette.accent,
                            fontSize = 11.sp,
                            fontFamily = FontFamily.Monospace,
                            modifier = Modifier
                                .clip(RoundedCornerShape(5.dp))
                                .background(palette.accentSoft)
                                .clickable { onJumpDate(entry.date) }
                                .padding(horizontal = 5.dp, vertical = 1.dp)
                        )
                    }
                    if (!entry.timeHint.isNullOrBlank()) {
                        Text(
                            text = entry.timeHint,
                            color = palette.textSecondary,
                            fontSize = 11.sp,
                            fontFamily = FontFamily.Monospace
                        )
                    }
                    if (entry.source == "assistant") {
                        Text("随行助理", color = palette.accent, fontSize = 10.5.sp)
                    }
                }
                Text(
                    text = entry.content,
                    color = if (isDone) palette.textTertiary else palette.textPrimary,
                    fontSize = 13.5.sp,
                    lineHeight = 19.sp,
                    textDecoration = if (isDone) TextDecoration.LineThrough else TextDecoration.None
                )
            }

            Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                TextButton(
                    onClick = onEdit,
                    contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp)
                ) {
                    Text("编辑", fontSize = 11.5.sp, color = palette.textSecondary)
                }
                TextButton(
                    onClick = onDelete,
                    contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp)
                ) {
                    Text("删", fontSize = 11.5.sp, color = palette.danger)
                }
            }
        }
    }
}

@Composable
private fun CalField(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    mono: Boolean = false,
    singleLine: Boolean = true
) {
    val palette = OmsTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, color = palette.textSecondary, fontSize = 11.5.sp)
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(palette.subtleSurface)
                .border(0.6.dp, palette.hairline, RoundedCornerShape(10.dp))
                .padding(horizontal = 10.dp, vertical = 8.dp)
        ) {
            if (value.isEmpty()) {
                Text(placeholder, color = palette.textTertiary, fontSize = 12.5.sp)
            }
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                singleLine = singleLine,
                maxLines = if (singleLine) 1 else 4,
                textStyle = TextStyle(
                    color = palette.textPrimary,
                    fontSize = 13.sp,
                    fontFamily = if (mono) FontFamily.Monospace else FontFamily.Default
                ),
                cursorBrush = SolidColor(palette.accent),
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}
