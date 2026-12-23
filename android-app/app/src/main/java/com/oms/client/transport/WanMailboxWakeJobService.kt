package com.oms.client.transport

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.oms.client.OmsApplication
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * v5.6 Zero-Dependency OS-Native Periodic Wake Job (`JobScheduler`).
 * Survives Xiaomi HyperOS / Android Doze background freezing and wakes briefly every 15 minutes
 * (when network is available) to reconnect WAN Mailbox v2 and drain any queued E2EE proactive cards.
 */
class WanMailboxWakeJobService : JobService() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var activeJob: Job? = null

    override fun onStartJob(params: JobParameters?): Boolean {
        val app = application as? OmsApplication ?: OmsApplication.instance
        if (app == null) {
            jobFinished(params, false)
            return false
        }
        activeJob?.cancel()
        activeJob = serviceScope.launch {
            runCatching {
                val client = app.transportClient
                if (client.activeTierFlow.value == "DISCONNECTED") {
                    client.startAutoConnect()
                    // Brief bounded drain window so WAN Mailbox encrypted envelopes can arrive & dispatch
                    delay(6_500L)
                }
            }
            jobFinished(params, false)
        }
        return true
    }

    override fun onStopJob(params: JobParameters?): Boolean {
        activeJob?.cancel()
        activeJob = null
        return true
    }

    companion object {
        const val JOB_ID = 5601
        private const val PERIODIC_INTERVAL_MS = 15L * 60_000L

        fun schedulePeriodicWake(context: Context): Boolean {
            return runCatching {
                val scheduler = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler
                    ?: return false
                val existing = scheduler.getPendingJob(JOB_ID)
                if (existing != null) return true
                val component = ComponentName(context.applicationContext, WanMailboxWakeJobService::class.java)
                val info = JobInfo.Builder(JOB_ID, component)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPeriodic(PERIODIC_INTERVAL_MS)
                    .setPersisted(true)
                    .build()
                scheduler.schedule(info) == JobScheduler.RESULT_SUCCESS
            }.getOrDefault(false)
        }

        fun isScheduled(context: Context): Boolean {
            return runCatching {
                val scheduler = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler
                    ?: return false
                scheduler.getPendingJob(JOB_ID) != null
            }.getOrDefault(false)
        }
    }
}

data class KeepAliveHealthSnapshot(
    val ignoringBatteryOptimizations: Boolean,
    val notificationsGranted: Boolean,
    val wakeJobScheduled: Boolean
) {
    val isOptimal: Boolean
        get() = ignoringBatteryOptimizations && notificationsGranted && wakeJobScheduled
}

object PowerKeepAliveDiagnostics {
    fun inspect(context: Context): KeepAliveHealthSnapshot {
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val ignoringBattery = runCatching {
            pm?.isIgnoringBatteryOptimizations(context.packageName) == true
        }.getOrDefault(false)
        val notifGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        val wakeScheduled = WanMailboxWakeJobService.isScheduled(context)
        return KeepAliveHealthSnapshot(
            ignoringBatteryOptimizations = ignoringBattery,
            notificationsGranted = notifGranted,
            wakeJobScheduled = wakeScheduled
        )
    }

    fun openBatteryOptimizationSettings(context: Context) {
        val requestIntent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
            data = Uri.parse("package:${context.packageName}")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val started = runCatching {
            context.startActivity(requestIntent)
            true
        }.getOrDefault(false)
        if (!started) {
            runCatching {
                context.startActivity(
                    Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                )
            }
        }
    }
}
