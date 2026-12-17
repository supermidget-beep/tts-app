import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getVoices, openVoiceInstall, type SpeechSynthesisVoice } from "../lib/tts";
import { useTtsSettings } from "../lib/useTtsSettings";
import type { NightLightMode } from "../lib/storage";
import { Stepper } from "../components/Stepper";
import { BackIcon } from "../components/Icons";

export function Settings() {
  const navigate = useNavigate();
  const { settings, update, loaded } = useTtsSettings();
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    getVoices().then(setVoices);
  }, []);

  const refreshVoices = async () => {
    setRefreshing(true);
    try {
      setVoices(await getVoices(true));
    } finally {
      setRefreshing(false);
    }
  };

  if (!loaded) return null;

  return (
    <div className="page">
      <header className="settings-header">
        <button
          type="button"
          className="circle-btn"
          onClick={() => navigate("/")}
          aria-label="Back to library"
        >
          <BackIcon />
        </button>
        <h1>Settings</h1>
      </header>

      <p className="hint">
        These are the defaults used for new chapters. You can still adjust speed and pitch
        per-chapter from the player.
      </p>

      <section className="settings-card">
        <h2>Playback</h2>
        <Stepper
          id="settings-speed"
          label="Default speed"
          value={settings.rate}
          min={0.5}
          max={10}
          onChange={(rate) => update({ rate })}
        />
        <Stepper
          id="settings-pitch"
          label="Default pitch"
          value={settings.pitch}
          min={0.1}
          max={2}
          onChange={(pitch) => update({ pitch })}
        />
      </section>

      <section className="settings-card">
        <h2>Night light</h2>
        <p className="hint">
          Warms the app's colours to cut blue light, so reading late is easier on your sleep. It
          tints this app only; Android's own night light covers the rest of the phone.
        </p>
        <label className="settings-row">
          Mode
          <select
            id="settings-night-light"
            value={settings.nightLight}
            onChange={(e) => update({ nightLight: e.target.value as NightLightMode })}
          >
            <option value="off">Off</option>
            <option value="on">On</option>
            <option value="auto">Auto, 8pm to 7am</option>
          </select>
        </label>
        <label className="settings-row">
          <span className="row-label">
            Warmth <span>{Math.round(settings.nightLightStrength * 100)}%</span>
          </span>
          <input
            id="settings-night-strength"
            type="range"
            min={0.1}
            max={0.6}
            step={0.05}
            value={settings.nightLightStrength}
            onChange={(e) => update({ nightLightStrength: Number(e.target.value) })}
          />
        </label>
      </section>

      <section className="settings-card">
        <h2>Reading</h2>
        <label className="settings-row">
          <span className="row-label">
            Default words per chunk <span>{settings.wordsPerChunk}</span>
          </span>
          <input
            id="settings-words-per-chunk"
            type="range"
            min={1}
            max={150}
            step={1}
            value={settings.wordsPerChunk}
            onChange={(e) => update({ wordsPerChunk: Number(e.target.value) })}
          />
        </label>
        <p className="hint">
          How many words get grouped into one TTS request. Lower is more reliable but choppier;
          higher reads more naturally but can drop words on some devices/engines. You can also
          adjust this live from the player while reading.
        </p>

        <label className="settings-row">
          Voice
          <select
            id="settings-voice"
            value={settings.voiceURI ?? ""}
            onChange={(e) => update({ voiceURI: e.target.value || null })}
          >
            <option value="">Device default</option>
            {voices.map((v) => (
              <option key={v.voiceURI} value={v.voiceURI}>
                {v.name} ({v.lang})
              </option>
            ))}
          </select>
        </label>

        <div className="settings-row">
          Want more natural-sounding voices?
          <span className="hint">
            Voices come from your phone's system text-to-speech engine, not this app. Google's
            engine offers higher-quality "natural" voices as a separate download — tap below to open
            the install screen, download one, then come back and tap "Refresh voice list."
          </span>
          <div className="settings-actions">
            <button type="button" onClick={() => openVoiceInstall()}>
              Get more voices
            </button>
            <button type="button" onClick={refreshVoices} disabled={refreshing}>
              {refreshing ? "Refreshing…" : "Refresh voice list"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
