import { registerPlugin } from "@capacitor/core";

interface PlaybackServicePlugin {
  start(options: { title: string; subtitle: string }): Promise<void>;
  stop(): Promise<void>;
  setKeepScreenOn(options: { enabled: boolean }): Promise<void>;
}

// Backed by android/.../PlaybackService.kt + PlaybackServicePlugin.kt --
// a foreground service + wake lock that keeps this app's process (and
// the WebView JS driving chapter fetches + TTS) alive while the screen
// is off during active reading. Call start() on every chapter change
// while playing (it also refreshes the notification's title and the
// wake lock's timeout, not just the very first time), and stop() the
// moment playback isn't actively going -- see where these are called in
// Reader.tsx.
//
// In practice this alone wasn't enough to keep fetching the next
// chapter reliable with the screen truly off, for reasons that weren't
// fully pinned down even after also detaching ChapterExtractorPlugin's
// WebView from the Activity's window. setKeepScreenOn(true) is the
// fallback: called alongside start() (screen stays on only while TTS is
// actually playing) and cleared alongside stop(), it sidesteps the
// whole question by never letting the screen turn off in the first
// place while reading is active.
const PlaybackServiceNative = registerPlugin<PlaybackServicePlugin>("PlaybackService");

export function startPlaybackService(title: string, subtitle: string): Promise<void> {
  return PlaybackServiceNative.start({ title, subtitle });
}

export function stopPlaybackService(): Promise<void> {
  return PlaybackServiceNative.stop();
}

export function setKeepScreenOn(enabled: boolean): Promise<void> {
  return PlaybackServiceNative.setKeepScreenOn({ enabled });
}
