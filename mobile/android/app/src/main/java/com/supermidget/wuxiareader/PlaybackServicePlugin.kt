package com.supermidget.wuxiareader

import android.content.Intent
import androidx.core.content.ContextCompat
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

// JS-facing wrapper around PlaybackService -- see that class for why it
// exists. start() doubles as "update the running notification": starting
// an already-running foreground service with new intent extras is safe
// and just refreshes its title/subtitle (and renews the wake lock
// timeout), so the Reader calls this on every chapter change, not only
// on the very first play().
@CapacitorPlugin(name = "PlaybackService")
class PlaybackServicePlugin : Plugin() {
    @PluginMethod
    fun start(call: PluginCall) {
        val title = call.getString("title") ?: "Wuxia Reader"
        val subtitle = call.getString("subtitle") ?: "Reading"
        val intent = Intent(context, PlaybackService::class.java).apply {
            putExtra("title", title)
            putExtra("subtitle", subtitle)
        }
        ContextCompat.startForegroundService(context, intent)
        call.resolve()
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        context.stopService(Intent(context, PlaybackService::class.java))
        call.resolve()
    }
}
