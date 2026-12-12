import { registerPlugin } from "@capacitor/core";

interface PlaybackServicePlugin {
  start(options: { title: string; subtitle: string }): Promise<void>;
  stop(): Promise<void>;
}

// Backed by android/.../PlaybackService.kt -- a foreground service +
// wake lock that keeps this app's process (and the WebView JS driving
// chapter fetches + TTS) alive while the screen is off during active
// reading. Call start() on every chapter change while playing (it also
// refreshes the notification's title and the wake lock's timeout, not
// just the very first time), and stop() the moment playback isn't
// actively going -- see where these are called in Reader.tsx.
const PlaybackServiceNative = registerPlugin<PlaybackServicePlugin>("PlaybackService");

export function startPlaybackService(title: string, subtitle: string): Promise<void> {
  return PlaybackServiceNative.start({ title, subtitle });
}

export function stopPlaybackService(): Promise<void> {
  return PlaybackServiceNative.stop();
}
