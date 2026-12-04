package com.oms.client.service

import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.oms.client.OmsApplication
import com.oms.client.R
import com.oms.client.capability.NotificationExecutor
import com.oms.client.otp.SmsContentObserver
import com.oms.client.share.ClipboardCatcherActivity
import com.oms.client.share.ScreenshotPillController
import com.oms.client.share.VoiceIdeaActivity
import com.oms.client.ui.MainActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.util.Collections

/**
 * Module 04: Persistent Foreground Keep-Alive Service for Xiaomi HyperOS / MIUI
 * Maintains multi-tier connection (LAN / Bluetooth / WAN), watches MediaStore screenshots,
 * and monitors SMS inbox changes for real-time OTP sync.
 */
class OmsCoreForegroundService : Service() {
    companion object {
        private const val FG_NOTIFICATION_ID = 19527

        @Volatile
        private var instance: OmsCoreForegroundService? = null

        private val lowLatencyReasons = Collections.synchronizedSet(HashSet<String>())

        /**
         * Dynamically acquire WIFI_MODE_FULL_LOW_LATENCY only during active screen mirroring
         * or bulk binary file transfers, allowing Wi-Fi DTIM power saving during normal standby.
         */
        fun setLowLatencyWifiNeeded(reason: String, needed: Boolean) {
            if (needed) {
                lowLatencyReasons.add(reason)
            } else {
                lowLatencyReasons.remove(reason)
            }
            instance?.syncWifiLockState()
        }
    }

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var screenshotWatcher: ScreenshotPillController? = null
    private var smsObserver: SmsContentObserver? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private val wifiLockMutex = Any()
    private var screenStateReceiver: BroadcastReceiver? = null

    private fun syncWifiLockState() {
        val shouldHold = lowLatencyReasons.isNotEmpty()
        synchronized(wifiLockMutex) {
            try {
                if (shouldHold) {
                    if (wifiLock == null) {
                        val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return
                        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                        } else {
                            @Suppress("DEPRECATION")
                            WifiManager.WIFI_MODE_FULL_HIGH_PERF
                        }
                        wifiLock = wm.createWifiLock(mode, "OneMoreStep::ActiveTransferLock").apply {
                            setReferenceCounted(false)
                        }
                    }
                    if (wifiLock?.isHeld == false) {
                        wifiLock?.acquire()
                    }
                } else {
                    if (wifiLock?.isHeld == true) {
                        wifiLock?.release()
                    }
                }
            } catch (_: Throwable) {
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        NotificationExecutor.ensureChannelsAndTts(this)
        safeStartForeground("正在连接 Mac...")
        syncWifiLockState()

        screenshotWatcher = ScreenshotPillController(this).also {
            it.startWatching()
        }
        smsObserver = SmsContentObserver(this).also {
            it.startWatching()
        }

        registerScreenInteractiveReceiver()

        val client = OmsApplication.instance?.transportClient
        client?.startAutoConnect()

        if (client != null) {
            serviceScope.launch {
                client.activeTierFlow.collect { tier ->
                    updateNotificationForTier(tier)
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val client = OmsApplication.instance?.transportClient
        val tier = client?.activeTierFlow?.value ?: "DISCONNECTED"
        // Re-promote to pure CONNECTED_DEVICE foreground type once runtime permissions are granted
        safeStartForeground(statusTextForTier(tier))
        syncWifiLockState()
        client?.startAutoConnect()
        return START_STICKY
    }

    private fun statusTextForTier(tier: String): String = when (tier) {
        "LAN_WS" -> "🟢 Mac 已连接 (局域网高速直连)"
        "BT_RFCOMM" -> "🔵 Mac 已连接 (近场蓝牙直连)"
        "WAN_WEBRTC" -> "🟣 Mac 已连接 (远程跨网通道)"
        else -> {
            val hasClaw = OmsApplication.instance?.edgeStore?.hasClawBotAuthFast() == true
            if (hasClaw) "🌙 Mac 休眠/离线 · 尺素随身守护已就绪" else "⏳ 等待连接 Mac (支持离线暂存)"
        }
    }

    private fun registerScreenInteractiveReceiver() {
        if (screenStateReceiver != null) return
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                val app = OmsApplication.instance ?: return
                when (intent?.action) {
                    Intent.ACTION_SCREEN_ON -> {
                        app.transportClient.onScreenInteractiveChanged(true)
                        app.wechatStandby.onScreenInteractiveChanged(true)
                    }
                    Intent.ACTION_SCREEN_OFF -> {
                        app.transportClient.onScreenInteractiveChanged(false)
                        app.wechatStandby.onScreenInteractiveChanged(false)
                    }
                    Intent.ACTION_USER_PRESENT -> {
                        app.transportClient.onScreenInteractiveChanged(true)
                        app.wechatStandby.onScreenInteractiveChanged(true)
                        app.proxyManager.prewarmAiEndpointsIfDue()
                    }
                }
            }
        }
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_USER_PRESENT)
        }
        runCatching {
            registerReceiver(receiver, filter)
            screenStateReceiver = receiver
        }
    }

    private fun safeStartForeground(statusText: String) {
        try {
            val notif = buildStatusNotification(statusText)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                try {
                    // Request CONNECTED_DEVICE alone so Android 15+ does not apply the 6h dataSync quota
                    startForeground(
                        FG_NOTIFICATION_ID,
                        notif,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
                    )
                } catch (_: SecurityException) {
                    startForeground(
                        FG_NOTIFICATION_ID,
                        notif,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                    )
                }
            } else {
                startForeground(FG_NOTIFICATION_ID, notif)
            }
        } catch (_: Throwable) {
        }
    }

    private fun updateNotificationForTier(tier: String) {
        val statusText = statusTextForTier(tier)
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.notify(FG_NOTIFICATION_ID, buildStatusNotification(statusText))
        } catch (_: Throwable) {
        }
    }

    private fun buildStatusNotification(statusText: String) =
        NotificationCompat.Builder(this, NotificationExecutor.CHANNEL_SILENT)
            .setSmallIcon(R.drawable.ic_stat_oms)
            .setContentTitle("青简·咫尺 · OneMoreStep")
            .setContentText(statusText)
            .setOngoing(true)
            .setContentIntent(
                PendingIntent.getActivity(
                    this,
                    1,
                    Intent(this, MainActivity::class.java),
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            )
            .addAction(
                android.R.drawable.ic_menu_edit,
                "📋 发剪贴板",
                PendingIntent.getActivity(
                    this,
                    2,
                    Intent(this, ClipboardCatcherActivity::class.java),
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            )
            .addAction(
                android.R.drawable.ic_btn_speak_now,
                "🎙️ 语音闪念",
                PendingIntent.getActivity(
                    this,
                    3,
                    Intent(this, VoiceIdeaActivity::class.java),
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            )
            .build()

    override fun onDestroy() {
        if (instance === this) {
            instance = null
        }
        synchronized(wifiLockMutex) {
            try {
                if (wifiLock?.isHeld == true) {
                    wifiLock?.release()
                }
            } catch (_: Throwable) {
            }
            wifiLock = null
        }
        serviceScope.cancel()
        screenStateReceiver?.let { r -> runCatching { unregisterReceiver(r) } }
        screenStateReceiver = null
        screenshotWatcher?.stopWatching()
        smsObserver?.stopWatching()
        super.onDestroy()
    }

    override fun onTimeout(startId: Int) {
        // Android 14+ / 15+ FGS timeout safety: stop cleanly instead of letting the OS trigger ANR / RemoteServiceException.
        runCatching { stopSelf(startId) }
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
