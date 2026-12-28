import type { Kind, Ladder, Pick } from "./api";
import { jointProb, legRho, parlayProb, type CorrTable } from "./copula";
import { isYesNo } from "./format";
import { gameTeams, getLeague } from "./league";
import { legId, linkStatus, toAmerican, toDecimal, type Leg } from "./slip";

/** Shortest price allowed on a leg: heavier chalk adds hit chance but almost no payout. */
export const MIN_LEG_ODDS = -300;
/** Lowest win probability a leg needs to be considered "high probability". */
export const MIN_LEG_PROB = 0.6;

/** A parlay leg: a priced pick, plus the betslip link when it came from a line ladder (and the player's main line, to show how far down the rung is). */
export interface ParlayLeg extends Pick { link?: string | null; eventLink?: string | null; alt?: boolean; mainLine?: number }

export interface Parlay {
  key: string;
  title: string;
  blurb: string;
  legs: ParlayLeg[];
  /** True when two legs share a game: their chance is correlated (see copula.ts), and the book prices them its own way. */
  sameGame: boolean;
  /** Chance every leg hits: independent across games, through the backtest's correlations within one (when given). */
  prob: number;
  decimal: number;
  american: number;
  /** Expected profit per $1 staked at the legs' best prices. */
  ev: number;
  /** The sportsbook every leg is priced at, so the parlay can be placed as shown. */
  book: string;
  /** The tile it extends with more legs (the 5-leg builds on the likeliest 3), so the overlap reads as deliberate. */
  extends?: string;
  /** The blurb to use when the tile it extends isn't the one on show (it was built at another book). */
  plainBlurb?: string;
}

/** At most this many players in common between two tiles of a section, so the tiles are different bets to choose between. */
export const MAX_SHARED_PLAYERS = 1;
const players = (legs: Pick[]) => new Set(legs.map((l) => l.player_id));
const shared = (a: Set<string>, legs: Pick[]) => legs.filter((l) => a.has(l.player_id)).length;
/** True when `legs` shares more than MAX_SHARED_PLAYERS players with any of `earlier`. */
export const overlapsAny = (legs: Pick[], earlier: Pick[][]) => earlier.some((e) => shared(players(e), legs) > MAX_SHARED_PLAYERS);

export const pickKey = (p: Pick) => `${p.player_id}|${p.kind}|${p.side}|${p.line}|${p.book}`;

/** High-probability, sanely priced plays that the model and market don't disagree wildly on. */
export function candidates(picks: Pick[]): Pick[] {
  return picks.filter((p) => !p.flagged && !isYesNo(p.kind) && p.prob >= MIN_LEG_PROB && p.odds >= MIN_LEG_ODDS);
}

/** Moneylines in one props tile: favorites are the likeliest legs on any board and would crowd the props out, so they get a
 *  tile of their own (Favorites) and at most this many places in the others. */
export const MAX_ML_PER_TILE = 1;

/** Take legs in order, at most one per player (a player's other lines and markets would be the same bet twice) and at most
 *  `maxMl` moneylines, skipping any that would share more than MAX_SHARED_PLAYERS players with one of the `avoid` tiles.
 *  Several legs may share a game; the parlay is flagged `sameGame` then, since the book prices those its own way. */
function onePerPlayer(sorted: Pick[], n: number, avoid: Pick[][] = [], maxMl = MAX_ML_PER_TILE): Pick[] {
  const used = new Set<string>();
  const legs: Pick[] = [];
  for (const p of sorted) {
    if (used.has(p.player_id) || overlapsAny([...legs, p], avoid)) continue;
    if (p.kind === "ml" && legs.filter((l) => l.kind === "ml").length >= maxMl) continue;
    used.add(p.player_id);
    legs.push(p);
    if (legs.length === n) break;
  }
  return legs;
}

/** Price a parlay at its book. With `corr`, legs that share a game are priced with their correlation; without, as independent.
 *  The payout is the legs' odds multiplied: what a book pays for legs in different games, and only a guide within one. */
export function priceParlay(legs: Pick[], corr?: CorrTable): Omit<Parlay, "key" | "title" | "blurb" | "legs"> {
  if (new Set(legs.map((l) => l.book)).size > 1) throw new Error("A parlay's legs must all be at one sportsbook");
  const decimal = legs.reduce((d, l) => d * toDecimal(l.odds), 1);
  const prob = parlayProb(legs, corr);
  return { prob, decimal, american: toAmerican(decimal), ev: prob * decimal - 1, book: legs[0].book,
    sameGame: new Set(legs.map((l) => l.game_id)).size < legs.length };
}

const byProb = (a: Pick, b: Pick) => b.prob - a.prob || b.ev - a.ev;
const byEv = (a: Pick, b: Pick) => b.ev - a.ev || b.prob - a.prob;

/** The rules below that were tuned on a replay of the NBA's own slates (52 of them, Oct 26 to Dec 21, 2026, both FanDuel and
 *  DraftKings, graded against the box scores). The NFL and NHL keep theirs until they've been replayed too. */
const nbaRules = () => getLeague() === "nba";
/** NBA: the market's own chance a "Best value" leg needs, so the tile isn't built from the plays the books disagree with most. */
export const VALUE_MIN_MKT = 0.6;

/** The recommended parlays. `picks` must all be quotes from one sportsbook. A tile is dropped when there aren't enough eligible legs or it repeats an earlier tile. */
export function recommendParlays(picks: Pick[], corr?: CorrTable): Parlay[] {
  const pool = candidates(picks);
  // each 3-leg tile shares at most one player with the ones before it, so they're different bets; the 5-leg openly extends the first
  const nba = nbaRules();
  const likeliest = onePerPlayer([...pool].sort(byProb), 3);
  const two = nba ? likeliest.slice(0, 2) : [];
  const value = onePerPlayer(pool.filter((p) => !nba || p.p_mkt >= VALUE_MIN_MKT).sort(byEv), 3, [likeliest]);
  // a moneyline is stored as an "over" (the team wins), but it isn't one
  const overs = onePerPlayer(pool.filter((p) => p.side === "Over" && p.kind !== "ml").sort(byProb), 3, [likeliest, value].filter((l) => l.length === 3));
  const five = onePerPlayer([...pool].sort(byProb), 5);
  const extendsFirst = likeliest.length === 3 && likeliest.every((l, i) => five[i] === l);
  const favorites = onePerPlayer(pool.filter((p) => p.kind === "ml").sort(byProb), 3, [], 3);
  const specs: { key: string; title: string; blurb: string; n: number; legs: Pick[]; extends?: string; plainBlurb?: string }[] = [
    { key: "two", title: "Likeliest 2-leg", blurb: "The two likeliest plays on the board: a smaller payout that hits more often.", n: 2, legs: two },
    { key: "safest", title: "Likeliest 3-leg", n: 3, legs: likeliest, extends: two.length === 2 ? "two" : undefined,
      plainBlurb: "Three of the likeliest plays on the board.",
      blurb: two.length === 2 ? "The likeliest 2-leg plus the next likeliest play." : "The three likeliest plays on the board." },
    { key: "value", title: "Best value 3-leg", n: 3, legs: value,
      blurb: nba ? `Highest expected return among plays the books also give ${Math.round(VALUE_MIN_MKT * 100)}% or better, mostly different players from the likeliest.`
        : "Highest expected return among high-probability plays, mostly different players from the likeliest." },
    { key: "overs", title: "Overs only", blurb: "Three likely overs.", n: 3, legs: overs },
    { key: "payout", title: "Bigger payout 5-leg", n: 5, legs: five, extends: extendsFirst ? "safest" : undefined,
      plainBlurb: "Five likely plays, each from a different player.",
      blurb: extendsFirst ? "The likeliest 3-leg plus the next two likeliest plays, each from a different player." : "Five likely plays, each from a different player." },
    { key: "favorites", title: "Favorites 3-leg", blurb: "The three likeliest winners' moneylines, each in a different game.", n: 3, legs: favorites },
  ];
  const seen = new Set<string>();
  const out: Parlay[] = [];
  for (const s of specs) {
    if (s.legs.length < s.n) continue;
    const sig = s.legs.map(pickKey).sort().join("&");
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push({ key: s.key, title: s.title, blurb: s.blurb, legs: s.legs, extends: s.extends, plainBlurb: s.plainBlurb, ...priceParlay(s.legs, corr) });
  }
  return out;
}

/** Recommended parlays at each sportsbook (`picksByBook`: that book's priced picks), keyed by book. Books with none are left out. */
export function parlaysByBook(picksByBook: Record<string, Pick[]>, corr?: CorrTable): Record<string, Parlay[]> {
  const out: Record<string, Parlay[]> = {};
  for (const [book, picks] of Object.entries(picksByBook)) {
    const ps = recommendParlays(picks.filter((p) => p.book === book), corr);
    if (ps.length) out[book] = ps;
  }
  return out;
}

/** Keep only picks from the chosen games; an empty selection means every game. */
export function filterGames(picksByBook: Record<string, Pick[]>, gameIds: string[]): Record<string, Pick[]> {
  if (!gameIds.length) return picksByBook;
  const keep = new Set(gameIds);
  return Object.fromEntries(Object.entries(picksByBook).map(([book, ps]) => [book, ps.filter((p) => keep.has(p.game_id))]));
}

// ---------- one list across every sportsbook: each tile at the book that suits it best ----------
/** How close to the likeliest version of a tile (as a share of its hit chance) another book's version must come to be
 *  chosen on price. Without a floor, the "likeliest" tile could go to a thin board's weaker plays at a longer price. */
export const BEST_BOOK_MIN_PROB = 0.9;
/** The order tiles are shown in; one per game ("both-", "td-<game>") follows, then the touchdown tile across games. */
const TILE_ORDER = ["two", "safest", "value", "overs", "payout", "favorites", "ladder-1", "ladder-2", "ladder-3",
  "threes-1", "threes-2", "threes-3", "starters-4", "starters-5", "starters-6"];
const tileRank = (key: string) => { const i = TILE_ORDER.indexOf(key); return i >= 0 ? i : key === "td-games" ? TILE_ORDER.length + 1 : TILE_ORDER.length; };
/** A leg whatever the book, to tell when two books' tiles are the same bet. */
const legKey = (p: Pick) => `${p.player_id}|${p.kind}|${p.side}|${p.line}`;
const betKey = (legs: Pick[]) => legs.map(legKey).sort().join("&");

/**
 * One version of each tile, from the versions built at every book (`byBook`). All of a tile's legs stay at its book, so it can
 * be placed as shown. Of the versions about as likely to hit as the likeliest (BEST_BOOK_MIN_PROB), the one with the best
 * expected return wins, which for the same legs is the book that pays most; "Best value" is chosen on return alone.
 * A tile never repeats another's bet, or one in `earlier`, and shares at most MAX_SHARED_PLAYERS players with the short ones
 * before it where some version allows.
 */
export function bestAcrossBooks(byBook: Record<string, Parlay[]>, earlier: Parlay[] = []): Parlay[] {
  const versions = new Map<string, Parlay[]>();
  for (const book of Object.keys(byBook).sort()) for (const p of byBook[book]) versions.set(p.key, [...(versions.get(p.key) ?? []), p]);
  const seen = new Set(earlier.map((p) => betKey(p.legs)));
  const out: Parlay[] = [];
  for (const key of [...versions.keys()].sort((a, b) => tileRank(a) - tileRank(b))) {
    const fresh = versions.get(key)!.filter((p) => !seen.has(betKey(p.legs)));
    if (!fresh.length) continue;
    const floor = key === "value" ? 0 : BEST_BOOK_MIN_PROB * Math.max(...fresh.map((p) => p.prob));
    const ranked = fresh.filter((p) => p.prob >= floor).sort((a, b) => b.ev - a.ev || b.prob - a.prob);
    const short = out.filter((p) => p.legs.length <= 4).map((p) => p.legs);
    const best = ranked.find((p) => p.extends || !overlapsAny(p.legs, short)) ?? ranked[0];
    seen.add(betKey(best.legs));
    // "the 3-leg plus two more" only holds when the 3-leg on show is the one it was built from
    const base = best.extends ? out.find((p) => p.key === best.extends) : undefined;
    const holds = !!base && base.legs.every((l) => best.legs.some((m) => legKey(m) === legKey(l)));
    out.push(best.extends && !holds ? { ...best, extends: undefined, blurb: best.plainBlurb ?? best.blurb } : best);
  }
  return out;
}

// ---------- ladder parlays: likely overs (NFL rushing / receiving, NBA points / rebounds / assists / threes / combos / steals / blocks) stacked to a modest price ----------
/** The markets ladders are built from, for the league on screen. */
export const ladderKinds = (): Kind[] => (getLeague() === "nba" ? ["pts", "reb", "ast", "threes", "pra", "pr", "pa", "stl", "blk"]
  : getLeague() === "nhl" ? ["sog", "hpts", "hast"] : ["rush", "rec"]);
export const LADDER_MIN_PROB = 0.6;
/** Shortest price on a rung: heavier chalk can't help a parlay reach +100. */
export const LADDER_MIN_ODDS = -400;
/** Share of each rung's probability taken from the book's price: alternate lines are one-sided, so there is no no-vig price to blend with. */
export const LADDER_MARKET_WEIGHT = 0.35;
export const LADDER_MAX_LEGS = 4;
/** NBA: the margin a book builds into a prop's price (the two sides' chances add up to about 1.07), taken off a one-sided
 *  alternate price before it's blended in. Left in, it made every ladder leg read about a point likelier than it was. */
export const LADDER_MARGIN = 0.07;
/** NBA: the likeliest main-line plays, overs or unders, that join the ladders as legs, and the most legs a ladder then takes.
 *  On the replay it lifted the ladders' hit rate at the same prices, nearly all of it from steals and blocks unders. */
export const LADDER_PLAYS = 12;
export const LADDER_PLAYS_MAX_LEGS = 3;
export const LADDER_PLAYERS = 12;
export const LADDER_PLAYERS_PER_TEAM = 6;
/** Lowest win probability for a single alternate prop to be listed on its own. */
export const LADDER_PROP_MIN_PROB = 0.65;
/** Combined-price bands, as decimal odds: +100 to +150, +150 to +225, +225 to +300. */
export const LADDER_BANDS = [
  { key: "ladder-1", title: "Ladder +100 to +150", lo: 2, hi: 2.5 },
  { key: "ladder-2", title: "Ladder +150 to +225", lo: 2.5, hi: 3.25 },
  { key: "ladder-3", title: "Ladder +225 to +300", lo: 3.25, hi: 4.0001 },
];

/** The players worth pulling a line ladder for: those whose main-line over looks likeliest by the blended (model + market)
 *  chance, as on the Best props board, and flagged plays are left out. Ranking by the model alone favoured exactly the plays
 *  the books disagree with most, usually a role change the model hasn't caught (Troy Franklin: 63% to the model, 52% to the market).
 *  At most `perTeam` per team, so one team's players can't crowd the other side of a game out of the ladders. */
export function ladderTargets(picks: Pick[], n = LADDER_PLAYERS, perTeam = LADDER_PLAYERS_PER_TEAM, kinds: Kind[] = ladderKinds()): Pick[] {
  const seen = new Set<string>();
  const teams = new Map<string, number>();
  const out: Pick[] = [];
  const overs = picks.filter((p) => p.side === "Over" && kinds.includes(p.kind) && !p.flagged);
  for (const p of overs.sort((a, b) => b.prob - a.prob)) {
    const team = `${p.game_id}|${p.team}`;
    if (seen.has(p.player_id) || (teams.get(team) ?? 0) >= perTeam) continue;
    seen.add(p.player_id);
    teams.set(team, (teams.get(team) ?? 0) + 1);
    out.push(p);
    if (out.length === n) break;
  }
  return out;
}

/** Likely overs at this book for one player, one per line. Only rungs with a usable betslip link count, so every ladder leg can be added at the book
 *  (main lines have none, and some books publish no links or templates the slip can't fill). */
export function ladderRungs(base: Pick, ladder: Ladder | undefined, book: string, minOdds = LADDER_MIN_ODDS, minProb = LADDER_MIN_PROB): ParlayLeg[] {
  const byLine = new Map<number, ParlayLeg>();
  // `base` can be another book's main line: this book may post the player on alternates only
  const mainLine = ladder?.quotes.find((r) => r.book === book && !r.alt)?.line ?? base.line;
  for (const r of ladder?.quotes ?? []) {
    const q = r.over;
    if (r.book !== book || !q || q.flag || q.odds < minOdds || linkStatus({ link: q.link }, "xx") !== "direct") continue;
    const dec = toDecimal(q.odds);
    const mkt = 1 / dec / (nbaRules() ? 1 + LADDER_MARGIN : 1);
    const prob = (1 - LADDER_MARKET_WEIGHT) * q.prob + LADDER_MARKET_WEIGHT * mkt;
    if (prob < minProb) continue;
    const cur = byLine.get(r.line);
    if (cur && cur.odds >= q.odds) continue;
    byLine.set(r.line, { ...base, side: "Over", line: r.line, odds: q.odds, book, p_model: q.prob, p_mkt: mkt, prob, ev: prob * dec - 1,
      link: q.link, eventLink: r.event_link, alt: r.alt, mainLine });
  }
  return [...byLine.values()].sort((a, b) => a.line - b.line);
}

/** The main-line plays to pull ladders for so they can be ladder legs themselves (NBA only: see LADDER_PLAYS): the likeliest
 *  on the board, either side, one per player. Their ladders carry the betslip links that picks don't. */
export const ladderPlayTargets = (picks: Pick[]): Pick[] =>
  nbaRules() ? onePerPlayer(candidates(picks).filter((p) => p.kind !== "ml").sort(byProb), LADDER_PLAYS) : [];

/** The pooled plays as this book prices them: its own quote on the same player, market and side, when that's a likely play too. */
export const playsAtBook = (targets: Pick[], picks: Pick[]): (Pick | null)[] => {
  const pool = candidates(picks);
  return targets.map((t) => pool.filter((p) => p.player_id === t.player_id && p.kind === t.kind && p.side === t.side).sort(byProb)[0] ?? null);
};

/** Each of those plays as a one-rung ladder leg, with its link; one the book doesn't link is left out, as any rung is. */
export function ladderPlayRungs(entries: LadderEntry[], book: string): ParlayLeg[][] {
  return entries.flatMap(({ base, ladder }) => {
    const row = ladder?.quotes.find((r) => {
      const q = base.side === "Under" ? r.under : r.over;
      return r.book === book && r.line === base.line && q?.odds === base.odds && linkStatus({ link: q.link }, "xx") === "direct";
    });
    if (!row) return [];
    return [[{ ...base, link: (base.side === "Under" ? row.under : row.over)!.link, eventLink: row.event_link, alt: row.alt, mainLine: base.line }]];
  });
}

/** Everyone a ladder can draw on: the likely main-line plays, then the other players' overs, then the moneylines. */
const ladderPool = (entries: LadderEntry[], book: string, plays: ParlayLeg[][], moneylines: ParlayLeg[][]): ParlayLeg[][] => {
  const taken = new Set(plays.map((r) => r[0].player_id));
  return [...plays, ...entries.map((e) => ladderRungs(e.base, e.ladder, book)).filter((r) => r.length && !taken.has(r[0].player_id)), ...moneylines];
};

type Band = { key: string; title: string; lo: number; hi: number };
type LadderEntry = { base: Pick; ladder: Ladder | undefined };

/** How many of each band's likeliest combinations the search keeps, to choose ladders that don't repeat each other's players. */
const LADDER_KEEP = 40;

/** For each band, the likeliest combination of 2-4 different players' rungs (one rung each) whose combined price lands in it.
 *  With `corr`, "likeliest" counts same-game correlation: a player's rungs share a market and side, so the players'
 *  correlations are looked up once and every candidate is priced from that matrix.
 *  Bands are filled in order, each from its likeliest combinations sharing at most MAX_SHARED_PLAYERS players with the ladders
 *  already chosen (and with `avoid`), so the tiles are different bets; a band falls back to its likeliest combination when
 *  every one of them would repeat. */
function searchLadders(players: ParlayLeg[][], bands: Band[], valid: (legs: ParlayLeg[]) => boolean = () => true, corr?: CorrTable,
  maxLegs = LADDER_MAX_LEGS, avoid: Pick[][] = []): (ParlayLeg[] | null)[] {
  const kept: { legs: ParlayLeg[]; p: number }[][] = bands.map(() => []);
  const top = Math.max(...bands.map((b) => b.hi));
  const rho = corr ? players.map((a) => players.map((b) => (a === b ? 1 : legRho(a[0], b[0], corr)))) : null;
  const correlated = !!rho && rho.some((row, i) => row.some((v, j) => i !== j && v !== 0));
  const idx: number[] = [];
  const chanceOf = (chosen: ParlayLeg[], product: number) => {
    if (!correlated) return product;
    const sub = idx.map((i) => idx.map((j) => rho![i][j]));
    return sub.every((row, a) => row.every((v, b) => a === b || v === 0)) ? product : jointProb(chosen.map((l) => l.prob), chosen.map(() => 1), sub);
  };
  const dfs = (from: number, chosen: ParlayLeg[], dec: number, prob: number) => {
    if (chosen.length >= 2) {
      const b = bands.findIndex((x) => dec >= x.lo && dec < x.hi);
      if (b >= 0 && valid(chosen)) {
        const p = chanceOf(chosen, prob), list = kept[b];
        if (list.length < LADDER_KEEP || p > list[list.length - 1].p) {
          const at = list.findIndex((x) => x.p < p);
          list.splice(at < 0 ? list.length : at, 0, { legs: [...chosen], p });
          if (list.length > LADDER_KEEP) list.pop();
        }
      }
    }
    if (chosen.length === maxLegs) return;
    for (let i = from; i < players.length; i++) {
      for (const leg of players[i]) {
        const next = dec * toDecimal(leg.odds);
        if (next >= top) continue; // prices only grow as legs are added
        chosen.push(leg);
        idx.push(i);
        dfs(i + 1, chosen, next, prob * leg.prob);
        idx.pop();
        chosen.pop();
      }
    }
  };
  dfs(0, [], 1, 1);
  const chosen: ParlayLeg[][] = [];
  return kept.map((list) => {
    const pick = list.find((c) => !overlapsAny(c.legs, [...avoid, ...chosen]))?.legs ?? list[0]?.legs ?? null;
    if (pick) chosen.push(pick);
    return pick;
  });
}

const ladderBlurb = (legs: ParlayLeg[] = []) => `Likely ${legs.some((l) => l.side === "Under") ? "overs and unders" : legs.some((l) => l.kind === "stl" || l.kind === "blk") ? "overs" : `${({ nba: "points, rebounds, assists and threes", nhl: "shots on goal, points and assists", nfl: "rushing and receiving" })[getLeague()]} overs`}${legs.some((l) => l.kind === "ml") ? " and favorites' moneylines" : ""}, on alternate lines where needed, stacked to a modest price.`;

/** Moneylines that can be a ladder rung at this book: likely winners at a price a ladder can use, with a betslip link (as every
 *  rung needs). Each is a "player" of its own with one rung, so a ladder takes at most one per team, and the opposing sides
 *  of a game are never both likely. */
export function moneylineRungs(picks: ParlayLeg[], book: string): ParlayLeg[][] {
  return picks.filter((p) => p.kind === "ml" && p.book === book && !p.flagged && p.prob >= LADDER_MIN_PROB && p.odds >= LADDER_MIN_ODDS
    && linkStatus({ link: p.link ?? null }, "xx") === "direct").map((p) => [p]);
}

/**
 * Ladder parlays at one book: 2-4 different players' overs whose combined price lands in each band, picking the likeliest combo per band.
 * Games may repeat (it's meant to work on a thin slate), so same-game legs are flagged on the result.
 * `plays` (ladderPlayRungs) join as legs; `avoid` are tiles already shown, which a ladder shares at most MAX_SHARED_PLAYERS players with where it can, and never repeats.
 */
export function buildLadderParlays(entries: LadderEntry[], book: string, corr?: CorrTable, moneylines: ParlayLeg[][] = [],
  plays: ParlayLeg[][] = [], avoid: Parlay[] = []): Parlay[] {
  const pool = ladderPool(entries, book, plays, moneylines);
  const maxLegs = plays.length ? LADDER_PLAYS_MAX_LEGS : LADDER_MAX_LEGS;
  // checked inside the search, not on the few combinations it keeps: the likeliest legs are the likely tiles' own, so all of
  // those can overlap. The 5-leg is left out: it extends the 3-leg, and would rule out nearly every likely play.
  const taken = avoid.filter((p) => p.legs.length <= 3).map((p) => players(p.legs));
  const fresh = taken.length ? searchLadders(pool, LADDER_BANDS, (legs) => taken.every((t) => shared(t, legs) <= MAX_SHARED_PLAYERS), corr, maxLegs) : [];
  const any = LADDER_BANDS.every((_, i) => fresh[i]) ? [] : searchLadders(pool, LADDER_BANDS, undefined, corr, maxLegs, fresh.filter((l) => !!l) as ParlayLeg[][]);
  const best = LADDER_BANDS.map((_, i) => fresh[i] ?? any[i] ?? null);
  const seen = new Set(avoid.map((p) => p.legs.map(pickKey).sort().join("&")));   // a tile already shown is never repeated
  const out: Parlay[] = [];
  LADDER_BANDS.forEach((band, i) => {
    const legs = best[i];
    if (!legs) return;
    const sig = legs.map(pickKey).sort().join("&");
    if (seen.has(sig)) return;
    seen.add(sig);
    out.push({ key: band.key, title: band.title, blurb: ladderBlurb(legs), legs, ...priceParlay(legs, corr) });
  });
  return out;
}

// ---------- NBA threes ladders: only made-threes overs, each rung a likely hit (mostly the 1+ and 2+ alternates) ----------
/** Players whose threes ladder is pulled for them. */
export const THREES_PLAYERS = 12;
/** Threes overs whose ladders are pulled to find THREES_PLAYERS usable ones: many of the likeliest have no rung that passes
 *  ladderRungs at the chosen book (no betslip link, 1+ shorter than -1000, 2+ under 60%). On Nov 18, 2026 one of FanDuel's
 *  top 12 had none and four had a single rung, so the tiles chose among about eight players and the same names kept coming up. */
export const THREES_CANDIDATES = 20;
/** Most threes tiles one player appears in on a slate. */
export const THREES_MAX_TILES_PER_PLAYER = 2;
/** Shortest price on a threes rung: 1+ made is usually -500 to -1000, so the usual -400 floor left nothing. */
export const THREES_MIN_ODDS = -1000;
/** One tile per combined-price band. The cheap band keeps every rung at 70%+, which means many short-priced 1+ legs;
 *  the dearer bands accept 2+ lines (usually 60-68%) so they reach the price in fewer legs. */
export const THREES_BANDS = [
  { key: "threes-1", title: "Threes ladder +100 to +150", lo: 2, hi: 2.5, minProb: 0.7, maxLegs: 6 },
  { key: "threes-2", title: "Threes ladder +150 to +225", lo: 2.5, hi: 3.25, minProb: 0.65, maxLegs: 5 },
  { key: "threes-3", title: "Threes ladder +225 to +300", lo: 3.25, hi: 4.0001, minProb: 0.6, maxLegs: 4 },
];

/** For each threes band, the likeliest combination of different players' threes overs at this book whose price lands in it,
 *  each rung at least the band's chance. Skips a tile that repeats an earlier one or one in `existing`. */
export function buildThreesLadders(entries: LadderEntry[], book: string, existing: Parlay[] = [], corr?: CorrTable): Parlay[] {
  // entries come likeliest first: the first THREES_PLAYERS with a usable rung at this book
  const rungs = entries.filter((e) => e.base.kind === "threes").map((e) => ladderRungs(e.base, e.ladder, book, THREES_MIN_ODDS))
    .filter((r) => r.length).slice(0, THREES_PLAYERS);
  const seen = new Set(existing.map((p) => p.legs.map(pickKey).sort().join("&")));
  const out: Parlay[] = [];
  const tiles = new Map<string, number>();   // player -> threes tiles he's in so far
  for (const band of THREES_BANDS) {
    const players = rungs.filter((r) => (tiles.get(r[0].player_id) ?? 0) < THREES_MAX_TILES_PER_PLAYER)
      .map((r) => r.filter((l) => l.prob >= band.minProb)).filter((r) => r.length);
    const [legs] = searchLadders(players, [band], undefined, corr, band.maxLegs, out.map((p) => p.legs));
    if (!legs) continue;
    const sig = legs.map(pickKey).sort().join("&");
    if (seen.has(sig)) continue;
    seen.add(sig);
    for (const l of legs) tiles.set(l.player_id, (tiles.get(l.player_id) ?? 0) + 1);
    out.push({ key: band.key, title: band.title, blurb: `Alternate threes overs, every leg at least ${Math.round(band.minProb * 100)}% likely.`,
      legs, ...priceParlay(legs, corr) });
  }
  return out;
}

/** "2026_05_TB_DAL" -> "TB @ DAL" */
export const gameLabel = (gameId: string) => { const [away, home] = gameTeams(gameId); return `${away} @ ${home}`; };

/**
 * One ladder per game that uses both teams: the likeliest +100 to +300 combination with at least one leg from each side.
 * Plain ladders go to whichever team the model likes; this shows the other team's props too. Skips games where a side has no usable rung,
 * and any tile that repeats one in `existing`; with `plays` (the NBA's), the likeliest combination that doesn't repeat one is used instead.
 */
export function buildBalancedLadders(entries: LadderEntry[], book: string, gameIds: string[], existing: Parlay[] = [], corr?: CorrTable,
  moneylines: ParlayLeg[][] = [], plays: ParlayLeg[][] = []): Parlay[] {
  const seen = new Set(existing.map((p) => p.legs.map(pickKey).sort().join("&")));
  const band: Band = { key: "", title: "", lo: LADDER_BANDS[0].lo, hi: LADDER_BANDS[LADDER_BANDS.length - 1].hi };
  const out: Parlay[] = [];
  for (const gameId of gameIds) {
    const here = (r: ParlayLeg[]) => r[0].game_id === gameId;
    const players = ladderPool(entries.filter((e) => e.base.game_id === gameId), book, plays.filter(here), moneylines.filter(here));
    const teams = [...new Set(players.map((r) => r[0].team))];
    if (teams.length < 2) continue;
    const [legs] = searchLadders(players, [band], (chosen) => teams.every((t) => chosen.some((l) => l.team === t))
      && (!plays.length || !seen.has(chosen.map(pickKey).sort().join("&"))), corr,
      plays.length ? LADDER_PLAYS_MAX_LEGS : LADDER_MAX_LEGS);
    if (!legs) continue;
    const sig = legs.map(pickKey).sort().join("&");
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push({ key: `both-${gameId}`, title: `${gameLabel(gameId)}, both teams`, blurb: "The likeliest ladder with a player from each side of the game.",
      legs, ...priceParlay(legs, corr) });
  }
  return out;
}

// ---------- starter parlays: 4-6 longer-priced overs from the players with the biggest roles ----------
/** The markets starter parlays are built from: the yardage and box-score markets with alternate lines. */
export const starterKinds = (): Kind[] => (getLeague() === "nba" ? ["pts", "reb", "ast", "pra", "pr", "pa"]
  : getLeague() === "nhl" ? ["sog", "hpts", "hast"] : ["rush", "rec", "rr", "pass"]);
/** Shortest price on a leg: these parlays are for payout, so heavy chalk is left to the ladders. */
export const STARTER_MIN_ODDS = -200;
/** Lowest chance a leg needs: a coin flip, so plus-money rungs can join. */
export const STARTER_MIN_PROB = 0.5;
/** Players whose ladders are pulled, biggest role first, and the most a tile's search looks at. */
export const STARTER_TARGETS = 16;
export const STARTER_SEARCH_PLAYERS = 12;
export const STARTER_PER_TEAM = 4;
/** Rungs kept per player, spread across his lines, so a 6-leg search stays quick. */
export const STARTER_RUNGS_PER_PLAYER = 3;
/** One tile per leg count, each capped in price (decimal odds) so a long rung can't turn it into a lottery ticket. At
 *  STARTER_MIN_ODDS or longer, 4 legs start near +400, 5 near +660 and 6 near +1040. */
export const STARTER_BANDS = [
  { key: "starters-4", title: "Starters 4-leg", legs: 4, lo: 1, hi: 11.0001 },   // up to +1000
  { key: "starters-5", title: "Starters 5-leg", legs: 5, lo: 1, hi: 21.0001 },   // up to +2000
  { key: "starters-6", title: "Starters 6-leg", legs: 6, lo: 1, hi: 36.0001 },   // up to +3500
];
export const STARTER_MIN_LEGS = STARTER_BANDS[0].legs;
export const STARTER_MAX_LEGS = STARTER_BANDS[STARTER_BANDS.length - 1].legs;

/** How big a player's role is in each market: where his projection ranks among the slate's overs in that market, 0 (the
 *  smallest) to 1 (the biggest). A percentile, not a ratio, so markets compare: every starting QB's passing yards dwarf a
 *  receiver's, and a center's rebounds a guard's. Ranking by chance instead fills the tiles with bench players' 2.5s, which
 *  are likely because they're small; in the backtest (backend/app/starter_backtest.py) legs from the biggest roles hit
 *  more often against their price, and the matchup grade, which this once filtered on, sorted nothing. */
export function roleScores(picks: Pick[], kinds: Kind[] = starterKinds()): Map<string, number> {
  const out = new Map<string, number>();
  for (const k of kinds) {
    const mus = new Map<string, number>();
    for (const p of picks) if (p.kind === k && p.side === "Over") mus.set(p.player_id, p.mu);
    const sorted = [...mus].sort((a, b) => a[1] - b[1]);
    sorted.forEach(([id], i) => out.set(`${id}|${k}`, sorted.length > 1 ? i / (sorted.length - 1) : 1));
  }
  return out;
}

/** The players to pull ladders for, biggest role first (roleScores), each in the market where his role is biggest, at most
 *  STARTER_PER_TEAM per team. Flagged plays are left out. */
export function starterTargets(picks: Pick[], n = STARTER_TARGETS): Pick[] {
  const kinds = starterKinds();
  const role = roleScores(picks, kinds);
  const score = (p: Pick) => role.get(`${p.player_id}|${p.kind}`) ?? 0;
  const best = new Map<string, Pick>();
  for (const p of picks) {
    if (p.side !== "Over" || !kinds.includes(p.kind) || p.flagged) continue;
    const cur = best.get(p.player_id);
    if (!cur || score(p) > score(cur) || (score(p) === score(cur) && p.prob > cur.prob)) best.set(p.player_id, p);
  }
  const teams = new Map<string, number>();
  const out: Pick[] = [];
  for (const p of [...best.values()].sort((a, b) => score(b) - score(a) || b.prob - a.prob)) {
    const team = `${p.game_id}|${p.team}`;
    if ((teams.get(team) ?? 0) >= STARTER_PER_TEAM) continue;
    teams.set(team, (teams.get(team) ?? 0) + 1);
    out.push(p);
    if (out.length >= n) break;
  }
  return out;
}

/** At most `n` of a player's rungs, evenly spread from his shortest line to his longest. */
export function spreadRungs(rungs: ParlayLeg[], n = STARTER_RUNGS_PER_PLAYER): ParlayLeg[] {
  if (rungs.length <= n) return rungs;
  if (n <= 1) return rungs.slice(0, n);
  return [...new Set(Array.from({ length: n }, (_, i) => Math.round((i * (rungs.length - 1)) / (n - 1))))].map((i) => rungs[i]);
}

/** Starter parlays at one book: for each STARTER_BANDS leg count, the likeliest combination of that many different players'
 *  overs under its price cap, each leg at STARTER_MIN_ODDS or longer, from the STARTER_SEARCH_PLAYERS biggest roles with a
 *  usable rung (`entries` come biggest role first, as starterTargets orders them). Tiles share at most MAX_SHARED_PLAYERS
 *  players with each other and with `avoid` where the pool allows, else repeat the likeliest. */
export function buildStarterParlays(entries: LadderEntry[], book: string, corr?: CorrTable, avoid: Parlay[] = []): Parlay[] {
  const pool = entries.map((e) => spreadRungs(ladderRungs(e.base, e.ladder, book, STARTER_MIN_ODDS, STARTER_MIN_PROB)))
    .filter((r) => r.length).slice(0, STARTER_SEARCH_PLAYERS);
  if (pool.length < STARTER_MIN_LEGS) return [];
  const chosen: Pick[][] = avoid.map((p) => p.legs);
  const best = STARTER_BANDS.map((band) => {
    const [legs] = searchLadders(pool, [band], (ls) => ls.length === band.legs, corr, band.legs, chosen);
    if (legs) chosen.push(legs);
    return legs;
  });
  const blurb = `Overs from the players with the biggest roles in their market, on lines priced ${STARTER_MIN_ODDS} or longer.`;
  const seen = new Set<string>();
  const out: Parlay[] = [];
  STARTER_BANDS.forEach((band, i) => {
    const legs = best[i];
    if (!legs) return;
    const sig = legs.map(pickKey).sort().join("&");
    if (seen.has(sig)) return;
    seen.add(sig);
    // on a small pool the longer tile is often the shorter one plus a leg or two: say so, rather than let it read as a new bet
    const prev = out[out.length - 1];
    const ext = prev && prev.legs.every((l) => legs.some((m) => pickKey(m) === pickKey(l)));
    const added = ext ? legs.filter((m) => !prev.legs.some((l) => pickKey(l) === pickKey(m))).map((l) => l.name) : [];
    out.push({ key: band.key, title: band.title, legs, ...priceParlay(legs, corr), extends: ext ? prev.key : undefined, plainBlurb: blurb,
      blurb: ext ? `The ${prev.legs.length}-leg plus ${added.join(" and ")}. ${blurb}` : blurb });
  });
  return out;
}

/** The likeliest single alternate-line overs at this book (each player's best rung), for browsing and adding one at a time. */
export function ladderProps(entries: LadderEntry[], book: string, minProb = LADDER_PROP_MIN_PROB, n = 12): ParlayLeg[] {
  const out: ParlayLeg[] = [];
  for (const e of entries) {
    const rungs = ladderRungs(e.base, e.ladder, book).filter((r) => r.prob >= minProb);
    if (rungs.length) out.push(rungs.reduce((a, b) => (b.prob > a.prob ? b : a)));
  }
  return out.sort((a, b) => b.prob - a.prob).slice(0, n);
}

/** The same across every book: each player's likeliest line, at the book that pays most for it. */
export function bestLadderProps(entries: LadderEntry[], books: string[], n = 12): ParlayLeg[] {
  const byPlayer = new Map<string, ParlayLeg>();
  for (const l of books.flatMap((b) => ladderProps(entries, b, LADDER_PROP_MIN_PROB, Infinity))) {
    const cur = byPlayer.get(l.player_id);
    // a player's lower over is always the likelier one
    if (!cur || l.line < cur.line || (l.line === cur.line && l.odds > cur.odds)) byPlayer.set(l.player_id, l);
  }
  return [...byPlayer.values()].sort((a, b) => b.prob - a.prob).slice(0, n);
}

// ---------- anytime touchdown parlays ----------
/** Most games' top scorers combined in one touchdown parlay; more than this is a lottery ticket. */
export const TD_MAX_GAMES = 5;
/** Most single-game "each team's top scorer" tiles shown at once. */
export const TD_MAX_GAME_TILES = 4;

const bestBy = <T,>(xs: T[], key: (x: T) => string, score: (x: T) => number): T[] => {
  const best = new Map<string, T>();
  for (const x of xs) {
    const k = key(x), cur = best.get(k);
    if (!cur || score(x) > score(cur)) best.set(k, x);
  }
  return [...best.values()];
};

/**
 * Anytime-TD parlays at one book, from that book's TD picks:
 *  - for each chosen game, the likeliest scorer on each team parlayed together (a same-game parlay);
 *  - the likeliest scorer in each game parlayed across games: every game when none is chosen, else the chosen ones (two or more).
 * The cross-game tile keeps the TD_MAX_GAMES most likely scorers. Flagged plays (model and market far apart) are left out.
 */
export function buildTdParlays(tdPicks: Pick[], book: string, gameIds: string[] = [], corr?: CorrTable): Parlay[] {
  const pool = tdPicks.filter((p) => p.kind === "td" && p.side === "Over" && p.book === book && !p.flagged);
  const inScope = gameIds.length ? pool.filter((p) => gameIds.includes(p.game_id)) : pool;
  const out: Parlay[] = [];
  const make = (key: string, title: string, blurb: string, legs: Pick[]) => out.push({ key, title, blurb, legs, ...priceParlay(legs, corr) });

  for (const gameId of gameIds.slice(0, TD_MAX_GAME_TILES)) {
    const legs = bestBy(pool.filter((p) => p.game_id === gameId), (p) => p.team, (p) => p.prob).sort((a, b) => b.prob - a.prob);
    if (legs.length >= 2) make(`td-${gameId}`, `${gameLabel(gameId)}: top TD each team`, "The likeliest anytime scorer on each side of the game.", legs);
  }
  const perGame = bestBy(inScope, (p) => p.game_id, (p) => p.prob).sort((a, b) => b.prob - a.prob);
  if (perGame.length >= 2 && (gameIds.length === 0 || gameIds.length >= 2)) {
    const legs = perGame.slice(0, TD_MAX_GAMES);
    make("td-games", gameIds.length ? "Top TD from each selected game" : "Top TD from each game",
      perGame.length > legs.length ? `The likeliest scorer in each game, limited to the ${legs.length} most likely.` : "The likeliest anytime scorer in each game.", legs);
  }
  return out;
}

/** A pick as a betslip leg. Links aren't part of a pick; the slip's "Get links" and book switcher fill those in. */
export function pickToLeg(p: ParlayLeg): Leg {
  const base = { playerId: p.player_id, kind: p.kind, side: p.side, line: p.line, book: p.book };
  return { id: legId(base), ...base, name: p.name, team: p.team, opp: p.opp, home: p.home, odds: p.odds,
    link: p.link ?? null, eventLink: p.eventLink ?? null, alt: p.alt ?? false, prob: p.prob, ev: p.ev, gameId: p.game_id };
}
