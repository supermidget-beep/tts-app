package com.supermidget.wuxiareader

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import com.getcapacitor.JSObject

// A real chapter link is loaded in a hidden WebView -- a genuine browser
// engine that executes JavaScript, so it solves Cloudflare-style "Just a
// moment..." challenges the same way the user's own Chrome does -- and
// Readability.js + our link-detection heuristics (bundled as assets) are
// injected into the *loaded page's own* JS context to pull out the
// chapter text, next/prev links, and a table-of-contents link. This is
// what lets sites that block a plain server-side fetch keep working: the
// request still comes from a real, JS-capable browser on the user's own
// device, not a datacenter IP with no JS engine behind it.
private const val STABLE_DELAY_MS = 1500L
private const val OVERALL_TIMEOUT_MS = 25000L
// The stock WebView UA on some Android/WebView versions includes a ";wv"
// marker that flags it as an embedded WebView rather than the Chrome app
// -- a known, trivially-checked anti-bot signal. Override with an
// otherwise-equivalent mobile Chrome UA that doesn't carry that marker.
private const val MOBILE_CHROME_UA =
    "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36"
// Grep-able in `adb logcat` -- used by the CI screen-off emulator test
// (see .github/workflows/build-android.yml) to verify a chapter fetch
// actually completed while the device's screen was off, without relying
// on Capacitor's own (undocumented, version-dependent) console-to-logcat
// forwarding.
private const val LOG_TAG = "WuxiaExtract"

// The headless-WebView page-extraction logic, factored out of
// ChapterExtractorPlugin so it can be called directly from Kotlin --
// specifically by NativeTtsPlugin's own native auto-advance across
// chapters (see the comment there), which can't go through a Capacitor
// plugin call the normal JS-triggered way since the whole point is to
// keep working even when the main WebView's JS is throttled (screen
// off). ChapterExtractorPlugin itself is now just a thin wrapper around
// this for the ordinary JS-triggered path (sharing a chapter link,
// jumping to a table-of-contents entry, etc).
class ChapterExtractor(private val context: Context) {
    private var readabilityJsCache: String? = null
    private var extractJsCache: String? = null

    fun extractChapter(url: String, onResult: (JSObject?, String?) -> Unit) {
        extract(url, "window.__wuxiaExtractChapter()", onResult)
    }

    fun extractToc(url: String, onResult: (JSObject?, String?) -> Unit) {
        extract(url, "window.__wuxiaExtractToc()", onResult)
    }

    private fun loadAsset(name: String): String =
        context.assets.open(name).bufferedReader(Charsets.UTF_8).use { it.readText() }

    @SuppressLint("SetJavaScriptEnabled")
    private fun extract(url: String, entryPointExpr: String, onResult: (JSObject?, String?) -> Unit) {
        val readabilityJs = readabilityJsCache ?: loadAsset("readability.js").also { readabilityJsCache = it }
        val extractJs = extractJsCache ?: loadAsset("extract.js").also { extractJsCache = it }
        // One single evaluateJavascript call: readability.js and
        // extract.js's top-level `const`/class declarations are then
        // guaranteed to share a lexical scope with the final expression
        // that invokes them, and that final expression's value becomes
        // the JSON this call resolves with.
        val script = "$readabilityJs\n;$extractJs\n;($entryPointExpr);"

        val mainHandler = Handler(Looper.getMainLooper())
        mainHandler.post {
            // Built with the application context and never attached to any
            // View hierarchy -- previously this attached a 1x1/GONE WebView
            // to the Activity's own content view, which worked fine on
            // screen but broke auto-advance (fetching the next chapter)
            // with the screen off: Chromium treats every WebView hosted in
            // a window as "hidden"/backgrounded the moment that window
            // itself stops being visible (screen off), independent of any
            // app-level wake lock or foreground service, and throttles or
            // stalls its JS/navigation accordingly. A WebView that was
            // never tied to the Activity's window in the first place isn't
            // subject to that: there's no window-visibility change for
            // Chromium to react to.
            val webView = WebView(context.applicationContext)
            // Never added to a parent, so nothing ever triggers a
            // measure/layout pass on it; lay it out manually so it has a
            // valid (if tiny) size rather than 0x0, matching the harmless
            // 1x1 size the previous attached version had.
            webView.measure(1, 1)
            webView.layout(0, 0, 1, 1)

            var finished = false
            fun cleanup() {
                mainHandler.post {
                    webView.destroy()
                }
            }

            val stableRunnable = Runnable {
                if (finished) return@Runnable
                finished = true
                webView.evaluateJavascript(script) { rawResult ->
                    mainHandler.post {
                        cleanup()
                        if (rawResult == null || rawResult == "null") {
                            Log.w(LOG_TAG, "LOAD_FAIL $url (no data)")
                            onResult(null, "Extraction returned no data")
                            return@post
                        }
                        try {
                            val result = JSObject(rawResult)
                            Log.i(LOG_TAG, "LOAD_OK $url")
                            onResult(result, null)
                        } catch (e: Exception) {
                            Log.w(LOG_TAG, "LOAD_FAIL $url (parse error: ${e.message})")
                            onResult(null, "Failed to parse extraction result: ${e.message}")
                        }
                    }
                }
            }
            val timeoutRunnable = Runnable {
                if (finished) return@Runnable
                finished = true
                cleanup()
                Log.w(LOG_TAG, "LOAD_FAIL $url (timed out)")
                onResult(null, "Timed out loading the page")
            }

            webView.settings.javaScriptEnabled = true
            webView.settings.domStorageEnabled = true
            webView.settings.userAgentString = MOBILE_CHROME_UA
            webView.settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            CookieManager.getInstance().setAcceptCookie(true)
            CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)

            webView.webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, loadedUrl: String?) {
                    super.onPageFinished(view, loadedUrl)
                    // Cloudflare-style interstitials load once, solve
                    // their challenge, then redirect to the real page --
                    // this can fire more than once per navigation, so
                    // only extract once things have been quiet for a bit.
                    mainHandler.removeCallbacks(stableRunnable)
                    mainHandler.postDelayed(stableRunnable, STABLE_DELAY_MS)
                }

                override fun onReceivedError(
                    view: WebView?,
                    request: WebResourceRequest?,
                    error: WebResourceError?,
                ) {
                    super.onReceivedError(view, request, error)
                    if (finished || request?.isForMainFrame != true) return
                    finished = true
                    mainHandler.removeCallbacks(stableRunnable)
                    mainHandler.removeCallbacks(timeoutRunnable)
                    cleanup()
                    Log.w(LOG_TAG, "LOAD_FAIL $url (${error?.description ?: "unknown error"})")
                    onResult(null, "Failed to load the page: ${error?.description ?: "unknown error"}")
                }
            }

            mainHandler.postDelayed(timeoutRunnable, OVERALL_TIMEOUT_MS)
            Log.i(LOG_TAG, "START_LOAD $url")
            webView.loadUrl(url)
        }
    }
}
