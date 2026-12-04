package com.oms.client.otp

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Fallback SMS Inbox ContentObserver (`content://sms`).
 * Catches newly inserted verification SMS messages on Xiaomi HyperOS / MIUI
 * when ordered SMS broadcasts are intercepted by the system messaging app.
 */
class SmsContentObserver(private val context: Context) :
    ContentObserver(Handler(Looper.getMainLooper())) {

    private val ioScope = CoroutineScope(
        SupervisorJob() + Dispatchers.IO + CoroutineExceptionHandler { _, _ -> }
    )
    private val stateLock = Any()
    private var registered = false
    private var highWaterSmsId: Long = -1L
    private val processedSmsIds = LinkedHashSet<Long>()

    fun startWatching() {
        if (registered) return
        try {
            context.contentResolver.registerContentObserver(
                Uri.parse("content://sms"),
                true,
                this
            )
            registered = true
            ioScope.launch { seedCurrentHighWaterId() }
        } catch (_: Throwable) {
        }
    }

    private fun seedCurrentHighWaterId() {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.READ_SMS) != PackageManager.PERMISSION_GRANTED) {
            return
        }
        runCatching {
            context.contentResolver.query(
                Uri.parse("content://sms/inbox"),
                arrayOf("_id"),
                null,
                null,
                "_id DESC LIMIT 1"
            )?.use { c ->
                if (c.moveToFirst()) {
                    val latest = c.getLong(0)
                    synchronized(stateLock) {
                        highWaterSmsId = maxOf(highWaterSmsId, latest)
                    }
                }
            }
        }
    }

    fun stopWatching() {
        if (!registered) return
        try {
            context.contentResolver.unregisterContentObserver(this)
        } catch (_: Throwable) {
        }
        registered = false
        ioScope.cancel()
    }

    override fun onChange(selfChange: Boolean) {
        super.onChange(selfChange)
        ioScope.launch { scanRecentInboxSms() }
    }

    private fun scanRecentInboxSms() {
        val hasReadSms = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_SMS
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasReadSms) return

        try {
            val cutoffMs = System.currentTimeMillis() - 25_000L
            val watermark = synchronized(stateLock) { highWaterSmsId }
            context.contentResolver.query(
                Uri.parse("content://sms/inbox"),
                arrayOf("_id", "address", "body", "date"),
                if (watermark >= 0L) "_id > ? AND date >= ?" else "date >= ?",
                if (watermark >= 0L) arrayOf(watermark.toString(), cutoffMs.toString()) else arrayOf(cutoffMs.toString()),
                "_id ASC LIMIT 5"
            )?.use { cursor ->
                val idIdx = cursor.getColumnIndex("_id")
                val addrIdx = cursor.getColumnIndex("address")
                val bodyIdx = cursor.getColumnIndex("body")
                val dateIdx = cursor.getColumnIndex("date")
                while (cursor.moveToNext()) {
                    val smsId = if (idIdx >= 0) cursor.getLong(idIdx) else -1L
                    if (smsId >= 0L) {
                        val isNew = synchronized(stateLock) {
                            highWaterSmsId = maxOf(highWaterSmsId, smsId)
                            val added = processedSmsIds.add(smsId)
                            while (processedSmsIds.size > 64) {
                                val oldest = processedSmsIds.iterator().next()
                                processedSmsIds.remove(oldest)
                            }
                            added
                        }
                        if (!isNew) continue
                    }
                    val body = if (bodyIdx >= 0) cursor.getString(bodyIdx) else null
                    val addr = if (addrIdx >= 0) cursor.getString(addrIdx) else null
                    val smsDate = if (dateIdx >= 0) cursor.getLong(dateIdx) else 0L
                    if (!body.isNullOrBlank()) {
                        val matched = OtpExtractor.onCandidateTextReceived(
                            rawText = body,
                            senderHint = addr,
                            sourcePackage = "com.android.mms",
                            eventTimestampMs = smsDate.takeIf { it > 0L }
                        )
                        if (matched != null) break
                    }
                }
            }
        } catch (_: Throwable) {
        }
    }
}
