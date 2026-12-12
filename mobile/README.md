# Wuxia Reader (native Android app)

A native Android app (built with [Capacitor](https://capacitorjs.com/)) that
solves a problem the [web app](../web) can't: some sites sit behind an
anti-bot firewall (most visibly Cloudflare's "Just a moment..." JS
challenge) that blocks a plain server-side fetch outright, from any host,
no matter the request headers. That challenge can only be solved by
something that actually runs a browser and executes JavaScript.

So this app does exactly that: when you share a chapter link, it loads the
page in a real, hidden `WebView` on your own phone (a full Chromium
engine), lets it solve whatever challenge the site throws at it exactly
like your own Chrome would, then runs
[Readability](https://github.com/mozilla/readability) plus the same
next/prev/table-of-contents link heuristics as the backend — but injected
into that loaded page's own JavaScript context instead of running on a
server. There is no backend for this app; everything happens on-device.
Reading uses Android's native `TextToSpeech` engine instead of the Web
Speech API.

If the sites you read aren't behind that kind of protection, the [web
app](../web) is simpler to install (no sideloading) — use this one when a
site specifically doesn't work there.

## How it's built

- `src/` — the same React reader UI/pattern as `web/`: a Library
  (IndexedDB-backed, same schema), a Reader with the play/pause/speed/
  pitch/voice player bar, and Settings.
- `android/` — the native shell. Custom Kotlin pieces beyond Capacitor's
  defaults:
  - `ChapterExtractorPlugin.kt` — creates a hidden `WebView`, loads a URL,
    waits for it to go quiet (a Cloudflare interstitial redirects to the
    real page after solving its own challenge, so a page can finish
    loading more than once), then injects `readability.js` +
    `extract.js` (both bundled as Android assets) and returns the result.
    The `WebView` is constructed with the application context and never
    attached to any `View` hierarchy -- it used to be attached (1x1,
    `GONE`) to the Activity's own content view, which worked fine with the
    screen on but broke auto-advance with the screen off: Chromium
    backgrounds/throttles every `WebView` hosted in a window the moment
    that window stops being visible, independent of any wake lock or
    foreground service, since there's otherwise no reason for a hidden
    page to keep doing work. A `WebView` never tied to the Activity's
    window has no window-visibility change for Chromium to react to.
  - `MainActivity.kt` / `ShareReceiverPlugin.kt` — Android's native
    "Share" sheet (`ACTION_SEND` intent-filter) instead of the Web Share
    Target API the PWA uses.
  - `NativeTtsPlugin.kt` — a wrapper over `android.speech.tts.TextToSpeech`
    (replacing an earlier dependency on `@capacitor-community/text-to-
    speech`). Submits every remaining *word* of a chapter to the engine's
    own queue in one batch (`QUEUE_ADD`), tracking progress via
    `utteranceStart`/`utteranceDone` events rather than gating each
    `speak()` call on the previous one's completion. Getting here took a
    long detour: an earlier version chunked by sentence (or even whole
    paragraphs) instead of by word, which reliably clipped words no
    matter what else was tried against it (queue strategy, chunk sizing,
    pinning every engine call to the main thread, a native trailing-
    silence utterance for a guaranteed drain signal, three different TTS
    engines, disabling audio enhancement DSP, tagging the output as
    accessibility speech via `AudioAttributes`). Chunking per word instead
    of per sentence turned out to be what actually fixed it. Each
    `speak()` call also carries a shared `KEY_PARAM_SESSION_ID` to keep
    consecutive words on the same underlying audio session, smoothing the
    gap between them.
  - `PlaybackService.kt` / `PlaybackServicePlugin.kt` — a foreground
    service + partial wake lock, started while TTS is playing and stopped
    otherwise (`src/lib/playbackService.ts`, wired up in `Reader.tsx`).
    Without this, Android suspends/throttles the app's *process* once the
    screen turns off and the device goes idle (Doze), which would stall
    chapter fetches and TTS between chunks; this is the same mechanism
    every music/podcast app uses to keep playing with the screen off. It
    does **not** survive the app being swiped away from recents — that
    destroys the Activity, and with it the WebView all of this app's
    extraction/TTS-driving logic runs in, which no foreground service can
    keep alive on its own.
  - A real gap this uncovered: a foreground service and wake lock exempt
    the app's *process* from being suspended, but not its *main WebView*
    from Chromium's own, separate throttling of a page once its window
    is no longer visible (screen off) — independent of any wake lock.
    Audio already mid-chapter keeps playing fine either way, since a
    whole chapter's remaining words are handed to the TTS engine's own
    queue in one batch up front (see `NativeTtsPlugin.kt` above), but
    *advancing to the next chapter* used to require a fresh JS-driven
    fetch when the current one ended -- exactly the kind of new work a
    throttled WebView won't reliably get to. `NativeTtsPlugin.kt` fixes
    this by handling that handoff natively instead: every `speakChunks()`
    call also carries the chapter's own next-chapter URL, and when the
    batch's last utterance finishes, native code extracts that next
    chapter itself (via `ChapterExtractor.kt`, the same window-detached,
    screen-off-proof logic `ChapterExtractorPlugin.kt` uses for
    JS-triggered extraction) and queues its speech directly, with no
    round trip through JS at all. This is the *only* auto-advance path
    now (used whether the screen is on or off, not just a fallback), with
    JS finding out afterward via a `chapterAdvanced` event to sync its
    own UI/history/storage state. One trade-off: live per-word
    highlighting only tracks chunks a `speakChunks()` call from JS itself
    queued, so it resets to the chapter's start across a native-driven
    advance rather than following every word -- cosmetic only, not a
    playback gap. This is what the `screen-off-emulator-test` CI job (see
    "Getting the app onto your phone" below) exists to verify end to end.
  - `PlaybackServicePlugin.kt` also has `setKeepScreenOn()`, which
    sets/clears `WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON` in
    lockstep with `TtsSettings.keepScreenOn` (default **on**) and the
    playing/not-playing state, driven from `Reader.tsx`. It's a "Keep
    screen on while playing" checkbox in the player bar, not an automatic
    fallback — on a device where the native auto-advance above still
    isn't enough for some reason, leaving it on keeps the screen awake
    (and thus unthrottled by anything, belt-and-suspenders) for as long
    as TTS is actually playing, turning off once it stops (paused,
    manually stopped, or the sleep timer firing).

## Getting the app onto your phone

This can't be built from a general dev sandbox that lacks the Android SDK
(`dl.google.com`, where it's downloaded from, is blocked in a lot of
network-restricted environments) — it's built by
[`.github/workflows/build-android.yml`](../.github/workflows/build-android.yml)
on GitHub's own runners instead, which produces a downloadable **debug**
APK (not signed for release/Play Store — fine for installing directly on
your own phone). The same workflow also runs a `screen-off-emulator-test`
job (Linux runner + KVM — GitHub's hosted macOS runners can't do nested
virtualization at all, so a real hardware-accelerated emulator only
works on Linux here) that boots an emulator, shares a tiny fixture
chapter into the app, turns the emulated screen off, and polls
`adb logcat` for evidence that auto-advance fetched and extracted the
next chapter anyway -- an automated, passing check (as of this writing)
for the screen-off behavior described in
`PlaybackService.kt`/`ChapterExtractorPlugin.kt` above, so that doesn't
have to be verified by hand on a real phone every time.

1. In this repo on GitHub, go to **Actions → Build Android APK** and open
   the latest successful run (it runs automatically on every push that
   touches `mobile/`, or trigger it manually with **Run workflow**).
2. Under **Artifacts**, download `wuxia-reader-debug-apk` (a zip
   containing `app-debug.apk`). You need to be signed in to GitHub to
   download workflow artifacts.
3. Transfer the `.apk` to your phone (e.g. via a cloud drive, or just open
   the GitHub Actions page in Chrome *on* your phone and download it
   there directly).
4. Tap the downloaded `.apk` file to install it. Android will prompt to
   allow installing from this source ("Install unknown apps") the first
   time — allow it for whichever app you used to open the file (Files,
   Chrome, etc). This is expected and normal for any app not from the
   Play Store.
5. Open **Wuxia Reader**, then in Chrome, open a chapter, tap **Share**,
   and choose **Wuxia Reader**.

Since it's a debug build, re-installing a newer APK over an older one
works fine (same debug signing key every build); you don't need to
uninstall first.

## Running/building locally

Only possible somewhere with the Android SDK installed (Android Studio
handles this automatically). Won't work in this dev sandbox.

```bash
npm install
npm run build --workspace mobile
cd mobile && npx cap sync android
cd android && ./gradlew assembleDebug
# APK: android/app/build/outputs/apk/debug/app-debug.apk
```

Or open `mobile/android/` directly in Android Studio for a normal
edit/run/debug loop on an emulator or physical device.

## Known limitations

- No custom app icon yet (Capacitor's default placeholder icon/splash
  screen).
- A hidden `WebView` still has to fully load each page (including
  waiting out a challenge's own delay, typically a few seconds), so
  opening a chapter is slower than the backend-fetch approach when a site
  *isn't* protected.
- Live per-word highlighting (the current chunk's text) only tracks
  chunks a `speakChunks()` call from the app's own JS actually queued --
  see `NativeTtsPlugin.kt` above. Across a chapter that native code
  auto-advanced to on its own, highlighting resets to that chapter's
  start rather than following along word by word, until the next time
  playback is paused, skipped, or jumped. The chapter and audio
  themselves are always correct either way; this is cosmetic only.
- Pausing playback can't resume mid-sentence — it resumes from the start
  of the current chunk (a word or small group of words, configurable from
  the player bar), the same granularity as the web app.
- Auto-advance with the screen genuinely off/locked is handled natively
  (see `NativeTtsPlugin.kt` above) and covered by the
  `screen-off-emulator-test` CI job, but that's one emulator/Android
  version, not every real device out in the wild. An earlier version of
  that CI job could pass without genuinely testing this at all -- its
  fixture chapter was short enough that auto-advance could race ahead of
  the "turn the screen off" step entirely and finish first; the job now
  writes a marker right before turning the screen off and requires the
  next chapter's fetch to show up strictly after it in the log, which
  can't pass on that race. "Keep screen on while playing" in the player
  bar (on by default) is there in case a given device still struggles
  with the native path above for some reason — turning it on suppresses
  the screen's own auto-timeout for as long as TTS is actually playing
  (see the `setKeepScreenOn()` note on
  `PlaybackService.kt`/`PlaybackServicePlugin.kt` above), so the screen
  stays on (not truly off) rather than risk stalling; turning it off lets
  the screen sleep normally and relies entirely on the native path.
  Manually pressing the phone's power button to lock it still turns the
  screen off regardless of this setting, and auto-advance may not
  survive that. Either way, this only lasts as long as the app itself is
  open (not swiped away from recents).
- The sleep timer (player bar) counts down in real wall-clock time once
  set, independent of pausing/resuming in between, and stops TTS
  (`TtsController.stop()`) when it fires — the screen is then free to
  turn off normally.
