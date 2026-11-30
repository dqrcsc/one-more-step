package com.oms.client

import android.app.Instrumentation
import android.os.Bundle
import java.io.File

/** Test APK only. The emulator harness supplies a one-time URI inside the host app's sandbox. */
class BrowserPairingFixture : Instrumentation() {
    override fun onCreate(arguments: Bundle?) { super.onCreate(arguments); start() }

    override fun onStart() {
        val app = targetContext.applicationContext as OmsApplication
        val input = File(app.filesDir, "browser-verification-test.pair")
        val uri = input.readText()
        input.delete()
        runOnMainSync {
            app.transportClient.pairWithUri(uri) { ok, _ ->
                if (!ok) finish(1, Bundle().apply { putString("error", "Pairing failed") })
            }
        }
        // Keep the real authenticated Android transport alive while the browser is foregrounded.
        // The harness stops this instrumented process after it has verified revocation.
    }
}
