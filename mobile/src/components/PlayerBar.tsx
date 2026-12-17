import { useEffect, useState } from "react";
import type { PlaybackState } from "../lib/tts";
import type { TtsSettings } from "../lib/storage";

const SLEEP_TIMER_OPTIONS = [
  { label: "Off", minutes: null },
  { label: "15 min", minutes: 15 },
  { label: "30 min", minutes: 30 },
  { label: "4 hours", minutes: 240 },
] as const;

interface Props {
  title: string;
  state: PlaybackState;
  settings: TtsSettings;
  voices: SpeechSynthesisVoice[];
  hasNext: boolean;
  hasPrev: boolean;
  onPlayPause: () => void;
  onSkipForward: () => void;
  onSkipBackward: () => void;
  onNextChapter: () => void;
  onPrevChapter: () => void;
  onRateChange: (rate: number) => void;
  onPitchChange: (pitch: number) => void;
  onVoiceChange: (voiceURI: string) => void;
  onWordsPerChunkChange: (wordsPerChunk: number) => void;
  sleepTimerEndsAt: number | null;
  onSleepTimerChange: (minutes: number | null) => void;
  onKeepScreenOnChange: (keepScreenOn: boolean) => void;
}

function formatRemaining(ms: number): string {
  const totalMinutes = Math.max(1, Math.round(ms / 60000));
  if (totalMinutes < 60) return `${totalMinutes}m left`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours}h left` : `${hours}h ${minutes}m left`;
}

export function PlayerBar({
  title,
  state,
  settings,
  voices,
  hasNext,
  hasPrev,
  onPlayPause,
  onSkipForward,
  onSkipBackward,
  onNextChapter,
  onPrevChapter,
  onRateChange,
  onPitchChange,
  onVoiceChange,
  onWordsPerChunkChange,
  sleepTimerEndsAt,
  onSleepTimerChange,
  onKeepScreenOnChange,
}: Props) {
  // Re-renders periodically just so the "Xm left" label stays roughly
  // accurate -- the actual stop is driven by Reader's own setTimeout,
  // this is display-only.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!sleepTimerEndsAt) return;
    const id = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(id);
  }, [sleepTimerEndsAt]);

  // Collapsed by default: just the title and transport controls, so the
  // bar stays short and doesn't sit over the chapter text. The sliders
  // (speed/pitch/voice/chunk size/sleep timer/keep-screen-on) are what
  // "settings" means here -- tucked behind the chevron since they're
  // adjusted far less often than play/pause/skip.
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="player-bar">
      <div className="player-top-row">
        <span className="player-title">{title}</span>
        <button
          type="button"
          className="player-expand-toggle"
          onClick={() => setExpanded((e) => !e)}
          aria-label={expanded ? "Hide player settings" : "Show player settings"}
          aria-expanded={expanded}
        >
          {expanded ? "⌄" : "⌃"}
        </button>
      </div>
      <div className="player-transport">
        <button
          type="button"
          onClick={onPrevChapter}
          disabled={!hasPrev}
          aria-label="Previous chapter"
          title="Previous chapter"
        >
          ⏮
        </button>
        <button type="button" onClick={onSkipBackward} aria-label="Back one paragraph" title="Back">
          ◀
        </button>
        <button
          type="button"
          className="play-pause"
          onClick={onPlayPause}
          aria-label={state === "playing" ? "Pause" : "Play"}
        >
          {state === "playing" ? "⏸" : "▶"}
        </button>
        <button
          type="button"
          onClick={onSkipForward}
          aria-label="Forward one paragraph"
          title="Forward"
        >
          ▶▶
        </button>
        <button
          type="button"
          onClick={onNextChapter}
          disabled={!hasNext}
          aria-label="Next chapter"
          title="Next chapter"
        >
          ⏭
        </button>
      </div>

      {expanded && (
      <div className="player-sliders">
        <label>
          Speed <span>{settings.rate.toFixed(2)}x</span>
          <input
            type="range"
            min={0.5}
            max={10}
            step={0.05}
            value={settings.rate}
            onChange={(e) => onRateChange(Number(e.target.value))}
          />
        </label>
        <label>
          Pitch <span>{settings.pitch.toFixed(2)}</span>
          <input
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={settings.pitch}
            onChange={(e) => onPitchChange(Number(e.target.value))}
          />
        </label>
        <label>
          Voice
          <select
            value={settings.voiceURI ?? ""}
            onChange={(e) => onVoiceChange(e.target.value)}
          >
            <option value="">Default</option>
            {voices.map((v) => (
              <option key={v.voiceURI} value={v.voiceURI}>
                {v.name} ({v.lang})
              </option>
            ))}
          </select>
        </label>
        <label>
          Words/chunk <span>{settings.wordsPerChunk}</span>
          <input
            type="range"
            min={1}
            max={150}
            step={1}
            value={settings.wordsPerChunk}
            onChange={(e) => onWordsPerChunkChange(Number(e.target.value))}
          />
        </label>
        <label>
          Sleep timer{" "}
          <span>{sleepTimerEndsAt ? formatRemaining(sleepTimerEndsAt - now) : "Off"}</span>
          <select
            value=""
            onChange={(e) => {
              if (!e.target.value) return;
              onSleepTimerChange(e.target.value === "off" ? null : Number(e.target.value));
            }}
          >
            <option value="" disabled>
              Set…
            </option>
            {SLEEP_TIMER_OPTIONS.map((opt) => (
              <option key={opt.label} value={opt.minutes === null ? "off" : opt.minutes}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label className="keep-screen-on">
          <input
            type="checkbox"
            checked={settings.keepScreenOn}
            onChange={(e) => onKeepScreenOnChange(e.target.checked)}
          />
          Keep screen on while playing
        </label>
      </div>
      )}
    </div>
  );
}
