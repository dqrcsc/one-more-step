package com.oms.client.transport

import android.app.Application
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [34], application = Application::class)
class OmsHostBridgeServiceTest {
    @Test
    fun downloadRecipientRemainsBoundToRequestingMac() {
        assertTrue(OmsHostBridgeRouter.permitsDownloadPeer("requesting-mac", "requesting-mac"))
        assertFalse(OmsHostBridgeRouter.permitsDownloadPeer("requesting-mac", "new-pairing"))
        assertFalse(OmsHostBridgeRouter.permitsDownloadPeer("", "new-pairing"))
        assertTrue(OmsHostBridgeRouter.permitsDownloadPeer(null, "current-ui-pairing"))
        assertFalse(OmsHostBridgeRouter.permitsDownloadPeer(null, ""))
    }


    @Test
    fun rejectsDisallowedMethodsWithMethodNotAllowed() = runBlocking {
        var rpcCalled = false
        val denied = OmsHostBridgeRouter.dispatch(
            rawPayload = JSONObject()
                .put("method", "mac.control.execute")
                .put("params", JSONObject().put("cmd", "rm -rf /"))
                .toString(),
            isMacOnline = { true },
            peerName = { "MyMac" },
            callHostRpc = { _, _, _ ->
                rpcCalled = true
                JSONObject().put("ok", true)
            }
        )
        assertFalse(denied.optBoolean("ok"))
        assertEquals("METHOD_NOT_ALLOWED", denied.optString("code"))
        assertFalse(rpcCalled)
    }

    @Test
    fun rejectsNonHttpSchemesOnChromeOpenAndEnqueueOffline() = runBlocking {
        val badUrls = listOf(
            "file:///etc/hosts",
            "javascript:alert(1)",
            "chrome://settings",
            "smb://192.168.1.1/share",
            "ftp://example.com/file",
            ""
        )
        val chromeMethods = listOf("mac.chrome.open_url", "mac.chrome.enqueue_offline")

        for (method in chromeMethods) {
            for (badUrl in badUrls) {
                var rpcCalled = false
                val res = OmsHostBridgeRouter.dispatch(
                    rawPayload = JSONObject()
                        .put("method", method)
                        .put("params", JSONObject().put("url", badUrl))
                        .toString(),
                    isMacOnline = { true },
                    peerName = { "MyMac" },
                    callHostRpc = { _, _, _ ->
                        rpcCalled = true
                        JSONObject().put("ok", true)
                    }
                )
                assertFalse("Expected $method to reject $badUrl", res.optBoolean("ok"))
                assertEquals("Expected INVALID_URL_SCHEME for $method ($badUrl)", "INVALID_URL_SCHEME", res.optString("code"))
                assertFalse("RPC must not be invoked for $badUrl", rpcCalled)
            }
        }
    }

    @Test
    fun returnsHostStatusWithOnlinePeerNameAndActiveTier() = runBlocking {
        val onlineStatus = OmsHostBridgeRouter.dispatch(
            rawPayload = JSONObject().put("method", "host.status").put("params", JSONObject()).toString(),
            isMacOnline = { true },
            peerName = { "StudioMac" },
            activeTier = { "LAN_WS" },
            callHostRpc = { _, _, _ -> error("host.status must not call callHostRpc") }
        )
        assertTrue(onlineStatus.optBoolean("ok"))
        assertTrue(onlineStatus.optBoolean("macOnline"))
        assertEquals("StudioMac", onlineStatus.optString("peerName"))
        assertEquals("LAN_WS", onlineStatus.optString("activeTier"))

        val offlineStatus = OmsHostBridgeRouter.dispatch(
            rawPayload = JSONObject().put("method", "host.status").toString(),
            isMacOnline = { false },
            peerName = { "StudioMac" },
            activeTier = { "DISCONNECTED" },
            callHostRpc = { _, _, _ -> error("host.status must not call callHostRpc") }
        )
        assertTrue(offlineStatus.optBoolean("ok"))
        assertFalse(offlineStatus.optBoolean("macOnline"))
        assertEquals("StudioMac", offlineStatus.optString("peerName"))
        assertEquals("DISCONNECTED", offlineStatus.optString("activeTier"))
    }

    @Test
    fun returnsRetryableMacOfflineWhenOfflineOrRpcReturnsNull() = runBlocking {
        var rpcCalled = false
        val offline = OmsHostBridgeRouter.dispatch(
            rawPayload = JSONObject()
                .put("method", "mac.chrome.open_url")
                .put("params", JSONObject().put("requestId", "r1").put("url", "https://example.com"))
                .toString(),
            isMacOnline = { false },
            peerName = { "MyMac" },
            callHostRpc = { _, _, _ ->
                rpcCalled = true
                JSONObject().put("ok", true)
            }
        )
        assertFalse(offline.optBoolean("ok"))
        assertEquals("MAC_OFFLINE", offline.optString("code"))
        assertTrue(offline.optBoolean("retryable"))
        assertFalse(rpcCalled)

        val nullReply = OmsHostBridgeRouter.dispatch(
            rawPayload = JSONObject()
                .put("method", "mac.vault.deposit")
                .put("params", JSONObject().put("title", "Note"))
                .toString(),
            isMacOnline = { true },
            peerName = { "MyMac" },
            callHostRpc = { _, _, _ -> null }
        )
        assertFalse(nullReply.optBoolean("ok"))
        assertEquals("MAC_OFFLINE", nullReply.optString("code"))
        assertTrue(nullReply.optBoolean("retryable"))
    }

    @Test
    fun forwardsAllAllowedMethodsWhenOnlineAndAttachesPeerName() = runBlocking {
        val cases = listOf(
            "mac.chrome.open_url" to JSONObject().put("requestId", "r1").put("url", "https://example.com/a"),
            "mac.chrome.enqueue_offline" to JSONObject().put("requestId", "r2").put("url", "http://example.com/b"),
            "mac.vault.deposit" to JSONObject().put("title", "Paper Notes"),
            "mac.vault.search_related" to JSONObject().put("query", "kv cache"),
            "mac.inbox.push_file" to JSONObject().put("fileName", "report.md")
        )

        for ((method, params) in cases) {
            var capturedMethod: String? = null
            var capturedParams: JSONObject? = null
            val reply = OmsHostBridgeRouter.dispatch(
                rawPayload = JSONObject()
                    .put("method", method)
                    .put("params", params)
                    .toString(),
                isMacOnline = { true },
                peerName = { "MyMac" },
                callHostRpc = { m, p, _ ->
                    capturedMethod = m
                    capturedParams = p
                    JSONObject().put("ok", true).put("echoMethod", m)
                }
            )
            assertTrue("Expected ok=true for $method", reply.optBoolean("ok"))
            assertEquals(method, capturedMethod)
            assertEquals(params.toString(), capturedParams.toString())
            assertEquals(method, reply.optString("echoMethod"))
            assertEquals("MyMac", reply.optString("peerName"))
        }
    }

    @Test
    fun resolvesBrowserExploreAndUtilityOpCodesAndPreservesUtilityOperation() {
        val expectedCodes = mapOf(
            "capabilities" to 114,
            "request" to 115,
            "get" to 116,
            "observe" to 106,
            "act" to 107,
            "read" to 117,
            "cancel" to 118,
            "handoff" to 119,
            "download_to_mac" to 119
        )

        for ((op, expectedCode) in expectedCodes) {
            assertEquals(
                "Unexpected op-code for $op",
                expectedCode,
                BrowserVerificationBridge.resolveExploreOpCode(op)
            )
        }
        assertEquals(null, BrowserVerificationBridge.resolveExploreOpCode("unknown_op"))
        assertEquals(null, BrowserVerificationBridge.resolveExploreOpCode(""))

        val handoffPayload = BrowserVerificationBridge.buildUtilityPayload(
            operation = "handoff",
            params = JSONObject().put("url", "https://example.com/page").put("title", "Example"),
            macId = "mac-1",
            macName = "StudioMac"
        )
        assertEquals("handoff", handoffPayload.optString("operation"))
        assertEquals("https://example.com/page", handoffPayload.optString("url"))
        assertEquals("StudioMac", handoffPayload.optString("peerName"))

        val downloadPayload = BrowserVerificationBridge.buildUtilityPayload(
            operation = "download_to_mac",
            params = JSONObject().put("url", "https://example.com/file.pdf").put("filename", "file.pdf"),
            macId = "mac-1",
            macName = "StudioMac"
        )
        assertEquals("download_to_mac", downloadPayload.optString("operation"))
        assertEquals("https://example.com/file.pdf", downloadPayload.optString("url"))
        assertEquals("file.pdf", downloadPayload.optString("filename"))
    }
}
