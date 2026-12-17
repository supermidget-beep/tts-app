import { useCallback, useEffect, useState } from "react";
import { defaultTtsSettings, loadTtsSettings, saveTtsSettings, type TtsSettings } from "./storage";

// One copy of the settings shared by every component using this hook, so
// a change made in one place (say, the night light toggle in the player)
// shows up immediately everywhere else (the tint itself, in App.tsx)
// instead of only after each component reloads from storage.
let shared: TtsSettings = defaultTtsSettings();
let loaded = false;
let loading: Promise<void> | null = null;
const subscribers = new Set<(s: TtsSettings) => void>();

function publish(next: TtsSettings) {
  shared = next;
  subscribers.forEach((fn) => fn(next));
}

function ensureLoaded(): Promise<void> {
  loading ??= loadTtsSettings().then((s) => {
    loaded = true;
    publish(s);
  });
  return loading;
}

export function useTtsSettings() {
  const [settings, setSettings] = useState<TtsSettings>(shared);
  const [isLoaded, setLoaded] = useState(loaded);

  useEffect(() => {
    const onChange = (s: TtsSettings) => {
      setSettings(s);
      setLoaded(loaded);
    };
    subscribers.add(onChange);
    void ensureLoaded().then(() => onChange(shared));
    return () => {
      subscribers.delete(onChange);
    };
  }, []);

  const update = useCallback((patch: Partial<TtsSettings>) => {
    const next = { ...shared, ...patch };
    void saveTtsSettings(next);
    publish(next);
  }, []);

  return { settings, update, loaded: isLoaded };
}
