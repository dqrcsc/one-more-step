package com.oms.client.cockpit

import android.app.ApplicationExitInfo
import org.junit.Assert.*
import org.junit.Test

class ProcessExitDiagnosticsTest {

    @Test
    fun mapsStandardExitReasonsCleanly() {
        assertEquals("ANR", ProcessExitDiagnostics.reasonName(ApplicationExitInfo.REASON_ANR))
        assertEquals("CRASH", ProcessExitDiagnostics.reasonName(ApplicationExitInfo.REASON_CRASH))
        assertEquals("LOW_MEMORY", ProcessExitDiagnostics.reasonName(ApplicationExitInfo.REASON_LOW_MEMORY))
        assertEquals("EXCESSIVE_RESOURCE_USAGE", ProcessExitDiagnostics.reasonName(ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE))
    }

    @Test
    fun extractsMainThreadAndBlockedThreadsAndRedactsSecrets() {
        val sampleTrace = """
            ----- pid 12345 at 2026-12-03 05:11:32.000 -----
            Cmd line: com.oms.client
            Subject: Broadcast of Intent { act=android.intent.action.SCREEN_ON }
            DALVIK THREADS (42):
            "main" prio=5 tid=1 Blocked
              | group="main" sCount=1 ucsCount=0 flags=1 obj=0x72a00000 self=0xb400007a
              | held mutexes=
              at com.oms.client.edge.EdgeSecureStore.loadClawBotAuth(EdgeSecureStore.kt:197)
              - waiting to lock <0x0a1b2c3d> (a java.lang.Object) held by thread 18
              at com.oms.client.service.OmsCoreForegroundService.statusTextForTier(OmsCoreForegroundService.kt:138)

            "IdleThread" daemon prio=5 tid=9 Native
              at android.os.MessageQueue.nativePollOnce(Native method)

            "DefaultDispatcher-worker-1" daemon prio=5 tid=18 Runnable
              at android.security.keystore2.AndroidKeyStoreSpi.engineGetKey(AndroidKeyStoreSpi.java:100)
              - token Bearer secret_token_1234567890
        """.trimIndent()

        val excerpt = ProcessExitDiagnostics.extractTraceExcerpt(sampleTrace, maxChars = 2000)
        assertTrue(excerpt.contains("Cmd line: com.oms.client"))
        assertTrue(excerpt.contains("\"main\" prio=5 tid=1 Blocked"))
        assertTrue(excerpt.contains("EdgeSecureStore.loadClawBotAuth"))
        assertTrue(excerpt.contains("DefaultDispatcher-worker-1"))
        assertFalse(excerpt.contains("secret_token_1234567890"))
        assertTrue(excerpt.contains("[REDACTED]"))
    }
}
