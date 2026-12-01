package com.oms.core.proxy

import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

class AutoFailoverSelfHealingTest {

    private fun startMockHttpProxy(
        pool: java.util.concurrent.ExecutorService,
        dropOnConnect: Boolean = false,
        handler: (java.net.Socket, String) -> Unit
    ): ServerSocket {
        val srv = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        pool.execute {
            runCatching {
                while (!srv.isClosed) {
                    val sock = srv.accept()
                    pool.execute(Runnable {
                        try {
                            val inp = sock.getInputStream()
                            val out = sock.getOutputStream()
                            val buf = ByteArray(4096)
                            val n1 = inp.read(buf)
                            if (n1 <= 0) return@Runnable
                            var req = String(buf, 0, n1, Charsets.ISO_8859_1)
                            if (req.startsWith("CONNECT ")) {
                                if (dropOnConnect) {
                                    sock.close()
                                    return@Runnable
                                }
                                out.write("HTTP/1.1 200 Connection Established\r\n\r\n".toByteArray(Charsets.US_ASCII))
                                out.flush()
                                val n2 = inp.read(buf)
                                req = if (n2 > 0) String(buf, 0, n2, Charsets.ISO_8859_1) else ""
                            }
                            handler(sock, req)
                        } catch (_: Throwable) {
                        } finally {
                            runCatching { sock.close() }
                        }
                    })
                }
            }
        }
        return srv
    }

    private fun respondHttp(sock: java.net.Socket, statusLine: String, body: String) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        val raw = "$statusLine\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n"
        val out = sock.getOutputStream()
        out.write(raw.toByteArray(Charsets.US_ASCII))
        out.write(bytes)
        out.flush()
    }

    @Test
    fun ioExceptionAndHttp503AutoFailoverSwitchesNodeAndPreserves401And429() {
        val pool = Executors.newCachedThreadPool()
        val dropSrv = startMockHttpProxy(pool) { sock, _ ->
            // Accept connection then immediately drop without sending HTTP bytes -> EOF/IOException
            sock.close()
        }
        val badGatewaySrv = startMockHttpProxy(pool) { sock, _ ->
            respondHttp(sock, "HTTP/1.1 503 Service Unavailable", """{"error":"upstream overloaded"}""")
        }
        val healthyHits = AtomicInteger(0)
        val healthySrv = startMockHttpProxy(pool) { sock, req ->
            healthyHits.incrementAndGet()
            when {
                req.contains("/auth-err") ->
                    respondHttp(sock, "HTTP/1.1 401 Unauthorized", """{"error":{"message":"API_KEY_INVALID"}}""")
                req.contains("/rate-limit") ->
                    respondHttp(sock, "HTTP/1.1 429 Too Many Requests", """{"error":{"message":"RESOURCE_EXHAUSTED"}}""")
                else ->
                    respondHttp(sock, "HTTP/1.1 200 OK", """{"ok":true,"via":"sg-good"}""")
            }
        }

        var nowMs = 100_000L
        val routeChanges = AtomicInteger(0)
        val manager = OmsProxyManager(nowMsProvider = { nowMs })
        manager.addRouteChangeListener { routeChanges.incrementAndGet() }

        try {
            val n1 = ProxyNode(name = "🇸🇬 SG-Drop-01", protocol = "http", server = "127.0.0.1", port = dropSrv.localPort, latencyMs = 80.0, healthy = true)
            val n2 = ProxyNode(name = "🇸🇬 SG-503-02", protocol = "http", server = "127.0.0.1", port = badGatewaySrv.localPort, latencyMs = 120.0, healthy = true)
            val n3 = ProxyNode(name = "🇸🇬 SG-Good-03", protocol = "http", server = "127.0.0.1", port = healthySrv.localPort, latencyMs = 200.0, healthy = true)
            manager.router.updateNodes(listOf(n1, n2, n3))
            assertEquals("🇸🇬 SG-Drop-01", manager.router.bestNode?.name)

            val client = manager.getOrCreateOkHttpClient(connectTimeoutSec = 5, readTimeoutSec = 5)
            val postBody = """{"contents":[{"parts":[{"text":"hi"}]}]}""".toRequestBody("application/json".toMediaType())
            val req = Request.Builder()
                .url("http://generativelanguage.googleapis.com/v1beta/models/gemini:generateContent")
                .post(postBody)
                .build()

            client.newCall(req).execute().use { resp ->
                assertEquals(200, resp.code)
                assertTrue(resp.body?.string().orEmpty().contains("sg-good"))
            }

            // Both broken nodes must be in cooldown, SG-Good-03 promoted & marked aiVerified
            assertTrue(n1.failCount >= 1)
            assertTrue(n1.cooldownUntilMs >= nowMs + 30_000L)
            assertTrue(n2.failCount >= 1)
            assertTrue(n2.cooldownUntilMs >= nowMs + 30_000L)
            assertEquals("🇸🇬 SG-Good-03", manager.router.bestNode?.name)
            assertTrue(n3.aiVerified)
            assertTrue(routeChanges.get() >= 1)

            // 401 and 429 must pass straight through without penalizing SG-Good-03
            client.newCall(Request.Builder().url("http://generativelanguage.googleapis.com/auth-err").get().build()).execute().use { r ->
                assertEquals(401, r.code)
            }
            client.newCall(Request.Builder().url("http://generativelanguage.googleapis.com/rate-limit").get().build()).execute().use { r ->
                assertEquals(429, r.code)
            }
            assertEquals(0, n3.failCount)
            assertTrue(n3.healthy)
            assertEquals("🇸🇬 SG-Good-03", manager.router.bestNode?.name)
        } finally {
            manager.close()
            runCatching { dropSrv.close() }
            runCatching { badGatewaySrv.close() }
            runCatching { healthySrv.close() }
            pool.shutdownNow()
        }
    }

    @Test
    fun manualPinnedNodeAutoFallsBackWhenDeadAndRecoversAfterCooldown() {
        val pool = Executors.newCachedThreadPool()
        val deadPinnedSrv = startMockHttpProxy(pool) { sock, _ ->
            respondHttp(sock, "HTTP/1.1 502 Bad Gateway", """{"error":"node down"}""")
        }
        val backupSrv = startMockHttpProxy(pool) { sock, _ ->
            respondHttp(sock, "HTTP/1.1 200 OK", """{"ok":true,"via":"jp-backup"}""")
        }

        var nowMs = 200_000L
        val manager = OmsProxyManager(nowMsProvider = { nowMs })
        try {
            val pinned = ProxyNode(name = "🇺🇸 US-Pinned", protocol = "http", server = "127.0.0.1", port = deadPinnedSrv.localPort, latencyMs = 150.0, healthy = true)
            val backup = ProxyNode(name = "🇯🇵 JP-Backup", protocol = "http", server = "127.0.0.1", port = backupSrv.localPort, latencyMs = 210.0, healthy = true)
            manager.router.updateNodes(listOf(pinned, backup))
            manager.setRoutingPolicyAndEvict("manual", SmartRegionRouter.nodeKey(pinned))

            assertEquals("🇺🇸 US-Pinned", manager.router.bestNode?.name)
            assertTrue(manager.router.describeSelection().contains("手动锁定"))

            val client = manager.getOrCreateOkHttpClient(connectTimeoutSec = 5, readTimeoutSec = 5)
            client.newCall(
                Request.Builder().url("http://generativelanguage.googleapis.com/v1beta/models").get().build()
            ).execute().use { resp ->
                assertEquals(200, resp.code)
                assertTrue(resp.body?.string().orEmpty().contains("jp-backup"))
            }

            // Manual mode automatically degraded to backup without failing the request!
            assertEquals("🇯🇵 JP-Backup", manager.router.bestNode?.name)
            assertTrue(manager.router.describeSelection().contains("手动降级"))

            // Once cooldown expires and pinned node recovers, manual preference resumes automatically
            nowMs += 35_000L
            manager.router.markSuccess(pinned, 140.0, aiVerifiedHint = true)
            assertEquals("🇺🇸 US-Pinned", manager.router.bestNode?.name)
            assertTrue(manager.router.describeSelection().contains("手动锁定"))
        } finally {
            manager.close()
            runCatching { deadPinnedSrv.close() }
            runCatching { backupSrv.close() }
            pool.shutdownNow()
        }
    }

    @Test
    fun realAiProbeDifferentiatesFakeAliveGeoBlockedNodeFromCleanNode() = runBlocking {
        val pool = Executors.newCachedThreadPool()
        val geoBlockedSrv = startMockHttpProxy(pool) { sock, _ ->
            respondHttp(
                sock,
                "HTTP/1.1 400 Bad Request",
                """{"error":{"code":400,"message":"User location is not supported for the API use."}}"""
            )
        }
        val cleanKeyErrorSrv = startMockHttpProxy(pool) { sock, _ ->
            // 400 API_KEY_INVALID proves TLS + Google region are reachable without needing a live API key
            respondHttp(
                sock,
                "HTTP/1.1 400 Bad Request",
                """{"error":{"code":400,"message":"API key not valid. Please pass a valid API key."}}"""
            )
        }

        var nowMs = 300_000L
        val router = SmartRegionRouter(
            initialNodes = emptyList(),
            preferRegions = "新加坡|美国",
            nowMsProvider = { nowMs }
        )
        try {
            val fakeAlive = ProxyNode(name = "🇸🇬 SG-Fake204", protocol = "http", server = "127.0.0.1", port = geoBlockedSrv.localPort, latencyMs = 70.0, healthy = true)
            val realAi = ProxyNode(name = "🇺🇸 US-RealAI", protocol = "http", server = "127.0.0.1", port = cleanKeyErrorSrv.localPort, latencyMs = 240.0, healthy = true)
            router.updateNodes(listOf(fakeAlive, realAi))
            assertEquals("🇸🇬 SG-Fake204", router.bestNode?.name)

            val fakeRes = router.probeAiEndpointForNodeBlocking(
                node = fakeAlive,
                timeoutMs = 3000,
                targetHost = "generativelanguage.googleapis.com",
                targetPort = 80,
                useTls = false
            )
            val realRes = router.probeAiEndpointForNodeBlocking(
                node = realAi,
                timeoutMs = 3000,
                targetHost = "generativelanguage.googleapis.com",
                targetPort = 80,
                useTls = false
            )

            assertFalse(fakeRes.isFinite())
            assertTrue(fakeAlive.aiGeoBlocked)
            assertFalse(fakeAlive.aiVerified)

            assertTrue(realRes.isFinite())
            assertFalse(realAi.aiGeoBlocked)
            assertTrue(realAi.aiVerified)
            assertEquals("🇺🇸 US-RealAI", router.bestNode?.name)
        } finally {
            runCatching { geoBlockedSrv.close() }
            runCatching { cleanKeyErrorSrv.close() }
            pool.shutdownNow()
        }
    }

    @Test
    fun offlineGuardProtectsHealthyNodesAndAllDeadTriggersCooldownSubscriptionRefresh() = runBlocking {
        var nowMs = 500_000L
        var online = false
        val subRefreshCalls = AtomicInteger(0)
        val routeChanges = AtomicInteger(0)

        val freshNode = ProxyNode(name = "🇸🇬 SG-Fresh-Sub", protocol = "ss", server = "203.0.113.99", port = 443, latencyMs = 150.0, healthy = true)
        lateinit var manager: OmsProxyManager
        manager = OmsProxyManager(
            nowMsProvider = { nowMs },
            isNetworkAvailableProvider = { online },
            subscriptionUrlsProvider = { listOf("https://example.com/sub") },
            subscriptionRefresher = {
                subRefreshCalls.incrementAndGet()
                manager.router.updateNodes(listOf(freshNode))
                1
            }
        )
        manager.addRouteChangeListener { routeChanges.incrementAndGet() }

        try {
            val deadPort = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }
            val goodNode = ProxyNode(name = "🇸🇬 SG-Good-OfflineTest", protocol = "http", server = "127.0.0.1", port = deadPort, latencyMs = 110.0, healthy = true, aiVerified = true)
            manager.router.updateNodes(listOf(goodNode))

            // 1. Offline: request fails, penalize called -> MUST NOT poison healthy node or refresh subscription
            val client = manager.getOrCreateOkHttpClient(connectTimeoutSec = 2, readTimeoutSec = 2)
            var threwIo = false
            try {
                client.newCall(Request.Builder().url("http://generativelanguage.googleapis.com/v1beta/models").get().build()).execute().close()
            } catch (_: IOException) {
                threwIo = true
            }
            assertTrue(threwIo)
            manager.penalizeActiveNodeForHost("generativelanguage.googleapis.com", geoBlocked = false)
            assertEquals(0, goodNode.failCount)
            assertTrue(goodNode.healthy)
            assertEquals(0L, goodNode.cooldownUntilMs)
            assertEquals(0, subRefreshCalls.get())

            // 2. Back online & all nodes fail AI probe -> triggers auto subscription refresh ONCE and heals
            online = true
            manager.router.customAiNodeProber = { node, _ ->
                if (node.name == "🇸🇬 SG-Fresh-Sub") {
                    manager.router.markSuccess(node, 130.0, aiVerifiedHint = true)
                    130.0
                } else {
                    manager.router.markFailure(node, "probe_timeout")
                    Double.POSITIVE_INFINITY
                }
            }
            assertTrue(manager.ensureHealthyAiPoolNow(forceProbeActive = true))
            assertEquals(1, subRefreshCalls.get())
            assertEquals("🇸🇬 SG-Fresh-Sub", manager.router.bestNode?.name)
            assertTrue(freshNode.aiVerified)
            assertTrue(routeChanges.get() >= 1)

            // 3. Re-trigger within 15-minute cooldown -> blocked
            assertFalse(manager.refreshSubscriptionsIfDueBlocking("within_cooldown"))
            assertEquals(1, subRefreshCalls.get())

            // 4. Advance past 15-minute cooldown -> allowed again
            nowMs += OmsProxyManager.DEFAULT_AUTO_SUB_REFRESH_COOLDOWN_MS + 1_000L
            assertTrue(manager.refreshSubscriptionsIfDueBlocking("after_cooldown"))
            assertEquals(2, subRefreshCalls.get())
        } finally {
            manager.close()
        }
    }
}
