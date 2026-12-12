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
        // Belt-and-suspenders alongside ChapterExtractorPlugin's own
        // window-detached WebView: WebView.resumeTimers() is a global,
        // process-wide call (it affects every WebView, not just the one
        // it's invoked on), so this reasserts "don't pause JS timers" on
        // the main app WebView too, every time playback (re)starts, in
        // case anything else in the chain ever pauses them.
        bridge?.webView?.resumeTimers()
        call.resolve()
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        context.stopService(Intent(context, PlaybackService::class.java))
        call.resolve()
    }
}
