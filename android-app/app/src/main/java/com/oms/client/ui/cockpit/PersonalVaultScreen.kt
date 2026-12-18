package com.oms.client.ui.cockpit

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.os.PersistableBundle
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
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
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.oms.client.cockpit.CockpitRuntimeCoordinator
import com.oms.client.data.PersonalVaultRepository
import com.oms.client.data.SecretVaultItemModel
import com.oms.client.ui.theme.OmsCircleIconButton
import com.oms.client.ui.theme.OmsFeedbackController
import com.oms.client.ui.theme.OmsIcons
import com.oms.client.ui.theme.OmsPrimaryButton
import com.oms.client.ui.theme.OmsSecondaryButton
import com.oms.client.ui.theme.OmsSurfaceCard
import com.oms.client.ui.theme.OmsTheme
import com.oms.client.ui.theme.OmsToastKind
import com.oms.client.ui.theme.OmsTogglePill
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val VAULT_CATEGORIES = listOf(
    "all" to "全部",
    "work" to "工作",
    "finance" to "金融",
    "server" to "服务器",
    "social" to "社交",
    "subscription" to "订阅",
    "other" to "其他"
)

private fun vaultCategoryLabel(cat: String): String =
    VAULT_CATEGORIES.firstOrNull { it.first == cat }?.second ?: "其他"

private fun authenticateDeviceIfAvailable(
    context: Context,
    title: String,
    subtitle: String,
    onSuccess: () -> Unit,
    onError: (String) -> Unit
) {
    try {
        val bm = context.getSystemService(BiometricManager::class.java)
        val authenticators = BiometricManager.Authenticators.BIOMETRIC_STRONG or
            BiometricManager.Authenticators.DEVICE_CREDENTIAL
        val canAuth = bm?.canAuthenticate(authenticators) ?: BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE
        if (canAuth != BiometricManager.BIOMETRIC_SUCCESS) {
            onSuccess()
            return
        }
        val prompt = BiometricPrompt.Builder(context)
            .setTitle(title)
            .setSubtitle(subtitle)
            .setAllowedAuthenticators(authenticators)
            .build()
        prompt.authenticate(
            CancellationSignal(),
            context.mainExecutor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult?) {
                    onSuccess()
                }
                override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) {
                    onError(errString?.toString().orEmpty().ifBlank { "验证已取消" })
                }
            }
        )
    } catch (_: Throwable) {
        onSuccess()
    }
}

@Composable
fun PersonalVaultModal(
    coordinator: CockpitRuntimeCoordinator,
    macConnected: Boolean,
    onDismiss: () -> Unit
) {
    val palette = OmsTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val urlOpener = LocalOmsUrlOpener.current

    val items by coordinator.personalVaultRepo.itemsFlow.collectAsState()
    val requireBiometric by coordinator.personalVaultRepo.requireBiometricFlow.collectAsState()
    val autoClearClipboard by coordinator.personalVaultRepo.autoClearClipboardFlow.collectAsState()
    val isSyncing by coordinator.vaultSyncBusyFlow.collectAsState()

    var searchQuery by remember { mutableStateOf("") }
    var selectedCategory by remember { mutableStateOf("all") }
    var revealedIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var sessionUnlocked by remember { mutableStateOf(false) }

    var showEditor by remember { mutableStateOf(false) }
    var editingItem by remember { mutableStateOf<SecretVaultItemModel?>(null) }
    var formTitle by remember { mutableStateOf("") }
    var formCategory by remember { mutableStateOf("other") }
    var formUsername by remember { mutableStateOf("") }
    var formPassword by remember { mutableStateOf("") }
    var formShowPw by remember { mutableStateOf(false) }
    var formUrl by remember { mutableStateOf("") }
    var formTags by remember { mutableStateOf("") }
    var formNotes by remember { mutableStateOf("") }
    var formPinned by remember { mutableStateOf(false) }
    var deletingItem by remember { mutableStateOf<SecretVaultItemModel?>(null) }

    LaunchedEffect(Unit, macConnected) {
        if (macConnected) coordinator.syncPersonalVault()
    }

    DisposableEffect(Unit) {
        onDispose {
            revealedIds = emptySet()
            sessionUnlocked = false
        }
    }

    fun guardSensitiveAction(reason: String, action: () -> Unit) {
        if (!requireBiometric || sessionUnlocked) {
            action()
            return
        }
        authenticateDeviceIfAvailable(
            context = context,
            title = "验证身份以查看密码",
            subtitle = reason,
            onSuccess = {
                sessionUnlocked = true
                action()
            },
            onError = { msg ->
                OmsFeedbackController.show(msg, OmsToastKind.WARNING)
            }
        )
    }

    fun copyToClipboard(label: String, value: String, isSecret: Boolean) {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
        val clip = ClipData.newPlainText(label, value)
        if (isSecret && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            clip.description.extras = PersistableBundle().apply {
                putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
            }
        }
        cm.setPrimaryClip(clip)
        if (isSecret && autoClearClipboard) {
            OmsFeedbackController.show("密码已复制（30 秒后自动清空剪贴板）", OmsToastKind.SUCCESS)
            scope.launch {
                delay(30_000L)
                runCatching {
                    val cur = cm.primaryClip?.getItemAt(0)?.text?.toString()
                    if (cur == value) {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                            cm.clearPrimaryClip()
                        } else {
                            cm.setPrimaryClip(ClipData.newPlainText("", ""))
                        }
                    }
                }
            }
        } else {
            OmsFeedbackController.show("${label}已复制", OmsToastKind.SUCCESS)
        }
    }

    fun openEditor(item: SecretVaultItemModel?) {
        editingItem = item
        formTitle = item?.title.orEmpty()
        formCategory = item?.category ?: "other"
        formUsername = item?.username.orEmpty()
        formPassword = item?.password.orEmpty()
        formShowPw = item == null
        formUrl = item?.url.orEmpty()
        formTags = item?.tags?.joinToString(", ").orEmpty()
        formNotes = item?.notes.orEmpty()
        formPinned = item?.pinned ?: false
        showEditor = true
    }

    val filtered = remember(items, searchQuery, selectedCategory) {
        val q = searchQuery.trim().lowercase()
        items.filter { item ->
            if (selectedCategory != "all" && item.category != selectedCategory) return@filter false
            if (q.isNotEmpty()) {
                val hay = listOfNotNull(item.title, item.username, item.url, item.notes, item.category)
                    .plus(item.tags)
                    .joinToString(" ")
                    .lowercase()
                if (!hay.contains(q)) return@filter false
            }
            true
        }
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
                        text = "密码本",
                        color = palette.textPrimary,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = if (macConnected) {
                            "共 ${items.size} 条 · 硬件加密 · 已连接 Mac 同步"
                        } else {
                            "共 ${items.size} 条 · 离线硬件加密，连上自动合并"
                        },
                        color = palette.textTertiary,
                        fontSize = 11.5.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                if (macConnected) {
                    OmsCircleIconButton(
                        icon = OmsIcons.Refresh,
                        contentDescription = "立即同步",
                        size = 34.dp,
                        iconSize = 15.dp,
                        containerColor = palette.subtleSurface,
                        contentColor = if (isSyncing) palette.accent else palette.textSecondary,
                        borderColor = palette.hairline,
                        onClick = { coordinator.syncPersonalVault() }
                    )
                }
                OmsPrimaryButton(
                    label = "新增",
                    icon = OmsIcons.Plus,
                    height = 34.dp,
                    onClick = { openEditor(null) }
                )
            }

            // Search + Security Controls
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp),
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
                            Text("搜索站点、账号、网址、标签或备注…", color = palette.textTertiary, fontSize = 13.sp)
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
                            contentDescription = "清除",
                            tint = palette.textTertiary,
                            modifier = Modifier
                                .size(16.dp)
                                .clickable { searchQuery = "" }
                        )
                    }
                }

                // Category Chips
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    VAULT_CATEGORIES.forEach { (id, label) ->
                        val active = selectedCategory == id
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(99.dp))
                                .background(if (active) palette.accent else palette.subtleSurface)
                                .border(
                                    0.6.dp,
                                    if (active) palette.accent else palette.hairline,
                                    RoundedCornerShape(99.dp)
                                )
                                .clickable { selectedCategory = id }
                                .padding(horizontal = 11.dp, vertical = 5.dp)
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

                // Compact Security Toggles
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    OmsTogglePill(
                        label = "锁屏/指纹验证",
                        active = requireBiometric,
                        onClick = {
                            val next = !requireBiometric
                            coordinator.personalVaultRepo.setRequireBiometric(next)
                            if (next) sessionUnlocked = false
                            OmsFeedbackController.show(
                                if (next) "已开启查看/复制密码前系统验证" else "已关闭验证，可直接一键查看",
                                OmsToastKind.INFO
                            )
                        }
                    )
                    OmsTogglePill(
                        label = "30s 自动清剪贴板",
                        active = autoClearClipboard,
                        onClick = {
                            coordinator.personalVaultRepo.setAutoClearClipboard(!autoClearClipboard)
                        }
                    )
                }
            }

            Spacer(modifier = Modifier.height(10.dp))

            // Items List
            LazyColumn(
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                if (filtered.isEmpty()) {
                    item {
                        OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(vertical = 22.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                Icon(OmsIcons.Shield, null, tint = palette.textTertiary, modifier = Modifier.size(28.dp))
                                Text(
                                    text = if (items.isEmpty()) "密码本还是空的" else "未找到匹配的账号密码",
                                    color = palette.textSecondary,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Medium
                                )
                                Text(
                                    text = "本地 AndroidKeyStore 硬件加密，永不传给 AI 对话",
                                    color = palette.textTertiary,
                                    fontSize = 11.5.sp
                                )
                            }
                        }
                    }
                } else {
                    items(filtered, key = { it.id }) { item ->
                        val isRevealed = item.id in revealedIds
                        val maskedPw = "•".repeat(item.password.length.coerceIn(8, 16))
                        OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Row(
                                        modifier = Modifier.weight(1f),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                                    ) {
                                        if (item.pinned) {
                                            Icon(OmsIcons.Pin, null, tint = palette.warning, modifier = Modifier.size(14.dp))
                                        }
                                        Text(
                                            text = item.title,
                                            color = palette.textPrimary,
                                            fontSize = 15.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                        Box(
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(6.dp))
                                                .background(palette.accentSoft)
                                                .padding(horizontal = 6.dp, vertical = 2.dp)
                                        ) {
                                            Text(
                                                text = vaultCategoryLabel(item.category),
                                                color = palette.accent,
                                                fontSize = 10.5.sp,
                                                fontWeight = FontWeight.Medium
                                            )
                                        }
                                    }
                                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                        TextButton(
                                            onClick = { coordinator.toggleSecretPin(item.id) },
                                            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp)
                                        ) {
                                            Text(if (item.pinned) "取消置顶" else "置顶", fontSize = 11.5.sp, color = palette.textSecondary)
                                        }
                                        TextButton(
                                            onClick = {
                                                guardSensitiveAction("编辑「${item.title}」") { openEditor(item) }
                                            },
                                            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp)
                                        ) {
                                            Text("编辑", fontSize = 11.5.sp, color = palette.accent)
                                        }
                                        TextButton(
                                            onClick = { deletingItem = item },
                                            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp)
                                        ) {
                                            Text("删除", fontSize = 11.5.sp, color = palette.danger)
                                        }
                                    }
                                }

                                // Username row
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(9.dp))
                                        .background(palette.subtleSurface)
                                        .padding(horizontal = 10.dp, vertical = 7.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text("账号", color = palette.textTertiary, fontSize = 10.5.sp)
                                        Text(
                                            text = item.username.ifBlank { "（未填账号）" },
                                            color = palette.textPrimary,
                                            fontSize = 13.sp,
                                            fontFamily = FontFamily.Monospace,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                    }
                                    if (item.username.isNotBlank()) {
                                        OmsSecondaryButton(
                                            label = "复制账号",
                                            icon = OmsIcons.Copy,
                                            height = 28.dp,
                                            onClick = { copyToClipboard("账号", item.username, isSecret = false) }
                                        )
                                    }
                                }

                                // Password row
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(9.dp))
                                        .background(palette.subtleSurface)
                                        .padding(horizontal = 10.dp, vertical = 7.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text("密码", color = palette.textTertiary, fontSize = 10.5.sp)
                                        Text(
                                            text = if (isRevealed) item.password else maskedPw,
                                            color = palette.textPrimary,
                                            fontSize = 13.sp,
                                            fontFamily = FontFamily.Monospace,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                    }
                                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        OmsSecondaryButton(
                                            label = if (isRevealed) "隐藏" else "查看",
                                            height = 28.dp,
                                            onClick = {
                                                if (isRevealed) {
                                                    revealedIds = revealedIds - item.id
                                                } else {
                                                    guardSensitiveAction("查看「${item.title}」的密码") {
                                                        revealedIds = revealedIds + item.id
                                                    }
                                                }
                                            }
                                        )
                                        OmsPrimaryButton(
                                            label = "复制密码",
                                            height = 28.dp,
                                            onClick = {
                                                guardSensitiveAction("复制「${item.title}」的密码") {
                                                    copyToClipboard("密码", item.password, isSecret = true)
                                                }
                                            }
                                        )
                                    }
                                }

                                if (!item.url.isNullOrBlank()) {
                                    Text(
                                        text = "网址：${item.url}",
                                        color = palette.accent,
                                        fontSize = 12.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.clickable {
                                            val target = if (item.url.startsWith("http", true)) item.url else "https://${item.url}"
                                            urlOpener?.invoke(target, item.title)
                                        }
                                    )
                                }
                                if (!item.notes.isNullOrBlank()) {
                                    Text(
                                        text = item.notes,
                                        color = palette.textSecondary,
                                        fontSize = 12.sp,
                                        lineHeight = 17.sp
                                    )
                                }
                                if (item.tags.isNotEmpty()) {
                                    Row(
                                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                                        horizontalArrangement = Arrangement.spacedBy(5.dp)
                                    ) {
                                        item.tags.forEach { tag ->
                                            Text(
                                                text = "#$tag",
                                                color = palette.textTertiary,
                                                fontSize = 11.sp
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

    if (showEditor) {
        AlertDialog(
            onDismissRequest = { showEditor = false },
            containerColor = palette.composer,
            title = {
                Text(
                    text = if (editingItem == null) "新增账号密码" else "编辑账号密码",
                    color = palette.textPrimary,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold
                )
            },
            text = {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(9.dp)
                ) {
                    VaultFieldBox("名称 / 站点 *", formTitle, { formTitle = it }, "如：腾讯云、招行网银")
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        VAULT_CATEGORIES.filter { it.first != "all" }.forEach { (id, label) ->
                            OmsTogglePill(
                                label = label,
                                active = formCategory == id,
                                onClick = { formCategory = id }
                            )
                        }
                    }
                    VaultFieldBox("账号 / 邮箱 / 手机", formUsername, { formUsername = it }, "登录用户名", mono = true)
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("密码 *", color = palette.textSecondary, fontSize = 12.sp)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(
                                    text = if (formShowPw) "隐藏" else "显示",
                                    color = palette.textSecondary,
                                    fontSize = 12.sp,
                                    modifier = Modifier.clickable { formShowPw = !formShowPw }
                                )
                                Text(
                                    text = "随机生成强密码",
                                    color = palette.accent,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Medium,
                                    modifier = Modifier.clickable {
                                        formPassword = PersonalVaultRepository.generateStrongPassword(18, true)
                                        formShowPw = true
                                    }
                                )
                            }
                        }
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(palette.subtleSurface)
                                .border(0.6.dp, palette.hairline, RoundedCornerShape(10.dp))
                                .padding(horizontal = 10.dp, vertical = 9.dp)
                        ) {
                            BasicTextField(
                                value = formPassword,
                                onValueChange = { formPassword = it },
                                singleLine = true,
                                visualTransformation = if (formShowPw) VisualTransformation.None else PasswordVisualTransformation(),
                                textStyle = TextStyle(color = palette.textPrimary, fontSize = 13.sp, fontFamily = FontFamily.Monospace),
                                cursorBrush = SolidColor(palette.accent),
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
                    }
                    VaultFieldBox("网址（可选）", formUrl, { formUrl = it }, "https://...", mono = true)
                    VaultFieldBox("标签（逗号分隔，可选）", formTags, { formTags = it }, "公司, 生产环境")
                    VaultFieldBox("备注（可选）", formNotes, { formNotes = it }, "密保、恢复码或说明", singleLine = false)
                    OmsTogglePill(
                        label = if (formPinned) "已置顶常用" else "置顶为常用账号",
                        active = formPinned,
                        onClick = { formPinned = !formPinned }
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        if (formTitle.isBlank() || formPassword.isBlank()) {
                            OmsFeedbackController.show("请填写名称和密码", OmsToastKind.WARNING)
                            return@TextButton
                        }
                        val tagList = formTags.split(',', '，', '\n').map { it.trim() }.filter { it.isNotEmpty() }
                        runCatching {
                            coordinator.upsertSecretItem(
                                id = editingItem?.id,
                                title = formTitle,
                                category = formCategory,
                                username = formUsername,
                                password = formPassword,
                                url = formUrl.ifBlank { null },
                                notes = formNotes.ifBlank { null },
                                tags = tagList,
                                pinned = formPinned
                            )
                            showEditor = false
                            OmsFeedbackController.show("已加密保存", OmsToastKind.SUCCESS)
                        }.onFailure {
                            OmsFeedbackController.show(it.message ?: "保存失败", OmsToastKind.WARNING)
                        }
                    }
                ) {
                    Text("加密保存", color = palette.accent, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showEditor = false }) {
                    Text("取消", color = palette.textSecondary)
                }
            }
        )
    }

    deletingItem?.let { target ->
        AlertDialog(
            onDismissRequest = { deletingItem = null },
            containerColor = palette.composer,
            title = { Text("删除账号密码", color = palette.textPrimary, fontSize = 16.sp, fontWeight = FontWeight.Bold) },
            text = { Text("确定删除「${target.title}」？同步后 Mac 端也会一并删除。", color = palette.textSecondary, fontSize = 13.5.sp) },
            confirmButton = {
                TextButton(
                    onClick = {
                        coordinator.deleteSecretItem(target.id)
                        deletingItem = null
                        OmsFeedbackController.show("已删除", OmsToastKind.INFO)
                    }
                ) {
                    Text("确认删除", color = palette.danger, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { deletingItem = null }) {
                    Text("取消", color = palette.textSecondary)
                }
            }
        )
    }
}

@Composable
private fun VaultFieldBox(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    mono: Boolean = false,
    singleLine: Boolean = true
) {
    val palette = OmsTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, color = palette.textSecondary, fontSize = 12.sp)
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(palette.subtleSurface)
                .border(0.6.dp, palette.hairline, RoundedCornerShape(10.dp))
                .padding(horizontal = 10.dp, vertical = 9.dp)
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
