package com.supermidget.wuxiareader

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.BridgeActivity

// Handles Android's native "Share" sheet (registered via the ACTION_SEND
// intent-filter in AndroidManifest.xml). A cold start (app not already
// running) stashes the shared text in pendingSharedText for
// ShareReceiverPlugin.consumePending() to pick up once the web app has
// booted and asks for it; a share while the app is already open (caught
// by onNewIntent, since the activity is launchMode="singleTask") is
// pushed live via a window event instead, since there's no boot-time race
// to worry about in that case.
class MainActivity : BridgeActivity() {
    companion object {
        @Volatile
        var pendingSharedText: String? = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(ChapterExtractorPlugin::class.java)
        registerPlugin(ShareReceiverPlugin::class.java)
        registerPlugin(NativeTtsPlugin::class.java)
        registerPlugin(PlaybackServicePlugin::class.java)
        super.onCreate(savedInstanceState)
        handleIntent(intent, live = false)
        requestNotificationPermissionIfNeeded()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent, live = true)
    }

    private fun handleIntent(intent: Intent?, live: Boolean) {
        if (intent == null || intent.action != Intent.ACTION_SEND) return
        val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: intent.getStringExtra(Intent.EXTRA_SUBJECT)
        if (text.isNullOrBlank()) return
        if (live) {
            ShareReceiverPlugin.dispatchLive(bridge, text)
        } else {
            pendingSharedText = text
        }
    }

    // Android 13+ requires this permission at runtime for the "Reading…"
    // notification PlaybackService posts to actually be visible.
    // PlaybackService still runs as a foreground service (and keeps its
    // wake lock) even if this is denied -- only the notification itself
    // would be invisible -- so this is a nice-to-have prompt, not a gate
    // on anything working.
    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1001)
    }
}
