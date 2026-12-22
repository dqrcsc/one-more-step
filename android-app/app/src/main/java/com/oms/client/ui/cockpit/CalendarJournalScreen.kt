package com.oms.client.ui.cockpit

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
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
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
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
import com.oms.client.ui.theme.OmsSurfaceCard
import com.oms.client.ui.theme.OmsTheme
import com.oms.client.ui.theme.OmsToastKind
import com.oms.client.ui.theme.OmsTogglePill
import kotlinx.coroutines.launch
import java.util.Calendar
import java.util.Locale
import kotlin.math.abs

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
private val WEEKEND_ACCENT = Color(0xFFD97706)
private const val MONTH_PAGER_BASE = 240
private const val MONTH_PAGER_COUNT = 481

private fun calCatUi(id: String): CalCatUi = CAL_CATS.firstOrNull { it.id == id } ?: CAL_CATS.last()

private data class MonthGridCell(
    val ymd: String,
    val dayNum: Int,
    val inMonth: Boolean,
    val isToday: Boolean,
    val isWeekend: Boolean
)

internal fun shiftYearMonth(ym: String, deltaMonths: Int): String {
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

internal fun monthsBetween(baseYm: String, targetYm: String): Int {
    val b = baseYm.split("-")
    val t = targetYm.split("-")
    val by = b.getOrNull(0)?.toIntOrNull() ?: 2026
    val bm = b.getOrNull(1)?.toIntOrNull() ?: 1
    val ty = t.getOrNull(0)?.toIntOrNull() ?: by
    val tm = t.getOrNull(1)?.toIntOrNull() ?: bm
    return (ty - by) * 12 + (tm - bm)
}

internal fun shiftDateYmd(ymd: String, deltaDays: Int): String {
    val parts = ymd.split("-")
    val y = parts.getOrNull(0)?.toIntOrNull() ?: return ymd
    val m = parts.getOrNull(1)?.toIntOrNull() ?: return ymd
    val d = parts.getOrNull(2)?.toIntOrNull() ?: return ymd
    val cal = Calendar.getInstance().apply {
        set(y, m - 1, d)
        add(Calendar.DAY_OF_MONTH, deltaDays)
    }
    return CalendarJournalEntryModel.todayYmd(cal)
}

private fun formatMonthTitle(ym: String): String {
    val parts = ym.split("-")
    val y = parts.getOrNull(0)?.toIntOrNull() ?: 2026
    val m = parts.getOrNull(1)?.toIntOrNull() ?: 1
    return "${y}年${m}月"
}

private fun relativeDayLabel(ymd: String, today: String): String {
    if (ymd == today) return "今天"
    val p1 = today.split("-")
    val p2 = ymd.split("-")
    val c1 = Calendar.getInstance().apply {
        set(p1.getOrNull(0)?.toIntOrNull() ?: return "", (p1.getOrNull(1)?.toIntOrNull() ?: 1) - 1, p1.getOrNull(2)?.toIntOrNull() ?: 1, 12, 0, 0)
        set(Calendar.MILLISECOND, 0)
    }
    val c2 = Calendar.getInstance().apply {
        set(p2.getOrNull(0)?.toIntOrNull() ?: return "", (p2.getOrNull(1)?.toIntOrNull() ?: 1) - 1, p2.getOrNull(2)?.toIntOrNull() ?: 1, 12, 0, 0)
        set(Calendar.MILLISECOND, 0)
    }
    val diffDays = Math.round((c2.timeInMillis - c1.timeInMillis) / 86_400_000.0).toInt()
    return when {
        diffDays == 1 -> "明天"
        diffDays == 2 -> "后天"
        diffDays == -1 -> "昨天"
        diffDays == -2 -> "前天"
        diffDays in 3..30 -> "${diffDays}天后"
        diffDays in -30..-3 -> "${abs(diffDays)}天前"
        else -> ""
    }
}

private fun formatDateLabel(ymd: String): String {
    val parts = ymd.split("-")
    val y = parts.getOrNull(0)?.toIntOrNull() ?: return ymd
    val m = parts.getOrNull(1)?.toIntOrNull() ?: return ymd
    val d = parts.getOrNull(2)?.toIntOrNull() ?: return ymd
    val cal = Calendar.getInstance().apply { set(y, m - 1, d) }
    val wdIdx = (cal.get(Calendar.DAY_OF_WEEK) + 5) % 7 // Monday = 0
    val rel = relativeDayLabel(ymd, CalendarJournalEntryModel.todayYmd())
    val suffix = if (rel.isNotEmpty()) " · $rel" else ""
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
    // Fixed 6-week (42-cell) grid keeps HorizontalPager height completely stable when swiping across months
    val totalCells = 42
    val out = ArrayList<MonthGridCell>(totalCells)
    for (i in 0 until totalCells) {
        val c = Calendar.getInstance().apply {
            set(Calendar.YEAR, y)
            set(Calendar.MONTH, m - 1)
            set(Calendar.DAY_OF_MONTH, 1 - startOffset + i)
        }
        val ymd = CalendarJournalEntryModel.todayYmd(c)
        val wdIdx = (c.get(Calendar.DAY_OF_WEEK) + 5) % 7
        out.add(
            MonthGridCell(
                ymd = ymd,
                dayNum = c.get(Calendar.DAY_OF_MONTH),
                inMonth = c.get(Calendar.MONTH) == m - 1,
                isToday = ymd == today,
                isWeekend = wdIdx >= 5
            )
        )
    }
    return out
}

@OptIn(ExperimentalFoundationApi::class, ExperimentalLayoutApi::class)
@Composable
fun CalendarJournalModal(
    coordinator: CockpitRuntimeCoordinator,
    macConnected: Boolean,
    onDismiss: () -> Unit
) {
    val palette = OmsTheme.colors
    val context = LocalContext.current
    val density = LocalDensity.current
    val coroutineScope = rememberCoroutineScope()
    val allEntries by coordinator.calendarJournalRepo.entriesFlow.collectAsState()
    val isSyncing by coordinator.calendarSyncBusyFlow.collectAsState()

    val today = remember { CalendarJournalEntryModel.todayYmd() }
    val anchorMonth = remember { today.take(7) }
    var viewMode by remember { mutableStateOf("MONTH") } // MONTH | TIMELINE | SEARCH
    var currentMonth by remember { mutableStateOf(anchorMonth) }
    var selectedDate by remember { mutableStateOf(today) }
    var categoryFilter by remember { mutableStateOf("all") }
    var statusFilter by remember { mutableStateOf("all") } // all | open | done
    var searchQuery by remember { mutableStateOf("") }

    val pagerState = rememberPagerState(
        initialPage = MONTH_PAGER_BASE,
        pageCount = { MONTH_PAGER_COUNT }
    )

    // Quick add state
    var draftContent by remember { mutableStateOf("") }
    var draftTime by remember { mutableStateOf("") }
    var draftCategory by remember { mutableStateOf("life") }

    // Edit & Delete & MonthPicker dialog state
    var editingEntry by remember { mutableStateOf<CalendarJournalEntryModel?>(null) }
    var editDate by remember { mutableStateOf("") }
    var editTime by remember { mutableStateOf("") }
    var editCategory by remember { mutableStateOf("life") }
    var editContent by remember { mutableStateOf("") }
    var editDone by remember { mutableStateOf(false) }
    var deletingEntry by remember { mutableStateOf<CalendarJournalEntryModel?>(null) }
    var showMonthPicker by remember { mutableStateOf(false) }
    var pickerYear by remember { mutableIntStateOf(anchorMonth.take(4).toIntOrNull() ?: 2026) }

    fun defaultDateForMonth(ym: String): String =
        if (today.startsWith("$ym-")) today else "$ym-01"

    fun navigateToMonth(targetYm: String, explicitDate: String? = null, animate: Boolean = true) {
        val nextDate = explicitDate ?: if (selectedDate.startsWith("$targetYm-")) selectedDate else defaultDateForMonth(targetYm)
        selectedDate = nextDate
        currentMonth = targetYm
        val targetPage = (MONTH_PAGER_BASE + monthsBetween(anchorMonth, targetYm)).coerceIn(0, MONTH_PAGER_COUNT - 1)
        if (pagerState.currentPage != targetPage) {
            coroutineScope.launch {
                if (animate) pagerState.animateScrollToPage(targetPage)
                else pagerState.scrollToPage(targetPage)
            }
        }
    }

    // Keep currentMonth & selectedDate synced whenever the user swipes the HorizontalPager
    LaunchedEffect(pagerState.settledPage) {
        val settledYm = shiftYearMonth(anchorMonth, pagerState.settledPage - MONTH_PAGER_BASE)
        if (settledYm != currentMonth) {
            currentMonth = settledYm
            if (!selectedDate.startsWith("$settledYm-")) {
                selectedDate = defaultDateForMonth(settledYm)
            }
        }
    }

    LaunchedEffect(Unit, macConnected) {
        if (macConnected) coordinator.syncCalendarJournal()
    }

    val activeDisplayMonth = remember(viewMode, currentMonth, pagerState.currentPage) {
        if (viewMode == "MONTH") {
            shiftYearMonth(anchorMonth, pagerState.currentPage - MONTH_PAGER_BASE)
        } else {
            currentMonth
        }
    }

    val filteredAllEntries = remember(allEntries, categoryFilter, statusFilter) {
        allEntries.filter { e ->
            if (categoryFilter != "all" && e.category != categoryFilter) return@filter false
            if (statusFilter == "done" && e.done != true) return@filter false
            if (statusFilter == "open" && e.done == true) return@filter false
            true
        }
    }

    // Group ALL filtered entries by date so adjacent-month cells and adjacent pager pages always show live dots
    val byDateAll = remember(filteredAllEntries) { filteredAllEntries.groupBy { it.date } }

    val monthEntries = remember(filteredAllEntries, activeDisplayMonth) {
        val prefix = "$activeDisplayMonth-"
        filteredAllEntries.filter { it.date.startsWith(prefix) }
    }
    val monthDoneCount = remember(monthEntries) { monthEntries.count { it.done == true } }
    val monthOpenCount = monthEntries.size - monthDoneCount
    val byDateInMonth = remember(monthEntries) { monthEntries.groupBy { it.date } }
    val selectedDayEntries = byDateAll[selectedDate].orEmpty()

    val searchResults = remember(filteredAllEntries, searchQuery) {
        val q = searchQuery.trim().lowercase()
        filteredAllEntries.filter { e ->
            if (q.isNotEmpty()) {
                val hay = "${e.content} ${e.date} ${e.timeHint.orEmpty()}".lowercase()
                if (!hay.contains(q)) return@filter false
            }
            true
        }.sortedByDescending { it.date }
    }

    fun openNativeTimePicker(currentVal: String, onPicked: (String) -> Unit) {
        val parts = currentVal.split(":")
        val now = Calendar.getInstance()
        val initH = parts.getOrNull(0)?.toIntOrNull()?.coerceIn(0, 23) ?: now.get(Calendar.HOUR_OF_DAY)
        val initM = parts.getOrNull(1)?.toIntOrNull()?.coerceIn(0, 59) ?: 0
        TimePickerDialog(
            context,
            { _, hourOfDay, minute ->
                onPicked(String.format(Locale.US, "%02d:%02d", hourOfDay, minute))
            },
            initH,
            initM,
            true
        ).show()
    }

    fun openNativeDatePicker(currentYmd: String, onPicked: (String) -> Unit) {
        val parts = currentYmd.split("-")
        val now = Calendar.getInstance()
        val y = parts.getOrNull(0)?.toIntOrNull() ?: now.get(Calendar.YEAR)
        val m = (parts.getOrNull(1)?.toIntOrNull() ?: (now.get(Calendar.MONTH) + 1)) - 1
        val d = parts.getOrNull(2)?.toIntOrNull() ?: now.get(Calendar.DAY_OF_MONTH)
        DatePickerDialog(
            context,
            { _, year, monthZero, dayOfMonth ->
                onPicked(String.format(Locale.US, "%04d-%02d-%02d", year, monthZero + 1, dayOfMonth))
            },
            y,
            m,
            d
        ).show()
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

    val isOffToday = activeDisplayMonth != anchorMonth || selectedDate != today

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
                .imePadding()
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
                    val statsText = buildString {
                        append("本月 ${monthEntries.size} 条")
                        if (monthOpenCount > 0) append(" · 待办 $monthOpenCount")
                        if (monthDoneCount > 0) append(" · 完成 $monthDoneCount")
                        append(if (macConnected) " · 双向同步" else " · 本地保存")
                    }
                    Text(
                        text = statsText,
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

            // View Mode Switcher + Status Filter + Wrapping Category Filter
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
                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                                    maxLines = 1,
                                    softWrap = false
                                )
                            }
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

                // Category Filter Pills (FlowRow: fits cleanly on one line on normal screens, wraps without clipping on narrow/large-font screens)
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    val allActive = categoryFilter == "all"
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(99.dp))
                            .background(if (allActive) palette.accentSoft else palette.subtleSurface)
                            .border(0.6.dp, if (allActive) palette.accent else palette.hairline, RoundedCornerShape(99.dp))
                            .clickable { categoryFilter = "all" }
                            .padding(horizontal = 9.dp, vertical = 4.5.dp)
                    ) {
                        Text(
                            text = "全部",
                            color = if (allActive) palette.accent else palette.textSecondary,
                            fontSize = 11.5.sp,
                            fontWeight = if (allActive) FontWeight.SemiBold else FontWeight.Normal,
                            maxLines = 1,
                            softWrap = false
                        )
                    }
                    CAL_CATS.forEach { cat ->
                        val active = categoryFilter == cat.id
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(99.dp))
                                .background(if (active) cat.color.copy(alpha = 0.18f) else palette.subtleSurface)
                                .border(0.6.dp, if (active) cat.color else palette.hairline, RoundedCornerShape(99.dp))
                                .clickable { categoryFilter = if (active) "all" else cat.id }
                                .padding(horizontal = 8.dp, vertical = 4.5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(cat.color))
                            Text(
                                text = cat.label,
                                color = if (active) cat.color else palette.textSecondary,
                                fontSize = 11.5.sp,
                                fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                                maxLines = 1,
                                softWrap = false
                            )
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(8.dp))

            // Main Content by View Mode
            when (viewMode) {
                "MONTH" -> {
                    LazyColumn(
                        modifier = Modifier.weight(1f).fillMaxWidth(),
                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 4.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        // Swipeable HorizontalPager Month Grid Card
                        item {
                            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    // Dedicated Full-Width Month Navigation Bar (never crowds mode pills or truncates "今天")
                                    CalendarMonthNavBar(
                                        displayMonth = activeDisplayMonth,
                                        isOffToday = isOffToday,
                                        onPrevMonth = { navigateToMonth(shiftYearMonth(activeDisplayMonth, -1)) },
                                        onNextMonth = { navigateToMonth(shiftYearMonth(activeDisplayMonth, 1)) },
                                        onOpenMonthPicker = {
                                            pickerYear = activeDisplayMonth.take(4).toIntOrNull() ?: 2026
                                            showMonthPicker = true
                                        },
                                        onGoToday = {
                                            val td = CalendarJournalEntryModel.todayYmd()
                                            navigateToMonth(td.take(7), explicitDate = td)
                                        }
                                    )
                                    Spacer(modifier = Modifier.height(4.dp))
                                    Row(modifier = Modifier.fillMaxWidth()) {
                                        WEEKDAY_HEADERS.forEachIndexed { idx, wd ->
                                            Text(
                                                text = wd,
                                                color = if (idx >= 5) WEEKEND_ACCENT else palette.textTertiary,
                                                fontSize = 11.5.sp,
                                                fontWeight = FontWeight.SemiBold,
                                                textAlign = TextAlign.Center,
                                                modifier = Modifier.weight(1f)
                                            )
                                        }
                                    }
                                    Spacer(modifier = Modifier.height(2.dp))

                                    HorizontalPager(
                                        state = pagerState,
                                        modifier = Modifier.fillMaxWidth(),
                                        beyondBoundsPageCount = 1
                                    ) { page ->
                                        val pageMonth = remember(page, anchorMonth) {
                                            shiftYearMonth(anchorMonth, page - MONTH_PAGER_BASE)
                                        }
                                        val cells = remember(pageMonth) { buildMonthCells(pageMonth) }
                                        val rows = remember(cells) { cells.chunked(7) }

                                        Column(
                                            modifier = Modifier.fillMaxWidth(),
                                            verticalArrangement = Arrangement.spacedBy(4.dp)
                                        ) {
                                            rows.forEach { week ->
                                                Row(
                                                    modifier = Modifier.fillMaxWidth(),
                                                    horizontalArrangement = Arrangement.spacedBy(3.dp)
                                                ) {
                                                    week.forEach { cell ->
                                                        val dayItems = byDateAll[cell.ymd].orEmpty()
                                                        val isSelected = cell.ymd == selectedDate
                                                        val allDone = dayItems.isNotEmpty() && dayItems.all { it.done == true }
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
                                                                    if (!cell.inMonth) {
                                                                        navigateToMonth(cell.ymd.take(7), explicitDate = cell.ymd)
                                                                    } else {
                                                                        selectedDate = cell.ymd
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
                                                                        !cell.inMonth -> palette.textTertiary.copy(alpha = 0.38f)
                                                                        isSelected || cell.isToday -> palette.accent
                                                                        cell.isWeekend -> WEEKEND_ACCENT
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
                                                                                    .background(
                                                                                        calCatUi(cId).color.copy(
                                                                                            alpha = when {
                                                                                                !cell.inMonth -> 0.45f
                                                                                                allDone -> 0.55f
                                                                                                else -> 1f
                                                                                            }
                                                                                        )
                                                                                    )
                                                                            )
                                                                        }
                                                                        if (dayItems.size > 1) {
                                                                            Text(
                                                                                text = if (allDone) "✓" else "${dayItems.size}",
                                                                                color = if (allDone) palette.success else palette.textTertiary,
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

                                    Text(
                                        text = "左右滑动切换月份 · 点击年月可快速跳转",
                                        color = palette.textTertiary.copy(alpha = 0.75f),
                                        fontSize = 10.5.sp,
                                        textAlign = TextAlign.Center,
                                        modifier = Modifier.fillMaxWidth().padding(top = 4.dp)
                                    )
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
                                            fontWeight = FontWeight.Bold,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f).padding(end = 8.dp)
                                        )
                                        Row(
                                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            Text(
                                                text = "‹ 前一天",
                                                color = palette.textSecondary,
                                                fontSize = 11.5.sp,
                                                maxLines = 1,
                                                softWrap = false,
                                                modifier = Modifier
                                                    .clip(RoundedCornerShape(8.dp))
                                                    .background(palette.subtleSurface)
                                                    .clickable {
                                                        val prev = shiftDateYmd(selectedDate, -1)
                                                        if (prev.take(7) != activeDisplayMonth) {
                                                            navigateToMonth(prev.take(7), explicitDate = prev)
                                                        } else {
                                                            selectedDate = prev
                                                        }
                                                    }
                                                    .padding(horizontal = 7.dp, vertical = 4.dp)
                                            )
                                            Text(
                                                text = "后一天 ›",
                                                color = palette.textSecondary,
                                                fontSize = 11.5.sp,
                                                maxLines = 1,
                                                softWrap = false,
                                                modifier = Modifier
                                                    .clip(RoundedCornerShape(8.dp))
                                                    .background(palette.subtleSurface)
                                                    .clickable {
                                                        val next = shiftDateYmd(selectedDate, 1)
                                                        if (next.take(7) != activeDisplayMonth) {
                                                            navigateToMonth(next.take(7), explicitDate = next)
                                                        } else {
                                                            selectedDate = next
                                                        }
                                                    }
                                                    .padding(horizontal = 7.dp, vertical = 4.dp)
                                            )
                                        }
                                    }

                                    // Date metadata + always-visible Native TimePicker pill
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Text(
                                            text = "$selectedDate · ${selectedDayEntries.size} 条",
                                            color = palette.textTertiary,
                                            fontSize = 11.5.sp,
                                            fontFamily = FontFamily.Monospace,
                                            maxLines = 1,
                                            modifier = Modifier.weight(1f)
                                        )
                                        Row(
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(99.dp))
                                                .background(if (draftTime.isNotEmpty()) palette.accentSoft else palette.subtleSurface)
                                                .border(
                                                    0.6.dp,
                                                    if (draftTime.isNotEmpty()) palette.accent else palette.hairline,
                                                    RoundedCornerShape(99.dp)
                                                )
                                                .clickable {
                                                    openNativeTimePicker(draftTime) { picked -> draftTime = picked }
                                                }
                                                .padding(horizontal = 9.dp, vertical = 4.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                                        ) {
                                            Text(
                                                text = if (draftTime.isNotEmpty()) "⏰ $draftTime" else "⏰ 添加时间",
                                                color = if (draftTime.isNotEmpty()) palette.accent else palette.textSecondary,
                                                fontSize = 11.sp,
                                                fontFamily = if (draftTime.isNotEmpty()) FontFamily.Monospace else FontFamily.Default,
                                                maxLines = 1,
                                                softWrap = false
                                            )
                                            if (draftTime.isNotEmpty()) {
                                                Text(
                                                    text = "✕",
                                                    color = palette.accent,
                                                    fontSize = 10.5.sp,
                                                    fontWeight = FontWeight.Bold,
                                                    modifier = Modifier
                                                        .clickable { draftTime = "" }
                                                        .padding(start = 2.dp)
                                                )
                                            }
                                        }
                                    }

                                    // Category picker (FlowRow: all 6 fit cleanly on 1 line, zero left/right clipping)
                                    FlowRow(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                                        verticalArrangement = Arrangement.spacedBy(6.dp)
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
                                                Text(
                                                    text = cat.label,
                                                    color = if (active) cat.color else palette.textSecondary,
                                                    fontSize = 11.sp,
                                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                                                    maxLines = 1,
                                                    softWrap = false
                                                )
                                            }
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
                                    onDelete = { deletingEntry = entry },
                                    onJumpDate = {}
                                )
                            }
                        }
                    }
                }

                "TIMELINE" -> {
                    val groupedDates = remember(byDateInMonth) { byDateInMonth.keys.sorted() }
                    val swipeThresholdPx = with(density) { 64.dp.toPx() }
                    LazyColumn(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth()
                            .pointerInput(activeDisplayMonth) {
                                var totalDragX = 0f
                                detectHorizontalDragGestures(
                                    onDragStart = { totalDragX = 0f },
                                    onHorizontalDrag = { _, dragAmount -> totalDragX += dragAmount },
                                    onDragEnd = {
                                        if (abs(totalDragX) >= swipeThresholdPx) {
                                            val delta = if (totalDragX < 0f) 1 else -1
                                            navigateToMonth(shiftYearMonth(activeDisplayMonth, delta), animate = false)
                                        }
                                        totalDragX = 0f
                                    },
                                    onDragCancel = { totalDragX = 0f }
                                )
                            },
                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 4.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        item(key = "timeline_month_nav") {
                            OmsSurfaceCard(
                                modifier = Modifier.fillMaxWidth(),
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)
                            ) {
                                CalendarMonthNavBar(
                                    displayMonth = activeDisplayMonth,
                                    isOffToday = isOffToday,
                                    onPrevMonth = { navigateToMonth(shiftYearMonth(activeDisplayMonth, -1), animate = false) },
                                    onNextMonth = { navigateToMonth(shiftYearMonth(activeDisplayMonth, 1), animate = false) },
                                    onOpenMonthPicker = {
                                        pickerYear = activeDisplayMonth.take(4).toIntOrNull() ?: 2026
                                        showMonthPicker = true
                                    },
                                    onGoToday = {
                                        val td = CalendarJournalEntryModel.todayYmd()
                                        navigateToMonth(td.take(7), explicitDate = td, animate = false)
                                    }
                                )
                            }
                        }
                        if (groupedDates.isEmpty()) {
                            item {
                                OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                                    Column(
                                        modifier = Modifier.fillMaxWidth().padding(vertical = 24.dp),
                                        horizontalAlignment = Alignment.CenterHorizontally,
                                        verticalArrangement = Arrangement.spacedBy(6.dp)
                                    ) {
                                        Text(
                                            text = "${formatMonthTitle(activeDisplayMonth)} 暂无匹配记录",
                                            color = palette.textTertiary,
                                            fontSize = 13.5.sp,
                                            textAlign = TextAlign.Center
                                        )
                                        Text(
                                            text = "左右滑动可切换月份",
                                            color = palette.textTertiary.copy(alpha = 0.7f),
                                            fontSize = 11.sp
                                        )
                                    }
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
                                                viewMode = "MONTH"
                                                navigateToMonth(d.take(7), explicitDate = d, animate = false)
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
                                        onDelete = { deletingEntry = entry },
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
                                        onDelete = { deletingEntry = entry },
                                        onJumpDate = { d ->
                                            viewMode = "MONTH"
                                            navigateToMonth(d.take(7), explicitDate = d, animate = false)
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

    // Quick Year & Month Picker Dialog
    if (showMonthPicker) {
        AlertDialog(
            onDismissRequest = { showMonthPicker = false },
            containerColor = palette.composer,
            title = {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "‹",
                        color = palette.textPrimary,
                        fontSize = 22.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { pickerYear = (pickerYear - 1).coerceAtLeast(1970) }
                            .padding(horizontal = 10.dp, vertical = 2.dp)
                    )
                    Text(
                        text = "${pickerYear}年",
                        color = palette.textPrimary,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = "›",
                        color = palette.textPrimary,
                        fontSize = 22.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { pickerYear = (pickerYear + 1).coerceAtMost(2099) }
                            .padding(horizontal = 10.dp, vertical = 2.dp)
                    )
                }
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    (1..12).chunked(3).forEach { rowMonths ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            rowMonths.forEach { m ->
                                val ym = String.format(Locale.US, "%04d-%02d", pickerYear, m)
                                val isSel = ym == activeDisplayMonth
                                val isCur = ym == anchorMonth
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(if (isSel) palette.accent else palette.subtleSurface)
                                        .border(
                                            width = if (isSel || isCur) 1.dp else 0.6.dp,
                                            color = if (isSel || isCur) palette.accent else palette.hairline,
                                            shape = RoundedCornerShape(10.dp)
                                        )
                                        .clickable {
                                            showMonthPicker = false
                                            navigateToMonth(ym)
                                        }
                                        .padding(vertical = 10.dp),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text(
                                        text = "${m}月",
                                        color = when {
                                            isSel -> palette.onAccent
                                            isCur -> palette.accent
                                            else -> palette.textPrimary
                                        },
                                        fontSize = 13.sp,
                                        fontWeight = if (isSel || isCur) FontWeight.Bold else FontWeight.Medium
                                    )
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        showMonthPicker = false
                        val td = CalendarJournalEntryModel.todayYmd()
                        navigateToMonth(td.take(7), explicitDate = td)
                    }
                ) {
                    Text("回到本月", color = palette.accent, fontWeight = FontWeight.SemiBold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showMonthPicker = false }) {
                    Text("关闭", color = palette.textSecondary)
                }
            }
        )
    }

    // Delete Confirmation Dialog
    deletingEntry?.let { target ->
        AlertDialog(
            onDismissRequest = { deletingEntry = null },
            containerColor = palette.composer,
            title = { Text("删除日历记录", color = palette.textPrimary, fontSize = 16.sp, fontWeight = FontWeight.Bold) },
            text = {
                val preview = target.content.take(48) + if (target.content.length > 48) "…" else ""
                Text(
                    text = "确定删除「$preview」（${target.date}）吗？",
                    color = palette.textSecondary,
                    fontSize = 13.5.sp,
                    lineHeight = 20.sp
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        coordinator.deleteCalendarEntry(target.id)
                        deletingEntry = null
                        OmsFeedbackController.show("已删除记录", OmsToastKind.INFO)
                    }
                ) {
                    Text("删除", color = palette.danger, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { deletingEntry = null }) {
                    Text("取消", color = palette.textSecondary)
                }
            }
        )
    }

    // Edit Dialog
    editingEntry?.let { target ->
        val nextDay = remember(editDate) { shiftDateYmd(editDate, 1) }
        val tomorrow = remember(today) { shiftDateYmd(today, 1) }
        AlertDialog(
            onDismissRequest = { editingEntry = null },
            containerColor = palette.composer,
            title = { Text("编辑日历记录", color = palette.textPrimary, fontSize = 16.sp, fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Column(modifier = Modifier.weight(1.25f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text("日期（点按选择）", color = palette.textSecondary, fontSize = 11.5.sp)
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(palette.subtleSurface)
                                    .border(0.6.dp, palette.hairline, RoundedCornerShape(10.dp))
                                    .clickable { openNativeDatePicker(editDate) { picked -> editDate = picked } }
                                    .padding(horizontal = 10.dp, vertical = 9.dp)
                            ) {
                                Text(
                                    text = editDate,
                                    color = palette.textPrimary,
                                    fontSize = 13.sp,
                                    fontFamily = FontFamily.Monospace
                                )
                            }
                        }
                        Column(modifier = Modifier.weight(0.75f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text("时间", color = palette.textSecondary, fontSize = 11.5.sp)
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(palette.subtleSurface)
                                    .border(0.6.dp, palette.hairline, RoundedCornerShape(10.dp))
                                    .clickable { openNativeTimePicker(editTime) { picked -> editTime = picked } }
                                    .padding(horizontal = 8.dp, vertical = 9.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = editTime.ifBlank { "无" },
                                    color = if (editTime.isNotBlank()) palette.textPrimary else palette.textTertiary,
                                    fontSize = 13.sp,
                                    fontFamily = FontFamily.Monospace
                                )
                                if (editTime.isNotBlank()) {
                                    Text(
                                        text = "✕",
                                        color = palette.textTertiary,
                                        fontSize = 12.sp,
                                        modifier = Modifier.clickable { editTime = "" }
                                    )
                                }
                            }
                        }
                    }
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        OmsTogglePill(
                            label = "顺延一天 (${nextDay.drop(5)})",
                            active = false,
                            onClick = { editDate = nextDay }
                        )
                        if (editDate != tomorrow) {
                            OmsTogglePill(
                                label = "改到明天 (${tomorrow.drop(5)})",
                                active = false,
                                onClick = { editDate = tomorrow }
                            )
                        }
                    }
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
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
                        runCatching {
                            coordinator.upsertCalendarEntry(
                                id = target.id,
                                date = CalendarJournalEntryModel.normalizeDateYmd(editDate),
                                timeHint = editTime.trim().ifBlank { null },
                                content = editContent,
                                category = editCategory,
                                done = editDone,
                                source = target.source
                            )
                            editingEntry = null
                            OmsFeedbackController.show("已保存修改", OmsToastKind.SUCCESS)
                        }.onFailure {
                            OmsFeedbackController.show(it.message ?: "保存失败", OmsToastKind.WARNING)
                        }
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
private fun CalendarMonthNavBar(
    displayMonth: String,
    isOffToday: Boolean,
    onPrevMonth: () -> Unit,
    onNextMonth: () -> Unit,
    onOpenMonthPicker: () -> Unit,
    onGoToday: () -> Unit
) {
    val palette = OmsTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(30.dp)
                    .clip(RoundedCornerShape(9.dp))
                    .background(palette.subtleSurface)
                    .border(0.6.dp, palette.hairline, RoundedCornerShape(9.dp))
                    .clickable(onClick = onPrevMonth),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = "‹",
                    color = palette.textPrimary,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold
                )
            }
            Text(
                text = "${formatMonthTitle(displayMonth)} ▾",
                color = palette.textPrimary,
                fontSize = 15.5.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                softWrap = false,
                modifier = Modifier
                    .clip(RoundedCornerShape(9.dp))
                    .clickable(onClick = onOpenMonthPicker)
                    .padding(horizontal = 8.dp, vertical = 4.dp)
            )
            Box(
                modifier = Modifier
                    .size(30.dp)
                    .clip(RoundedCornerShape(9.dp))
                    .background(palette.subtleSurface)
                    .border(0.6.dp, palette.hairline, RoundedCornerShape(9.dp))
                    .clickable(onClick = onNextMonth),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = "›",
                    color = palette.textPrimary,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold
                )
            }
        }
        Text(
            text = "今天",
            color = if (isOffToday) palette.onAccent else palette.accent,
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            softWrap = false,
            modifier = Modifier
                .clip(RoundedCornerShape(9.dp))
                .background(if (isOffToday) palette.accent else palette.accentSoft)
                .clickable(onClick = onGoToday)
                .padding(horizontal = 10.dp, vertical = 5.dp)
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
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
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(cat.color))
                        Text(cat.label, color = cat.color, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                    }
                    if (showDatePill) {
                        Text(
                            text = entry.date,
                            color = palette.accent,
                            fontSize = 11.sp,
                            fontFamily = FontFamily.Monospace,
                            maxLines = 1,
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
                            fontFamily = FontFamily.Monospace,
                            maxLines = 1
                        )
                    }
                    if (entry.source == "assistant") {
                        Text("随行助理", color = palette.accent, fontSize = 10.5.sp, maxLines = 1)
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
