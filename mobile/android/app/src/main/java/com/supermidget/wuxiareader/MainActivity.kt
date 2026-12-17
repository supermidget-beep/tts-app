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
        // getIntent() is still whatever ACTION_SEND intent originally
        // started this task, unchanged, until a *live* share replaces it
        // via onNewIntent()/setIntent() below -- ordinary chapter
        // navigation never does that. So once the OS kills this app's
        // process in the background (common after sitting unused for a
        // while) and later recreates this Activity because the user
        // reopened the task, getIntent() here is STILL that first-ever
        // share, and re-consuming it would silently reset reading back
        // to the very first chapter ever shared. savedInstanceState is
        // null only on a genuinely fresh start (no existing task to
        // recreate); Android supplies a (possibly empty, but non-null)
        // Bundle whenever it's recreating an Activity that was already
        // running, which is exactly the case to skip here.
        if (savedInstanceState == null) {
            handleIntent(intent, live = false)
        }
        requestNotificationPermissionIfNeeded()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent, live = true)
    }

    // Shares and wuxiareader:// links both reach JS as plain text over the
    // same channel; JS tells them apart by the scheme (see deepLink.ts).
    private fun handleIntent(intent: Intent?, live: Boolean) {
        if (intent == null) return
        val text = when (intent.action) {
            Intent.ACTION_SEND ->
                intent.getStringExtra(Intent.EXTRA_TEXT) ?: intent.getStringExtra(Intent.EXTRA_SUBJECT)
            Intent.ACTION_VIEW ->
                intent.data?.takeIf { it.scheme == "wuxiareader" }?.toString()
            else -> null
        }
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
