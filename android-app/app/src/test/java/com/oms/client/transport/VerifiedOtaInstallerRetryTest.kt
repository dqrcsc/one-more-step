package com.oms.client.transport

import android.content.Context
import android.app.Application
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.launch
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody
import okio.Buffer
import okio.ForwardingSource
import okio.buffer
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.IOException
import java.security.MessageDigest

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28], application = Application::class)
class VerifiedOtaInstallerRetryTest {
    private val bytes = "fixture apk bytes".toByteArray()
    private val sha = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    private val context get() = RuntimeEnvironment.getApplication() as Context
    private fun metadata(lan: Boolean = false) = VerifiedOtaPolicy.Metadata(
        if (lan) "http://192.168.1.2/OneMoreStep.apk" else "https://github.com/dqrcsc/one-more-step/releases/download/v3.6.7/test.apk",
        sha, bytes.size.toLong(), "3.6.7", 70, if(lan) VerifiedOtaPolicy.Source.AUTHENTICATED_RPC else VerifiedOtaPolicy.Source.GITHUB_HTTPS
    )
    private fun client(action: (okhttp3.Interceptor.Chain) -> Response) = OkHttpClient.Builder().addInterceptor(action).build()
    private fun response(chain: okhttp3.Interceptor.Chain, body: ByteArray = bytes, status: Int = 200) =
        Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(status).message("fixture")
            .body(body.toResponseBody()).build()
    private fun noPartialFiles() {
        assertFalse(context.cacheDir.resolve("verified_ota").listFiles().orEmpty().any { it.name.endsWith(".apk") })
    }

    @Test fun failedLanIsAttemptedOnceEvenWhenProxyHasDirectFallback() = runBlocking {
        var lanCalls=0;var proxyCalls=0;var directCalls=0
        val lan=client { lanCalls++; throw IOException("AP isolation") }
        val proxy=client { proxyCalls++; response(it) }
        val direct=client { directCalls++; response(it) }
        val result=runCatching { VerifiedOtaInstaller(context).prepareVerifiedApk(metadata(true),lan,proxy,direct) }
        assertTrue(result.exceptionOrNull() is IOException)
        assertEquals(1,lanCalls);assertEquals(0,proxyCalls);assertEquals(0,directCalls)
        noPartialFiles()
    }

    @Test fun httpsNetworkFailureFallsBackOnceButUnverifiedArchiveNeverCommits() = runBlocking {
        var proxyCalls=0;var directCalls=0
        val proxy=client { proxyCalls++; throw IOException("proxy down") }
        val direct=client { directCalls++; response(it) }
        val error=runCatching { VerifiedOtaInstaller(context).prepareVerifiedApk(metadata(),proxy,proxy,direct) }.exceptionOrNull()
        assertNotNull(error)
        assertEquals(1,proxyCalls);assertEquals(1,directCalls)
        noPartialFiles()
    }

    @Test fun hashMismatchDoesNotRetryThroughAnotherClient() = runBlocking {
        var proxyCalls=0;var directCalls=0
        val proxy=client { proxyCalls++; response(it,ByteArray(bytes.size){7}) }
        val direct=client { directCalls++; response(it) }
        val error=runCatching { VerifiedOtaInstaller(context).prepareVerifiedApk(metadata(),proxy,proxy,direct) }.exceptionOrNull()
        assertTrue(error is IllegalArgumentException)
        assertTrue(error!!.message.orEmpty().contains("SHA-256"))
        assertEquals(1,proxyCalls);assertEquals(0,directCalls)
        noPartialFiles()
    }

    @Test fun cancellationDoesNotTriggerFallbackOrLeavePartialApk() = runBlocking {
        var calls=0
        val proxy=client { calls++; response(it) }
        val direct=client { calls++; response(it) }
        val error=runCatching {
            VerifiedOtaInstaller(context).prepareVerifiedApk(metadata(),proxy,proxy,direct) { _,_ -> throw CancellationException("cancelled") }
        }.exceptionOrNull()
        assertTrue(error is CancellationException);assertEquals(1,calls)
        noPartialFiles()
    }
    @Test fun partiallyDownloadedLanFailureCleansUpAndDoesNotReplayLan() = runBlocking {
        var calls = 0
        val lan = client { chain ->
            calls++
            val input = object : ForwardingSource(Buffer().write(bytes)) {
                var delivered = false
                override fun read(sink: Buffer, byteCount: Long): Long {
                    if (delivered) throw IOException("LAN disconnected mid-download")
                    delivered = true
                    return super.read(sink, 4)
                }
            }.buffer()
            response(chain).newBuilder().body(object : ResponseBody() {
                override fun contentType() = null
                override fun contentLength() = bytes.size.toLong()
                override fun source() = input
            }).build()
        }
        val proxy = client { response(it) }
        val direct = client { fail("must leave LAN fallback to caller"); response(it) }
        val error = runCatching { VerifiedOtaInstaller(context).prepareVerifiedApk(metadata(true),lan,proxy,direct) }.exceptionOrNull()
        assertTrue(error is IOException); assertEquals(1,calls)
        noPartialFiles()
    }

    @Test fun localStorageFailureIsNotRetriedAsNetworkFailure() = runBlocking {
        val dir = context.cacheDir.resolve("verified_ota")
        check(!dir.exists())
        dir.writeText("blocks creation of partial APK")
        try {
            for (lan in listOf(false, true)) {
                var primaryCalls = 0; var directCalls = 0
                val primary = client { primaryCalls++; response(it) }
                val direct = client { directCalls++; response(it) }
                val error = runCatching {
                    VerifiedOtaInstaller(context).prepareVerifiedApk(metadata(lan), primary, primary, direct)
                }.exceptionOrNull()
                assertTrue(error is IOException)
                assertFalse(error is OtaDownloadNetworkException)
                assertEquals(1, primaryCalls); assertEquals(0, directCalls)
            }
        } finally { check(dir.delete()) }
    }

    @Test fun cancellingTheJobDuringDownloadCleansUpWithoutFallback() = runBlocking {
        var calls = 0
        var captured: Throwable? = null
        val primary = client { calls++; response(it) }
        val direct = client { calls++; response(it) }
        val job = launch(start = CoroutineStart.LAZY) {
            val owner = currentCoroutineContext()[Job]!!
            try {
                VerifiedOtaInstaller(context).prepareVerifiedApk(metadata(), primary, primary, direct) { _, _ ->
                    owner.cancel()
                }
            } catch (error: Throwable) { captured = error }
        }
        job.start(); job.join()
        assertTrue(job.isCancelled)
        assertTrue(captured is CancellationException)
        assertEquals(1, calls)
        noPartialFiles()
    }

    @Test fun transientHttpFailureAllowsExactlyOneDirectAttempt() = runBlocking {
        var proxyCalls=0; var directCalls=0
        val proxy=client { proxyCalls++; response(it,status=503) }
        val direct=client { directCalls++; response(it,status=503) }
        val error=runCatching { VerifiedOtaInstaller(context).prepareVerifiedApk(metadata(),proxy,proxy,direct) }.exceptionOrNull()
        assertTrue(error is IOException); assertEquals(1,proxyCalls); assertEquals(1,directCalls)
        noPartialFiles()
    }

    @Test fun authorizationHeaderIsSentOnlyToTrustedCloudRelayOrigin() = runBlocking {
        val observedHeaders = mutableListOf<String?>()
        val relayClient = client { chain ->
            observedHeaders.add(chain.request().header("Authorization"))
            response(chain)
        }
        val cloudMeta = VerifiedOtaPolicy.Metadata(
            url = "https://110.40.131.173/oms-wan/ota/apk/OneMoreStep-v4.4.3.apk",
            sha256 = sha,
            size = bytes.size.toLong(),
            versionName = "4.4.3",
            versionCode = 80,
            source = VerifiedOtaPolicy.Source.CLOUD_RELAY_HTTPS,
            trustedRelayOrigin = "https://110.40.131.173"
        )
        runCatching {
            VerifiedOtaInstaller(context).prepareVerifiedApk(
                metadata = cloudMeta,
                client = relayClient,
                fallbackHttpsClient = relayClient,
                authorizationHeader = "Bearer secret-relay-token"
            )
        }
        assertEquals(listOf("Bearer secret-relay-token"), observedHeaders)

        // Never leak Authorization header to GitHub downloads even if caller accidentally supplies it
        val ghHeaders = mutableListOf<String?>()
        val ghClient = client { chain ->
            ghHeaders.add(chain.request().header("Authorization"))
            response(chain)
        }
        runCatching {
            VerifiedOtaInstaller(context).prepareVerifiedApk(
                metadata = metadata(lan = false),
                client = ghClient,
                fallbackHttpsClient = ghClient,
                authorizationHeader = "Bearer secret-relay-token"
            )
        }
        assertEquals(listOf<String?>(null), ghHeaders)
    }
}
