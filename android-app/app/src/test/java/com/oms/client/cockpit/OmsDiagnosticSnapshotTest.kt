package com.oms.client.cockpit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OmsDiagnosticSnapshotTest {

    @Test
    fun redactsApiKeysAndBearerTokensFromErrorsAndBreadcrumbs() {
        OmsDiagnosticRecorder.clearBreadcrumbs()
        OmsDiagnosticRecorder.recordBreadcrumb(
            "rpc",
            "Authorization: Bearer super_secret_token_12345 apiKey=AIzaSyDummyKey1234567890"
        )
        val snap = OmsDiagnosticRecorder.captureError(
            source = "chat_error",
            throwable = IllegalStateException("OpenAI failed with sk-proj-abcdef1234567890"),
            appVersion = "4.0.0",
            transportTier = "WAN_WEBRTC"
        )

        assertFalse(snap.errorMessage.contains("sk-proj-"))
        assertTrue(snap.errorMessage.contains("[REDACTED]"))
        assertFalse(snap.breadcrumbs.first().detail.contains("super_secret_token"))
        assertFalse(snap.breadcrumbs.first().detail.contains("AIzaSyDummy"))

        val roundTrip = OmsDiagnosticSnapshot.fromJsonString(snap.toJsonString())!!
        assertEquals(snap.errorType, roundTrip.errorType)
        assertEquals(snap.transportTier, roundTrip.transportTier)

        val prompt = OmsDiagnosticRecorder.buildAntigravityRepairPrompt(roundTrip, "点击尺素详情报错")
        assertTrue(prompt.contains("one_more_step"))
        assertTrue(prompt.contains("点击尺素详情报错"))
        assertTrue(prompt.contains("绝不破坏既有 v2 配对密钥"))
    }

    @Test
    fun boundsBreadcrumbRingAndStackLines() {
        OmsDiagnosticRecorder.clearBreadcrumbs()
        for (i in 1..15) {
            OmsDiagnosticRecorder.recordBreadcrumb("step", "event_$i")
        }
        val snap = OmsDiagnosticRecorder.captureError(
            source = "tool_error",
            throwable = RuntimeException("boom")
        )
        assertEquals(8, snap.breadcrumbs.size)
        assertEquals("event_15", snap.breadcrumbs.last().detail)
        assertTrue(snap.stackTraceHead.lines().size <= 20)
    }
}
