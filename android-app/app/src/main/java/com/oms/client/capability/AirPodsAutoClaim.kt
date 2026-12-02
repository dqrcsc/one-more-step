package com.oms.client.capability

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** An automatic connection can only use the session that acknowledged the release. */
internal object AirPodsAutoClaim {
    suspend fun run(
        stillWanted: () -> Boolean,
        release: suspend () -> (() -> Boolean),
        connect: suspend (sessionStillValid: () -> Boolean) -> Boolean,
        stillWantedDuringConnect: () -> Boolean = stillWanted,
        onRollbackAfterRelease: (suspend (reason: String) -> Unit)? = null
    ): Boolean {
        currentCoroutineContext().ensureActive()
        if (!stillWanted()) return false
        val sessionStillValid = release()
        currentCoroutineContext().ensureActive()
        if (!stillWanted() || !sessionStillValid()) {
            val reason = if (!sessionStillValid()) "session_invalid_after_release" else "playback_stopped_after_release"
            onRollbackAfterRelease?.invoke(reason)
            return false
        }
        val connected = connect { stillWantedDuringConnect() && sessionStillValid() }
        if (!connected) {
            onRollbackAfterRelease?.invoke("phone_connect_unconfirmed")
        }
        return connected
    }
}
