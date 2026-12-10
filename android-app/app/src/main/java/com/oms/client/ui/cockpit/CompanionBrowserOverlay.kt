package com.oms.client.ui.cockpit

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewFeature
import com.oms.client.OmsApplication
import com.oms.client.ui.theme.OmsCircleIconButton
import com.oms.client.ui.theme.OmsFeedbackController
import com.oms.client.ui.theme.OmsIcons
import com.oms.client.ui.theme.OmsTheme
import com.oms.client.ui.theme.OmsToastKind
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.net.URI
import java.util.concurrent.Executor

/**
 * Request payload for opening the on-demand VPN-free companion browser modal.
 */
data class CompanionBrowserRequest(
    val url: String,
    val title: String = "",
    val nonce: Long = System.nanoTime()
)

/**
 * Root-scoped CompositionLocal routing all in-app `http(s)` links into [CompanionBrowserModal].
 */
val LocalOmsUrlOpener = staticCompositionLocalOf<((url: String, title: String) -> Unit)?> { null }

/**
 * Pure URL normalizer, HTTP detector, and omnibox helper for the lightweight companion browser.
 */
object BrowserCompanionUrlJudge {
    private val BARE_DOMAIN_REGEX = Regex(
        """^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}(?::\d{2,5})?(?:[/?#].*)?$"""
    )

    fun isHttpUrl(rawUrl: String): Boolean {
        val trimmed = rawUrl.trim()
        return trimmed.startsWith("http://", ignoreCase = true) ||
            trimmed.startsWith("https://", ignoreCase = true)
    }

    /**
     * Detects whether a search-bar query looks like a direct URL or domain (e.g. `github.com/org/repo`,
     * `https://arxiv.org/...`) so the Omni-Search box can offer a 1-tap VPN-free open card.
     */
    fun detectDirectUrlFromQuery(rawQuery: String): String? {
        val trimmed = rawQuery.trim()
        if (trimmed.isEmpty() || trimmed.any { it.isWhitespace() }) return null
        if (isHttpUrl(trimmed)) return trimmed
        if (BARE_DOMAIN_REGEX.matches(trimmed)) return "https://$trimmed"
        return null
    }

    /**
     * Converts address bar input into either a direct HTTP(S) URL or a Google search URL.
     */
    fun normalizeAddressOrSearch(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return ""
        return detectDirectUrlFromQuery(trimmed)
            ?: "https://www.google.com/search?q=${Uri.encode(trimmed)}"
    }

    fun canonicalize(rawUrl: String): String {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) return ""
        return runCatching {
            val uri = URI(trimmed)
            val scheme = (uri.scheme ?: "").lowercase()
            if (scheme != "http" && scheme != "https") return@runCatching ""
            val host = (uri.host ?: "").lowercase()
            val path = uri.rawPath ?: ""
            if (host == "youtu.be") {
                val vid = path.trim('/').split('/').firstOrNull()?.trim().orEmpty()
                if (vid.length in 6..20) return@runCatching "https://www.youtube.com/watch?v=$vid"
            }
            if (host == "youtube.com" || host.endsWith(".youtube.com")) {
                if (path == "/watch") {
                    val query = uri.rawQuery.orEmpty()
                    val vParam = query.split('&')
                        .mapNotNull { kv ->
                            val idx = kv.indexOf('=')
                            if (idx > 0 && kv.substring(0, idx) == "v") kv.substring(idx + 1) else null
                        }
                        .firstOrNull()
                        ?.trim()
                        .orEmpty()
                    if (vParam.length in 6..20) return@runCatching "https://www.youtube.com/watch?v=$vParam"
                }
                val segs = path.trim('/').split('/').filter { it.isNotEmpty() }
                if (segs.size >= 2 && (segs[0] == "shorts" || segs[0] == "live")) {
                    return@runCatching "https://www.youtube.com/${segs[0]}/${segs[1]}"
                }
            }
            URI(uri.scheme, uri.userInfo, uri.host, uri.port, uri.path, uri.query, null).toString()
        }.getOrDefault(trimmed)
    }
}

/**
 * Opens an HTTP(S) link in the built-in VPN-free companion browser when [inAppOpener] is provided,
 * and falls back to Android system intent for non-HTTP schemes (`tel:`, `mailto:`, `geo:`, etc.).
 */
fun openHttpOrExternalUrl(
    context: Context,
    inAppOpener: ((url: String, title: String) -> Unit)?,
    rawUrl: String,
    title: String = ""
) {
    val trimmed = rawUrl.trim()
    if (trimmed.isBlank()) return
    if (inAppOpener != null && BrowserCompanionUrlJudge.isHttpUrl(trimmed)) {
        inAppOpener(trimmed, title)
        return
    }
    openInExternalBrowser(context, trimmed)
}

fun openInExternalBrowser(context: Context, rawUrl: String) {
    val trimmed = rawUrl.trim()
    if (trimmed.isBlank()) return
    runCatching {
        context.startActivity(
            Intent(Intent.ACTION_VIEW, Uri.parse(trimmed))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        )
    }
}

/**
 * Routes Android Chromium WebView traffic through our in-process `LoopbackMixedGateway` (`127.0.0.1:<port>`)
 * so overseas links (GitHub, ArXiv, YouTube, Google, X, etc.) load directly WITHOUT any system VPN.
 */
object WebViewProxyControllerBridge {
    private val directExecutor = Executor { r -> r.run() }

    fun applyMode(mode: String, onApplied: ((Boolean, String) -> Unit)? = null) {
        val app = OmsApplication.instance ?: return
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            onApplied?.invoke(false, "当前系统 WebView 不支持应用内代理覆盖")
            return
        }

        val proxyMgr = app.proxyManager
        if (mode == "DIRECT" || !proxyMgr.hasAvailableNodes()) {
            runCatching {
                ProxyController.getInstance().clearProxyOverride(directExecutor) {
                    val hint = if (mode == "DIRECT") "已切换为仅直连模式" else "暂无可用代理节点，当前直连"
                    onApplied?.invoke(false, hint)
                }
            }
            return
        }

        val port = proxyMgr.ensureWebViewGatewayStarted()
        val builder = ProxyConfig.Builder()
            .addProxyRule("http://127.0.0.1:$port")
            .addBypassRule("<local>")
            .addBypassRule("localhost")
            .addBypassRule("127.0.0.1")
            .addBypassRule("10.0.0.0/8")
            .addBypassRule("172.16.0.0/12")
            .addBypassRule("192.168.0.0/16")

        if (mode == "SMART") {
            listOf(
                "*.cn",
                "*.feishu.cn",
                "*.zhihu.com",
                "*.qq.com",
                "*.weixin.qq.com",
                "*.baidu.com",
                "*.bilibili.com",
                "*.taobao.com",
                "*.jd.com",
                "*.eastmoney.com",
                "*.163.com"
            ).forEach { builder.addBypassRule(it) }
        }

        runCatching {
            ProxyController.getInstance().setProxyOverride(builder.build(), directExecutor) {
                val desc = proxyMgr.router.describeSelection()
                onApplied?.invoke(true, "免 VPN 代理已生效 · $desc")
            }
        }.onFailure { err ->
            onApplied?.invoke(false, "挂载内置代理失败：${err.message}")
        }
    }
}

private fun sanitizeStandardChromeUserAgent(rawUa: String): String {
    // Strip `; wv` and `Version/4.0 ` so Google Accounts / OAuth allow normal sign-in when needed.
    return rawUa
        .replace("; wv)", ")")
        .replace("; wv;", ";")
        .replace(Regex("""\bVersion/\d+\.\d+\s*"""), "")
        .replace(Regex("""\s{2,}"""), " ")
        .trim()
}

/**
 * Custom WebView preventing parent containers from stealing horizontal video scrubbing or vertical scrolling.
 */
private class TouchUnimpededWebView(context: Context) : WebView(context) {
    override fun dispatchTouchEvent(ev: MotionEvent?): Boolean {
        when (ev?.actionMasked) {
            MotionEvent.ACTION_DOWN,
            MotionEvent.ACTION_MOVE,
            MotionEvent.ACTION_POINTER_DOWN -> {
                parent?.requestDisallowInterceptTouchEvent(true)
            }
        }
        return super.dispatchTouchEvent(ev)
    }
}

/**
 * Lightweight, on-demand VPN-free Companion Browser Modal.
 * Zero WebView memory when dismissed; supports 1-tap `问助理`, manual 1-tap `入库`, and external browser handoff.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun CompanionBrowserModal(
    request: CompanionBrowserRequest,
    onDismiss: () -> Unit,
    onAskAssistantWithPage: (title: String, url: String, extractedBody: String) -> Unit,
    onCuratePageToKnowledgeBase: (
        title: String,
        url: String,
        author: String,
        extractedBody: String,
        onDone: (Boolean, String) -> Unit
    ) -> Unit
) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        val context = LocalContext.current
        val lifecycleOwner = LocalLifecycleOwner.current
        val focusManager = LocalFocusManager.current
        val palette = OmsTheme.colors
        val scope = rememberCoroutineScope()
        val app = OmsApplication.instance

        var currentUrl by remember(request.nonce) { mutableStateOf(request.url.trim()) }
        var currentTitle by remember(request.nonce) { mutableStateOf(request.title.trim()) }
        var addressInput by remember(request.nonce) { mutableStateOf(request.url.trim()) }
        var loadProgress by remember { mutableIntStateOf(0) }
        var desktopMode by remember { mutableStateOf(false) }
        var webViewRef by remember { mutableStateOf<WebView?>(null) }
        var lastLoadedUrl by remember { mutableStateOf("") }

        var customFullscreenView by remember { mutableStateOf<View?>(null) }
        var customViewCallback by remember { mutableStateOf<WebChromeClient.CustomViewCallback?>(null) }

        var proxyMode by remember { mutableStateOf(app?.edgeStore?.getWebAppProxyMode() ?: "SMART") }
        var proxyActive by remember { mutableStateOf(false) }
        var proxyStatusText by remember { mutableStateOf("正在初始化免 VPN 代理…") }

        var curatedUrls by remember { mutableStateOf(app?.edgeStore?.loadCuratedBrowserUrls() ?: emptySet()) }
        var isCuratingNow by remember { mutableStateOf(false) }
        var statusPillMessage by remember { mutableStateOf("") }
        var statusPillIsSuccess by remember { mutableStateOf(true) }
        var showMoreMenu by remember { mutableStateOf(false) }
        var lastBackGestureMs by remember { mutableLongStateOf(0L) }
        var backQuickExitNonce by remember { mutableLongStateOf(0L) }

        fun showInlineNotice(msg: String, isSuccess: Boolean = true) {
            statusPillMessage = msg
            statusPillIsSuccess = isSuccess
            scope.launch {
                delay(3600L)
                if (statusPillMessage == msg) statusPillMessage = ""
            }
        }

        fun exitFullscreenVideo() {
            runCatching { customViewCallback?.onCustomViewHidden() }
            customViewCallback = null
            customFullscreenView = null
        }

        fun pauseVideosAndFlushCookies() {
            exitFullscreenVideo()
            runCatching {
                webViewRef?.evaluateJavascript(
                    "(function(){ document.querySelectorAll('video').forEach(function(v){ if(!v.paused) v.pause(); }); })();",
                    null
                )
            }
            runCatching { CookieManager.getInstance().flush() }
        }

        val canonicalActiveUrl = remember(currentUrl) {
            BrowserCompanionUrlJudge.canonicalize(currentUrl)
        }
        val isCurrentUrlCurated = remember(canonicalActiveUrl, curatedUrls) {
            canonicalActiveUrl.isNotBlank() && curatedUrls.contains(canonicalActiveUrl)
        }

        LaunchedEffect(proxyMode) {
            WebViewProxyControllerBridge.applyMode(proxyMode) { active, msg ->
                proxyActive = active
                proxyStatusText = msg
            }
        }

        LaunchedEffect(backQuickExitNonce) {
            if (backQuickExitNonce > 0L) {
                val captured = backQuickExitNonce
                delay(3200L)
                if (backQuickExitNonce == captured) backQuickExitNonce = 0L
            }
        }

        // Lightweight SPA URL & Title sync (e.g. YouTube watch transitions)
        LaunchedEffect(webViewRef) {
            while (true) {
                val wv = webViewRef
                if (wv != null) {
                    val href = wv.url?.trim().orEmpty()
                    if (href.isNotBlank() && href != currentUrl) {
                        currentUrl = href
                        addressInput = href
                        lastLoadedUrl = href
                    }
                    val t = wv.title?.trim().orEmpty()
                    if (t.isNotBlank() && t != currentTitle) {
                        currentTitle = t
                    }
                }
                delay(1100L)
            }
        }

        DisposableEffect(lifecycleOwner) {
            val observer = LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_PAUSE || event == Lifecycle.Event.ON_STOP) {
                    runCatching { CookieManager.getInstance().flush() }
                }
            }
            lifecycleOwner.lifecycle.addObserver(observer)
            onDispose {
                lifecycleOwner.lifecycle.removeObserver(observer)
                exitFullscreenVideo()
                runCatching { CookieManager.getInstance().flush() }
                val wv = webViewRef
                webViewRef = null
                if (wv != null) {
                    runCatching {
                        wv.stopLoading()
                        wv.loadUrl("about:blank")
                        (wv.parent as? ViewGroup)?.removeView(wv)
                        wv.destroy()
                    }
                }
            }
        }

        fun extractPageAndDispatch(saveToVault: Boolean) {
            val wv = webViewRef
            if (wv == null) {
                showInlineNotice("网页尚未就绪，请稍候", isSuccess = false)
                return
            }
            if (saveToVault && isCuratingNow) return

            val js = """
                (function() {
                  var title = document.title || '';
                  var url = location.href || '';
                  var author = '';
                  var authorEl = document.querySelector('ytm-slim-owner-renderer .slim-owner-icon-and-title, #owner #channel-name, [itemprop="author"], meta[name="author"], [data-testid="User-Name"]');
                  if (authorEl) {
                    author = (authorEl.content || authorEl.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80);
                  }
                  var metaDesc = '';
                  var descMeta = document.querySelector('meta[name="description"], meta[property="og:description"]');
                  if (descMeta && descMeta.content) metaDesc = descMeta.content.trim();
                  var body = (document.body && document.body.innerText) ? document.body.innerText : '';
                  body = body.replace(/\s+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 16000);
                  if (metaDesc && body.indexOf(metaDesc.slice(0, 40)) < 0) {
                    body = '【页面简介】：' + metaDesc + '\n\n' + body;
                  }
                  return JSON.stringify({title: title, url: url, author: author, body: body});
                })();
            """.trimIndent()

            if (saveToVault) {
                isCuratingNow = true
            }

            wv.evaluateJavascript(js) { rawResult ->
                var t = currentTitle.ifBlank { currentUrl }
                var u = currentUrl
                var a = ""
                var b = ""
                runCatching {
                    val unquoted = if (rawResult != null && rawResult.startsWith("\"") && rawResult.endsWith("\"")) {
                        JSONObject("{\"v\":$rawResult}").optString("v", "{}")
                    } else rawResult ?: "{}"
                    val obj = JSONObject(unquoted)
                    t = obj.optString("title", t).ifBlank { u }
                    u = obj.optString("url", u).ifBlank { currentUrl }
                    a = obj.optString("author", "").trim()
                    b = obj.optString("body", "").trim()
                }

                if (!saveToVault) {
                    pauseVideosAndFlushCookies()
                    onAskAssistantWithPage(t, u, b)
                    return@evaluateJavascript
                }

                val canon = BrowserCompanionUrlJudge.canonicalize(u)
                onCuratePageToKnowledgeBase(t, canon.ifBlank { u }, a, b) { ok, msg ->
                    isCuratingNow = false
                    if (ok && canon.isNotBlank()) {
                        curatedUrls = curatedUrls + canon
                    }
                    showInlineNotice(msg, isSuccess = ok)
                    OmsFeedbackController.show(msg, if (ok) OmsToastKind.SUCCESS else OmsToastKind.WARNING)
                }
            }
        }

        BackHandler {
            val wv = webViewRef
            val now = System.currentTimeMillis()
            when {
                customFullscreenView != null -> exitFullscreenVideo()
                wv != null && wv.canGoBack() -> {
                    if (now - lastBackGestureMs in 1..900L) {
                        lastBackGestureMs = 0L
                        backQuickExitNonce = 0L
                        pauseVideosAndFlushCookies()
                        onDismiss()
                    } else {
                        lastBackGestureMs = now
                        wv.goBack()
                        backQuickExitNonce = System.nanoTime()
                    }
                }
                else -> {
                    pauseVideosAndFlushCookies()
                    onDismiss()
                }
            }
        }

        if (customFullscreenView != null) {
            Box(modifier = Modifier.fillMaxSize().background(Color.Black)) {
                AndroidView(
                    modifier = Modifier.fillMaxSize(),
                    factory = { ctx ->
                        FrameLayout(ctx).apply {
                            val v = customFullscreenView
                            if (v != null) {
                                (v.parent as? ViewGroup)?.removeView(v)
                                addView(
                                    v,
                                    FrameLayout.LayoutParams(
                                        ViewGroup.LayoutParams.MATCH_PARENT,
                                        ViewGroup.LayoutParams.MATCH_PARENT
                                    )
                                )
                            }
                        }
                    }
                )
            }
            return@Dialog
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(palette.canvas)
                .statusBarsPadding()
                .navigationBarsPadding()
        ) {
            // Minimalist Companion Top Bar: [←] [Address Pill] [✦ 问助理] [📥 入库] [⋯]
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(palette.topBar)
                    .padding(horizontal = 8.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp)
            ) {
                OmsCircleIconButton(
                    icon = OmsIcons.Close,
                    contentDescription = "关闭伴读浏览器",
                    size = 32.dp,
                    iconSize = 16.dp,
                    containerColor = palette.subtleSurface,
                    onClick = {
                        pauseVideosAndFlushCookies()
                        onDismiss()
                    }
                )

                // Editable URL / Search Pill
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    modifier = Modifier
                        .weight(1f)
                        .height(33.dp)
                        .clip(RoundedCornerShape(17.dp))
                        .background(palette.subtleSurface)
                        .border(0.6.dp, palette.hairline, RoundedCornerShape(17.dp))
                        .padding(horizontal = 9.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .size(6.5.dp)
                            .clip(CircleShape)
                            .background(if (proxyActive) palette.success else palette.textTertiary)
                    )
                    Box(modifier = Modifier.weight(1f)) {
                        if (addressInput.isEmpty()) {
                            Text("输入网址或免 VPN 搜索…", color = palette.textTertiary, fontSize = 12.sp, maxLines = 1)
                        }
                        BasicTextField(
                            value = addressInput,
                            onValueChange = { addressInput = it },
                            singleLine = true,
                            textStyle = TextStyle(color = palette.textPrimary, fontSize = 12.2.sp),
                            cursorBrush = SolidColor(palette.accent),
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Go),
                            keyboardActions = KeyboardActions(
                                onGo = {
                                    val target = BrowserCompanionUrlJudge.normalizeAddressOrSearch(addressInput)
                                    if (target.isNotBlank()) {
                                        currentUrl = target
                                        addressInput = target
                                        focusManager.clearFocus()
                                    }
                                }
                            ),
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                    OmsCircleIconButton(
                        icon = OmsIcons.Refresh,
                        contentDescription = "刷新网页",
                        size = 22.dp,
                        iconSize = 12.5.dp,
                        contentColor = palette.textSecondary,
                        onClick = { webViewRef?.reload() }
                    )
                }

                // 1-Tap Ask Assistant Pill
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                    modifier = Modifier
                        .height(32.dp)
                        .clip(RoundedCornerShape(16.dp))
                        .background(palette.accentSoft)
                        .clickable { extractPageAndDispatch(saveToVault = false) }
                        .padding(horizontal = 9.dp)
                ) {
                    Icon(
                        imageVector = OmsIcons.Sparkles,
                        contentDescription = "问助理",
                        tint = palette.accent,
                        modifier = Modifier.size(13.dp)
                    )
                    Text(
                        text = "问助理",
                        color = palette.accent,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1
                    )
                }

                // 1-Tap Manual Curate to Knowledge Base Pill
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                    modifier = Modifier
                        .height(32.dp)
                        .clip(RoundedCornerShape(16.dp))
                        .background(
                            if (isCurrentUrlCurated) palette.successSoft else palette.subtleSurface
                        )
                        .border(
                            0.6.dp,
                            if (isCurrentUrlCurated) palette.success.copy(alpha = 0.45f) else palette.hairline,
                            RoundedCornerShape(16.dp)
                        )
                        .clickable(enabled = !isCuratingNow) {
                            extractPageAndDispatch(saveToVault = true)
                        }
                        .padding(horizontal = 9.dp)
                ) {
                    if (isCuratingNow) {
                        CircularProgressIndicator(
                            strokeWidth = 1.6.dp,
                            color = palette.accent,
                            modifier = Modifier.size(12.dp)
                        )
                    } else {
                        Icon(
                            imageVector = if (isCurrentUrlCurated) OmsIcons.Check else OmsIcons.Bookmark,
                            contentDescription = "收入知识库",
                            tint = if (isCurrentUrlCurated) palette.success else palette.textPrimary,
                            modifier = Modifier.size(13.dp)
                        )
                    }
                    Text(
                        text = when {
                            isCuratingNow -> "整理中"
                            isCurrentUrlCurated -> "已入库"
                            else -> "入库"
                        },
                        color = if (isCurrentUrlCurated) palette.success else palette.textPrimary,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1
                    )
                }

                // Overflow Menu: External Browser / Proxy Mode / Desktop View / Copy Link
                Box {
                    OmsCircleIconButton(
                        icon = OmsIcons.MoreHorizontal,
                        contentDescription = "更多操作",
                        size = 32.dp,
                        iconSize = 15.5.dp,
                        containerColor = palette.subtleSurface,
                        onClick = { showMoreMenu = true }
                    )
                    DropdownMenu(
                        expanded = showMoreMenu,
                        onDismissRequest = { showMoreMenu = false },
                        modifier = Modifier.background(palette.composer)
                    ) {
                        DropdownMenuItem(
                            text = { Text("↗ 用系统浏览器打开", color = palette.textPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium) },
                            onClick = {
                                showMoreMenu = false
                                openInExternalBrowser(context, currentUrl)
                            }
                        )
                        DropdownMenuItem(
                            text = { Text("📋 复制当前链接", color = palette.textPrimary, fontSize = 13.sp) },
                            onClick = {
                                showMoreMenu = false
                                val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                cm?.setPrimaryClip(ClipData.newPlainText("url", currentUrl))
                                showInlineNotice("已复制当前链接", isSuccess = true)
                            }
                        )
                        if (webViewRef?.canGoForward() == true) {
                            DropdownMenuItem(
                                text = { Text("→ 前进到下一页", color = palette.textPrimary, fontSize = 13.sp) },
                                onClick = {
                                    showMoreMenu = false
                                    webViewRef?.goForward()
                                }
                            )
                        }
                        DropdownMenuItem(
                            text = {
                                Text(
                                    if (desktopMode) "📱 切回手机版网页视图" else "🖥 切换桌面版网页视图",
                                    color = palette.textPrimary,
                                    fontSize = 13.sp
                                )
                            },
                            onClick = {
                                showMoreMenu = false
                                desktopMode = !desktopMode
                                webViewRef?.reload()
                            }
                        )
                        HorizontalDivider(color = palette.hairline)
                        DropdownMenuItem(
                            text = {
                                Text(
                                    text = proxyStatusText,
                                    color = palette.textTertiary,
                                    fontSize = 11.5.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            },
                            enabled = false,
                            onClick = {}
                        )
                        listOf(
                            "SMART" to "智能免 VPN 分流",
                            "GLOBAL" to "全局走内置代理",
                            "DIRECT" to "仅直连（不走代理）"
                        ).forEach { (modeKey, modeLabel) ->
                            val selected = proxyMode == modeKey
                            DropdownMenuItem(
                                text = {
                                    Text(
                                        text = if (selected) "✓ $modeLabel" else "   $modeLabel",
                                        color = if (selected) palette.accent else palette.textPrimary,
                                        fontSize = 13.sp,
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal
                                    )
                                },
                                onClick = {
                                    showMoreMenu = false
                                    proxyMode = modeKey
                                    app?.edgeStore?.setWebAppProxyMode(modeKey)
                                    showInlineNotice("已切换：$modeLabel", isSuccess = true)
                                }
                            )
                        }
                    }
                }
            }

            if (loadProgress in 1..99) {
                LinearProgressIndicator(
                    progress = { loadProgress / 100f },
                    color = palette.accent,
                    trackColor = palette.hairline,
                    modifier = Modifier.fillMaxWidth().height(2.dp)
                )
            } else {
                Box(modifier = Modifier.fillMaxWidth().height(0.5.dp).background(palette.hairline))
            }

            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                AndroidView(
                    modifier = Modifier.fillMaxSize(),
                    factory = { ctx ->
                        TouchUnimpededWebView(ctx).apply {
                            layoutParams = ViewGroup.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT
                            )
                            overScrollMode = View.OVER_SCROLL_NEVER
                            isFocusable = true
                            isFocusableInTouchMode = true
                            setLayerType(View.LAYER_TYPE_HARDWARE, null)
                            settings.javaScriptEnabled = true
                            settings.domStorageEnabled = true
                            settings.databaseEnabled = true
                            settings.useWideViewPort = true
                            settings.loadWithOverviewMode = true
                            settings.setSupportZoom(desktopMode)
                            settings.builtInZoomControls = desktopMode
                            settings.displayZoomControls = false
                            settings.mediaPlaybackRequiresUserGesture = false
                            settings.javaScriptCanOpenWindowsAutomatically = true
                            settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                            settings.userAgentString = sanitizeStandardChromeUserAgent(
                                WebSettings.getDefaultUserAgent(ctx)
                            )
                            val cm = CookieManager.getInstance()
                            cm.setAcceptCookie(true)
                            cm.setAcceptThirdPartyCookies(this, true)

                            webViewClient = object : WebViewClient() {
                                override fun shouldOverrideUrlLoading(
                                    view: WebView?,
                                    req: WebResourceRequest?
                                ): Boolean {
                                    val target = req?.url?.toString().orEmpty()
                                    if (BrowserCompanionUrlJudge.isHttpUrl(target)) {
                                        return false
                                    }
                                    runCatching {
                                        val intent = Intent.parseUri(target, Intent.URI_INTENT_SCHEME)
                                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                        ctx.startActivity(intent)
                                    }
                                    return true
                                }

                                override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                                    if (!url.isNullOrBlank()) {
                                        currentUrl = url
                                        lastLoadedUrl = url
                                        addressInput = url
                                    }
                                }

                                override fun doUpdateVisitedHistory(
                                    view: WebView?,
                                    url: String?,
                                    isReload: Boolean
                                ) {
                                    if (!url.isNullOrBlank()) {
                                        currentUrl = url
                                        lastLoadedUrl = url
                                        addressInput = url
                                    }
                                    runCatching { CookieManager.getInstance().flush() }
                                }

                                override fun onPageFinished(view: WebView?, url: String?) {
                                    if (!url.isNullOrBlank()) {
                                        currentUrl = url
                                        lastLoadedUrl = url
                                        addressInput = url
                                    }
                                    val t = view?.title?.trim().orEmpty()
                                    if (t.isNotBlank()) currentTitle = t
                                    runCatching { CookieManager.getInstance().flush() }
                                }
                            }

                            webChromeClient = object : WebChromeClient() {
                                override fun onProgressChanged(view: WebView?, newProgress: Int) {
                                    loadProgress = newProgress
                                }

                                override fun onReceivedTitle(view: WebView?, title: String?) {
                                    if (!title.isNullOrBlank()) currentTitle = title.trim()
                                }

                                override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                                    if (view != null) {
                                        customFullscreenView = view
                                        customViewCallback = callback
                                    }
                                }

                                override fun onHideCustomView() {
                                    exitFullscreenVideo()
                                }
                            }

                            webViewRef = this
                            if (currentUrl.isNotBlank()) {
                                lastLoadedUrl = currentUrl
                                loadUrl(currentUrl)
                            }
                        }
                    },
                    update = { wv ->
                        val desktopUa =
                            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                        val mobileUa = sanitizeStandardChromeUserAgent(WebSettings.getDefaultUserAgent(wv.context))
                        val expectedUa = if (desktopMode) desktopUa else mobileUa
                        if (wv.settings.userAgentString != expectedUa) {
                            wv.settings.userAgentString = expectedUa
                        }
                        if (wv.settings.builtInZoomControls != desktopMode) {
                            wv.settings.setSupportZoom(desktopMode)
                            wv.settings.builtInZoomControls = desktopMode
                        }
                        if (lastLoadedUrl != currentUrl && currentUrl.isNotBlank()) {
                            lastLoadedUrl = currentUrl
                            wv.loadUrl(currentUrl)
                        }
                    }
                )

                // Lightweight transient bottom pills inside the Dialog (0dp layout footprint!)
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(horizontal = 14.dp, vertical = 12.dp)
                ) {
                    if (isCuratingNow || statusPillMessage.isNotBlank()) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(7.dp),
                            modifier = Modifier
                                .clip(RoundedCornerShape(20.dp))
                                .background(palette.composer.copy(alpha = 0.96f))
                                .border(0.8.dp, palette.accent.copy(alpha = 0.45f), RoundedCornerShape(20.dp))
                                .padding(horizontal = 13.dp, vertical = 7.dp)
                        ) {
                            if (isCuratingNow) {
                                CircularProgressIndicator(
                                    strokeWidth = 1.8.dp,
                                    color = palette.accent,
                                    modifier = Modifier.size(13.dp)
                                )
                                Text(
                                    text = "随行助理正在整理内容并同步知识库…",
                                    color = palette.textPrimary,
                                    fontSize = 11.8.sp,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            } else {
                                Icon(
                                    imageVector = if (statusPillIsSuccess) OmsIcons.Check else OmsIcons.Globe,
                                    contentDescription = null,
                                    tint = if (statusPillIsSuccess) palette.success else palette.warning,
                                    modifier = Modifier.size(13.5.dp)
                                )
                                Text(
                                    text = statusPillMessage,
                                    color = palette.textPrimary,
                                    fontSize = 11.8.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                    }

                    AnimatedVisibility(
                        visible = backQuickExitNonce > 0L,
                        enter = fadeIn(tween(120)),
                        exit = fadeOut(tween(150))
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            modifier = Modifier
                                .clip(RoundedCornerShape(20.dp))
                                .background(palette.composer.copy(alpha = 0.96f))
                                .border(0.7.dp, palette.hairline, RoundedCornerShape(20.dp))
                                .padding(horizontal = 13.dp, vertical = 7.dp)
                        ) {
                            Text("← 已后退", color = palette.textTertiary, fontSize = 11.5.sp)
                            Text(
                                text = "直接关闭页面",
                                color = palette.accent,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.clickable {
                                    backQuickExitNonce = 0L
                                    pauseVideosAndFlushCookies()
                                    onDismiss()
                                }
                            )
                        }
                    }
                }
            }
        }
    }
}
