import type { Kind, Ladder } from "./api";
import { parlayProb, type CorrTable } from "./copula";
import { namesItself, KIND_LABEL, americanOdds, playLabel } from "./format";
import { getLeague, leagueOfGame, type League } from "./league";

export interface Leg {
  id: string;
  playerId: string; name: string; team: string; opp: string; home: boolean;
  kind: Kind; side: "Over" | "Under"; line: number; odds: number; book: string;
  link: string | null; eventLink: string | null; alt: boolean; prob: number; ev: number; gameId: string;
}

export const legId = (l: Pick<Leg, "playerId" | "kind" | "side" | "line" | "book">) =>
  `${l.playerId}|${l.kind}|${l.side}|${l.line}|${l.book}`;

export const toDecimal = (american: number) => (american > 0 ? 1 + american / 100 : 1 + 100 / -american);
export const toAmerican = (decimal: number) =>
  decimal >= 2 ? Math.round((decimal - 1) * 100) : Math.round(-100 / (decimal - 1));

/** Combined odds if every leg must win (a parlay at one book). */
export function parlay(legs: Leg[], stake: number) {
  const decimal = legs.reduce((d, l) => d * toDecimal(l.odds), 1);
  return { decimal, american: toAmerican(decimal), payout: stake * decimal, profit: stake * (decimal - 1) };
}

export const toWin = (odds: number, stake: number) => stake * (toDecimal(odds) - 1);

/** Each book's page for a league, where it has one: DraftKings, FanDuel, Bovada and BetOnline link straight to it. */
const LEAGUE_SITES: Record<string, Record<League, string>> = {
  DraftKings: { nfl: "https://sportsbook.draftkings.com/leagues/football/nfl", nba: "https://sportsbook.draftkings.com/leagues/basketball/nba",
    nhl: "https://sportsbook.draftkings.com/leagues/hockey/nhl" },
  FanDuel: { nfl: "https://sportsbook.fanduel.com/navigation/nfl", nba: "https://sportsbook.fanduel.com/navigation/nba",
    nhl: "https://sportsbook.fanduel.com/navigation/nhl" },
  Bovada: { nfl: "https://www.bovada.lv/sports/football/nfl", nba: "https://www.bovada.lv/sports/basketball/nba",
    nhl: "https://www.bovada.lv/sports/hockey/nhl" },
  "BetOnline.ag": { nfl: "https://www.betonline.ag/sportsbook/football/nfl", nba: "https://www.betonline.ag/sportsbook/basketball/nba",
    nhl: "https://www.betonline.ag/sportsbook/hockey/nhl" },
};
/** Sportsbook front pages, used only when the Odds API gave no direct link for a quote. */
const BOOK_SITES: Record<string, string> = {
  BetMGM: "https://sports.betmgm.com",
  "Caesars": "https://sportsbook.caesars.com",
  BetRivers: "https://www.betrivers.com",
  "ESPN BET": "https://espnbet.com",
  Fanatics: "https://sportsbook.fanatics.com",
};

const fill = (url: string, state: string) => url.replace(/\{state\}/g, state.toLowerCase());
const BOOK_HOSTS = ["draftkings.com", "fanduel.com", "betmgm.com", "betrivers.com", "caesars.com", "bovada.lv", "betonline.ag",
  "espnbet.com", "espn.com", "thescore.bet", "fanatics.com", "hardrock.bet", "hardrockbet.com", "pointsbet.com", "wynnbet.com",
  "mybookie.ag", "lowvig.ag", "betus.com.pa", "williamhill.com", "sportsbook.caesars.com", "barstoolsportsbook.com"];

/** Only https links to known sportsbook domains are ever followed: shared links can carry arbitrary text. */
export function isBookUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && BOOK_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith("." + h));
  } catch { return false; }
}
const resolved = (url: string | null) => (url && !url.includes("{") && isBookUrl(url) ? url : null);

/** Best link for a leg: its own betslip link, else the game page at that book, else the book's page for the leg's league. */
export function legLink(l: Pick<Leg, "link" | "eventLink" | "book"> & { gameId?: string }, state: string): string | null {
  const st = state.trim();
  const needsState = (u: string | null) => !!u && /\{state\}/.test(u) && !st;
  const direct = l.link && !needsState(l.link) ? resolved(fill(l.link, st)) : null;
  const event = l.eventLink && !needsState(l.eventLink) ? resolved(fill(l.eventLink, st)) : null;
  return direct ?? event ?? LEAGUE_SITES[l.book]?.[l.gameId ? leagueOfGame(l.gameId) : getLeague()] ?? BOOK_SITES[l.book] ?? null;
}

export function groupByBook(legs: Leg[]): [string, Leg[]][] {
  const m = new Map<string, Leg[]>();
  for (const l of legs) m.set(l.book, [...(m.get(l.book) ?? []), l]);
  return [...m.entries()];
}

export const legText = (l: Leg) =>
  `${l.name} ${playLabel(l.kind, l.side, l.line)}${namesItself(l.kind) ? "" : ` ${KIND_LABEL[l.kind]}`} (${l.home ? "vs" : "@"} ${l.opp}) ${americanOdds(l.odds)} @ ${l.book}`;

export function slipText(legs: Leg[]) {
  return groupByBook(legs).map(([book, ls]) => `${book}\n${ls.map((l) => `  - ${legText(l)}`).join("\n")}`).join("\n\n");
}

/** What a clash is counted by: a player's market, or a game's moneyline (both teams' moneylines are one market). */
const marketOf = (l: Pick<Leg, "book" | "playerId" | "kind" | "gameId">) =>
  l.kind === "ml" ? `${l.book}|${l.gameId}|ml` : `${l.book}|${l.playerId}|${l.kind}`;

/** Legs a book won't parlay together: one player's same market more than once at the same book (both sides of a line, or
 *  two lines of it), or both teams' moneylines in one game. Each group is one such clash; different markets for one player
 *  are an ordinary same-game parlay. */
export function conflicts(legs: Leg[]): Leg[][] {
  const m = new Map<string, Leg[]>();
  for (const l of legs) {
    const k = marketOf(l);
    m.set(k, [...(m.get(k) ?? []), l]);
  }
  return [...m.values()].filter((g) => g.length > 1);
}

/** Whether adding `leg` would clash with a different leg already on the slip (see `conflicts`). */
export const clashesWith = (legs: Leg[], leg: Pick<Leg, "id" | "book" | "playerId" | "kind" | "gameId">) =>
  legs.some((l) => l.id !== leg.id && marketOf(l) === marketOf(leg));

/** The legs in slip order as rows to show: a leg on its own, or a clash's legs together where its first leg was. */
export function clusterConflicts(legs: Leg[]): Leg[][] {
  const groups = conflicts(legs);
  const seen = new Set<string>();
  return legs.flatMap((l) => {
    if (seen.has(l.id)) return [];
    const g = groups.find((c) => c.includes(l)) ?? [l];
    g.forEach((x) => seen.add(x.id));
    return [g];
  });
}

export const sameGame = (legs: Leg[]) => new Set(legs.map((l) => l.gameId)).size < legs.length;

/** The chance every leg hits. Legs in one game are priced with the same-game correlations (copula.ts), which need each
 *  player's position: `positions` (player id -> position) comes from the projections, since slip legs don't carry it,
 *  and a leg whose player isn't there is treated as independent of the others. */
export function slipHitChance(legs: Leg[], positions: Record<string, string>, corr?: CorrTable): number {
  return parlayProb(legs.map((l) => ({ player_id: l.playerId, team: l.team, game_id: l.gameId, kind: l.kind, pos: positions[l.playerId] ?? "",
    side: l.side, prob: l.prob })), corr);
}

export interface BookOption { book: string; line: number; odds: number; prob: number; ev: number; link: string | null; eventLink: string | null; alt: boolean }

/** Every book that offers this leg's exact line and side, best price first. */
export function bookOptions(ladder: Ladder | undefined, leg: Pick<Leg, "line" | "side">): BookOption[] {
  const best = new Map<string, BookOption>();
  for (const r of ladder?.quotes ?? []) {
    const q = leg.side === "Over" ? r.over : r.under;
    if (r.line !== leg.line || !q) continue;
    const cur = best.get(r.book);
    if (!cur || q.odds > cur.odds)
      best.set(r.book, { book: r.book, line: r.line, odds: q.odds, prob: q.prob, ev: q.ev, link: q.link, eventLink: r.event_link, alt: r.alt });
  }
  return [...best.values()].sort((a, b) => b.odds - a.odds);
}

/** The bet at another book (and, for suggestions, at that book's line). */
export function rebook(leg: Leg, o: BookOption): Leg {
  const next = { ...leg, book: o.book, line: o.line, odds: o.odds, prob: o.prob, ev: o.ev, link: o.link, eventLink: o.eventLink, alt: o.alt };
  return { ...next, id: legId(next) };
}

/** How a leg's book quotes it now, against the price it was added at: `moved` when the same line and side has a new
 *  price, `gone` when the book no longer offers that line. Null while the ladder is loading, when nothing changed, or when
 *  the ladder has no quotes at all (no book prices the market, e.g. a thin projection), which says nothing about this book. */
export type PriceDrift = { kind: "moved"; was: number; now: BookOption; better: boolean } | { kind: "gone" };
export function priceDrift(ladder: Ladder | undefined, leg: Pick<Leg, "line" | "side" | "book" | "odds">): PriceDrift | null {
  if (!ladder?.quotes.length) return null;
  const now = bookOptions(ladder, leg).find((o) => o.book === leg.book);
  if (!now) return { kind: "gone" };
  // American odds order the same way as payout (+150 beats +120 beats -110 beats -125)
  return now.odds === leg.odds ? null : { kind: "moved", was: leg.odds, now, better: now.odds > leg.odds };
}

/** A leg with the link from a fresh quote, keeping the price it was added at (a price change is shown, never swapped in silently). */
export const withLinks = (leg: Leg, o: Pick<BookOption, "link" | "eventLink">): Leg => ({ ...leg, link: o.link, eventLink: o.eventLink });

/** Books that could carry every leg, with how many legs each can take. */
export function bookCoverage(options: Record<string, BookOption[]>): { book: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const opts of Object.values(options)) for (const o of opts) counts.set(o.book, (counts.get(o.book) ?? 0) + 1);
  return [...counts.entries()].map(([book, count]) => ({ book, count })).sort((a, b) => b.count - a.count || a.book.localeCompare(b.book));
}

/** Lines a book offers for this player/side, nearest to the leg's line first: what to swap to when the book lacks the exact line. */
export function alternativesAtBook(ladder: Ladder | undefined, leg: Pick<Leg, "line" | "side">, book: string, n = 3): BookOption[] {
  const byLine = new Map<number, BookOption>();
  for (const r of ladder?.quotes ?? []) {
    const q = leg.side === "Over" ? r.over : r.under;
    if (r.book !== book || !q) continue;
    const cur = byLine.get(r.line);
    if (!cur || q.odds > cur.odds)
      byLine.set(r.line, { book, line: r.line, odds: q.odds, prob: q.prob, ev: q.ev, link: q.link, eventLink: r.event_link, alt: r.alt });
  }
  return [...byLine.values()]
    .sort((a, b) => Math.abs(a.line - leg.line) - Math.abs(b.line - leg.line) || a.line - b.line)
    .slice(0, n)
    .sort((a, b) => a.line - b.line);
}

export type LinkStatus = "direct" | "needs-state" | "missing";

/** Whether "Add at book" can really add this leg to the book's slip, and if not, why. */
export function linkStatus(l: Pick<Leg, "link">, state: string): LinkStatus {
  if (!l.link) return "missing";
  const filled = l.link.replace(/\{state\}/g, state.trim().toLowerCase());
  if (/\{state\}/.test(l.link) && !state.trim()) return "needs-state";
  return filled.includes("{") ? "missing" : "direct";
}

/** Legs at a book that can be added by link, and which of them still need opening. Browsers allow one new tab per click,
 *  so "open all" steps through these one click at a time instead of opening everything at once. */
export function openProgress(legs: Leg[], book: string, state: string, opened: string[]) {
  const direct = legs.filter((l) => l.book === book && linkStatus(l, state) === "direct");
  const remaining = direct.filter((l) => !opened.includes(l.id));
  return { direct, remaining, done: direct.length - remaining.length, skipped: legs.filter((l) => l.book === book).length - direct.length };
}

export interface CombinedLink { url: string; count: number; verified: boolean }
/** Phones open book links in the book's app, which reads some multi-pick links differently from the desktop site. */
export const isPhone = () => typeof navigator !== "undefined" && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent ?? "");

export type CombinableLeg = { url: string } & Pick<Leg, "gameId" | "eventLink">;

/**
 * One URL that adds several selections to a book's slip at once, built from the per-selection links the Odds API gives us.
 * Only books whose multi-selection format we know are supported; `verified: false` marks formats not yet confirmed against the live site.
 */
export function combinedLink(book: string, legs: CombinableLeg[], phone = isPhone()): CombinedLink | null {
  if (legs.length < 2) return null;
  if (book === "FanDuel") {
    const pairs = legs.map(({ url }) => {
      try {
        const u = new URL(url);
        return [u.searchParams.get("marketId"), u.searchParams.get("selectionId")] as const;
      } catch { return [null, null] as const; }
    });
    if (pairs.some(([m, s]) => !m || !s)) return null;
    // Two picks from one market (e.g. two players in the same player-prop market) can't ride one addToBetslip link:
    // FanDuel drops the whole link, so fall back to adding the legs one at a time.
    if (new Set(pairs.map(([m]) => m)).size < pairs.length) return null;
    const q = pairs.map(([m, s], i) => `marketId[${i}]=${m}&selectionId[${i}]=${s}`).join("&");
    return { url: `https://sportsbook.fanduel.com/addToBetslip?${q}`, count: pairs.length, verified: false };
  }
  if (book === "DraftKings") {
    // Matches the links Action Network's quickslips redirect to: outcome ids on a game page, joined with "," for phones and
    // "+" for desktop. DraftKings groups same-game legs into an SGP itself, so mixed parlays use the same form.
    const ids = legs.map(({ url }) => {
      try { return new URL(url).searchParams.get("outcomes"); } catch { return null; }
    });
    if (ids.some((i) => !i)) return null;
    const joined = ids.map((i) => encodeURIComponent(i!)).join(phone ? "," : "+");
    const eventId = legs.map((l) => /\/event\/(\d+)/.exec(l.eventLink ?? "")?.[1]).find(Boolean);
    const page = eventId ? `event/${eventId}` : "featured";
    return { url: `https://sportsbook.draftkings.com/${page}?outcomes=${joined}`, count: ids.length, verified: false };
  }
  return null;
}

/**
 * What "Copy slip" puts on the clipboard: the same link "Place bet" opens, per book.
 * One book with one link copies the bare URL (easy to paste into a message); several books are labelled.
 * A book with no combined format falls back to each leg's own link, one per line.
 */
export function slipLinksText(legs: Leg[], state: string, phone = isPhone()): string {
  const blocks = groupByBook(legs).map(([book, ls]) => {
    const direct = ls.filter((l) => linkStatus(l, state) === "direct").map((l) => ({ ...l, url: legLink(l, state)! }));
    const urls = direct.map((l) => l.url);
    const combined = combinedLink(book, direct, phone);
    const out = combined ? [combined.url] : urls;
    return { book, urls: out, skipped: ls.length - urls.length };
  }).filter((b) => b.urls.length > 0);
  if (blocks.length === 1 && blocks[0].urls.length === 1) return blocks[0].urls[0];
  return blocks.map((b) => `${b.book}:\n${b.urls.join("\n")}`).join("\n\n");
}

// ---------- sharing a slip to another device ----------
const b64 = {
  enc: (t: string) => btoa(String.fromCharCode(...new TextEncoder().encode(t))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  dec: (t: string) => new TextDecoder().decode(Uint8Array.from(atob(t.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))),
};

/** The slip as URL-safe text, small enough for a message. */
export function encodeSlip(legs: Leg[], state: string): string {
  return b64.enc(JSON.stringify({ v: 1, s: state, l: legs.map((l) => [
    l.playerId, l.name, l.team, l.opp, l.home ? 1 : 0, l.kind, l.side === "Over" ? "o" : "u", l.line, l.odds, l.book,
    l.link, l.eventLink, l.alt ? 1 : 0, Number(l.prob.toFixed(4)), Number(l.ev.toFixed(4)), l.gameId]) }));
}

/** Inverse of encodeSlip. Returns null for anything malformed; links that aren't sportsbook URLs are dropped. */
export function decodeSlip(text: string): { legs: Leg[]; state: string } | null {
  try {
    const d = JSON.parse(b64.dec(text));
    if (d?.v !== 1 || !Array.isArray(d.l) || d.l.length > 50) return null;
    const kinds = ["rush", "rec", "pass", "rr", "td", "recs", "ptd", "lng", "rlng", "ftd", "ml"];
    const legs: Leg[] = [];
    for (const r of d.l) {
      if (!Array.isArray(r) || r.length !== 16) return null;
      const [playerId, name, team, opp, home, kind, side, line, odds, book, link, eventLink, alt, prob, ev, gameId] = r;
      if (![playerId, name, team, opp, book, gameId].every((x) => typeof x === "string") || !kinds.includes(kind)
        || ![line, odds, prob, ev].every((x) => typeof x === "number" && isFinite(x))) return null;
      const safe = (u: unknown) => (typeof u === "string" && isBookUrl(u.replace(/\{state\}/g, "xx")) ? u : null);
      const leg = { playerId, name, team, opp, home: !!home, kind, side: side === "o" ? "Over" : "Under", line, odds, book,
        link: safe(link), eventLink: safe(eventLink), alt: !!alt, prob, ev, gameId } as Omit<Leg, "id">;
      legs.push({ ...leg, id: legId(leg) });
    }
    return { legs, state: typeof d.s === "string" ? d.s.slice(0, 2).toUpperCase() : "" };
  } catch { return null; }
}

/** Link that reopens this slip in the app (phones need the app's network address, not localhost). */
export function shareUrl(base: string, legs: Leg[], state: string) {
  return `${base.replace(/\/$/, "")}/#slip=${encodeSlip(legs, state)}`;
}

export function slipFromHash(hash: string): { legs: Leg[]; state: string } | null {
  const m = /^#slip=([A-Za-z0-9_-]+)$/.exec(hash);
  return m ? decodeSlip(m[1]) : null;
}

/** Legs taken off the slip, each with the position it held, so an undo can put them back where they were. */
export type Removed = { leg: Leg; index: number }[];

export const removedFrom = (legs: Leg[], ids: string[]): Removed =>
  legs.flatMap((leg, index) => (ids.includes(leg.id) ? [{ leg, index }] : []));

/** Puts removed legs back at their old positions (in order, so earlier ones land first); any already back on the slip are skipped. */
export function restoreLegs(legs: Leg[], removed: Removed): Leg[] {
  const out = [...legs];
  [...removed].sort((a, b) => a.index - b.index).forEach(({ leg, index }) => {
    if (!out.some((l) => l.id === leg.id)) out.splice(Math.min(index, out.length), 0, leg);
  });
  return out;
}

/** A typed stake in dollars: "$12.50" and "1,000" read as you'd expect; blank, junk or negative is 0. Rounded to cents. */
export function parseStake(text: string): number {
  const n = Number(text.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}

/** Per-book stakes as saved with the slip; older slips have none, and anything that isn't a sane amount is dropped. */
export function cleanStakes(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "number" && Number.isFinite(v) && v >= 0));
}
