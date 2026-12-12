package com.supermidget.wuxiareader

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat

// A minimal foreground service whose only job is to keep this app's
// process -- and the WebView JS inside it that drives fetching each next
// chapter and submitting it to NativeTtsPlugin -- alive and un-throttled
// while the screen is off during active reading. Android suspends
// background work once the screen turns off and the device goes idle
// (Doze); a foreground service with an ongoing notification, plus a
// partial wake lock to keep the CPU itself from sleeping between TTS
// chunks (e.g. while a next-chapter fetch is in flight), is the standard
// mechanism every music/podcast app relies on for exactly this.
//
// What this does NOT cover: the user swiping this app away from recents
// destroys the Activity, and with it the WebView that all of this app's
// extraction/TTS-driving logic actually runs in -- a Service alone can't
// keep JS executing once that's gone. Only "screen off while the app is
// still open" is in scope here, not "still reading after being closed."
class PlaybackService : Service() {
    companion object {
        private const val CHANNEL_ID = "wuxia_reader_playback"
        private const val NOTIFICATION_ID = 1

        // Safety cap so a wake lock can never outlive a crashed/killed
        // service indefinitely; renewed on every start()/update() call
        // from JS, which happens at least once per chapter.
        private const val WAKE_LOCK_TIMEOUT_MS = 12L * 60 * 60 * 1000
    }

    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        try {
            createChannel()
        } catch (e: Throwable) {
            Log.w("PlaybackService", "Failed to create the notification channel", e)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // This service exists purely to make background playback *better*
        // (screen off, un-throttled); it must never be able to make
        // playback *worse*. Any exception thrown here runs on the main
        // thread as part of normal Service dispatch, uncaught -- which
        // crashes the whole app, not just this feature -- so every path
        // below is best-effort: on any failure, TTS keeps working via
        // NativeTtsPlugin same as always, just without the screen-off
        // guarantee this service is meant to add.
        try {
            val title = intent?.getStringExtra("title") ?: "Wuxia Reader"
            val subtitle = intent?.getStringExtra("subtitle") ?: "Reading"
            val notification = buildNotification(title, subtitle)

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (e: Throwable) {
            Log.w("PlaybackService", "Failed to start as a foreground service", e)
            stopSelf()
            return START_NOT_STICKY
        }

        try {
            val lock = wakeLock ?: run {
                val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
                powerManager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "WuxiaReader:PlaybackWakeLock").apply {
                    setReferenceCounted(false)
                }.also { wakeLock = it }
            }
            lock.acquire(WAKE_LOCK_TIMEOUT_MS)
        } catch (e: Throwable) {
            Log.w("PlaybackService", "Failed to acquire the playback wake lock", e)
        }

        return START_NOT_STICKY
    }

    override fun onDestroy() {
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
        super.onDestroy()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(CHANNEL_ID, "Reading playback", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shown while a chapter is being read aloud, so reading can continue with the screen off"
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(title: String, subtitle: String): Notification {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val contentIntent = launchIntent?.let {
            PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(subtitle)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setOngoing(true)
            .setContentIntent(contentIntent)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build()
    }
}
