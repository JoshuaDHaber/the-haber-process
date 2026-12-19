import { useSyncExternalStore } from "react";
import type { Projection } from "./api";

/** The NFL projections' period: the full game, or the first quarter (backend engine/q1.py: shown only, never priced). */
export type Period = "game" | "q1";
export const PERIODS: [Period, string][] = [["game", "Full game"], ["q1", "1st quarter"]];

// one choice for every projections table this visit, so it holds across markets, the board and game pages
let period: Period = "game";
const listeners = new Set<() => void>();
export function setPeriod(p: Period) {
  period = p;
  listeners.forEach((f) => f());
}
export const usePeriod = () => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => period);

/** The rows with a first-quarter projection, as first-quarter rows: projection, error and last 5 swapped in, and the
 *  volume cut by the same share (expected first-quarter carries, targets or attempts). Efficiency is per attempt either way. */
export function q1Rows(rows: Projection[]): Projection[] {
  return rows.filter((r) => r.q1_mu != null && r.q1_sd != null).map((r) => ({
    ...r, mu: r.q1_mu!, sd: r.q1_sd!, last5: r.q1_last5 ?? [], vol: r.mu > 0 ? r.vol * (r.q1_mu! / r.mu) : 0,
  }));
}
