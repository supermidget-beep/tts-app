import { useEffect, useState } from "react";
import type { PlaybackState } from "../lib/tts";
import type { NightLightMode, TtsSettings } from "../lib/storage";
import { useTtsSettings } from "../lib/useTtsSettings";
import { Stepper } from "./Stepper";
import {
  ChevronUpIcon,
  ForwardIcon,
  NextChapterIcon,
  PauseIcon,
  PlayIcon,
  PrevChapterIcon,
  RewindIcon,
} from "./Icons";

const SLEEP_TIMER_OPTIONS = [
  { label: "Off", minutes: null },
  { label: "15 min", minutes: 15 },
  { label: "30 min", minutes: 30 },
  { label: "4 hours", minutes: 240 },
] as const;

interface Props {
  title: string;
  state: PlaybackState;
  // How far through the chapter the highlight is, 0 to 1.
  progress: number;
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
  progress,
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
  const { update } = useTtsSettings();
  // Re-renders periodically just so the "Xm left" label stays roughly
  // accurate -- the actual stop is driven by Reader's own setTimeout,
  // this is display-only.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!sleepTimerEndsAt) return;
    const id = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(id);
  }, [sleepTimerEndsAt]);

  // Collapsed by default so the bar stays short and doesn't sit over the
  // chapter text; the settings below are adjusted far less often than
  // play/pause/skip.
  const [expanded, setExpanded] = useState(false);
  const playing = state === "playing";

  return (
    <div className={playing ? "player-bar playing" : "player-bar"}>
      <div className="player-progress" aria-hidden="true">
        <i style={{ transform: `scaleX(${Math.min(1, Math.max(0, progress))})` }} />
      </div>
      <div className="player-top-row">
        <span className="eq" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="player-title">{title}</span>
        <button
          type="button"
          className={expanded ? "player-expand-toggle open" : "player-expand-toggle"}
          onClick={() => setExpanded((e) => !e)}
          aria-label={expanded ? "Hide player settings" : "Show player settings"}
          aria-expanded={expanded}
        >
          <ChevronUpIcon />
        </button>
      </div>
      <div className="player-transport">
        <button
          type="button"
          className="t-btn"
          onClick={onPrevChapter}
          disabled={!hasPrev}
          aria-label="Previous chapter"
        >
          <PrevChapterIcon />
        </button>
        <button
          type="button"
          className="t-btn"
          onClick={onSkipBackward}
          aria-label="Back one paragraph"
        >
          <RewindIcon />
        </button>
        <button
          type="button"
          className="play-pause"
          onClick={onPlayPause}
          aria-label={playing ? "Pause" : "Play"}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button
          type="button"
          className="t-btn"
          onClick={onSkipForward}
          aria-label="Forward one paragraph"
        >
          <ForwardIcon />
        </button>
        <button
          type="button"
          className="t-btn"
          onClick={onNextChapter}
          disabled={!hasNext}
          aria-label="Next chapter"
        >
          <NextChapterIcon />
        </button>
      </div>

      <div className={expanded ? "collapse open" : "collapse"} inert={!expanded}>
        <div className="collapse-inner">
          <div className="player-sliders">
            <Stepper
              id="player-speed"
              label="Speed"
              value={settings.rate}
              min={0.5}
              max={10}
              onChange={onRateChange}
            />
            <Stepper
              id="player-pitch"
              label="Pitch"
              value={settings.pitch}
              min={0.1}
              max={2}
              onChange={onPitchChange}
            />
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
              <span className="row-label">
                Words per chunk <span>{settings.wordsPerChunk}</span>
              </span>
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
              <span className="row-label">
                Sleep timer{" "}
                <span>{sleepTimerEndsAt ? formatRemaining(sleepTimerEndsAt - now) : "Off"}</span>
              </span>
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
            <label>
              Night light
              <select
                value={settings.nightLight}
                onChange={(e) => update({ nightLight: e.target.value as NightLightMode })}
              >
                <option value="off">Off</option>
                <option value="on">On</option>
                <option value="auto">Auto, 8pm to 7am</option>
              </select>
            </label>
            <label className="toggle-row">
              <input
                type="checkbox"
                checked={settings.keepScreenOn}
                onChange={(e) => onKeepScreenOnChange(e.target.checked)}
              />
              Keep screen on while playing
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}
