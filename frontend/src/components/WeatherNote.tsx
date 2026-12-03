import type { GameWeather } from "../api";
import { notableWeather, weatherShort, weatherText, wxEffect } from "../format";
import { WeatherIcon } from "./icons";

/** A short note on a row's second line when kickoff weather is notable, with the adjustment it made to this projection. */
export default function WeatherNote({ weather, wx }: { weather?: GameWeather | null; wx?: number | null }) {
  const effect = wxEffect(wx);
  if (!weather || (!notableWeather(weather) && !effect)) return null;
  const text = weatherText(weather);
  const short = weatherShort(weather);
  const title = `${weather.stadium ? weather.stadium + ": " : ""}${text ?? "forecast"} at kickoff.` +
    (effect ? ` Projection adjusted ${effect} for weather.` : " No adjustment for this market.");
  return (
    <span className="row-meta" title={title}>
      <WeatherIcon name={short.icon} />{short.text}{effect && <> · {effect}</>}
    </span>
  );
}
