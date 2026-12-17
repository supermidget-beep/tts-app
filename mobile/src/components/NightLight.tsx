import { useEffect, useState } from "react";
import { useTtsSettings } from "../lib/useTtsSettings";

const AUTO_ON_HOUR = 20;
const AUTO_OFF_HOUR = 7;

function isNightTime(date: Date): boolean {
  const h = date.getHours();
  return h >= AUTO_ON_HOUR || h < AUTO_OFF_HOUR;
}

// A warm amber layer multiplied over the whole app. Multiplying by
// orange leaves red alone, dims green a little and blue the most --
// the same thing a phone's own night mode does to the screen. It can
// only tint this app's own window; dimming the rest of the phone needs
// Android's system night light.
export function NightLight() {
  const { settings } = useTtsSettings();
  const [night, setNight] = useState(() => isNightTime(new Date()));

  useEffect(() => {
    if (settings.nightLight !== "auto") return;
    const tick = () => setNight(isNightTime(new Date()));
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, [settings.nightLight]);

  const active = settings.nightLight === "on" || (settings.nightLight === "auto" && night);

  return (
    <div
      className="night-light"
      aria-hidden="true"
      style={{ opacity: active ? settings.nightLightStrength : 0 }}
    />
  );
}
