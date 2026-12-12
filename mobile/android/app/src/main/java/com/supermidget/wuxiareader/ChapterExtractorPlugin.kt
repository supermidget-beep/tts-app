package com.supermidget.wuxiareader

import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

// Thin Capacitor-facing wrapper around ChapterExtractor's headless-
// WebView extraction logic -- see that class for how/why it works. Kept
// separate from ChapterExtractor itself so NativeTtsPlugin's own native
// auto-advance across chapters (see the comment on that class) can reuse
// the exact same extraction logic directly from Kotlin, without going
// through a Capacitor plugin call the normal JS-triggered way.
@CapacitorPlugin(name = "ChapterExtractor")
class ChapterExtractorPlugin : Plugin() {
    private val extractor by lazy { ChapterExtractor(context) }

    @PluginMethod
    fun extractChapter(call: PluginCall) {
        val url = call.getString("url")
        if (url.isNullOrBlank()) {
            call.reject("Missing 'url'")
            return
        }
        extractor.extractChapter(url) { result, error ->
            if (result != null) call.resolve(result) else call.reject(error ?: "Extraction failed")
        }
    }

    @PluginMethod
    fun extractToc(call: PluginCall) {
        val url = call.getString("url")
        if (url.isNullOrBlank()) {
            call.reject("Missing 'url'")
            return
        }
        extractor.extractToc(url) { result, error ->
            if (result != null) call.resolve(result) else call.reject(error ?: "Extraction failed")
        }
    }
}
