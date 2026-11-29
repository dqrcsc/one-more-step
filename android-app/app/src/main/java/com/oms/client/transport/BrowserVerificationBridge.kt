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
    private fun failure(code: String) = JSONObject().put("ok", false).put("code", code)
        .put("retryable", code == "OFFLINE_RETRYABLE")

    suspend fun call(context: Context, params: JSONObject, macId: String, macName: String): JSONObject = withContext(Dispatchers.Main) {
        val code = when (params.optString("operation")) {
            "capabilities" -> 110
            "request" -> 111
            "get" -> 112
            "cancel" -> 113
            "search" -> 103
            "source", "showSource" -> 104
            else -> return@withContext failure("INVALID_ARGUMENT")
        }
        val session = params.optString("session")
        if (!Regex("[0-9a-f-]{36}").matches(session) || macId.isBlank()) return@withContext failure("INVALID_ARGUMENT")
        val payload = JSONObject(params.toString()).put("verificationOwner", "$macId/$session")
            .put("peerName", macName.take(128))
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
            val response = withTimeoutOrNull(6000) { result.await() } ?: failure("OFFLINE_RETRYABLE")
            if (response.optString("error").startsWith("UNKNOWN_OP_")) failure("UNSUPPORTED_VERSION") else response
        } finally { context.unbindService(connection) }
    }
}
