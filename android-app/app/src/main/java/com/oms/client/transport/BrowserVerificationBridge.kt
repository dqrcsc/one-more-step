package com.oms.client.transport

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

internal object BrowserVerificationBridge {
    private val SESSION_UUID_REGEX = Regex("[0-9a-f-]{36}")
    private val EXPLORE_OPERATIONS = setOf("capabilities", "request", "get", "observe", "act", "read", "cancel")
    private val UTILITY_OPERATIONS = setOf("handoff", "download_to_mac")

    private fun failure(code: String) = JSONObject().put("ok", false).put("code", code)
        .put("retryable", code == "OFFLINE_RETRYABLE")

    internal fun resolveExploreOpCode(operation: String): Int? = when (operation) {
        "capabilities" -> 114
        "request" -> 115
        "get" -> 116
        "observe" -> 106
        "act" -> 107
        "read" -> 117
        "cancel" -> 118
        "handoff" -> 119
        "download_to_mac" -> 119
        else -> null
    }

    internal fun buildUtilityPayload(
        operation: String,
        params: JSONObject,
        macId: String,
        macName: String
    ): JSONObject = JSONObject(params.toString())
        .put("operation", operation)
        .put("peerMacId", macId)
        .put("peerName", macName.take(128))

    private suspend fun sendToBrowserService(
        context: Context,
        code: Int,
        payload: JSONObject,
        timeoutMs: Long = 6000L
    ): JSONObject = withContext(Dispatchers.Main) {
        val result = CompletableDeferred<JSONObject>()
        val reply = Messenger(object : Handler(Looper.getMainLooper()) {
            override fun handleMessage(msg: Message) {
                if (msg.what == 200) result.complete(runCatching { JSONObject(msg.data.getString("payload")!!) }
                    .getOrElse { failure("INVALID_REPLY") })
            }
        })
        val connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName, binder: IBinder) {
                val msg = Message.obtain(null, code).apply {
                    replyTo = reply
                    data = Bundle().apply { putString("payload", payload.toString()) }
                }
                try { Messenger(binder).send(msg) } catch (_: RemoteException) { onServiceDisconnected(name) }
            }
            override fun onServiceDisconnected(name: ComponentName) { result.complete(failure("OFFLINE_RETRYABLE")) }
            override fun onBindingDied(name: ComponentName) = onServiceDisconnected(name)
            override fun onNullBinding(name: ComponentName) = onServiceDisconnected(name)
        }
        val intent = Intent().setComponent(ComponentName("com.oms.browser", "com.oms.browser.ipc.BrowserAgentService"))
        val bound = try { context.bindService(intent, connection, Context.BIND_AUTO_CREATE or Context.BIND_IMPORTANT) }
            catch (_: SecurityException) { return@withContext failure("SCOPE_DENIED") }
        if (!bound) return@withContext failure("BROWSER_UNAVAILABLE")
        try {
            val response = withTimeoutOrNull(timeoutMs) { result.await() } ?: failure("OFFLINE_RETRYABLE")
            if (response.optString("error").startsWith("UNKNOWN_OP_")) failure("UNSUPPORTED_VERSION") else response
        } finally { context.unbindService(connection) }
    }

    suspend fun call(context: Context, params: JSONObject, macId: String, macName: String): JSONObject {
        val code = when (params.optString("operation")) {
            "capabilities" -> 110
            "request" -> 111
            "get" -> 112
            "cancel" -> 113
            "search" -> 103
            "source", "showSource" -> 104
            else -> return failure("INVALID_ARGUMENT")
        }
        val session = params.optString("session")
        if (!SESSION_UUID_REGEX.matches(session) || macId.isBlank()) return failure("INVALID_ARGUMENT")
        val payload = JSONObject(params.toString()).put("verificationOwner", "$macId/$session")
            .put("peerName", macName.take(128))
        return sendToBrowserService(context, code, payload, timeoutMs = 6000L)
    }

    suspend fun callExplore(context: Context, params: JSONObject, macId: String, macName: String): JSONObject {
        val operation = params.optString("operation")
        if (operation !in EXPLORE_OPERATIONS) return failure("INVALID_ARGUMENT")
        val code = resolveExploreOpCode(operation) ?: return failure("INVALID_ARGUMENT")
        val session = params.optString("session")
        if (!SESSION_UUID_REGEX.matches(session) || macId.isBlank()) return failure("INVALID_ARGUMENT")
        val payload = JSONObject(params.toString())
            .put("exploreOwner", "$macId/$session")
            .put("peerName", macName.take(128))
        val timeoutMs = if (operation in setOf("observe", "act", "read")) 15_000L else 6_000L
        return sendToBrowserService(context, code, payload, timeoutMs = timeoutMs)
    }

    suspend fun callUtility(
        context: Context,
        operation: String,
        params: JSONObject,
        macId: String,
        macName: String
    ): JSONObject {
        if (operation !in UTILITY_OPERATIONS || macId.isBlank()) return failure("INVALID_ARGUMENT")
        val code = resolveExploreOpCode(operation) ?: return failure("INVALID_ARGUMENT")
        val payload = buildUtilityPayload(operation, params, macId, macName)
        val timeoutMs = if (operation == "download_to_mac") 210_000L else 6_000L
        return sendToBrowserService(context, code, payload, timeoutMs = timeoutMs)
    }
}
