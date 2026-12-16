import { useEffect, useRef, useState } from "react";
import type { Kind } from "./api";
import { KIND_LABEL } from "./format";
import { getLeague } from "./league";
import { TEAM_NAMES } from "./teams";
import { withTransition } from "./viewTransition";

// The open player drawer lives in the hash next to any #game: #game=<id>&player=<id>&kind=rec, plus the play that was clicked
// (&side=Under&line=4.5&book=FanDuel) so the drawer can lead with it. Opening adds a history entry, so the back button (and a
// phone's back swipe) closes the drawer instead of leaving the page, and a drawer can be linked. The team drawer (NFL) shares
// the slot as #team=KC: one drawer at a time, so going from a player to his team (or back) swaps it in place.

/** The play a drawer was opened from: the row the reader clicked. */
export interface DrawerPick { side: "Over" | "Under"; line: number; book: string }
export interface Selected { id: string; kind: Kind; pick?: DrawerPick }

const KEYS = ["player", "kind", "side", "line", "book", "team"];

export function selectedFromHash(hash = window.location.hash): Selected | null {
  const h = new URLSearchParams(hash.slice(1));
  const id = h.get("player"), kind = h.get("kind");
  if (!id || !kind || kind === "ml" || !(kind in KIND_LABEL)) return null;
  const side = h.get("side"), line = h.get("line"), book = h.get("book");
  const pick = (side === "Over" || side === "Under") && line && Number.isFinite(Number(line)) && book ? { side, line: Number(line), book } as DrawerPick : undefined;
  return { id, kind: kind as Kind, pick };
}

/** The team whose drawer is open (#team=KC), unless a player's is. */
export function teamFromHash(hash = window.location.hash): string | null {
  const h = new URLSearchParams(hash.slice(1));
  const t = h.get("team")?.toUpperCase();
  return !h.get("player") && t && t in TEAM_NAMES[getLeague()] ? t : null;   // the league on screen's teams only
}

/** The hash with the drawer's keys swapped for `s` or `team` (or dropped), keeping #game and anything else. */
export function hashFor(s: Selected | null, hash = window.location.hash, team: string | null = null) {
  const h = new URLSearchParams(hash.slice(1));
  KEYS.forEach((k) => h.delete(k));
  if (!s && team) h.set("team", team);
  if (s) {
    h.set("player", s.id);
    h.set("kind", s.kind);
    if (s.pick) { h.set("side", s.pick.side); h.set("line", String(s.pick.line)); h.set("book", s.pick.book); }
  }
  const str = h.toString();
  return str ? `#${str}` : "";
}

const urlWith = (s: Selected | null, team: string | null = null) => window.location.pathname + window.location.search + hashFor(s, undefined, team);

/** The drawer's state (a player's, or a team's), kept in the URL: open() and openTeam() add a history entry, close() steps
 *  back off it. With a drawer already open, either swaps it in place. */
export function useSelectedPlayer() {
  const [selected, setSelected] = useState<Selected | null>(() => selectedFromHash());
  const [team, setTeam] = useState<string | null>(() => teamFromHash());
  // true while the drawer's entry sits on top of the page's in history, so closing goes back instead of stacking another entry
  const pushed = useRef(false);
  useEffect(() => {
    const sync = () => { const s = selectedFromHash(), t = teamFromHash(); if (!s && !t) pushed.current = false; setSelected(s); setTeam(t); };
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  const show = (s: Selected | null, t: string | null) => {
    const already = !!(selected || team);
    if (already) window.history.replaceState(null, "", urlWith(s, t));
    else { window.history.pushState(null, "", urlWith(s, t)); pushed.current = true; }
    // a new player (or team) in an open drawer just swaps its contents; opening one slides the drawer in
    const set = () => { setSelected(s); setTeam(t); };
    if (already) set(); else withTransition(set);
  };
  const open = (s: Selected) => show(s, null);
  const openTeam = (t: string) => show(null, t);
  const close = () => {
    if (pushed.current) { pushed.current = false; window.history.back(); return; }   // popstate clears the state
    window.history.replaceState(null, "", urlWith(null));
    withTransition(() => { setSelected(null); setTeam(null); });
  };
  /** Leaving for another page (a game) from inside the drawer: the drawer goes without touching history, so Back from
   *  that page brings it up again. */
  const leave = () => { pushed.current = false; setSelected(null); setTeam(null); };
  /** A market picked inside the drawer: kept in the link, without moving the drawer's own state (or its tab order). */
  const remember = (kind: Kind) => {
    if (selected && kind !== selectedFromHash()?.kind) window.history.replaceState(null, "", urlWith({ id: selected.id, kind }));
  };
  return { selected, team, open, openTeam, close, leave, remember };
}
