import { useQuery } from "@tanstack/react-query";
import { IconCalendarEvent, IconFileText, IconSearch, IconShield, IconUser } from "@tabler/icons-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { api, type Kind } from "../api";
import { kickoff } from "../format";
import type { League } from "../league";
import { rank } from "../search";
import { teamLogo } from "../teams";
import { useDebounced } from "../useDebounced";
import TeamLogo from "./TeamLogo";

/** A page the search box can go to: its name, where it sits ("Picks"), and how to get there. */
export interface SearchPage { key: string; label: string; group?: string; go: () => void }
/** A team the search box can open (its drawer): abbreviation, full name, extra words it answers to ("niners"). */
export interface SearchTeam { team: string; name: string; keywords?: string; go: () => void }
interface SearchGame { game_id: string; label: string; gameday: string; gametime: string }

interface Props {
  league: League;
  pages: SearchPage[];
  /** Teams with a drawer (NFL), found by name, abbreviation or nickname once something is typed. */
  teams?: SearchTeam[];
  games: SearchGame[];
  onGame: (id: string) => void;
  onPlayer: (id: string, kind: Kind) => void;
}

interface Item { id: string; kind: "page" | "team" | "game" | "player"; label: string; sub?: string; team?: string; run: () => void }

/** The market a player's drawer opens on from search: his position's main one (the drawer lists the rest). */
const kindFor = (league: League, pos: string): Kind =>
  league === "nba" ? "pts" : league === "nhl" ? "sog" : pos === "QB" ? "pass" : pos === "RB" || pos === "FB" ? "rush" : "rec";

/** "⌘" on Apple devices, "Ctrl " elsewhere, for the shortcut hints. */
export const MOD = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl ";

const ICON = { page: IconFileText, team: IconShield, game: IconCalendarEvent, player: IconUser };
const GROUP = { page: "Pages", team: "Teams", game: "Games", player: "Players" };

/** ⌘K (Ctrl+K) or "/" from anywhere, or the top bar's search button: one box to jump to any page, any game on the slate,
 *  or any player. A native modal <dialog>, so focus stays inside it, Escape closes it and focus goes back where it was. */
export default function CommandSearch({ league, pages, teams = [], games, onGame, onPlayer }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const typed = useDebounced(q.trim(), 150);

  useEffect(() => {
    const show = () => setOpen(true);
    const keys = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen((o) => !o); }
      else if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); setOpen(true); }
    };
    window.addEventListener("search:open", show);
    window.addEventListener("keydown", keys);
    return () => { window.removeEventListener("search:open", show); window.removeEventListener("keydown", keys); };
  }, []);
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) { setQ(""); setActive(0); d.showModal(); input.current?.focus(); }
    if (!open && d.open) d.close();
  }, [open]);

  const players = useQuery({
    queryKey: ["player-search", league, typed], queryFn: () => api.searchPlayers(typed),
    enabled: open && typed.length >= 2, placeholderData: (p) => p, staleTime: 5 * 60_000, retry: false,
  });

  const groups = useMemo(() => {
    const close = (run: () => void) => () => { setOpen(false); run(); };
    const pageItems: Item[] = rank(pages, q, (p) => `${p.label} ${p.group ?? ""}`, q.trim() ? 5 : 8)
      .map((p) => ({ id: `page-${p.key}`, kind: "page", label: p.label, sub: p.group, run: close(p.go) }));
    const teamItems: Item[] = q.trim() ? rank(teams, q, (t) => `${t.name} ${t.team} ${t.keywords ?? ""}`, 4)
      .map((t) => ({ id: `team-${t.team}`, kind: "team", label: t.name, sub: t.team, team: t.team, run: close(t.go) })) : [];
    const gameItems: Item[] = rank(games, q, (g) => g.label, q.trim() ? 5 : 4)
      .map((g) => ({ id: `game-${g.game_id}`, kind: "game", label: g.label, sub: kickoff(g.gameday, g.gametime), run: close(() => onGame(g.game_id)) }));
    const hits = q.trim().length >= 2 ? players.data ?? [] : [];
    // players with a projection this week first: they're the ones with a drawer full of numbers
    const playerItems: Item[] = rank(hits, q, (h) => `${h.name} ${h.team}`, 20).sort((a, b) => Number(b.projected) - Number(a.projected)).slice(0, 8)
      .map((h) => ({ id: `player-${h.player_id}`, kind: "player", label: h.name, sub: `${h.pos} · ${h.team}${h.projected ? "" : league !== "nfl" ? " · not on this slate" : " · no projection this week"}`,
        run: close(() => onPlayer(h.player_id, kindFor(league, h.pos))) }));
    return [pageItems, teamItems, gameItems, playerItems].filter((g) => g.length);
  }, [pages, teams, games, q, players.data, league, onGame, onPlayer]);
  const items = groups.flat();
  useEffect(() => setActive(0), [q]);
  const at = Math.min(active, Math.max(items.length - 1, 0));
  // keep the highlighted row in view as the arrow keys move it
  useEffect(() => { document.getElementById(`${listId}-${at}`)?.scrollIntoView({ block: "nearest" }); }, [at, listId]);

  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length) setActive((at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
    } else if (e.key === "Enter" && items[at]) { e.preventDefault(); items[at].run(); }
  };

  const searching = q.trim().length >= 2 && (players.isFetching || typed !== q.trim());
  let n = -1;
  let status: ReactNode = null;
  if (players.isError && q.trim().length >= 2) status = <p className="cmdk-note" role="status">Couldn't search players just now. Pages and games still work.</p>;
  else if (!items.length && !searching) status = <p className="cmdk-note" role="status">Nothing matches “{q.trim()}”.</p>;
  else if (searching) status = <p className="cmdk-note" role="status">Searching players…</p>;

  return (
    <dialog ref={dialog} className="cmdk" aria-label="Search the site" onClose={() => setOpen(false)}
      onClick={(e) => { if (e.target === dialog.current) setOpen(false); }}>
      <div className="cmdk-box">
        <label className="cmdk-field">
          <IconSearch size={18} aria-hidden />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={keys} placeholder={`Search players, games and pages${league !== "nfl" ? ` (${league.toUpperCase()})` : ""}`}
            role="combobox" aria-expanded={items.length > 0} aria-controls={listId} aria-autocomplete="list"
            aria-activedescendant={items.length ? `${listId}-${at}` : undefined} autoComplete="off" spellCheck={false} />
          <kbd className="cmdk-esc" aria-hidden>esc</kbd>
        </label>
        <div id={listId} className="cmdk-list" role="listbox" aria-label="Results">
          {groups.map((g) => (
            <div key={g[0].kind} role="group" aria-label={GROUP[g[0].kind]}>
              <div className="cmdk-group" aria-hidden>{GROUP[g[0].kind]}</div>
              {g.map((it) => {
                n += 1;
                const i = n, Icon = ICON[it.kind];
                return (
                  <div key={it.id} id={`${listId}-${i}`} role="option" aria-selected={i === at} className={`cmdk-item${i === at ? " on" : ""}`}
                    onMouseMove={() => i !== at && setActive(i)} onClick={it.run}>
                    {it.team && teamLogo(it.team, league) ? <TeamLogo team={it.team} league={league} size={16} /> : <Icon size={16} aria-hidden />}<span className="cmdk-label">{it.label}</span>{it.sub && <span className="cmdk-sub">{it.sub}</span>}
                  </div>
                );
              })}
            </div>
          ))}
          {status}
        </div>
        <div className="cmdk-foot mut" aria-hidden><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>{MOD}K</kbd> or <kbd>/</kbd> anywhere</span></div>
      </div>
    </dialog>
  );
}

/** The search box's pages for a league: every section in the top bar's groups (a group's sub-tabs named under it), then
 *  the account menu's pages. */
export function searchPages<T extends string>(groups: { key: string; label: string; tabs: readonly T[] }[], subLabel: (t: T) => string, go: (t: T) => void,
  account: [T, string][]): SearchPage[] {
  return [
    ...groups.flatMap((g) => g.tabs.map((t) => ({ key: t, label: g.tabs.length > 1 ? subLabel(t) : g.label, group: g.tabs.length > 1 ? g.label : undefined, go: () => go(t) }))),
    ...account.map(([t, label]) => ({ key: t, label, group: "Account", go: () => go(t) })),
  ];
}
