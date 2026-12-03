import { useEffect, useReducer, type ReactNode } from "react";
import { CUE_MS, noteValue } from "../priceMemory";
import { americanOdds, signedPct } from "../format";

/** A price or EV that marks itself for a minute when a refresh moves it: a brief highlight, a ▲ or ▼ (better or worse for
 *  the bettor), and the old value on hover and for screen readers. `what` says which number it is, so its id can't collide
 *  with the other one on the same play. */
export default function Tick({ id, what, v, children }: { id: string; what: "odds" | "ev"; v: number; children?: ReactNode }) {
  const fmt = what === "odds" ? americanOdds : signedPct;
  const move = noteValue(`${what}:${id}`, v);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  // clear the mark once its minute is up
  useEffect(() => {
    if (!move) return;
    const t = window.setTimeout(rerender, Math.max(0, move.at + CUE_MS - Date.now()) + 50);
    return () => window.clearTimeout(t);
  }, [move?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  const body = children ?? fmt(v);
  if (!move) return <>{body}</>;
  const was = fmt(move.prev);
  return (
    <span key={move.at} className={`tick ${move.better ? "up" : "down"}`} title={`Was ${was} before the last refresh`}>
      {body}<span className="tick-arrow" aria-hidden>{move.better ? "▲" : "▼"}</span>
      <span className="sr-only">, {move.better ? "up" : "down"} from {was}</span>
    </span>
  );
}
