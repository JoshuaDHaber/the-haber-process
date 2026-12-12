import { IconBrandGithub, IconX } from "@tabler/icons-react";
import { useState } from "react";
import { INTRO_KEY, REPO_URL } from "../about";
import type { AutoSync } from "../api";
import type { League } from "../league";
import { timeAgo } from "../format";
import { localWhen } from "../sync";
import { routeClick } from "./NavLink";

/** What a meta (either league's) says about how current the site is. */
export interface LiveFacts {
  runAt?: string | null;
  odds: Record<string, { fetched_at: string; lines: number }>;
  books: string[];
  autoSync?: AutoSync | null;
}

/** "● Live · updated 2 h ago · 54,488 prices from 8 sportsbooks · next update Thu 9:00 AM": proof the site is running, not a
 *  screenshot of one. "Live" means the scheduled syncs are on; the times say how recent the last one was. */
export function LiveStatus({ facts }: { facts: LiveFacts }) {
  const { runAt, odds, books, autoSync } = facts;
  const on = !!autoSync?.enabled;
  const latest = [runAt, ...Object.values(odds).map((o) => o.fetched_at)].filter(Boolean).sort().at(-1) as string | undefined;
  const quotes = Object.values(odds).reduce((n, o) => n + o.lines, 0);
  return (
    <p className="live-status">
      <span className={`live-dot${on ? " on" : ""}`} aria-hidden />
      <b>{on ? "Live" : "Updates paused"}</b>
      {latest && <> · updated {timeAgo(latest)}</>}
      {quotes > 0 && <> · {quotes.toLocaleString()} prices from {books.length} {books.length === 1 ? "sportsbook" : "sportsbooks"}</>}
      {on && autoSync?.next_at && <> · next update {localWhen(autoSync.next_at)}</>}
    </p>
  );
}

/** The front page's first card: what this site is, that it's running right now, and where to read how it's built.
 *  Hidden for good (in this browser) once the visitor closes it. */
export default function LiveIntro({ facts, league, aboutHref, onAbout, modelHref, onModel }: {
  facts: LiveFacts; league: League; aboutHref: string; onAbout: () => void; modelHref: string; onModel: () => void;
}) {
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(INTRO_KEY) === "1"; } catch { return false; } });
  if (hidden) return null;
  const hide = () => {
    try { localStorage.setItem(INTRO_KEY, "1"); } catch { /* private mode: hidden for this visit only */ }
    setHidden(true);
    document.getElementById("main")?.focus();
  };
  return (
    <section className="card live-intro" aria-labelledby="live-intro-h">
      <button className="icon-btn live-intro-x" onClick={hide} aria-label="Hide this introduction"><IconX size={18} aria-hidden /></button>
      <h2 id="live-intro-h">A live {league.toUpperCase()} projection model</h2>
      <p>
        Every player's stat line is projected from {league === "nfl" ? "play-by-play" : "game-log"} history, priced against live sportsbook lines, and checked against
        what actually happened. The data refreshes on a schedule, so what you see below is {league === "nfl" ? "this week's" : "today's"} real slate.
      </p>
      <LiveStatus facts={facts} />
      <div className="live-intro-links">
        <a className="chip-btn" href={aboutHref} onClick={routeClick(onAbout)}>How it's built →</a>
        <a className="chip-btn" href={modelHref} onClick={routeClick(onModel)}>Model accuracy →</a>
        <a className="chip-btn" href={REPO_URL} target="_blank" rel="noreferrer"><IconBrandGithub size={16} aria-hidden /> Source</a>
      </div>
    </section>
  );
}
