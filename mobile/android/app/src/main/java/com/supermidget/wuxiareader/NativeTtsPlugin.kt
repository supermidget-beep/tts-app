package com.supermidget.wuxiareader

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.util.Log
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

private const val LOG_TAG = "WuxiaExtract"
private const val DEFAULT_WORDS_PER_CHUNK = 5

// A wrapper around android.speech.tts.TextToSpeech. After nine other
// fixes (queue strategy, chunk sizing at both the sentence and near-
// paragraph level, main-thread pinning, a native trailing-silence
// utterance, batching a whole chapter into one native queue, playback
// rate, three different TTS engines, and AudioAttributes tagging) all
// clipped words identically, chunking text per WORD instead of per
// sentence/paragraph (see splitIntoChunks() in tts.ts) turned out to be
// what actually fixed it -- every remaining word of the chapter is
// submitted to the engine's own queue in a single batch (speakChunks()
// below), all via QUEUE_ADD, with no JS round-trip between any of them.
// JS finds out what's currently playing via onStart/onDone events
// (notifyListeners below) instead of gating the next speak() call on
// anything.
//
// One-word utterances are choppier than sentence-level ones by nature
// (no cross-word prosody), so every speak() call also carries a single,
// constant audio session id (audioSessionId below) via
// KEY_PARAM_SESSION_ID, hinting the engine to keep reusing the same
// underlying audio session/AudioTrack across consecutive words instead
// of tearing one down and standing up a fresh one for every single word
// -- aimed at tightening the gap between words without giving up the
// per-word chunking that fixed the clipping.
//
// Auto-advancing to the next chapter used to be entirely JS's job:
// TtsController (tts.ts) would notice the last queued chunk finishing
// and call fetchChapter() + speakChunks() again from Reader.tsx. That
// breaks with the screen genuinely off: Chromium throttles/freezes the
// *main* WebView's JS once its window is no longer visible (independent
// of any wake lock or foreground service -- the same mechanism that
// motivated ChapterExtractorPlugin's own window-detached WebView, which
// doesn't have this problem because it's never attached to any window
// in the first place), so the JS callback that would fetch the next
// chapter and keep speech going just doesn't run. Audio already
// mid-chapter keeps going fine either way -- the whole chapter's chunks
// were already handed to the engine's own queue in one batch -- but the
// chapter boundary itself needs *new* work (a fetch, a parse) that JS
// can no longer be relied on to do promptly.
//
// So that boundary is now handled natively instead, in maybeAutoAdvance()
// below: every speakChunks() call also carries the chapter's own nextUrl
// and the user's wordsPerChunk setting, and when the batch's last
// utterance finishes, this class extracts that next chapter itself
// (via ChapterExtractor, the same window-detached, screen-off-proof
// logic ChapterExtractorPlugin uses) and queues its chunks directly --
// no round trip through JS at all. This runs the same way whether the
// screen is on or off, so it's the only path now; JS finds out about it
// after the fact via the chapterAdvanced event, to update its own
// UI/history/storage state, and via playbackEnded once there's truly no
// next chapter to advance to.
//
// That extraction used to only ever start once the current chapter's
// very last utterance finished, which meant a real (if usually short)
// gap in audio every single chapter boundary while the next chapter got
// fetched and parsed. prefetchNext() now starts that same extraction as
// soon as the next chapter's url is known at all -- right when the
// current one starts, not when it ends -- so by the time
// maybeAutoAdvance() actually needs it, it's normally already sitting in
// prefetchResult and can be used immediately with no wait. A prefetch
// that hasn't finished yet (a short chapter, a slow fetch, or the first
// chapter of a session) just falls back to fetching fresh, exactly as
// before.
//
// Chunks queued by a native auto-advance get their own ids, generated
// here; chapterAdvanced carries them (chunkIds) so JS can keep
// highlighting in step with them exactly as it does for chunks it
// queued itself.
@CapacitorPlugin(name = "NativeTts")
class NativeTtsPlugin : Plugin() {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var tts: TextToSpeech? = null
    private var ready = false
    private val pendingInitCalls = mutableListOf<() -> Unit>()
    private var sortedVoices: List<Voice> = emptyList()
    private var audioSessionId = AudioManager.AUDIO_SESSION_ID_GENERATE

    private val extractor by lazy { ChapterExtractor(context) }
    private var nativeIdCounter = 0

    // State from the most recent speakChunks() call, reused by
    // maybeAutoAdvance() so a native-queued chapter keeps the same
    // voice/rate/pitch/chunk-size the user had set.
    private var lastRate = 1.0f
    private var lastPitch = 1.0f
    private var lastVoiceIndex = -1
    private var lastWordsPerChunk = DEFAULT_WORDS_PER_CHUNK

    // The id of the last utterance in the currently-queued batch (JS- or
    // native-originated) -- onDone() checks against this to know when a
    // whole chapter's worth of speech has actually finished, as opposed
    // to just one chunk of it.
    private var lastUtteranceId: String? = null
    // The next chapter to fetch once lastUtteranceId's onDone fires, or
    // null if there isn't one (set from each speakChunks() call and from
    // each successful auto-advance's own result).
    private var pendingNextUrl: String? = null
    // Bumped by every stop()/speakChunks() call, and captured at the
    // start of each auto-advance's extraction; the result is discarded
    // if this has moved on by the time it comes back (the user paused,
    // skipped, jumped, or changed a setting in the meantime), so a slow
    // or stale extraction can't resurrect itself over newer playback.
    private var generation = 0

    // A chapter fetched ahead of time, while the current one is still
    // playing, so the real advance at end-of-chapter can skip the fetch
    // entirely instead of paying for it right when audio needs to keep
    // going. Kicked off by prefetchNext() as soon as pendingNextUrl is
    // set to a fresh value -- from speakChunks() (the moment a chapter
    // starts) and from a successful advance's own result (the moment the
    // chapter after that one becomes known) -- rather than waiting for
    // the current chapter to actually finish. Chapter extraction (a
    // detached WebView) and TTS playback (the speech engine's own queue)
    // are independent subsystems, so this runs fully in parallel with
    // whatever's currently being spoken; a multi-minute chapter gives a
    // few-second extraction a huge head start. Only one url is ever
    // tracked at a time, since pendingNextUrl only ever points at the one
    // chapter directly after whatever's playing.
    private var prefetchUrl: String? = null
    private var prefetchResult: JSObject? = null

    override fun load() {
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        audioSessionId = audioManager?.generateAudioSessionId() ?: AudioManager.AUDIO_SESSION_ID_GENERATE
        mainHandler.post {
            tts = TextToSpeech(context) { status ->
                mainHandler.post {
                    ready = status == TextToSpeech.SUCCESS
                    if (ready) {
                        sortedVoices = (tts?.voices ?: emptySet()).sortedBy { it.name }
                        // Untested until now: every previous fix here left
                        // the engine on its default AudioAttributes, which
                        // android.speech.tts.TextToSpeech treats like
                        // generic media playback. Android's own "Select to
                        // Speak" (which reads this same device cleanly) is
                        // an accessibility service and can reasonably be
                        // assumed to tag its output as accessibility
                        // speech, which the OS audio HAL can legitimately
                        // give different stream setup/teardown handling
                        // than plain media -- a real, previously-untried
                        // lever for exactly the per-utterance clipping
                        // seen here, independent of queue strategy, chunk
                        // size, threading, or which engine is doing the
                        // synthesizing (all four of which are now ruled
                        // out).
                        tts?.setAudioAttributes(
                            AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build(),
                        )
                        tts?.setOnUtteranceProgressListener(
                            object : UtteranceProgressListener() {
                                override fun onStart(utteranceId: String?) {
                                    emit("utteranceStart", utteranceId) { }
                                }

                                override fun onDone(utteranceId: String?) {
                                    emit("utteranceDone", utteranceId) { }
                                    if (utteranceId != null) {
                                        mainHandler.post {
                                            // Logged unconditionally (not just on a
                                            // match) so a duplicate/delayed onDone for
                                            // an id that's since been superseded shows
                                            // up in logcat as exactly that, instead of
                                            // silently doing nothing -- see the
                                            // mystery-second-extraction investigation
                                            // this was added for.
                                            Log.i(LOG_TAG, "ON_DONE $utteranceId (lastUtteranceId=$lastUtteranceId, pendingNextUrl=$pendingNextUrl, generation=$generation)")
                                            if (utteranceId == lastUtteranceId) maybeAutoAdvance()
                                        }
                                    }
                                }

                                @Deprecated("Deprecated in Java")
                                override fun onError(utteranceId: String?) {
                                    emit("utteranceError", utteranceId) { it.put("message", "Speech error") }
                                }

                                override fun onError(utteranceId: String?, errorCode: Int) {
                                    emit("utteranceError", utteranceId) { it.put("message", "Speech error ($errorCode)") }
                                }
                            },
                        )
                    }
                    val pending = pendingInitCalls.toList()
                    pendingInitCalls.clear()
                    pending.forEach { it() }
                }
            }
        }
    }

    private fun emit(event: String, utteranceId: String?, extra: (JSObject) -> Unit) {
        val id = utteranceId ?: return
        mainHandler.post {
            val data = JSObject()
            data.put("id", id)
            extra(data)
            notifyListeners(event, data)
        }
    }

    private fun whenReady(action: () -> Unit) {
        mainHandler.post {
            if (ready) action() else pendingInitCalls.add(action)
        }
    }

    private fun nextNativeId(): String {
        nativeIdCounter += 1
        return "native-${System.currentTimeMillis()}-$nativeIdCounter"
    }

    // Submits every chunk to the engine's queue (always QUEUE_ADD -- see
    // speakChunks() below for why) and returns whether all of them were
    // accepted. Shared by speakChunks() (JS-originated) and
    // maybeAutoAdvance() (native-originated) so both go through the
    // exact same engine setup/queueing logic.
    private fun queueChunks(chunks: List<Pair<String, String>>, rate: Float, pitch: Float, voiceIndex: Int): Boolean {
        val engine = tts ?: return false
        engine.setSpeechRate(rate)
        engine.setPitch(pitch)
        if (voiceIndex in sortedVoices.indices) {
            engine.setVoice(sortedVoices[voiceIndex])
        }
        val params = Bundle()
        if (audioSessionId != AudioManager.AUDIO_SESSION_ID_GENERATE) {
            params.putInt(TextToSpeech.Engine.KEY_PARAM_SESSION_ID, audioSessionId)
        }
        for ((id, text) in chunks) {
            val result = engine.speak(text, TextToSpeech.QUEUE_ADD, params, id)
            if (result != TextToSpeech.SUCCESS) return false
        }
        return true
    }

    // Ported from splitIntoChunks() in tts.ts, so a natively-extracted
    // chapter gets chunked exactly the same way a JS-extracted one does --
    // JS relies on that to map this chapter's chunk ids (sent with
    // chapterAdvanced) onto its own chunk list for highlighting. Java's
    // plain \s is ASCII-only, so the class below spells out JS's \s
    // instead; otherwise a non-breaking space (common in scraped novel
    // text) splits words in JS but not here and the counts disagree.
    private val whitespace = Regex("[\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+")

    private fun splitIntoChunks(paragraphs: List<String>, wordsPerChunk: Int): List<String> {
        val chunks = mutableListOf<String>()
        for (paragraph in paragraphs) {
            val words = paragraph.split(whitespace).filter { it.isNotEmpty() }
            var i = 0
            while (i < words.size) {
                chunks.add(words.subList(i, minOf(i + wordsPerChunk, words.size)).joinToString(" "))
                i += wordsPerChunk
            }
        }
        return chunks
    }

    // Starts fetching `url` in the background right away, as soon as
    // it's known to be next -- not gated on any TTS event -- so it's
    // normally already done well before maybeAutoAdvance() actually
    // needs it. A no-op if this url is already the one being (or having
    // been) prefetched, so repeated calls with the same pendingNextUrl
    // (e.g. a setting change mid-chapter) don't restart the fetch.
    private fun prefetchNext(url: String?) {
        if (url == null || url == prefetchUrl) return
        prefetchUrl = url
        prefetchResult = null
        val myGeneration = generation
        Log.i(LOG_TAG, "PREFETCH_START url=$url generation=$myGeneration")
        extractor.extractChapter(url) { result, _ ->
            mainHandler.post {
                // Same staleness guard as maybeAutoAdvance's own
                // extraction: drop a prefetch that's no longer wanted
                // (superseded by a newer one, or playback moved on)
                // instead of caching it.
                if (myGeneration != generation || prefetchUrl != url) return@post
                prefetchResult = result
                Log.i(LOG_TAG, "PREFETCH_READY url=$url hit=${result != null}")
            }
        }
    }

    // Shared by both of maybeAutoAdvance()'s paths -- a prefetch cache
    // hit (synchronous, near-instant) and a fresh extraction (the
    // fallback for a prefetch miss, or the async completion of one) --
    // so queuing the next chapter's speech and notifying JS happens
    // identically either way.
    private fun applyAdvance(url: String, result: JSObject?, error: String?) {
        try {
            if (result == null) {
                val data = JSObject()
                data.put("message", error ?: "Failed to load the next chapter")
                notifyListeners("autoAdvanceError", data)
                return
            }
            val paragraphsJson = result.getJSONArray("paragraphs")
            val paragraphs = (0 until paragraphsJson.length()).map { paragraphsJson.getString(it) }
            val chunkTexts = splitIntoChunks(paragraphs, lastWordsPerChunk)
            if (chunkTexts.isEmpty()) {
                val data = JSObject()
                data.put("message", "The next chapter had no readable text")
                notifyListeners("autoAdvanceError", data)
                return
            }
            val chunks = chunkTexts.map { nextNativeId() to it }
            if (!queueChunks(chunks, lastRate, lastPitch, lastVoiceIndex)) {
                val data = JSObject()
                data.put("message", "Failed to queue speech for the next chapter")
                notifyListeners("autoAdvanceError", data)
                return
            }
            pendingNextUrl = result.getString("nextUrl")
            lastUtteranceId = chunks.last().first
            Log.i(LOG_TAG, "AUTO_ADVANCED url=$url newPendingNextUrl=$pendingNextUrl newLastUtteranceId=$lastUtteranceId")
            // Lets JS map this chapter's utteranceStart/utteranceDone
            // events back to its own chunks, so highlighting keeps
            // following along after an auto-advance instead of sitting
            // on the first paragraph for the whole chapter.
            val chunkIds = JSArray()
            chunks.forEach { chunkIds.put(it.first) }
            result.put("chunkIds", chunkIds)
            notifyListeners("chapterAdvanced", result)
            prefetchNext(pendingNextUrl)
        } catch (e: Throwable) {
            Log.w(LOG_TAG, "Native auto-advance failed: ${e.message}")
            val data = JSObject()
            data.put("message", "Failed to process the next chapter: ${e.message}")
            notifyListeners("autoAdvanceError", data)
        }
    }

    // Called when the last utterance of the current batch finishes --
    // see the class comment for why this lives here instead of JS. Not
    // wrapped in speakChunks' own PluginCall; this isn't a response to
    // any single JS call, it can fire well after the call that started
    // the chapter it's finishing already resolved.
    private fun maybeAutoAdvance() {
        val url = pendingNextUrl
        Log.i(LOG_TAG, "MAYBE_AUTO_ADVANCE pendingNextUrl=$url generation=$generation prefetchUrl=$prefetchUrl prefetchHit=${prefetchResult != null}")
        if (url == null) {
            notifyListeners("playbackEnded", JSObject())
            return
        }
        pendingNextUrl = null
        if (prefetchUrl == url && prefetchResult != null) {
            // The common case: the lookahead fetch already finished
            // while this chapter was still playing, so the next
            // chapter's audio can start with no network/extraction wait
            // at all.
            val cached = prefetchResult
            prefetchUrl = null
            prefetchResult = null
            applyAdvance(url, cached, null)
            return
        }
        // Fallback: the prefetch hasn't finished yet (a short chapter, a
        // slow fetch, or the very first chapter of a session, which has
        // no lookahead to have started from). Same extraction call as
        // before prefetching existed, just not the common path anymore.
        val myGeneration = generation
        extractor.extractChapter(url) { result, error ->
            mainHandler.post {
                // Stale: the user paused/skipped/jumped/stopped (or a
                // newer speakChunks() call superseded this) while the
                // extraction was in flight. Dropping it here, rather than
                // queueing speech or firing an event for a chapter the
                // app has already moved on from, is exactly what
                // `generation` exists for.
                if (myGeneration != generation) {
                    Log.i(LOG_TAG, "AUTO_ADVANCE_STALE url=$url myGeneration=$myGeneration generation=$generation")
                    return@post
                }
                applyAdvance(url, result, error)
            }
        }
    }

    @PluginMethod
    fun speakChunks(call: PluginCall) {
        val chunksArray = call.getArray("chunks")
        if (chunksArray == null || chunksArray.length() == 0) {
            call.reject("Missing 'chunks'")
            return
        }
        // PluginCall.getFloat/getInt return the boxed Java types (Float,
        // Integer) with no non-null annotation, so Kotlin sees them as
        // nullable even with a default supplied -- the "?:" here is just
        // satisfying that static type, since the Java side never actually
        // returns null once a default is given.
        val rate = call.getFloat("rate", 1.0f) ?: 1.0f
        val pitch = call.getFloat("pitch", 1.0f) ?: 1.0f
        val voiceIndex = call.getInt("voice", -1) ?: -1
        val nextUrl = call.getString("nextUrl")
        val wordsPerChunk = call.getInt("wordsPerChunk", DEFAULT_WORDS_PER_CHUNK) ?: DEFAULT_WORDS_PER_CHUNK

        val parsed = (0 until chunksArray.length()).map { i ->
            val obj = chunksArray.getJSONObject(i)
            obj.getString("id") to obj.getString("text")
        }

        whenReady {
            // A fresh batch always supersedes whatever auto-advance
            // chain might still be in flight from a previous one (see
            // maybeAutoAdvance's generation check).
            generation += 1
            lastRate = rate
            lastPitch = pitch
            lastVoiceIndex = voiceIndex
            lastWordsPerChunk = wordsPerChunk
            pendingNextUrl = nextUrl
            lastUtteranceId = parsed.lastOrNull()?.first
            Log.i(LOG_TAG, "SPEAK_CHUNKS generation=$generation pendingNextUrl=$pendingNextUrl lastUtteranceId=$lastUtteranceId chunkCount=${parsed.size}")
            // Start looking ahead to the chapter after this one
            // immediately, rather than waiting for this one to finish --
            // see prefetchNext()'s own comment.
            prefetchNext(pendingNextUrl)
            if (queueChunks(parsed, rate, pitch, voiceIndex)) call.resolve() else call.reject("Failed to queue speech")
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        mainHandler.post {
            generation += 1
            pendingNextUrl = null
            prefetchUrl = null
            prefetchResult = null
            Log.i(LOG_TAG, "STOP generation=$generation")
            tts?.stop()
            call.resolve()
        }
    }

    @PluginMethod
    fun getVoices(call: PluginCall) {
        whenReady {
            val voices = JSArray()
            sortedVoices.forEach { voice ->
                val locale = voice.locale
                val obj = JSObject()
                obj.put("voiceURI", voice.name)
                obj.put("name", "${locale.displayLanguage} ${locale.displayCountry}".trim())
                obj.put("lang", locale.toLanguageTag())
                obj.put("localService", !voice.isNetworkConnectionRequired)
                obj.put("default", false)
                voices.put(obj)
            }
            val result = JSObject()
            result.put("voices", voices)
            call.resolve(result)
        }
    }

    @PluginMethod
    fun openInstall(call: PluginCall) {
        mainHandler.post {
            try {
                val intent = Intent().apply {
                    action = TextToSpeech.Engine.ACTION_CHECK_TTS_DATA
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
                }
                if (context.packageManager.resolveActivity(intent, 0) != null) {
                    context.startActivity(intent)
                }
                call.resolve()
            } catch (e: Exception) {
                call.reject("Failed to open voice install screen: ${e.message}")
            }
        }
    }

    override fun handleOnDestroy() {
        tts?.stop()
        tts?.shutdown()
        super.handleOnDestroy()
    }
}
