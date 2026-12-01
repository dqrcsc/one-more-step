package com.oms.client.transport

import android.app.Service
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.Message
import android.os.Messenger
import com.oms.client.OmsApplication
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.net.URL

object OmsHostBridgeRouter {
    const val DEFAULT_RPC_TIMEOUT_MS: Long = 10_000L
    private const val MAX_URL_LENGTH: Int = 4096

    val ALLOWED_METHODS: Set<String> = setOf(
        "host.status",
        "mac.chrome.open_url",
        "mac.chrome.enqueue_offline",
        "mac.vault.deposit",
        "mac.vault.search_related",
        "mac.inbox.push_file"
    )

    private val CHROME_URL_METHODS: Set<String> = setOf(
        "mac.chrome.open_url",
        "mac.chrome.enqueue_offline"
    )

    internal fun permitsDownloadPeer(expectedMacId: String?, activeMacId: String): Boolean =
        activeMacId.isNotBlank() && (expectedMacId == null || expectedMacId == activeMacId)

    fun isValidHttpUrl(rawUrl: String?): Boolean {
        val trimmed = rawUrl?.trim() ?: return false
        if (trimmed.isEmpty() || trimmed.length > MAX_URL_LENGTH) return false
        if (trimmed.any { it.code < 0x20 || it.code == 0x7F }) return false
        return try {
            val parsed = URL(trimmed)
            val scheme = parsed.protocol.lowercase()
            if (scheme != "http" && scheme != "https") return false
            val host = parsed.host
            host.isNotBlank() && host.none { it.isWhitespace() }
        } catch (_: Exception) {
            false
        }
    }

    suspend fun dispatch(
        rawPayload: String?,
        isMacOnline: () -> Boolean,
        peerName: () -> String,
        activeTier: () -> String = { if (isMacOnline()) "LAN_WS" else "DISCONNECTED" },
        callHostRpc: suspend (method: String, params: JSONObject, timeoutMs: Long) -> JSONObject?,
        defaultTimeoutMs: Long = DEFAULT_RPC_TIMEOUT_MS
    ): JSONObject {
        if (rawPayload.isNullOrBlank()) {
            return errorJson("INVALID_PAYLOAD", retryable = false)
        }
        val req = try {
            JSONObject(rawPayload)
        } catch (_: Exception) {
            return errorJson("INVALID_PAYLOAD", retryable = false)
        }

        val method = req.optString("method", "").trim()
        if (method !in ALLOWED_METHODS) {
            return errorJson("METHOD_NOT_ALLOWED", retryable = false)
        }

        val params = req.optJSONObject("params") ?: JSONObject()
        val timeoutMs = req.optLong("timeoutMs", defaultTimeoutMs).coerceIn(1_000L, 30_000L)

        if (method == "host.status") {
            return JSONObject()
                .put("ok", true)
                .put("macOnline", isMacOnline())
                .put("peerName", peerName())
                .put("activeTier", activeTier())
        }

        if (method in CHROME_URL_METHODS) {
            val rawUrl = params.optString("url", "")
            if (!isValidHttpUrl(rawUrl)) {
                return errorJson(
                    code = "INVALID_URL_SCHEME",
                    retryable = false,
                    message = "Only http:// and https:// URLs are allowed"
                )
            }
        }

        val currentPeer = peerName()
        if (!isMacOnline()) {
            return errorJson("MAC_OFFLINE", retryable = true).put("peerName", currentPeer)
        }

        val hostReply = try {
            callHostRpc(method, params, timeoutMs)
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            null
        } ?: return errorJson("MAC_OFFLINE", retryable = true).put("peerName", currentPeer)

        val result = JSONObject(hostReply.toString())
        if (result.optString("peerName").isBlank()) {
            result.put("peerName", currentPeer)
        }
        return result
    }

    internal fun errorJson(
        code: String,
        retryable: Boolean,
        message: String? = null
    ): JSONObject = JSONObject().apply {
        put("ok", false)
        put("code", code)
        put("retryable", retryable)
        if (!message.isNullOrBlank()) {
            put("message", message)
        }
    }
}

/**
 * Same-signature Messenger bridge allowing `com.oms.browser` to invoke allowlisted
 * Mac host RPCs over `OmsTransportClient`'s encrypted channel without stealing foreground.
 */
class OmsHostBridgeService : Service() {

    companion object {
        const val ACTION_BIND_HOST_BRIDGE = "com.oms.client.action.BIND_HOST_BRIDGE"
        const val ALLOWED_CALLER_PACKAGE = "com.oms.browser"
        const val MSG_HOST_RPC = 301
        const val MSG_HOST_FILE = 302
        const val MSG_HOST_REPLY = 400
        const val EXTRA_PAYLOAD = "payload"
    }

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val messenger: Messenger by lazy {
        Messenger(IncomingHandler(Looper.getMainLooper()))
    }

    override fun onBind(intent: Intent?): IBinder = messenger.binder

    override fun onDestroy() {
        serviceScope.cancel()
        super.onDestroy()
    }

    internal fun isAuthorizedCallerUid(sendingUid: Int): Boolean {
        if (sendingUid < 0) return false
        val packages = runCatching { packageManager.getPackagesForUid(sendingUid) }.getOrNull()
        return packages?.contains(ALLOWED_CALLER_PACKAGE) == true
    }

    private inner class IncomingHandler(looper: Looper) : Handler(looper) {
        override fun handleMessage(msg: Message) {
            val what = msg.what
            val sendingUid = msg.sendingUid
            val replyTo = msg.replyTo
            val rawPayload = msg.data?.getString(EXTRA_PAYLOAD)

            if (!isAuthorizedCallerUid(sendingUid)) {
                sendReply(replyTo, OmsHostBridgeRouter.errorJson("SCOPE_DENIED", retryable = false))
                return
            }

            if (what == MSG_HOST_FILE) {
                @Suppress("DEPRECATION")
                val fd = msg.data.getParcelable<ParcelFileDescriptor>("file")
                if (fd == null) {
                    sendReply(replyTo, OmsHostBridgeRouter.errorJson("INVALID_FILE", false))
                    return
                }
                val job = serviceScope.launch {
                    val response = try {
                        val params = JSONObject(rawPayload.orEmpty()).getJSONObject("params")
                        val client = OmsApplication.instance?.transportClient
                        if (client == null) OmsHostBridgeRouter.errorJson("MAC_OFFLINE", true)
                        else ParcelFileDescriptor.AutoCloseInputStream(fd).use { input ->
                            client.pushBrowserDownload(input, params)
                        }
                    } catch (cancel: CancellationException) {
                        throw cancel
                    } catch (e: Exception) {
                        OmsHostBridgeRouter.errorJson("TRANSFER_FAILED", true, e.message)
                    }
                    sendReply(replyTo, response)
                }
                job.invokeOnCompletion { runCatching { fd.close() } }
                return
            }
            if (what != MSG_HOST_RPC) {
                sendReply(replyTo, OmsHostBridgeRouter.errorJson("UNSUPPORTED_MESSAGE", retryable = false))
                return
            }

            serviceScope.launch {
                val app = OmsApplication.instance
                val client = runCatching { app?.transportClient }.getOrNull()
                val repo = runCatching { app?.repository }.getOrNull()
                val response = OmsHostBridgeRouter.dispatch(
                    rawPayload = rawPayload,
                    isMacOnline = {
                        val tier = client?.activeTierFlow?.value
                        tier != null && tier != "DISCONNECTED"
                    },
                    peerName = {
                        repo?.getPairedMac()?.macName?.takeIf { it.isNotBlank() } ?: ""
                    },
                    activeTier = {
                        client?.activeTierFlow?.value ?: "DISCONNECTED"
                    },
                    callHostRpc = { method, params, timeoutMs ->
                        val expected = if (method == "mac.inbox.push_file" && params.has("expectedMacId")) {
                            params.optString("expectedMacId")
                        } else null
                        client?.callHostRpc(method, params, timeoutMs, expectedMacId = expected)
                    }
                )
                sendReply(replyTo, response)
            }
        }
    }

    private fun sendReply(replyTo: Messenger?, payload: JSONObject) {
        if (replyTo == null) return
        val replyMsg = Message.obtain(null, MSG_HOST_REPLY).apply {
            data = Bundle().apply {
                putString(EXTRA_PAYLOAD, payload.toString())
            }
        }
        runCatching { replyTo.send(replyMsg) }
    }
}
