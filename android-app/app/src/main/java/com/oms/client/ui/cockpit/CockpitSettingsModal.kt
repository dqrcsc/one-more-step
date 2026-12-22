package com.oms.client.ui.cockpit

import android.app.TimePickerDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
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
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.oms.client.OmsApplication
import com.oms.client.cockpit.AgentCategoryRule
import com.oms.client.cockpit.AgentProjectBinding
import com.oms.client.cockpit.AgentRoutingPolicy
import com.oms.client.cockpit.AgentTaskCategory
import com.oms.client.cockpit.CockpitRuntimeCoordinator
import com.oms.client.cockpit.ProactiveQuietHours
import com.oms.client.cockpit.QuotaFallbackMode
import com.oms.client.otp.OtpMatch
import com.oms.client.transport.OtaUiState
import com.oms.client.ui.theme.OmsAppearanceMode
import com.oms.client.ui.theme.OmsCircleIconButton
import com.oms.client.ui.theme.OmsFeedbackController
import com.oms.client.ui.theme.OmsIcons
import com.oms.client.ui.theme.OmsPrimaryButton
import com.oms.client.ui.theme.OmsSecondaryButton
import com.oms.client.ui.theme.OmsSegmentItem
import com.oms.client.ui.theme.OmsSlidingSegmentedBar
import com.oms.client.ui.theme.OmsSurfaceCard
import com.oms.client.ui.theme.OmsTheme
import com.oms.client.ui.theme.OmsThemeController
import com.oms.client.ui.theme.OmsThemeStyle
import com.oms.client.ui.theme.OmsToastKind
import com.oms.client.ui.theme.omsBounceClick
import com.oms.client.xiaomi.XiaomiAdaptationHelper
import com.oms.core.ai.ModelCatalogRegistry
import com.oms.core.ai.ModelRoleCategory
import com.oms.core.ai.ModelRoleRoute
import com.oms.core.ai.ProviderHealthStatus
import com.oms.core.ai.ProviderQuotaSnapshot
import com.oms.core.proxy.ProxyNodeStatusView
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

enum class SettingsStudioTab {
    APPEARANCE,
    PROXY_TUNNEL,
    AI_MODELS,
    PROACTIVE_CHIEF,
    SYSTEM_PAIRING
}

/**
 * v3.0 Native Grouped Configuration & Appearance Studio (Zero legacy nested screen!).
 */
@Composable
fun CockpitSettingsModal(
    coordinator: CockpitRuntimeCoordinator,
    initialTab: SettingsStudioTab = SettingsStudioTab.APPEARANCE,
    onDismiss: () -> Unit
) {
    val palette = OmsTheme.colors
    var activeTab by remember { mutableStateOf(initialTab) }

    BackHandler { onDismiss() }

    LaunchedEffect(Unit) {
        coordinator.refreshProxyUiState()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.canvas)
            .statusBarsPadding()
            .navigationBarsPadding()
    ) {
        // Minimalist Header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OmsCircleIconButton(
                    icon = OmsIcons.ArrowLeft,
                    contentDescription = "返回",
                    onClick = onDismiss
                )
                Text(
                    text = "偏好设置与连接中枢",
                    color = palette.textPrimary,
                    fontSize = 17.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }
        }

        // Smooth 5-Tab Sliding Segmented Bar
        OmsSlidingSegmentedBar(
            items = listOf(
                OmsSegmentItem(SettingsStudioTab.APPEARANCE, "外观"),
                OmsSegmentItem(SettingsStudioTab.PROXY_TUNNEL, "隧道"),
                OmsSegmentItem(SettingsStudioTab.AI_MODELS, "模型"),
                OmsSegmentItem(SettingsStudioTab.PROACTIVE_CHIEF, "参谋"),
                OmsSegmentItem(SettingsStudioTab.SYSTEM_PAIRING, "设备")
            ),
            selected = activeTab,
            onSelect = { activeTab = it },
            height = 38.dp,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 6.dp)
        )

        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            when (activeTab) {
                SettingsStudioTab.APPEARANCE -> AppearanceThemeStudioPane(coordinator)
                SettingsStudioTab.PROXY_TUNNEL -> ProxyTunnelSettingsPane(coordinator)
                SettingsStudioTab.AI_MODELS -> AiModelMatrixSettingsPane(coordinator)
                SettingsStudioTab.PROACTIVE_CHIEF -> ProactiveChiefSettingsPane(coordinator)
                SettingsStudioTab.SYSTEM_PAIRING -> DeviceAndPermissionsPane(coordinator)
            }
        }
    }
}

// =============================================================================
// Pane 1: Appearance & Multi-Theme Studio (`跟随系统 / 素昼浅色 / 玄夜深色` + 5 Palettes)
// =============================================================================
@Composable
private fun AppearanceThemeStudioPane(coordinator: CockpitRuntimeCoordinator) {
    val context = LocalContext.current
    val palette = OmsTheme.colors
    val settings by OmsThemeController.settingsFlow.collectAsState()

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(
                        imageVector = if (palette.isDark) OmsIcons.Moon else OmsIcons.Sun,
                        contentDescription = null,
                        tint = palette.accent,
                        modifier = Modifier.size(18.dp)
                    )
                    Text("明暗显示模式", color = palette.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                }
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = "支持跟随系统日夜自动切换，或手动锁定日间「素笺纸感」与夜间「玄墨 OLED」",
                    color = palette.textTertiary,
                    fontSize = 12.5.sp,
                    lineHeight = 18.sp
                )
                Spacer(modifier = Modifier.height(12.dp))

                OmsSlidingSegmentedBar(
                    items = listOf(
                        OmsSegmentItem(OmsAppearanceMode.SYSTEM, "跟随系统"),
                        OmsSegmentItem(OmsAppearanceMode.LIGHT, "素昼浅色"),
                        OmsSegmentItem(OmsAppearanceMode.DARK, "玄夜深色")
                    ),
                    selected = settings.mode,
                    onSelect = { chosen ->
                        coordinator.vibrateTick()
                        OmsThemeController.setAppearanceMode(context, chosen)
                    },
                    height = 38.dp,
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }

        item {
            Text(
                text = "精选美学风格（点击即刻全局换肤，日夜双态自适应调色）",
                color = palette.textTertiary,
                fontSize = 12.5.sp,
                fontWeight = FontWeight.Medium,
                modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp)
            )
        }

        items(items = OmsThemeStyle.entries, key = { it.key }) { style ->
            val selected = settings.style == style
            OmsSurfaceCard(
                borderColor = if (selected) palette.accent else palette.hairline,
                onClick = {
                    coordinator.vibrateTick()
                    OmsThemeController.setThemeStyle(context, style)
                },
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        modifier = Modifier.weight(1f)
                    ) {
                        // Tactile Dual-Tone Swatch Preview
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy((-6).dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(24.dp)
                                    .clip(CircleShape)
                                    .background(style.swatchLight)
                                    .border(1.dp, Color(0x28000000), CircleShape)
                            )
                            Box(
                                modifier = Modifier
                                    .size(24.dp)
                                    .clip(CircleShape)
                                    .background(style.swatchDark)
                                    .border(1.dp, Color(0x33FFFFFF), CircleShape)
                            )
                            Box(
                                modifier = Modifier
                                    .size(20.dp)
                                    .clip(CircleShape)
                                    .background(style.swatchAccent)
                            )
                        }

                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = style.title,
                                color = palette.textPrimary,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                            Spacer(modifier = Modifier.height(2.dp))
                            Text(
                                text = style.subtitle,
                                color = palette.textSecondary,
                                fontSize = 12.sp,
                                lineHeight = 17.5.sp
                            )
                        }
                    }

                    if (selected) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .size(26.dp)
                                .clip(CircleShape)
                                .background(palette.accent)
                        ) {
                            Icon(OmsIcons.Check, contentDescription = null, tint = palette.onAccent, modifier = Modifier.size(15.dp))
                        }
                    }
                }
            }
        }
    }
}

// =============================================================================
// Pane 2: Built-in Non-TUN Proxy Tunnel & Real-Key AI Connectivity Probe
// =============================================================================
@Composable
private fun ProxyTunnelSettingsPane(coordinator: CockpitRuntimeCoordinator) {
    val palette = OmsTheme.colors
    val scope = rememberCoroutineScope()
    val nodes by coordinator.proxyNodesFlow.collectAsState()
    val routingMode by coordinator.proxyRoutingModeFlow.collectAsState()
    val summary by coordinator.proxySummaryFlow.collectAsState()
    val connectivity by coordinator.aiConnectivityFlow.collectAsState()

    var isSpeedTesting by remember { mutableStateOf(false) }
    var isProbingAi by remember { mutableStateOf(false) }
    var isRefreshingSub by remember { mutableStateOf(false) }
    var testingSingleKey by remember { mutableStateOf<String?>(null) }

    val normalizedMode = if (routingMode == "proxy") "rule" else routingMode

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(OmsIcons.Globe, contentDescription = null, tint = palette.accent, modifier = Modifier.size(17.dp))
                    Text("内置免 VPN 加密分流网关", color = palette.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                }
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = summary.ifBlank { "连上 Mac 自动同步节点快照，或点下方刷新订阅" },
                    color = palette.textSecondary,
                    fontSize = 13.sp
                )
                Spacer(modifier = Modifier.height(12.dp))

                OmsSlidingSegmentedBar(
                    items = listOf(
                        OmsSegmentItem("rule", "智能优选"),
                        OmsSegmentItem("manual", "手动锁定"),
                        OmsSegmentItem("direct", "仅直连")
                    ),
                    selected = normalizedMode,
                    onSelect = { m ->
                        if (m == "manual") {
                            val pin = nodes.firstOrNull { it.isPinned }?.key ?: nodes.firstOrNull()?.key
                            coordinator.setProxyRoutingPolicy("manual", pin)
                        } else {
                            coordinator.setProxyRoutingPolicy(m, null)
                        }
                    },
                    height = 36.dp,
                    modifier = Modifier.fillMaxWidth()
                )

                Spacer(modifier = Modifier.height(12.dp))

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    OmsPrimaryButton(
                        label = if (isSpeedTesting) "测速中…" else "全节点测速 (${nodes.size})",
                        icon = OmsIcons.Bolt,
                        enabled = !isSpeedTesting && nodes.isNotEmpty(),
                        modifier = Modifier.weight(1f),
                        onClick = {
                            isSpeedTesting = true
                            scope.launch {
                                try {
                                    coordinator.runFullProxySpeedTest()
                                } finally {
                                    isSpeedTesting = false
                                }
                            }
                        }
                    )
                    OmsSecondaryButton(
                        label = if (isProbingAi) "验证中…" else "实测 AI 连通",
                        icon = OmsIcons.Sparkles,
                        enabled = !isProbingAi,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            isProbingAi = true
                            scope.launch {
                                try {
                                    coordinator.probeAiConnectivity()
                                } finally {
                                    isProbingAi = false
                                }
                            }
                        }
                    )
                }

                Spacer(modifier = Modifier.height(8.dp))

                OmsSecondaryButton(
                    label = if (isRefreshingSub) "正在拉取订阅与快照…" else "刷新订阅链接 / 从 Mac 同步节点",
                    icon = OmsIcons.Refresh,
                    enabled = !isRefreshingSub,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        isRefreshingSub = true
                        scope.launch {
                            try {
                                val total = coordinator.refreshProxySubscriptionsFromUrls()
                                OmsFeedbackController.show("节点库已更新（共 $total 个节点）", OmsToastKind.SUCCESS)
                            } finally {
                                isRefreshingSub = false
                            }
                        }
                    }
                )

                connectivity?.let { rep ->
                    Spacer(modifier = Modifier.height(10.dp))
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(palette.subtleSurface)
                            .padding(horizontal = 12.dp, vertical = 9.dp),
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(
                            text = rep.openAiStatusText.ifBlank {
                                if (rep.openAiReachable) "OpenAI · ${rep.openAiLatencyMs}ms" else "OpenAI 不可达"
                            },
                            color = if (rep.openAiReachable) palette.success else palette.danger,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                        Text(
                            text = rep.geminiStatusText.ifBlank {
                                if (rep.geminiReachable) "Gemini · ${rep.geminiLatencyMs}ms" else "Gemini 不可达"
                            },
                            color = if (rep.geminiReachable) palette.success else palette.danger,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                }
            }
        }

        if (nodes.isNotEmpty()) {
            item {
                Text(
                    text = "可用节点（点选锁定切换，防锁区引擎会自动绕开受限节点）",
                    color = palette.textTertiary,
                    fontSize = 12.sp,
                    modifier = Modifier.padding(horizontal = 4.dp)
                )
            }
            items(items = nodes, key = { it.key }) { node ->
                ProxyNodeCard(
                    node = node,
                    isTesting = testingSingleKey == node.key,
                    onSelectPin = {
                        coordinator.setProxyRoutingPolicy("manual", node.key)
                        OmsFeedbackController.show("已锁定节点：${node.name}", OmsToastKind.SUCCESS)
                    },
                    onSingleProbe = {
                        testingSingleKey = node.key
                        scope.launch {
                            try {
                                coordinator.probeSingleProxyNode(node.key)
                            } finally {
                                testingSingleKey = null
                            }
                        }
                    }
                )
            }
        }
    }
}

@Composable
private fun ProxyNodeCard(
    node: ProxyNodeStatusView,
    isTesting: Boolean,
    onSelectPin: () -> Unit,
    onSingleProbe: () -> Unit
) {
    val palette = OmsTheme.colors
    val lat = node.latencyMs
    val latencyText = when {
        isTesting -> "测速中"
        !node.healthy && lat == null -> "超时"
        lat != null -> "${lat}ms"
        else -> "待测"
    }
    val latencyColor = when {
        !node.healthy && lat == null -> palette.danger
        lat == null -> palette.textTertiary
        lat < 360 -> palette.success
        lat < 1200 -> palette.warning
        else -> palette.danger
    }

    OmsSurfaceCard(
        cornerRadius = 15.dp,
        borderColor = if (node.isActive) palette.accent else palette.hairline,
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 11.dp),
        onClick = onSelectPin,
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (node.isActive) {
                        Box(modifier = Modifier.size(6.5.dp).background(palette.accent, CircleShape))
                    }
                    Text(
                        text = node.name,
                        color = palette.textPrimary,
                        fontSize = 14.sp,
                        fontWeight = if (node.isActive) FontWeight.SemiBold else FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = "${node.regionBadge} · ${node.protocol}" +
                        (if (node.aiGeoBlocked) " · AI 地域受限" else "") +
                        (if (node.isPinned) " · 手动锁定" else if (node.isActive) " · 当前优选" else ""),
                    color = if (node.aiGeoBlocked) palette.warning else palette.textTertiary,
                    fontSize = 11.5.sp
                )
            }

            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(latencyText, color = latencyColor, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                OmsCircleIconButton(
                    icon = OmsIcons.Bolt,
                    contentDescription = "单节点测速",
                    size = 30.dp,
                    iconSize = 14.5.dp,
                    containerColor = palette.subtleSurface,
                    contentColor = palette.textSecondary,
                    onClick = onSingleProbe
                )
            }
        }
    }
}

// =============================================================================
// Pane 3: 10-Role OpenAI & Gemini Model Matrix
// =============================================================================
@Composable
private fun AiModelMatrixSettingsPane(coordinator: CockpitRuntimeCoordinator) {
    val palette = OmsTheme.colors
    val scope = rememberCoroutineScope()
    val catalog by coordinator.modelCatalogFlow.collectAsState()
    val refreshedAt by coordinator.modelRefreshedAtFlow.collectAsState()
    val routes by coordinator.roleRoutesFlow.collectAsState()
    val quotaSnapshot by coordinator.providerQuotaFlow.collectAsState()
    val quotas by coordinator.agentQuotasFlow.collectAsState()
    var isRefreshing by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        coordinator.refreshAgentSessions()
    }

    val refreshedTimeLabel = remember(refreshedAt) {
        if (refreshedAt <= 0L) "内置预设模型库（尚未联网刷新）"
        else "上次同步：" + SimpleDateFormat("MM-dd HH:mm", Locale.CHINA).format(Date(refreshedAt))
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        quotas?.let { qSnap ->
            item(key = "settings_agent_quotas") {
                AgentQuotaDashboardCard(quotas = qSnap)
            }
        }

        item(key = "settings_agent_routing_policy") {
            AgentRoutingPolicySettingsCard(coordinator = coordinator)
        }

        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Text("双擎全场景模型分配", color = palette.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Spacer(modifier = Modifier.height(4.dp))
                Text("$refreshedTimeLabel · 共 ${catalog.size} 款模型可选", color = palette.textTertiary, fontSize = 12.sp)
                Spacer(modifier = Modifier.height(12.dp))
                OmsPrimaryButton(
                    label = if (isRefreshing) "正在拉取官方 /models 列表…" else "一键刷新服务商最新可用模型",
                    icon = OmsIcons.Refresh,
                    enabled = !isRefreshing,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        isRefreshing = true
                        scope.launch {
                            try {
                                val res = coordinator.refreshLiveProviderModels()
                                OmsFeedbackController.show(
                                    "已同步 OpenAI ${res.openAiDiscoveredCount} 款 · Gemini ${res.geminiDiscoveredCount} 款",
                                    OmsToastKind.SUCCESS
                                )
                            } finally {
                                isRefreshing = false
                            }
                        }
                    }
                )
            }
        }

        item(key = "settings_provider_quota_health") {
            ProviderQuotaHealthCard(
                coordinator = coordinator,
                quotaSnapshot = quotaSnapshot
            )
        }

        items(items = ModelRoleCategory.entries, key = { it.name }) { category ->
            val options = remember(catalog, category) {
                ModelCatalogRegistry.optionsForCategory(category, catalog)
            }
            val currentRoute = routes[category] ?: category.defaultRoute()
            val primaryCooled = remember(quotaSnapshot, currentRoute.primary) {
                coordinator.isProviderInQuotaCooldown(currentRoute.primaryProviderId)
            }
            ModelCategorySelectorCard(
                category = category,
                route = currentRoute,
                primaryInCooldown = primaryCooled,
                options = options,
                onSelectPrimary = { chosenKey -> coordinator.setModelRolePrimary(category, chosenKey) },
                onSelectFallback = { chosenKey -> coordinator.setModelRoleFallback(category, chosenKey) }
            )
        }
    }
}

@Composable
private fun AgentRoutingPolicySettingsCard(coordinator: CockpitRuntimeCoordinator) {
    val palette = OmsTheme.colors
    val policy by coordinator.routingPolicyFlow.collectAsState()
    var showAddBindingDialog by remember { mutableStateOf(false) }
    var newProjectKey by remember { mutableStateOf("") }
    var newProjectAliases by remember { mutableStateOf("") }
    var newProjectBackend by remember { mutableStateOf("agy") }
    var newProjectStrict by remember { mutableStateOf(false) }

    if (showAddBindingDialog) {
        AlertDialog(
            onDismissRequest = { showAddBindingDialog = false },
            containerColor = palette.composer,
            title = { Text("新增项目路由绑定", color = palette.textPrimary, fontSize = 15.5.sp, fontWeight = FontWeight.SemiBold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("项目目录名（如 cad / one_more_step）", color = palette.textTertiary, fontSize = 11.5.sp)
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(palette.subtleSurface)
                            .border(0.6.dp, palette.hairline, RoundedCornerShape(10.dp))
                            .padding(horizontal = 10.dp, vertical = 9.dp)
                    ) {
                        BasicTextField(
                            value = newProjectKey,
                            onValueChange = { newProjectKey = it },
                            singleLine = true,
                            textStyle = TextStyle(color = palette.textPrimary, fontSize = 13.5.sp),
                            cursorBrush = SolidColor(palette.accent),
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                    Text("自然语言别名（逗号分隔，可选）", color = palette.textTertiary, fontSize = 11.5.sp)
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(palette.subtleSurface)
                            .border(0.6.dp, palette.hairline, RoundedCornerShape(10.dp))
                            .padding(horizontal = 10.dp, vertical = 9.dp)
                    ) {
                        BasicTextField(
                            value = newProjectAliases,
                            onValueChange = { newProjectAliases = it },
                            singleLine = true,
                            textStyle = TextStyle(color = palette.textPrimary, fontSize = 13.sp),
                            cursorBrush = SolidColor(palette.accent),
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                    Text("指定 Agent", color = palette.textTertiary, fontSize = 11.5.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                        AgentRoutingPolicy.ALL_BACKENDS.forEach { b ->
                            val selected = newProjectBackend == b
                            OmsSecondaryButton(
                                label = when (b) {
                                    "agy" -> "AGY"
                                    "codex" -> "Codex"
                                    "workbuddy" -> "WB"
                                    else -> "OC"
                                },
                                height = 30.dp,
                                contentColor = if (selected) palette.accent else palette.textSecondary,
                                modifier = Modifier.weight(1f),
                                onClick = { newProjectBackend = b }
                            )
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("硬锁（配额紧张时不自动切备用）", color = palette.textSecondary, fontSize = 12.sp)
                        Switch(checked = newProjectStrict, onCheckedChange = { newProjectStrict = it })
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    val key = newProjectKey.trim()
                    if (key.isNotEmpty()) {
                        val aliases = newProjectAliases.split(",", "，").map { it.trim() }.filter { it.isNotEmpty() }
                        val nextBinding = AgentProjectBinding(
                            projectKey = key,
                            aliases = aliases,
                            backend = newProjectBackend,
                            strictPin = newProjectStrict
                        )
                        val others = policy.projectBindings.filterNot { it.projectKey.equals(key, ignoreCase = true) }
                        coordinator.saveRoutingPolicy(policy.copy(projectBindings = listOf(nextBinding) + others))
                        OmsFeedbackController.show("已绑定 $key → ${AgentRoutingPolicy.backendDisplayLabel(newProjectBackend)}", OmsToastKind.SUCCESS)
                        newProjectKey = ""
                        newProjectAliases = ""
                        showAddBindingDialog = false
                    }
                }) { Text("保存", color = palette.accent) }
            },
            dismissButton = {
                TextButton(onClick = { showAddBindingDialog = false }) { Text("取消", color = palette.textTertiary) }
            }
        )
    }

    OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Mac 多智能体可配置路由", color = palette.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                    Text("自动识别任务归属并派发，与 Mac 双向同步", color = palette.textTertiary, fontSize = 11.5.sp)
                }
                OmsSecondaryButton(
                    label = "绑定项目",
                    icon = OmsIcons.Plus,
                    height = 30.dp,
                    onClick = { showAddBindingDialog = true }
                )
            }

            // Default Primary Agent
            Text("默认主力 Agent", color = palette.textTertiary, fontSize = 11.5.sp)
            OmsSlidingSegmentedBar(
                items = listOf(
                    OmsSegmentItem("agy", "Antigravity"),
                    OmsSegmentItem("codex", "Codex"),
                    OmsSegmentItem("workbuddy", "WorkBuddy"),
                    OmsSegmentItem("opencode", "OpenCode")
                ),
                selected = policy.defaultBackend,
                onSelect = { chosen ->
                    coordinator.vibrateTick()
                    coordinator.saveRoutingPolicy(policy.copy(defaultBackend = chosen))
                },
                height = 34.dp,
                modifier = Modifier.fillMaxWidth()
            )

            // Quota Fallback Strategy
            Text("配额低时兜底策略（阈值 ${policy.lowQuotaThresholdPercent}%）", color = palette.textTertiary, fontSize = 11.5.sp)
            OmsSlidingSegmentedBar(
                items = listOf(
                    OmsSegmentItem(QuotaFallbackMode.ASK_BEFORE_FALLBACK, "提醒"),
                    OmsSegmentItem(QuotaFallbackMode.AUTO, "自动切备用"),
                    OmsSegmentItem(QuotaFallbackMode.OFF, "关闭")
                ),
                selected = policy.quotaFallbackMode,
                onSelect = { chosen ->
                    coordinator.vibrateTick()
                    coordinator.saveRoutingPolicy(policy.copy(quotaFallbackMode = chosen))
                },
                height = 32.dp,
                modifier = Modifier.fillMaxWidth()
            )

            // Category Rules
            Text("任务类型默认分工（点击切换主 Agent）", color = palette.textTertiary, fontSize = 11.5.sp)
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                AgentTaskCategory.entries.forEach { cat ->
                    val rule = policy.categoryRules[cat] ?: AgentRoutingPolicy.defaultCategoryRules()[cat]!!
                    var catExpanded by remember(cat.key) { mutableStateOf(false) }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(11.dp))
                            .background(palette.subtleSurface)
                            .border(0.6.dp, palette.hairline, RoundedCornerShape(11.dp))
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(cat.label, color = palette.textPrimary, fontSize = 12.8.sp, fontWeight = FontWeight.Medium)
                            val metaText = buildString {
                                if (!rule.fallback.isNullOrBlank()) append("备用 ${AgentRoutingPolicy.backendDisplayLabel(rule.fallback)}")
                                if (rule.strictPin) append(if (isNotEmpty()) " · 硬锁" else "硬锁")
                            }
                            if (metaText.isNotBlank()) {
                                Text(metaText, color = palette.textTertiary, fontSize = 10.5.sp)
                            }
                        }
                        Box {
                            OmsSecondaryButton(
                                label = AgentRoutingPolicy.backendDisplayLabel(rule.primary),
                                height = 28.dp,
                                contentColor = palette.accent,
                                onClick = { catExpanded = true }
                            )
                            DropdownMenu(
                                expanded = catExpanded,
                                onDismissRequest = { catExpanded = false },
                                modifier = Modifier.background(palette.composer)
                            ) {
                                AgentRoutingPolicy.ALL_BACKENDS.forEach { b ->
                                    DropdownMenuItem(
                                        text = { Text(AgentRoutingPolicy.backendDisplayLabel(b), color = palette.textPrimary, fontSize = 13.sp) },
                                        onClick = {
                                            catExpanded = false
                                            val nextCats = policy.categoryRules.toMutableMap()
                                            nextCats[cat] = AgentCategoryRule(
                                                primary = b,
                                                fallback = rule.fallback?.takeIf { it != b },
                                                strictPin = rule.strictPin
                                            )
                                            coordinator.saveRoutingPolicy(policy.copy(categoryRules = nextCats))
                                        }
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Project Bindings
            if (policy.projectBindings.isNotEmpty()) {
                Text("项目目录绑定", color = palette.textTertiary, fontSize = 11.5.sp)
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    policy.projectBindings.forEach { b ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(11.dp))
                                .background(palette.subtleSurface)
                                .border(0.6.dp, palette.hairline, RoundedCornerShape(11.dp))
                                .padding(horizontal = 10.dp, vertical = 8.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = "${b.projectKey} → ${AgentRoutingPolicy.backendDisplayLabel(b.backend)}" + if (b.strictPin) " (硬锁)" else "",
                                    color = palette.textPrimary,
                                    fontSize = 12.8.sp,
                                    fontWeight = FontWeight.Medium
                                )
                                if (b.aliases.isNotEmpty()) {
                                    Text("别名：${b.aliases.joinToString(" / ")}", color = palette.textTertiary, fontSize = 10.5.sp)
                                }
                            }
                            OmsCircleIconButton(
                                icon = OmsIcons.Close,
                                contentDescription = "移除绑定",
                                size = 26.dp,
                                iconSize = 13.dp,
                                onClick = {
                                    coordinator.saveRoutingPolicy(
                                        policy.copy(projectBindings = policy.projectBindings.filterNot { it.projectKey == b.projectKey })
                                    )
                                }
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ProviderQuotaHealthCard(
    coordinator: CockpitRuntimeCoordinator,
    quotaSnapshot: ProviderQuotaSnapshot
) {
    val palette = OmsTheme.colors
    val providers = listOf("openai" to "OpenAI", "gemini" to "Gemini")
    val anyCooled = providers.any { (id, _) -> coordinator.isProviderInQuotaCooldown(id) }

    OmsSurfaceCard(cornerRadius = 16.dp, modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text("主备容灾与订阅周期恢复", color = palette.textPrimary, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    "主模型额度用完自动切备选，冷却到期或进入下个账单日后自动探测切回",
                    color = palette.textTertiary,
                    fontSize = 11.5.sp
                )
            }
        }
        Spacer(modifier = Modifier.height(10.dp))

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            providers.forEach { (provId, label) ->
                val isCooled = coordinator.isProviderInQuotaCooldown(provId)
                val remainingMs = coordinator.remainingProviderCooldownMs(provId)
                val rawState = quotaSnapshot.states[provId]
                val resetDay = quotaSnapshot.billingResetDays[provId]
                var dayMenuExpanded by remember(provId) { mutableStateOf(false) }

                val statusText = when {
                    !isCooled -> "正常 · 主模型优先"
                    rawState?.status == ProviderHealthStatus.RATE_LIMITED -> {
                        val mins = ((remainingMs + 59_999L) / 60_000L).coerceAtLeast(1L)
                        "瞬时限流 · 自动走备选（约 ${mins} 分钟后探测）"
                    }
                    else -> {
                        val hrs = ((remainingMs + 3_599_999L) / 3_600_000L).coerceAtLeast(1L)
                        "额度冷却中 · 自动走备选（约 ${hrs} 小时后探测）"
                    }
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(11.dp))
                        .background(palette.subtleSurface)
                        .border(0.6.dp, if (isCooled) palette.warning.copy(alpha = 0.55f) else palette.hairline, RoundedCornerShape(11.dp))
                        .padding(horizontal = 10.dp, vertical = 9.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Box(
                                modifier = Modifier
                                    .size(7.dp)
                                    .background(if (isCooled) palette.warning else palette.success, CircleShape)
                            )
                            Text(label, color = palette.textPrimary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        }
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            text = statusText,
                            color = if (isCooled) palette.warning else palette.textTertiary,
                            fontSize = 11.2.sp,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                    }

                    Spacer(modifier = Modifier.width(8.dp))

                    Box {
                        OmsSecondaryButton(
                            label = if (resetDay != null) "每月${resetDay}日刷新" else "账单日: 未设",
                            height = 29.dp,
                            contentColor = if (resetDay != null) palette.accent else palette.textSecondary,
                            onClick = { dayMenuExpanded = true }
                        )
                        DropdownMenu(
                            expanded = dayMenuExpanded,
                            onDismissRequest = { dayMenuExpanded = false },
                            modifier = Modifier.background(palette.composer).heightIn(max = 280.dp)
                        ) {
                            DropdownMenuItem(
                                text = { Text("不设固定账单日（每12h探测）", color = palette.textPrimary, fontSize = 12.5.sp) },
                                onClick = {
                                    dayMenuExpanded = false
                                    coordinator.setProviderBillingResetDay(provId, null)
                                }
                            )
                            (1..28).forEach { day ->
                                DropdownMenuItem(
                                    text = {
                                        Text(
                                            "每月 $day 日自动重置探测",
                                            color = if (resetDay == day) palette.accent else palette.textPrimary,
                                            fontSize = 12.5.sp,
                                            fontWeight = if (resetDay == day) FontWeight.SemiBold else FontWeight.Normal
                                        )
                                    },
                                    onClick = {
                                        dayMenuExpanded = false
                                        coordinator.setProviderBillingResetDay(provId, day)
                                    }
                                )
                            }
                        }
                    }
                }
            }
        }

        if (anyCooled) {
            Spacer(modifier = Modifier.height(10.dp))
            OmsSecondaryButton(
                label = "立即探测并恢复主模型",
                icon = OmsIcons.Refresh,
                contentColor = palette.accent,
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    coordinator.resetProviderQuotaHealth(null)
                    OmsFeedbackController.show("已重置配额冷却，下次请求将立即探测主模型", OmsToastKind.SUCCESS)
                }
            )
        }
    }
}

@Composable
private fun ModelCategorySelectorCard(
    category: ModelRoleCategory,
    route: ModelRoleRoute,
    primaryInCooldown: Boolean,
    options: List<com.oms.core.ai.ModelCatalogItem>,
    onSelectPrimary: (String) -> Unit,
    onSelectFallback: (String?) -> Unit
) {
    val palette = OmsTheme.colors
    var primaryExpanded by remember { mutableStateOf(false) }
    var fallbackExpanded by remember { mutableStateOf(false) }

    val primaryKey = route.primary
    val primaryItem = options.firstOrNull { it.selectionKey == primaryKey }
    val primaryProviderTag = primaryKey.substringBefore(':', "openai")
    val primaryModelId = primaryKey.substringAfter(':', primaryKey)

    val fallbackKey = route.fallback?.takeIf { it.isNotBlank() && it != primaryKey }
    val fallbackItem = fallbackKey?.let { fk -> options.firstOrNull { it.selectionKey == fk } }
    val fallbackOptions = remember(options, primaryKey) {
        options.filterNot { it.selectionKey == primaryKey }
    }

    OmsSurfaceCard(cornerRadius = 16.dp, modifier = Modifier.fillMaxWidth()) {
        Text(category.title, color = palette.textPrimary, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
        Spacer(modifier = Modifier.height(2.dp))
        Text(category.subtitle, color = palette.textTertiary, fontSize = 12.sp)

        if (primaryInCooldown && fallbackKey != null) {
            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = "⚡ 主模型配额冷却中 · 当前自动运行于备选模型",
                color = palette.warning,
                fontSize = 11.5.sp,
                fontWeight = FontWeight.Medium
            )
        }

        Spacer(modifier = Modifier.height(10.dp))

        // Primary model selector
        Text("主模型", color = palette.textTertiary, fontSize = 11.sp, fontWeight = FontWeight.Medium)
        Spacer(modifier = Modifier.height(4.dp))
        Box(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .omsBounceClick(scaleDown = 0.98f, shape = RoundedCornerShape(12.dp)) { primaryExpanded = true }
                    .background(palette.subtleSurface, RoundedCornerShape(12.dp))
                    .border(0.6.dp, palette.hairline, RoundedCornerShape(12.dp))
                    .padding(horizontal = 12.dp, vertical = 9.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    ProviderBadge(primaryProviderTag)
                    Column {
                        Text(
                            text = primaryItem?.label ?: primaryModelId,
                            color = palette.textPrimary,
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.Medium
                        )
                        Text(primaryModelId, color = palette.textTertiary, fontSize = 11.sp)
                    }
                }
                Icon(OmsIcons.ChevronDown, contentDescription = null, tint = palette.textTertiary, modifier = Modifier.size(16.dp))
            }

            DropdownMenu(
                expanded = primaryExpanded,
                onDismissRequest = { primaryExpanded = false },
                modifier = Modifier.background(palette.composer).width(310.dp)
            ) {
                options.forEach { opt ->
                    val sel = opt.selectionKey == primaryKey
                    DropdownMenuItem(
                        text = {
                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    ProviderBadge(opt.providerId)
                                    Text(
                                        text = opt.label,
                                        color = if (sel) palette.accent else palette.textPrimary,
                                        fontSize = 13.sp,
                                        fontWeight = if (sel) FontWeight.SemiBold else FontWeight.Medium
                                    )
                                }
                                Text(opt.description, color = palette.textTertiary, fontSize = 11.sp)
                            }
                        },
                        onClick = {
                            primaryExpanded = false
                            onSelectPrimary(opt.selectionKey)
                        }
                    )
                }
            }
        }

        if (fallbackOptions.isNotEmpty()) {
            Spacer(modifier = Modifier.height(8.dp))
            Text("备选模型（主模型额度用完自动切换）", color = palette.textTertiary, fontSize = 11.sp, fontWeight = FontWeight.Medium)
            Spacer(modifier = Modifier.height(4.dp))
            Box(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .omsBounceClick(scaleDown = 0.98f, shape = RoundedCornerShape(12.dp)) { fallbackExpanded = true }
                        .background(palette.subtleSurface, RoundedCornerShape(12.dp))
                        .border(
                            0.6.dp,
                            if (primaryInCooldown && fallbackKey != null) palette.warning.copy(alpha = 0.6f) else palette.hairline,
                            RoundedCornerShape(12.dp)
                        )
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.weight(1f)
                    ) {
                        if (fallbackKey != null) {
                            ProviderBadge(fallbackKey.substringBefore(':', "gemini"))
                            Column {
                                Text(
                                    text = fallbackItem?.label ?: fallbackKey.substringAfter(':', fallbackKey),
                                    color = palette.textPrimary,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.Medium
                                )
                                Text(
                                    fallbackKey.substringAfter(':', fallbackKey),
                                    color = palette.textTertiary,
                                    fontSize = 10.5.sp
                                )
                            }
                        } else {
                            Text(
                                text = "自动跨厂兜底 / 未指定",
                                color = palette.textSecondary,
                                fontSize = 12.5.sp
                            )
                        }
                    }
                    Icon(OmsIcons.ChevronDown, contentDescription = null, tint = palette.textTertiary, modifier = Modifier.size(16.dp))
                }

                DropdownMenu(
                    expanded = fallbackExpanded,
                    onDismissRequest = { fallbackExpanded = false },
                    modifier = Modifier.background(palette.composer).width(310.dp)
                ) {
                    DropdownMenuItem(
                        text = {
                            Text(
                                text = "自动跨厂兜底（不固定备选）",
                                color = if (fallbackKey == null) palette.accent else palette.textSecondary,
                                fontSize = 12.5.sp,
                                fontWeight = if (fallbackKey == null) FontWeight.SemiBold else FontWeight.Normal
                            )
                        },
                        onClick = {
                            fallbackExpanded = false
                            onSelectFallback(null)
                        }
                    )
                    fallbackOptions.forEach { opt ->
                        val sel = opt.selectionKey == fallbackKey
                        DropdownMenuItem(
                            text = {
                                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        ProviderBadge(opt.providerId)
                                        Text(
                                            text = opt.label,
                                            color = if (sel) palette.accent else palette.textPrimary,
                                            fontSize = 13.sp,
                                            fontWeight = if (sel) FontWeight.SemiBold else FontWeight.Medium
                                        )
                                    }
                                    Text(opt.description, color = palette.textTertiary, fontSize = 11.sp)
                                }
                            },
                            onClick = {
                                fallbackExpanded = false
                                onSelectFallback(opt.selectionKey)
                            }
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ProviderBadge(providerId: String) {
    val palette = OmsTheme.colors
    val isOpenAi = providerId.equals("openai", ignoreCase = true)
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .background(if (isOpenAi) palette.successSoft else palette.accentSoft)
            .padding(horizontal = 7.dp, vertical = 2.5.dp)
    ) {
        Text(
            text = if (isOpenAi) "OpenAI" else "Gemini",
            color = if (isOpenAi) palette.success else palette.accent,
            fontSize = 10.5.sp,
            fontWeight = FontWeight.SemiBold
        )
    }
}

// =============================================================================
// Pane 4: Clean Native Device Pairing, OTA & Collapsible HyperOS Health
// =============================================================================
@Composable
private fun DeviceAndPermissionsPane(coordinator: CockpitRuntimeCoordinator) {
    val context = LocalContext.current
    val palette = OmsTheme.colors
    val app = OmsApplication.instance ?: return

    val activeTier by app.transportClient.activeTierFlow.collectAsState()
    val connectionHint by app.transportClient.connectionHintFlow.collectAsState()
    val otaState by app.transportClient.otaStateFlow.collectAsState()

    val pairedMac = remember { app.repository.getPairedMac() }
    var showPairUriBox by remember { mutableStateOf(pairedMac?.pairingVersion != 2) }
    var pairUriInput by remember { mutableStateOf("") }
    var diagnosticReport by remember { mutableStateOf<String?>(null) }

    var checkingOta by remember { mutableStateOf(false) }
    var autoDownloadOta by remember { mutableStateOf(app.repository.isAutoDownloadOtaEnabled()) }
    var forceAwayStandby by remember { mutableStateOf(app.edgeStore.isForceAwayStandbyEnabled()) }
    var autoOtpEnabled by remember { mutableStateOf(app.repository.isAutoSyncOtpEnabled()) }
    var cameraPillEnabled by remember { mutableStateOf(app.repository.isCameraPillEnabled()) }

    var permRefreshTick by remember { mutableStateOf(0) }
    val health = remember(permRefreshTick) { XiaomiAdaptationHelper.inspectAll(context) }
    val permChecks = remember(health) {
        listOf(
            Triple("后台弹出界面与锁屏显示", health.backgroundPopupAllowed && health.lockScreenDisplayAllowed) {
                XiaomiAdaptationHelper.openXiaomiPermissionEditor(context)
            },
            Triple("电池省电策略设为「无限制」", health.batteryUnrestricted) {
                XiaomiAdaptationHelper.openBatteryUnrestrictedPrompt(context)
            },
            Triple("悬浮窗权限（截屏胶囊与急停护栏）", health.overlayAllowed) {
                XiaomiAdaptationHelper.openOverlayPermissionSettings(context)
            },
            Triple("无障碍服务（远程屏幕协助）", health.accessibilityEnabled) {
                XiaomiAdaptationHelper.openAccessibilitySettings(context)
            },
            Triple("麦克风录音权限", health.recordAudioGranted) {
                XiaomiAdaptationHelper.openXiaomiPermissionEditor(context)
            },
            Triple("通知使用权（验证码实时同步）", health.notificationListenerEnabled) {
                XiaomiAdaptationHelper.openNotificationListenerSettings(context)
            },
            Triple("短信与通知类短信读取", health.smsReadGranted && health.notificationSmsAllowed) {
                XiaomiAdaptationHelper.openXiaomiPermissionEditor(context)
            }
        )
    }
    val passedCount = permChecks.count { it.second }
    var expandPerms by remember { mutableStateOf(passedCount < permChecks.size) }

    val installedVerName = remember { app.transportClient.getInstalledApkInfo(includeSha256 = false).first }

    diagnosticReport?.let { rep ->
        AlertDialog(
            onDismissRequest = { diagnosticReport = null },
            containerColor = palette.composer,
            title = { Text("双端连接诊断报告", color = palette.textPrimary, fontSize = 16.sp, fontWeight = FontWeight.SemiBold) },
            text = {
                SelectionContainer {
                    Text(
                        text = rep,
                        color = palette.textSecondary,
                        fontSize = 12.sp,
                        modifier = Modifier.heightIn(max = 340.dp).verticalScroll(rememberScrollState())
                    )
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    cm?.setPrimaryClip(ClipData.newPlainText("OMS_DIAG", rep))
                    diagnosticReport = null
                    OmsFeedbackController.show("已复制诊断报告", OmsToastKind.SUCCESS)
                }) { Text("复制报告", color = palette.accent) }
            },
            dismissButton = {
                TextButton(onClick = { diagnosticReport = null }) { Text("关闭", color = palette.textTertiary) }
            }
        )
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // 1. Mac Connection & v2 Pairing Card
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                val (tierTitle, tierColor) = when (activeTier) {
                    "LAN_WS" -> "Mac 局域网高速直连 (Tier 1)" to palette.success
                    "BT_RFCOMM" -> "Mac 近场蓝牙连接 (Tier 2)" to palette.accent
                    "WAN_WEBRTC" -> "Mac 跨网加密中继在线 (Tier 3)" to palette.accent
                    else -> connectionHint.ifBlank { "当前未连接 Mac" } to palette.warning
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.weight(1f)) {
                        Box(modifier = Modifier.size(8.dp).background(tierColor, CircleShape))
                        Column {
                            Text(tierTitle, color = palette.textPrimary, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
                            Text(
                                text = if (pairedMac != null) "已绑定主机：${pairedMac.macName}" else "尚未绑定 Mac 主机",
                                color = palette.textTertiary,
                                fontSize = 12.sp
                            )
                        }
                    }
                    OmsSecondaryButton(
                        label = "诊断",
                        height = 32.dp,
                        onClick = {
                            diagnosticReport = "版本：v$installedVerName\n" + app.transportClient.connectionDiagnosticsText()
                        }
                    )
                }

                Spacer(modifier = Modifier.height(12.dp))

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    OmsPrimaryButton(
                        label = "立即重连 Mac",
                        icon = OmsIcons.Refresh,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            coordinator.vibrateTick()
                            app.transportClient.reconnectNow { _, msg ->
                                OmsFeedbackController.show(msg, OmsToastKind.INFO)
                            }
                        }
                    )
                    OmsSecondaryButton(
                        label = if (showPairUriBox) "收起配对" else "更换绑定",
                        modifier = Modifier.weight(1f),
                        onClick = { showPairUriBox = !showPairUriBox }
                    )
                }

                AnimatedVisibility(
                    visible = showPairUriBox,
                    enter = expandVertically(tween(170)) + fadeIn(tween(140)),
                    exit = shrinkVertically(tween(150)) + fadeOut(tween(110))
                ) {
                    Column(modifier = Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(palette.subtleSurface)
                                .border(0.6.dp, palette.hairline, RoundedCornerShape(12.dp))
                                .padding(12.dp)
                        ) {
                            if (pairUriInput.isEmpty()) {
                                Text("粘贴 Mac 端生成的 oms://pair... 加密配对链接", color = palette.textTertiary, fontSize = 13.sp)
                            }
                            BasicTextField(
                                value = pairUriInput,
                                onValueChange = { pairUriInput = it },
                                textStyle = TextStyle(color = palette.textPrimary, fontSize = 13.sp),
                                cursorBrush = SolidColor(palette.accent),
                                maxLines = 3,
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
                        OmsPrimaryButton(
                            label = "验证并完成加密绑定",
                            icon = OmsIcons.Check,
                            enabled = pairUriInput.isNotBlank(),
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                app.transportClient.pairWithUri(pairUriInput.trim()) { ok, msg ->
                                    OmsFeedbackController.show(msg, if (ok) OmsToastKind.SUCCESS else OmsToastKind.WARNING)
                                    if (ok) {
                                        pairUriInput = ""
                                        showPairUriBox = false
                                    }
                                }
                            }
                        )
                    }
                }
            }
        }

        // 2. Smart Switches (WeChat Standby, OTP Sync, Camera Pill)
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth(), contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp)) {
                SettingSwitchRow(
                    title = "离家 5G 强制接管微信尺素",
                    subtitle = "默认同 Wi-Fi 或中继确认 Mac 休眠时自动无感接管",
                    checked = forceAwayStandby,
                    onCheckedChange = { next ->
                        forceAwayStandby = next
                        app.edgeStore.setForceAwayStandbyEnabled(next)
                        app.wechatStandby.refreshState()
                    }
                )
                Box(modifier = Modifier.fillMaxWidth().height(0.5.dp).background(palette.hairline))
                SettingSwitchRow(
                    title = "锁屏验证码实时推送至 Mac",
                    subtitle = "收到短信/通知验证码后自动加密送达桌面剪贴板",
                    checked = autoOtpEnabled,
                    onCheckedChange = { next ->
                        autoOtpEnabled = next
                        app.repository.setAutoSyncOtpEnabled(next)
                    }
                )
                Box(modifier = Modifier.fillMaxWidth().height(0.5.dp).background(palette.hairline))
                SettingSwitchRow(
                    title = "相机拍照后浮现「发至 Mac」胶囊",
                    subtitle = "系统相机新拍照片时在屏幕边缘展示轻量快传入口",
                    checked = cameraPillEnabled,
                    onCheckedChange = { next ->
                        cameraPillEnabled = next
                        app.repository.setCameraPillEnabled(next)
                    }
                )
                Spacer(modifier = Modifier.height(6.dp))
                OmsSecondaryButton(
                    label = "发送模拟验证码测试桌面粘贴",
                    height = 34.dp,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        val demoCode = (100000..999999).random().toString()
                        app.transportClient.submitOtpToMacOrQueue(
                            OtpMatch(
                                code = demoCode,
                                sender = "青简自检",
                                fullText = "【青简自检】测试验证码 $demoCode，5 分钟内有效。",
                                sourceApp = "com.oms.client"
                            )
                        )
                        OmsFeedbackController.show("已推送测试验证码 $demoCode 至 Mac", OmsToastKind.SUCCESS)
                    }
                )
            }
        }

        // 3. Collapsible Xiaomi HyperOS Permission Health Card
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .omsBounceClick(scaleDown = 0.98f) { expandPerms = !expandPerms },
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(
                            imageVector = OmsIcons.Shield,
                            contentDescription = null,
                            tint = if (passedCount == permChecks.size) palette.success else palette.warning,
                            modifier = Modifier.size(18.dp)
                        )
                        Column {
                            Text("HyperOS 系统权限健康度", color = palette.textPrimary, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
                            Text(
                                text = if (passedCount == permChecks.size) "全部 $passedCount 项关键权限均已就绪"
                                else "已完成 $passedCount / ${permChecks.size} 项 · 点击补齐缺失项",
                                color = if (passedCount == permChecks.size) palette.success else palette.warning,
                                fontSize = 12.sp
                            )
                        }
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        OmsCircleIconButton(
                            icon = OmsIcons.Refresh,
                            contentDescription = "重新检测",
                            size = 30.dp,
                            iconSize = 14.5.dp,
                            onClick = { permRefreshTick++ }
                        )
                        Icon(
                            imageVector = if (expandPerms) OmsIcons.ChevronUp else OmsIcons.ChevronDown,
                            contentDescription = null,
                            tint = palette.textTertiary,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }

                AnimatedVisibility(visible = expandPerms) {
                    Column(
                        modifier = Modifier.padding(top = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        permChecks.forEach { (title, ok, openAction) ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .omsBounceClick(scaleDown = 0.98f, shape = RoundedCornerShape(10.dp), onClick = openAction)
                                    .background(palette.subtleSurface, RoundedCornerShape(10.dp))
                                    .padding(horizontal = 12.dp, vertical = 9.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.weight(1f)) {
                                    Box(
                                        modifier = Modifier
                                            .size(7.dp)
                                            .background(if (ok) palette.success else palette.warning, CircleShape)
                                    )
                                    Text(title, color = palette.textPrimary, fontSize = 13.sp)
                                }
                                Text(
                                    text = if (ok) "已就绪" else "去开启 ›",
                                    color = if (ok) palette.textTertiary else palette.accent,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Medium
                                )
                            }
                        }

                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .omsBounceClick(scaleDown = 0.98f, shape = RoundedCornerShape(10.dp)) {
                                    XiaomiAdaptationHelper.openXiaomiAutostartSettings(context)
                                }
                                .background(palette.subtleSurface, RoundedCornerShape(10.dp))
                                .padding(horizontal = 12.dp, vertical = 9.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("小米应用「自启动」管理", color = palette.textPrimary, fontSize = 13.sp)
                            Text("去核验 ›", color = palette.textSecondary, fontSize = 12.sp)
                        }
                    }
                }
            }
        }

        // 4. Verified OTA Version Management Card
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                val isReadyOta = otaState is OtaUiState.ReadyToInstall ||
                    otaState is OtaUiState.InstallerLaunched ||
                    otaState is OtaUiState.NeedsInstallPermission
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column {
                        Text("应用版本 · v$installedVerName", color = palette.textPrimary, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
                        Text("SHA-256 签名校验覆盖升级，保留全部本地会话与密钥", color = palette.textTertiary, fontSize = 11.5.sp)
                    }
                }
                Spacer(modifier = Modifier.height(10.dp))
                SettingSwitchRow(
                    title = "局域网自动静默预下载新版本",
                    subtitle = "下载验签就绪后在顶部轻提示一键安装",
                    checked = autoDownloadOta,
                    onCheckedChange = { enabled ->
                        autoDownloadOta = enabled
                        app.repository.setAutoDownloadOtaEnabled(enabled)
                        if (enabled) app.transportClient.triggerAutoOtaCheckIfEligible("toggle_on")
                    }
                )
                Spacer(modifier = Modifier.height(8.dp))
                OmsPrimaryButton(
                    label = when {
                        otaState is OtaUiState.Downloading -> "正在下载更新…"
                        otaState is OtaUiState.NeedsInstallPermission -> "授权并安装已就绪更新"
                        isReadyOta -> "立即安装已就绪更新"
                        otaState is OtaUiState.UpdateAvailable -> "立即更新至 v${(otaState as OtaUiState.UpdateAvailable).ota.remoteVersionName}"
                        checkingOta -> "正在查询更新…"
                        else -> "检查新版本"
                    },
                    icon = OmsIcons.Refresh,
                    enabled = !checkingOta && otaState !is OtaUiState.Downloading,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        if (isReadyOta) {
                            app.transportClient.installOrResumeReadyOta { msg ->
                                OmsFeedbackController.show(msg, OmsToastKind.INFO)
                            }
                            return@OmsPrimaryButton
                        }
                        checkingOta = true
                        app.transportClient.checkOtaUpdate { res ->
                            checkingOta = false
                            if (!res.ok) {
                                OmsFeedbackController.show(res.message, OmsToastKind.WARNING)
                            } else if (!res.hasUpdate) {
                                OmsFeedbackController.show("当前已是最新版本 (v${res.localVersionName})", OmsToastKind.SUCCESS)
                            } else {
                                app.transportClient.installOtaUpdate(res) { msg ->
                                    OmsFeedbackController.show(msg, OmsToastKind.INFO)
                                }
                            }
                        }
                    }
                )
            }
        }
    }
}

@Composable
private fun SettingSwitchRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit
) {
    val palette = OmsTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
            Text(title, color = palette.textPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
            Text(subtitle, color = palette.textTertiary, fontSize = 11.5.sp, lineHeight = 16.5.sp)
        }
        Switch(checked = checked, onCheckedChange = onCheckedChange)
    }
}

// =============================================================================
// Pane: Proactive Chief-of-Staff Reminder & Quiet-Hours Studio
// =============================================================================
@Composable
private fun ProactiveChiefSettingsPane(coordinator: CockpitRuntimeCoordinator) {
    val context = LocalContext.current
    val palette = OmsTheme.colors
    val config by coordinator.proactiveConfigFlow.collectAsState()
    val driveInfo by coordinator.proactiveDriveInfoFlow.collectAsState()
    val personalSchedules by coordinator.personalSchedulesFlow.collectAsState()
    val workflows by coordinator.workflowsFlow.collectAsState()
    val workflowRoutines by coordinator.workflowRoutinesFlow.collectAsState()
    val isSyncing by coordinator.isSyncingProactiveConfigFlow.collectAsState()
    val activeTier by (OmsApplication.instance?.transportClient?.activeTierFlow?.collectAsState()
        ?: remember { mutableStateOf("DISCONNECTED") })
    val macConnected = activeTier != "DISCONNECTED"

    LaunchedEffect(macConnected) {
        if (macConnected) {
            coordinator.refreshProactiveConfig()
        }
    }

    fun pickTime(currentHhMm: String, fallbackH: Int, fallbackM: Int, onPicked: (String) -> Unit) {
        val (h, m) = ProactiveQuietHours.parseHhMm(currentHhMm, fallbackH, fallbackM)
        TimePickerDialog(
            context,
            { _, chosenH, chosenM ->
                onPicked(ProactiveQuietHours.formatHhMm(chosenH, chosenM))
            },
            h,
            m,
            true
        ).show()
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // 1. Master Switch & Sync Status
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(
                            imageVector = OmsIcons.Sparkles,
                            contentDescription = null,
                            tint = palette.accent,
                            modifier = Modifier.size(18.dp)
                        )
                        Text("主动参谋总控", color = palette.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (isSyncing) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(14.dp),
                                strokeWidth = 1.8.dp,
                                color = palette.accent
                            )
                        }
                        Text(
                            text = if (macConnected) "已同步 Mac" else "离线暂存",
                            color = if (macConnected) Color(0xFF10B981) else palette.warning,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.Medium
                        )
                    }
                }
                Spacer(modifier = Modifier.height(6.dp))
                SettingSwitchRow(
                    title = "开启主动参谋提醒",
                    subtitle = "所有主动提醒统一送入置顶「随行助理」对话流，可随时按项微调或暂停",
                    checked = config.enabled,
                    onCheckedChange = { on ->
                        coordinator.vibrateTick()
                        coordinator.updateProactiveConfig(config.copy(enabled = on))
                    }
                )
            }
        }

        // 2. Mail Proactive Alerts & Morning/Evening Digests
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Text("邮件主动摘要", color = palette.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Spacer(modifier = Modifier.height(4.dp))
                SettingSwitchRow(
                    title = "紧急/需回复邮件实时提醒",
                    subtitle = "同步到重要或需回复的新邮件时立即推送摘要与一键起草回复",
                    checked = config.mailRealtimeEnabled,
                    onCheckedChange = { on ->
                        coordinator.vibrateTick()
                        coordinator.updateProactiveConfig(config.copy(mailRealtimeEnabled = on))
                    }
                )
                ProactiveTimeToggleRow(
                    title = "早间邮箱摘要",
                    subtitle = "汇总未单独打扰的待办与高价值资讯邮件",
                    enabled = config.mailMorningEnabled,
                    timeText = config.mailMorningTime,
                    onToggle = { on ->
                        coordinator.vibrateTick()
                        coordinator.updateProactiveConfig(config.copy(mailMorningEnabled = on))
                    },
                    onPickTime = {
                        pickTime(config.mailMorningTime, 8, 30) { t ->
                            coordinator.updateProactiveConfig(config.copy(mailMorningTime = t))
                        }
                    }
                )
                ProactiveTimeToggleRow(
                    title = "晚间邮箱盘点",
                    subtitle = "不想晚上被打扰时可直接关闭此项或改早时间",
                    enabled = config.mailEveningEnabled,
                    timeText = config.mailEveningTime,
                    onToggle = { on ->
                        coordinator.vibrateTick()
                        coordinator.updateProactiveConfig(config.copy(mailEveningEnabled = on))
                    },
                    onPickTime = {
                        pickTime(config.mailEveningTime, 20, 0) { t ->
                            coordinator.updateProactiveConfig(config.copy(mailEveningTime = t))
                        }
                    }
                )
            }
        }

        // 3. Schedule Pre-Meeting Preparation Prompts
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Text("日程会前沟通", color = palette.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Spacer(modifier = Modifier.height(4.dp))
                SettingSwitchRow(
                    title = "会前主动询问准备材料",
                    subtitle = "结合钉钉日程、关联邮件和知识库提前问你是否需要准备提纲或深研材料",
                    checked = config.meetingPrepEnabled,
                    onCheckedChange = { on ->
                        coordinator.vibrateTick()
                        coordinator.updateProactiveConfig(config.copy(meetingPrepEnabled = on))
                    }
                )
                if (config.meetingPrepEnabled) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("会前提醒提前量", color = palette.textSecondary, fontSize = 13.sp)
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            listOf(30, 60, 90, 120).forEach { mins ->
                                val selected = config.meetingLeadMinutes == mins
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(if (selected) palette.accent else palette.subtleSurface)
                                        .border(
                                            1.dp,
                                            if (selected) palette.accent else palette.hairline,
                                            RoundedCornerShape(8.dp)
                                        )
                                        .omsBounceClick {
                                            coordinator.vibrateTick()
                                            coordinator.updateProactiveConfig(config.copy(meetingLeadMinutes = mins))
                                        }
                                        .padding(horizontal = 9.dp, vertical = 5.dp)
                                ) {
                                    Text(
                                        text = "${mins}分",
                                        color = if (selected) Color.White else palette.textSecondary,
                                        fontSize = 11.5.sp,
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal
                                    )
                                }
                            }
                        }
                    }
                    ProactiveTimeToggleRow(
                        title = "次日早会前一晚提醒",
                        subtitle = "次日 ${config.earlyMeetingHourThreshold}:00 前的会议提前一晚确认是否备会",
                        enabled = config.eveMeetingEnabled,
                        timeText = config.eveMeetingTime,
                        onToggle = { on ->
                            coordinator.vibrateTick()
                            coordinator.updateProactiveConfig(config.copy(eveMeetingEnabled = on))
                        },
                        onPickTime = {
                            pickTime(config.eveMeetingTime, 20, 30) { t ->
                                coordinator.updateProactiveConfig(config.copy(eveMeetingTime = t))
                            }
                        }
                    )
                }
            }
        }

        // 4. Google Drive Daily Knowledge Radar
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Text("Google Drive 每日知识推送", color = palette.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Spacer(modifier = Modifier.height(4.dp))
                ProactiveTimeToggleRow(
                    title = "每日主动推送论文与调研",
                    subtitle = "优先汇总 24h 新增内容，无新增则从存量专题去重挑 1 篇精读",
                    enabled = config.driveDailyEnabled,
                    timeText = config.driveDailyTime,
                    onToggle = { on ->
                        coordinator.vibrateTick()
                        coordinator.updateProactiveConfig(config.copy(driveDailyEnabled = on))
                    },
                    onPickTime = {
                        pickTime(config.driveDailyTime, 9, 0) { t ->
                            coordinator.updateProactiveConfig(config.copy(driveDailyTime = t))
                        }
                    }
                )
                if (driveInfo.isNotBlank()) {
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = driveInfo,
                        color = palette.textTertiary,
                        fontSize = 11.5.sp
                    )
                }
            }
        }

        // 5. Prepare-then-Approve Background Pre-Processing & Open-Loop Tracker (v5.1)
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Text("后台预加工与未闭环追踪", color = palette.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Spacer(modifier = Modifier.height(4.dp))
                SettingSwitchRow(
                    title = "会前自动预生成 1 页简报",
                    subtitle = "会前提醒触发时自动串联邮件、知识库与待办生成要点，推到手机即看（只读不改文件）",
                    checked = config.autoPreBriefEnabled,
                    onCheckedChange = { on ->
                        coordinator.vibrateTick()
                        coordinator.updateProactiveConfig(config.copy(autoPreBriefEnabled = on))
                    }
                )
                SettingSwitchRow(
                    title = "重点邮件自动预起草回复",
                    subtitle = "收到需回复邮件时在后台先备好草稿预览，绝不自动发送，点「审阅并发送」二次确认后才发出",
                    checked = config.autoMailDraftEnabled,
                    onCheckedChange = { on ->
                        coordinator.vibrateTick()
                        coordinator.updateProactiveConfig(config.copy(autoMailDraftEnabled = on))
                    }
                )
                ProactiveTimeToggleRow(
                    title = "承诺与日历手账闭环追踪",
                    subtitle = "临期 60 分钟提醒 + 每日定时汇总超过 48h 未闭环承诺与往日未完成手账",
                    enabled = config.openLoopTrackerEnabled,
                    timeText = config.openLoopReviewTime,
                    onToggle = { on ->
                        coordinator.vibrateTick()
                        coordinator.updateProactiveConfig(config.copy(openLoopTrackerEnabled = on))
                    },
                    onPickTime = {
                        pickTime(config.openLoopReviewTime, 17, 30) { t ->
                            coordinator.updateProactiveConfig(config.copy(openLoopReviewTime = t))
                        }
                    }
                )
            }
        }

        // 6. LLM Heartbeat Autonomous Patrol & Sleep Catch-Up Window
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Text("自主巡检（Heartbeat）与休眠补发", color = palette.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Spacer(modifier = Modifier.height(4.dp))
                SettingSwitchRow(
                    title = "开启跨通道静默巡检",
                    subtitle = "定时综合扫描未回急件、逾期待办、未闭环承诺与 Mac 异常任务，无高优事项时零打扰静默通过",
                    checked = config.heartbeatEnabled,
                    onCheckedChange = { on ->
                        coordinator.vibrateTick()
                        coordinator.updateProactiveConfig(config.copy(heartbeatEnabled = on))
                    }
                )
                if (config.heartbeatEnabled) {
                    SettingSwitchRow(
                        title = "仅工作日巡检",
                        subtitle = "关闭后周末同样按计划时段静默巡检",
                        checked = config.heartbeatWeekdaysOnly,
                        onCheckedChange = { on ->
                            coordinator.vibrateTick()
                            coordinator.updateProactiveConfig(config.copy(heartbeatWeekdaysOnly = on))
                        }
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("每日巡检推送上限", color = palette.textSecondary, fontSize = 13.sp)
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            listOf(1, 2, 3).forEach { cap ->
                                val selected = config.heartbeatMaxDailyCards == cap
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(if (selected) palette.accent else palette.subtleSurface)
                                        .border(
                                            1.dp,
                                            if (selected) palette.accent else palette.hairline,
                                            RoundedCornerShape(8.dp)
                                        )
                                        .omsBounceClick {
                                            coordinator.vibrateTick()
                                            coordinator.updateProactiveConfig(config.copy(heartbeatMaxDailyCards = cap))
                                        }
                                        .padding(horizontal = 10.dp, vertical = 5.dp)
                                ) {
                                    Text(
                                        text = "${cap}条",
                                        color = if (selected) Color.White else palette.textSecondary,
                                        fontSize = 11.5.sp,
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal
                                    )
                                }
                            }
                        }
                    }
                    Spacer(modifier = Modifier.height(4.dp))
                    Text("巡检时间点（点击可改时）", color = palette.textSecondary, fontSize = 12.5.sp)
                    Spacer(modifier = Modifier.height(6.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        config.heartbeatTimes.take(3).forEachIndexed { index, hhmm ->
                            ProactiveTimeChip(
                                label = hhmm,
                                modifier = Modifier.weight(1f),
                                onClick = {
                                    val fallbackH = when (index) {
                                        0 -> 10
                                        1 -> 15
                                        else -> 21
                                    }
                                    pickTime(hhmm, fallbackH, if (index == 2) 0 else 30) { picked ->
                                        val nextTimes = config.heartbeatTimes.toMutableList()
                                        if (index < nextTimes.size) {
                                            nextTimes[index] = picked
                                            coordinator.updateProactiveConfig(config.copy(heartbeatTimes = nextTimes.distinct()))
                                        }
                                    }
                                }
                            )
                        }
                    }
                }
                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f).padding(end = 10.dp)) {
                        Text("Mac 休眠补发窗口", color = palette.textPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                        Text("合盖休眠错过整点后，在窗口内醒来仍会补发一次", color = palette.textTertiary, fontSize = 11.sp)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf(30, 90, 180).forEach { mins ->
                            val selected = config.catchUpGraceMinutes == mins
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(if (selected) palette.accent else palette.subtleSurface)
                                    .border(
                                        1.dp,
                                        if (selected) palette.accent else palette.hairline,
                                        RoundedCornerShape(8.dp)
                                    )
                                    .omsBounceClick {
                                        coordinator.vibrateTick()
                                        coordinator.updateProactiveConfig(config.copy(catchUpGraceMinutes = mins))
                                    }
                                    .padding(horizontal = 8.dp, vertical = 5.dp)
                            ) {
                                Text(
                                    text = "${mins}分",
                                    color = if (selected) Color.White else palette.textSecondary,
                                    fontSize = 11.5.sp,
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal
                                )
                            }
                        }
                    }
                }
                Spacer(modifier = Modifier.height(6.dp))
                SettingSwitchRow(
                    title = "注意力预算与负反馈自学习",
                    subtitle = "超出每日预算的低优卡片自动折叠进早晚摘要；连续跳过同主题例会后自动静默（可在记忆中心随时恢复）",
                    checked = config.attentionLearningEnabled,
                    onCheckedChange = { on ->
                        coordinator.vibrateTick()
                        coordinator.updateProactiveConfig(config.copy(attentionLearningEnabled = on))
                    }
                )
                if (config.attentionLearningEnabled) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("每日非紧急推送上限", color = palette.textSecondary, fontSize = 13.sp)
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            listOf(5, 8, 12).forEach { cap ->
                                val selected = config.dailyNonUrgentBudget == cap
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(if (selected) palette.accent else palette.subtleSurface)
                                        .border(
                                            1.dp,
                                            if (selected) palette.accent else palette.hairline,
                                            RoundedCornerShape(8.dp)
                                        )
                                        .omsBounceClick {
                                            coordinator.vibrateTick()
                                            coordinator.updateProactiveConfig(config.copy(dailyNonUrgentBudget = cap))
                                        }
                                        .padding(horizontal = 9.dp, vertical = 5.dp)
                                ) {
                                    Text(
                                        text = "${cap}条",
                                        color = if (selected) Color.White else palette.textSecondary,
                                        fontSize = 11.5.sp,
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // 6. Personal Scheduled Tasks & Watchers
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "个人定时与条件盯办 (${personalSchedules.size})",
                        color = palette.textPrimary,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    if (macConnected) {
                        Text(
                            text = "刷新",
                            color = palette.accent,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .omsBounceClick {
                                    coordinator.vibrateTick()
                                    coordinator.refreshPersonalSchedules()
                                }
                                .padding(horizontal = 6.dp, vertical = 2.dp)
                        )
                    }
                }
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = "可直接在「随行助理」对话中用自然语言创建（如“每周五16点总结本周邮件与待办”或“帮我盯着某网页更新”）",
                    color = palette.textTertiary,
                    fontSize = 11.5.sp,
                    lineHeight = 16.sp
                )
                if (personalSchedules.isEmpty()) {
                    Spacer(modifier = Modifier.height(10.dp))
                    Text(
                        text = if (macConnected) "暂无已配置的个人定时或监控任务" else "连接 Mac 后查看你的个人定时任务",
                        color = palette.textTertiary,
                        fontSize = 12.sp
                    )
                } else {
                    Spacer(modifier = Modifier.height(8.dp))
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        personalSchedules.take(12).forEach { sched ->
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(palette.subtleSurface)
                                    .border(1.dp, palette.hairline, RoundedCornerShape(10.dp))
                                    .padding(horizontal = 10.dp, vertical = 8.dp)
                            ) {
                                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                                            Text(
                                                text = sched.title,
                                                color = palette.textPrimary,
                                                fontSize = 13.sp,
                                                fontWeight = FontWeight.Medium,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis
                                            )
                                            Text(
                                                text = listOfNotNull(
                                                    sched.scheduleSummary.ifBlank { sched.kind },
                                                    sched.lastSummary.takeIf { it.isNotBlank() }
                                                ).joinToString(" · "),
                                                color = palette.textTertiary,
                                                fontSize = 11.sp,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis
                                            )
                                        }
                                        Switch(
                                            checked = sched.enabled,
                                            onCheckedChange = { on ->
                                                coordinator.vibrateTick()
                                                coordinator.togglePersonalScheduleEnabled(sched.id, on)
                                            }
                                        )
                                    }
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.End,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Text(
                                            text = "立即运行",
                                            color = palette.accent,
                                            fontSize = 11.5.sp,
                                            fontWeight = FontWeight.Medium,
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(6.dp))
                                                .omsBounceClick {
                                                    coordinator.vibrateTick()
                                                    coordinator.runPersonalScheduleNow(sched.id)
                                                }
                                                .padding(horizontal = 8.dp, vertical = 3.dp)
                                        )
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text(
                                            text = "删除",
                                            color = palette.danger,
                                            fontSize = 11.5.sp,
                                            fontWeight = FontWeight.Medium,
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(6.dp))
                                                .omsBounceClick {
                                                    coordinator.vibrateTick()
                                                    coordinator.deletePersonalSchedule(sched.id)
                                                }
                                                .padding(horizontal = 8.dp, vertical = 3.dp)
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // 8. Durable Personal Workflows & Saved Routines (v5.3)
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "个人工作流与常用模板 (${workflows.size} / ${workflowRoutines.size})",
                        color = palette.textPrimary,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    if (macConnected) {
                        Text(
                            text = "刷新",
                            color = palette.accent,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .omsBounceClick {
                                    coordinator.vibrateTick()
                                    coordinator.refreshWorkflows()
                                }
                                .padding(horizontal = 6.dp, vertical = 2.dp)
                        )
                    }
                }
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = "持久化异步执行、支持跨重启断点拍板；成功流程可另存为常用模板一键复用",
                    color = palette.textTertiary,
                    fontSize = 11.5.sp,
                    lineHeight = 16.sp
                )
                if (workflows.isEmpty() && workflowRoutines.isEmpty()) {
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(
                        text = if (macConnected) "暂无进行中的个人工作流或模板" else "连接 Mac 后管理持久化工作流",
                        color = palette.textTertiary,
                        fontSize = 12.sp
                    )
                } else {
                    if (workflows.isNotEmpty()) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            workflows.take(6).forEach { wf ->
                                val statusText = when (wf.status) {
                                    "waiting_user" -> "待你拍板"
                                    "running" -> "推进中"
                                    "completed" -> "已完成"
                                    "cancelled" -> "已取消"
                                    "failed" -> "异常"
                                    else -> wf.status
                                }
                                val statusColor = when (wf.status) {
                                    "waiting_user" -> Color(0xFFF59E0B)
                                    "completed" -> Color(0xFF10B981)
                                    "failed" -> palette.danger
                                    else -> palette.accent
                                }
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(palette.subtleSurface)
                                        .border(1.dp, palette.hairline, RoundedCornerShape(10.dp))
                                        .padding(horizontal = 10.dp, vertical = 8.dp)
                                ) {
                                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            Text(
                                                text = wf.title,
                                                color = palette.textPrimary,
                                                fontSize = 13.sp,
                                                fontWeight = FontWeight.Medium,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f).padding(end = 8.dp)
                                            )
                                            Text(
                                                text = "$statusText · ${minOf(wf.currentStepIndex + 1, wf.totalSteps)}/${wf.totalSteps}",
                                                color = statusColor,
                                                fontSize = 11.sp,
                                                fontWeight = FontWeight.SemiBold
                                            )
                                        }
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.End,
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            if (wf.status == "waiting_user") {
                                                Text(
                                                    text = "批准继续",
                                                    color = palette.accent,
                                                    fontSize = 11.5.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                    modifier = Modifier
                                                        .clip(RoundedCornerShape(6.dp))
                                                        .omsBounceClick {
                                                            coordinator.vibrateTick()
                                                            coordinator.performWorkflowAction("approve", workflowId = wf.workflowId)
                                                        }
                                                        .padding(horizontal = 8.dp, vertical = 3.dp)
                                                )
                                                Text(
                                                    text = "取消",
                                                    color = palette.danger,
                                                    fontSize = 11.5.sp,
                                                    modifier = Modifier
                                                        .clip(RoundedCornerShape(6.dp))
                                                        .omsBounceClick {
                                                            coordinator.vibrateTick()
                                                            coordinator.performWorkflowAction("cancel", workflowId = wf.workflowId)
                                                        }
                                                        .padding(horizontal = 8.dp, vertical = 3.dp)
                                                )
                                            }
                                            if (wf.status == "completed") {
                                                Text(
                                                    text = "存为模板",
                                                    color = palette.accent,
                                                    fontSize = 11.5.sp,
                                                    fontWeight = FontWeight.Medium,
                                                    modifier = Modifier
                                                        .clip(RoundedCornerShape(6.dp))
                                                        .omsBounceClick {
                                                            coordinator.vibrateTick()
                                                            coordinator.performWorkflowAction("save_routine", workflowId = wf.workflowId, routineName = wf.title)
                                                        }
                                                        .padding(horizontal = 8.dp, vertical = 3.dp)
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if (workflowRoutines.isNotEmpty()) {
                        Spacer(modifier = Modifier.height(10.dp))
                        Text("常用流程模板", color = palette.textSecondary, fontSize = 12.5.sp, fontWeight = FontWeight.Medium)
                        Spacer(modifier = Modifier.height(6.dp))
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            workflowRoutines.take(6).forEach { rtn ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(9.dp))
                                        .background(palette.subtleSurface)
                                        .border(1.dp, palette.hairline, RoundedCornerShape(9.dp))
                                        .padding(horizontal = 10.dp, vertical = 7.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                                        Text(rtn.name, color = palette.textPrimary, fontSize = 12.5.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        Text("${rtn.stepCount} 步 · 已复用 ${rtn.runCount} 次", color = palette.textTertiary, fontSize = 11.sp)
                                    }
                                    Text(
                                        text = "立即运行",
                                        color = palette.accent,
                                        fontSize = 11.5.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(6.dp))
                                            .omsBounceClick {
                                                coordinator.vibrateTick()
                                                coordinator.performWorkflowAction("run_routine", routineId = rtn.routineId)
                                            }
                                            .padding(horizontal = 8.dp, vertical = 3.dp)
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // 9. Quiet Hours
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Text("夜间免打扰静默时段", color = palette.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = "静默时段内的主动消息仍会安静写入「随行助理」对话流，但通知无声不震动",
                    color = palette.textTertiary,
                    fontSize = 12.sp,
                    lineHeight = 17.sp
                )
                Spacer(modifier = Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    ProactiveTimeChip(
                        label = "开始 ${config.quietStart}",
                        modifier = Modifier.weight(1f),
                        onClick = {
                            pickTime(config.quietStart, 22, 30) { t ->
                                coordinator.updateProactiveConfig(config.copy(quietStart = t))
                            }
                        }
                    )
                    Text("至", color = palette.textTertiary, fontSize = 12.5.sp)
                    ProactiveTimeChip(
                        label = "结束 ${config.quietEnd}",
                        modifier = Modifier.weight(1f),
                        onClick = {
                            pickTime(config.quietEnd, 7, 30) { t ->
                                coordinator.updateProactiveConfig(config.copy(quietEnd = t))
                            }
                        }
                    )
                }
            }
        }

        // 8. One-Tap Live Test Push
        item {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Text("即时体验与测试", color = palette.textPrimary, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = "立即让 Mac 向「随行助理」推送一条测试卡片，验证通知、自主巡检与交互按钮",
                    color = palette.textTertiary,
                    fontSize = 12.sp
                )
                Spacer(modifier = Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OmsSecondaryButton(
                        label = "测 Drive",
                        height = 34.dp,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            coordinator.vibrateTick()
                            coordinator.triggerProactiveTestCard("drive")
                        }
                    )
                    OmsSecondaryButton(
                        label = "测日程",
                        height = 34.dp,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            coordinator.vibrateTick()
                            coordinator.triggerProactiveTestCard("meeting")
                        }
                    )
                    OmsSecondaryButton(
                        label = "测邮件",
                        height = 34.dp,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            coordinator.vibrateTick()
                            coordinator.triggerProactiveTestCard("mail")
                        }
                    )
                }
                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OmsSecondaryButton(
                        label = "测巡检",
                        height = 34.dp,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            coordinator.vibrateTick()
                            coordinator.triggerProactiveTestCard("heartbeat")
                        }
                    )
                    OmsSecondaryButton(
                        label = "测闭环",
                        height = 34.dp,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            coordinator.vibrateTick()
                            coordinator.triggerProactiveTestCard("open_loop")
                        }
                    )
                    OmsSecondaryButton(
                        label = "测工作流",
                        height = 34.dp,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            coordinator.vibrateTick()
                            coordinator.triggerProactiveTestCard("workflow")
                        }
                    )
                }
            }
        }
    }
}

@Composable
private fun ProactiveTimeToggleRow(
    title: String,
    subtitle: String,
    enabled: Boolean,
    timeText: String,
    onToggle: (Boolean) -> Unit,
    onPickTime: () -> Unit
) {
    val palette = OmsTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f).padding(end = 10.dp)) {
            Text(title, color = palette.textPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
            Text(subtitle, color = palette.textTertiary, fontSize = 11.5.sp, lineHeight = 16.sp)
        }
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (enabled) palette.subtleSurface else palette.canvas)
                    .border(1.dp, palette.hairline, RoundedCornerShape(8.dp))
                    .omsBounceClick(onClick = onPickTime)
                    .padding(horizontal = 10.dp, vertical = 6.dp)
            ) {
                Text(
                    text = timeText,
                    color = if (enabled) palette.accent else palette.textTertiary,
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }
            Switch(checked = enabled, onCheckedChange = onToggle)
        }
    }
}

@Composable
private fun ProactiveTimeChip(
    label: String,
    modifier: Modifier = Modifier,
    onClick: () -> Unit
) {
    val palette = OmsTheme.colors
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(10.dp))
            .background(palette.subtleSurface)
            .border(1.dp, palette.hairline, RoundedCornerShape(10.dp))
            .omsBounceClick(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 9.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = label,
            color = palette.accent,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold
        )
    }
}
