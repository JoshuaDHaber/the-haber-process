// What a price or EV was the last time this visit showed it, so a board that refreshes can point out what moved.
// Kept in memory for the visit only: a fresh load starts with nothing to compare against.

interface Seen { v: number; prev?: number; at?: number }
const seen = new Map<string, Seen>();

/** How long a move stays marked after it's noticed. */
export const CUE_MS = 60_000;

/** Smaller than this isn't a move: EVs are recomputed each refresh and can wobble in the last decimal. */
const NOISE = 1e-3;

export interface Move { prev: number; at: number; better: boolean }

/** Record `v` under `id` and say whether it moved recently: since the last value this visit showed for the same price.
 *  A higher price (American odds or EV) is better for the bettor. */
export function noteValue(id: string, v: number, now = Date.now()): Move | null {
  const s = seen.get(id);
  if (!s) { seen.set(id, { v }); return null; }
  if (Math.abs(v - s.v) > NOISE) { s.prev = s.v; s.v = v; s.at = now; }
  return s.at != null && s.prev != null && now - s.at < CUE_MS ? { prev: s.prev, at: s.at, better: s.v > s.prev } : null;
}

/** For tests. */
export const forgetValues = () => seen.clear();

/** The key for one play's price at one book (a player's market, side and line). */
export const playKey = (p: { player_id: string; kind: string; side: string; line: number; book: string }) => `${p.player_id}|${p.kind}|${p.side}|${p.line}|${p.book}`;
