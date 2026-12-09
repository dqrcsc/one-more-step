package com.oms.core.ai

import kotlinx.coroutines.CancellationException
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.internal.http2.ConnectionShutdownException
import okhttp3.internal.http2.StreamResetException
import java.io.EOFException
import java.io.IOException
import java.net.SocketException
import java.net.SocketTimeoutException
import javax.net.ssl.SSLException

/**
 * Shared resilience helpers for SSE streaming over OkHttp HTTP/2 & HTTP/1.1.
 *
 * Handles:
 * 1. Identifying HTTP/2 stream resets (e.g. `StreamResetException: stream was reset: CANCEL`)
 *    and transient mid-stream transport interruptions.
 * 2. Detecting terminal Gemini `finishReason` markers so post-finish tail resets are treated
 *    as clean end-of-stream rather than fatal errors.
 * 3. Downgrading a retry call to `Protocol.HTTP_1_1` while preserving proxy/auth/interceptors
 *    so retries bypass wedged HTTP/2 multiplexed connections.
 */
internal object SseStreamResilience {

    fun isHttp2StreamError(err: Throwable): Boolean {
        var cur: Throwable? = err
        var depth = 0
        while (cur != null && depth < 8) {
            if (cur is StreamResetException || cur is ConnectionShutdownException) return true
            val simple = cur.javaClass.simpleName
            if (simple == "StreamResetException" || simple == "ConnectionShutdownException") return true
            val msg = cur.message.orEmpty()
            if (msg.contains("stream was reset", ignoreCase = true)) return true
            cur = cur.cause
            depth++
        }
        return false
    }

    fun isRetryableStreamError(err: Throwable): Boolean {
        if (err is CancellationException) return false
        if (isHttp2StreamError(err)) return true
        var cur: Throwable? = err
        var depth = 0
        while (cur != null && depth < 8) {
            if (cur is EOFException ||
                cur is SocketException ||
                cur is SSLException ||
                cur is SocketTimeoutException
            ) {
                return true
            }
            if (cur is IOException) {
                val msg = cur.message.orEmpty().lowercase()
                if (msg.contains("unexpected end of stream") ||
                    msg.contains("connection reset") ||
                    msg.contains("stream was reset") ||
                    msg.contains("broken pipe") ||
                    msg.contains("software caused connection abort")
                ) {
                    return true
                }
            }
            cur = cur.cause
            depth++
        }
        return false
    }

    fun resolveClientForAttempt(baseClient: OkHttpClient, forceHttp11: Boolean): OkHttpClient {
        if (!forceHttp11) return baseClient
        if (!baseClient.protocols.contains(Protocol.HTTP_1_1)) return baseClient
        return baseClient.newBuilder()
            .protocols(listOf(Protocol.HTTP_1_1))
            .build()
    }

    @Suppress("UNCHECKED_CAST")
    fun hasGeminiTerminalFinishReason(chunkObj: Map<String, Any?>): Boolean {
        val first = (chunkObj["candidates"] as? List<*>)?.firstOrNull() as? Map<String, Any?> ?: return false
        val reason = first["finishReason"]?.toString()?.trim().orEmpty()
        return reason.isNotEmpty() && !reason.equals("FINISH_REASON_UNSPECIFIED", ignoreCase = true)
    }
}
