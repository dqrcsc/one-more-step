package com.oms.client

import android.app.Instrumentation
import android.os.Bundle
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONObject

/** Test APK only. The emulator harness supplies a one-time URI inside the host app's sandbox. */
class BrowserPairingFixture : Instrumentation() {
    private var inboxProbe: String? = null

    override fun onCreate(arguments: Bundle?) {
        super.onCreate(arguments)
        inboxProbe = arguments?.getString("inboxProbe")?.let { UUID.fromString(it).toString() }
        start()
    }

    override fun onStart() {
        val app = targetContext.applicationContext as OmsApplication
        val input = File(app.filesDir, "browser-verification-test.pair")
        val uri = input.readText()
        input.delete()
        runOnMainSync {
            app.transportClient.pairWithUri(uri) { ok, _ ->
                if (!ok) finish(1, Bundle().apply { putString("error", "Pairing failed") })
                if (ok) inboxProbe?.let { nonce ->
                    CoroutineScope(Dispatchers.IO).launch {
                        val fixture = File.createTempFile("browser-peer-", ".bin", app.cacheDir)
                        try {
                            fixture.writeText("test-only attachment")
                            val rejected = fixture.inputStream().use { stream ->
                                app.transportClient.pushBrowserDownload(stream, JSONObject()
                                    .put("fileName", "wrong-peer.bin").put("expectedMacId", "unpaired-$nonce"))
                            }
                            File(app.filesDir, "browser-inbox-peer-check").writeText("$nonce:${rejected.optString("code")}")
                        } finally {
                            fixture.delete()
                        }
                    }
                }
            }
        }
        // Keep the real authenticated Android transport alive while the browser is foregrounded.
        // The harness stops this instrumented process after it has verified revocation.
    }
}
