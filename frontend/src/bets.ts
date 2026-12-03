import type { Kind } from "./api";
import type { Leg } from "./slip";
import { mlLeague } from "./moneyline";

// Tracked bets (backend app/bets.py): the bets a signed-in visitor placed at a book, settled from the box scores. Private
// to their owner; the session cookie identifies them, so these calls carry no admin password.

export type BetStatus = "open" | "won" | "lost" | "push" | "void";
export interface TrackedLeg {
  id: number; game_id: string; gameday: string; kickoff: string; player_id: string; name: string; team: string; opp: string;
  kind: Kind | "custom"; side: "Over" | "Under"; line: number; odds: number; alt: boolean; prob: number | null; ev: number | null;
  actual: number | null; result: "win" | "loss" | "push" | "void" | null;
  /** A moneyline's team's largest lead in the game (fetched for an early-win bet that didn't win outright). */
  lead?: number | null;
  /** The bettor marked it voided by the book though the player played (injury protection, say): it dropped out of the parlay. */
  book_void?: boolean;
  /** The market's fair chance of this leg at kickoff, and what the price taken was worth at it (null until it closes). */
  close_p: number | null; ev_close: number | null;
}
export interface TrackedBet {
  id: number; league: "nfl" | "nba" | "oth"; book: string; kind: "single" | "parlay" | "custom"; stake: number; odds: number; status: BetStatus;
  payout: number | null; profit: number | null; to_pay: number; settled_by: "grading" | "user" | null; notes: string | null; tags: string[];
  /** A custom bet (anything the site can't grade), as the bettor described it; they mark its result. */
  description: string | null;
  /** Placed with a sportsbook's bonus bet: its stake wasn't the bettor's money, so a win pays (and profits) only the winnings. */
  bonus: boolean;
  /** A profit boost, in percent: `odds` is the price before it, and `to_pay` and `payout` include it. */
  boost: number | null;
  /** The most of the stake the boost covers ("boosted up to max $10 wager"); null: all of it. */
  boost_cap: number | null;
  /** A no-sweat bet: what the book refunds as a bonus bet if it loses (at most the stake), and what a lost one earned back. */
  no_sweat: number | null; refund: number;
  /** An early-win token on a single moneyline: the lead (points) that pays it as a win, whatever the final score. */
  early_win: number | null;
  /** Every leg is in and none lost, but a leg that voided or pushed has no known price, so the payout can't be worked out:
   *  the bettor enters what the book paid. */
  needs_payout: boolean;
  /** Recorded after its first game had started (up to LATE_DAYS later): the bettor may have known how it went. */
  late: boolean;
  placed_at: string; settled_at: string | null; started: boolean; legs: TrackedLeg[];
  /** The bet's price measured at the close (a parlay's legs multiplied); null until every leg has closed. */
  ev_close: number | null;
}
export interface BetSummary {
  wins: number; losses: number; pushes: number; open: number; open_stake: number; staked: number; profit: number;
  /** Bonus bets' stakes on settled bets: not in `staked` (they weren't the bettor's money), though their winnings are profit. */
  bonus_staked: number;
  /** Bonus bets earned back from no-sweat bets that lost: not profit until they're bet and win. */
  refunds: number;
  roi: number | null; curve: [string, number][];
  /** Bets with a closing price, the share priced better than the close, and their average EV at the close. */
  clv_n: number; beat_close: number | null; ev_close: number | null;
}
/** A view of My bets: one league, one sportsbook, one tag and the last 1, 3 or 12 months (unset: everything). */
export interface BetFilters { league?: "nfl" | "nba" | "oth"; book?: string; tag?: string; months?: 1 | 3 | 12 }

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/me/${path}`, {
    ...init, credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-Requested-With": "fetch", ...(init.headers as Record<string, string>) },
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body.detail === "string" ? body.detail : "Something went wrong. Try again.");
  return body as T;
}

const query = (f: BetFilters) => {
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)]));
  return qs.size ? `?${qs}` : "";
};
/** The view as a spreadsheet: one row per leg (backend bets.export_csv). */
export const csvUrl = (f: BetFilters) => `/api/me/bets.csv${query(f)}`;

export const myBets = (f: BetFilters) => {
  return call<{ bets: TrackedBet[]; summary: BetSummary; books: string[]; tags: string[]; leagues: string[]; can_read_screenshots: boolean }>(`bets${query(f)}`);
};

// a moneyline's "player" is its team (the slip's id also carries the game: moneyline.ts)
const legBody = (l: Leg) => ({ game_id: l.gameId, player_id: l.kind === "ml" ? l.team : l.playerId, kind: l.kind, side: l.side, line: l.line, odds: l.odds,
  alt: l.alt, prob: l.prob, ev: l.ev });

/** Track a slip group as one parlay (with the price recorded at the book), or each leg as a single at `stake`. */
export async function trackBets(book: string, legs: Leg[], asParlay: boolean, stake: number, parlayOdds: number, tags: string[] = [], promo: PromoBody = { bonus: false }) {
  if (asParlay) return [await call<TrackedBet>("bets", { method: "POST", body: JSON.stringify({ book, kind: "parlay", stake, odds: parlayOdds, tags, ...promo, legs: legs.map(legBody) }) })];
  const out: TrackedBet[] = [];
  for (const l of legs) out.push(await call<TrackedBet>("bets", { method: "POST", body: JSON.stringify({ book, kind: "single", stake, tags, ...promo, legs: [legBody(l)] }) }));
  return out;
}

export const editBet = (id: number, patch: { stake?: number; odds?: number; notes?: string; status?: BetStatus; tags?: string[];
  /** with status "won": what the book actually paid back */ payout?: number } & Partial<PromoBody>) =>
  call<TrackedBet>(`bets/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
export type BetPatch = Parameters<typeof editBet>[1];
/** The bet as an edit leaves it, worked out here so the card shows the change at once (the server's answer replaces it a
 *  moment later): the fields set, the payout if it wins, and a settled result's return. */
export function patchBet(b: TrackedBet, patch: BetPatch): TrackedBet {
  const n = (v: number | undefined, was: number | null) => (v === undefined ? was : v || null);
  const next: TrackedBet = { ...b, ...(patch.stake != null && { stake: patch.stake }), ...(patch.odds != null && { odds: patch.odds }),
    ...(patch.tags && { tags: patch.tags }), ...(patch.notes !== undefined && { notes: patch.notes || null }),
    ...(patch.bonus !== undefined && { bonus: patch.bonus }),
    boost: n(patch.boost, b.boost), boost_cap: n(patch.boost_cap, b.boost_cap), no_sweat: n(patch.no_sweat, b.no_sweat),
    early_win: n(patch.early_win, b.early_win) };
  // only a changed price, stake or promo moves the payout: otherwise the server's own figure stays
  if (["stake", "odds", "bonus", "boost", "boost_cap"].some((k) => k in patch)) {
    const winnings = next.stake * (next.odds > 0 ? next.odds / 100 : 100 / -next.odds);
    next.to_pay = Math.round(promoReturn(next.stake, winnings, promoOf(next)) * 100) / 100;
  }
  if (patch.status) {
    const cost = costOf(next), back = patch.status === "won" ? patch.payout ?? next.to_pay : patch.status === "lost" ? 0 : cost;
    Object.assign(next, patch.status === "open" ? { status: "open", settled_by: null, payout: null, profit: null, needs_payout: false }
      : { status: patch.status, settled_by: "user", payout: back, profit: Math.round((back - cost) * 100) / 100, needs_payout: false });
  }
  return next;
}
/** Mark a parlay leg voided by the book though the player played (injury protection), or hand it back to grading. */
export const markLeg = (betId: number, legId: number, bookVoid: boolean) =>
  call<TrackedBet>(`bets/${betId}/legs/${legId}`, { method: "PATCH", body: JSON.stringify({ book_void: bookVoid }) });
/** The legs of a parlay the bettor can mark voided by the book: graded props and moneylines whose game has started and
 *  that haven't already dropped out. */
export const voidableLegs = (bet: TrackedBet, now = Date.now()) => bet.legs.length < 2 ? [] :
  bet.legs.filter((l) => l.kind !== "custom" && l.result !== "void" && l.result !== "push" && new Date(l.kickoff + "Z").getTime() <= now);
export const deleteBet = (id: number) => call<void>(`bets/${id}`, { method: "DELETE" });

/** The leagues' player markets don't overlap, so a leg's market says which league it's from; a moneyline is in both, so its
 *  game says (as the server works it out). */
const NBA_KINDS = new Set<string>(["pts", "reb", "ast", "threes", "pra", "pr", "pa", "stl", "blk", "dd", "tpl"]);
export const legLeague = (l: { kind: Kind; gameId?: string }) => (l.kind === "ml" ? mlLeague(l.gameId ?? "") : NBA_KINDS.has(l.kind) ? "nba" : "nfl");

/** American odds typed by hand: "+250", "250" or "-110"; null if it isn't a real price. */
export function parseOdds(text: string): number | null {
  const n = Number(text.trim().replace(/^\+/, ""));
  return Number.isInteger(n) && Math.abs(n) >= 100 && Math.abs(n) <= 100_000 ? n : null;
}

/** If it wins, what the book pays back: the stake and winnings, or for a bonus bet only the winnings (its stake isn't returned). */
export const winReturn = (stake: number, winnings: number, bonus: boolean) => (bonus ? winnings : stake + winnings);

// ---------- promos: one a bet ----------
/** A bonus bet (free bet), a profit boost on the winnings, a no-sweat bet (the stake back as a bonus bet if it loses), or an
 *  early-win token (a moneyline paid as a win once its team leads by enough). */
export type PromoKind = "none" | "bonus" | "boost" | "no_sweat" | "early_win";
/** The promo as a form holds it: the boost's percent, the no-sweat refund (blank: the whole stake) and the early win's lead,
 *  as typed. */
export interface Promo { kind: PromoKind; boost: string; refund: string; lead: string; /** the most of the stake a boost covers, as typed (blank: all of it) */ cap: string }
export const NO_PROMO: Promo = { kind: "none", boost: "", refund: "", lead: "", cap: "" };
/** FanDuel's early-win tokens: a moneyline pays once the team is up 10 (NBA) or 17 (NFL). The most a lead can be: backend
 *  bets.MAX_EARLY_WIN. */
export const EARLY_WIN: Record<"nfl" | "nba", number> = { nba: 10, nfl: 17 };
export const MAX_EARLY_WIN = 40;
/** What a profit boost runs to (backend bets.MAX_BOOST). */
export const MAX_BOOST = 500;
export const promoOf = (b: Pick<TrackedBet, "bonus" | "boost" | "no_sweat" | "stake" | "early_win"> & { boost_cap?: number | null }): Promo => ({
  kind: b.bonus ? "bonus" : b.boost ? "boost" : b.no_sweat ? "no_sweat" : b.early_win ? "early_win" : "none",
  boost: b.boost ? String(b.boost) : "", refund: b.no_sweat && b.no_sweat < b.stake ? String(b.no_sweat) : "",
  cap: b.boost && b.boost_cap ? String(b.boost_cap) : "",
  lead: b.early_win ? String(b.early_win) : "" });
/** The early win's lead typed, as whole points from 1 to MAX_EARLY_WIN; null if it isn't one. */
export function leadOf(p: Promo): number | null {
  const n = Number(p.lead.trim());
  return p.kind === "early_win" && Number.isInteger(n) && n >= 1 && n <= MAX_EARLY_WIN ? n : null;
}
/** The boost typed, as a whole percent from 1 to MAX_BOOST; null if it isn't one. */
export function boostPct(p: Promo): number | null {
  const n = Number(p.boost.trim().replace(/%$/, ""));
  return p.kind === "boost" && Number.isInteger(n) && n >= 1 && n <= MAX_BOOST ? n : null;
}
/** The no-sweat refund typed, or the stake when it's blank; null if it isn't a dollar amount. */
export function refundOf(p: Promo, stake: number): number | null {
  if (p.kind !== "no_sweat") return null;
  if (!p.refund.trim()) return stake > 0 ? stake : null;
  const n = Number(p.refund.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.min(n, stake || n) : null;
}
/** The boost's cap typed, in dollars; null when it's blank (the whole stake) or isn't an amount. */
export function capOf(p: Promo): number | null {
  if (p.kind !== "boost" || !p.cap.trim()) return null;
  const n = Number(p.cap.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}
/** The share of the stake a boost lifts: all of it, or the cap's part. */
export const boostShare = (p: Promo, stake: number) => { const c = capOf(p); return c && stake > 0 ? Math.min(c, stake) / stake : 1; };
/** The form's promo is complete: a boost needs its percent (and a cap, if typed, an amount), a no-sweat refund a dollar amount (or blank). */
export const promoReady = (p: Promo, stake: number) =>
  p.kind === "boost" ? boostPct(p) != null && (!p.cap.trim() || capOf(p) != null) : p.kind === "no_sweat" ? !p.refund.trim() || refundOf(p, stake) != null
    : p.kind === "early_win" ? leadOf(p) != null : true;
/** The promo as the server takes it: every field, so switching promos takes the old one off (0 is none). */
export interface PromoBody { bonus: boolean; boost?: number; boost_cap?: number; no_sweat?: number; early_win?: number }
export const promoBody = (p: Promo, stake: number): PromoBody =>
  ({ bonus: p.kind === "bonus", boost: boostPct(p) ?? 0, boost_cap: capOf(p) ?? 0, no_sweat: refundOf(p, stake) ?? 0, early_win: leadOf(p) ?? 0 });
/** If it wins, what the book pays back with the promo: a boost multiplies the winnings (only the cap's share of them, if
 *  it has one), a bonus bet's stake isn't returned. */
export const promoReturn = (stake: number, winnings: number, p: Promo) =>
  winReturn(stake, winnings * (1 + (boostPct(p) ?? 0) / 100 * boostShare(p, stake)), p.kind === "bonus");
/** What a bet cost the bettor: nothing for a bonus bet. */
export const costOf = (b: Pick<TrackedBet, "stake" | "bonus">) => (b.bonus ? 0 : b.stake);

export const money = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(n).toFixed(2)}`;
export const signedMoney = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}$${Math.abs(n).toFixed(2)}`;

export const MAX_TAGS = 6, TAG_LEN = 24;
/** Add a typed tag to a list as the server keeps them: trimmed, at most TAG_LEN long, no repeat ignoring case. */
export function addTag(tags: string[], text: string): string[] {
  const t = text.split(/\s+/).filter(Boolean).join(" ").slice(0, TAG_LEN);
  return !t || tags.length >= MAX_TAGS || tags.some((x) => x.toLowerCase() === t.toLowerCase()) ? tags : [...tags, t];
}

// ---------- bets placed elsewhere (My bets → Add a bet) ----------
/** A player whose game hasn't started, with his game and the markets he's projected in (backend bets.bet_players). */
export interface BetPlayer { player_id: string; name: string; pos: string; team: string; opp: string; game_id: string; kickoff: string; kinds: Kind[];
  /** The game has started (in the last LATE_DAYS days): a bet on it is added late. */
  started?: boolean }
/** How long after a game starts a forgotten bet on it can still be added (backend bets.LATE_DAYS); it's marked late. */
export const LATE_DAYS = 7;
export const findBetPlayers = (league: "nfl" | "nba", q: string) =>
  call<BetPlayer[]>(`bet-players?${new URLSearchParams({ league, q })}`);

/** A prop leg (graded from the box scores), or, in a parlay, a leg the site can't grade, kept in words and marked by hand.
 *  `odds` is the leg's own price: most books show only the parlay's, so a parlay leg may have none. */
export type ManualLeg =
  | { custom?: false; player: BetPlayer; kind: Kind; side: "Over" | "Under"; line: number; odds: number | null }
  | { custom: true; text: string; odds: number | null };
/** A prop bet placed elsewhere: one leg is a single, more a parlay at `parlayOdds`. Graded like any tracked bet (a parlay's
 *  hand-marked legs wait for the bettor). */
export const addPropBet = (book: string, legs: ManualLeg[], stake: number, parlayOdds: number, tags: string[], promo: PromoBody = { bonus: false }) =>
  call<TrackedBet>("bets", { method: "POST", body: JSON.stringify({
    book, stake, tags, ...promo, kind: legs.length > 1 ? "parlay" : "single", odds: legs.length > 1 ? parlayOdds : undefined,
    legs: legs.map((l) => (l.custom ? { kind: "custom", description: l.text, odds: l.odds }
      : { game_id: l.player.game_id, player_id: l.player.player_id, kind: l.kind, side: l.side, line: l.line, odds: l.odds })),
  }) });

// ---------- reading a slip screenshot (backend app/bet_screens.py) ----------
export interface ScreenLeg { graded: boolean; player: BetPlayer | null; kind: Kind | "custom"; side: "Over" | "Under" | ""; line: number; odds: number | null; text: string }
export interface ScreenDraft {
  book: string | null; league: "nfl" | "nba" | null; kind: "single" | "parlay"; odds: number | null; stake: number | null;
  bonus_stake: number | null; to_return: number | null; legs: ScreenLeg[]; notes: string[];
  /** A profit boost on top of `odds`, and whether the slip is a no-sweat bet (only the Claude reader sees these). */
  boost?: number | null; no_sweat?: boolean;
  /** the most of the stake the boost covers, when the slip says ("boosted up to max $10 wager") */
  boost_cap?: number | null;
}
/** A draft bet from a screenshot (a data URL), to check in the Add a bet sheet; nothing is saved. */
export const readScreenshot = (image: string) => call<ScreenDraft>("bets/read-screenshot", { method: "POST", body: JSON.stringify({ image }) });
/** A screenshot shared to the installed app from another app's share menu (Android), held by the service worker
 * (pwa/sw.js): taken once, so it opens a single time; one older than an hour is dropped rather than opened out of the blue.
 * `keep` only looks (signed out: it waits for them to sign in). From an iPhone it's the slip's text instead (holdSharedText). */
export async function takeSharedSlip(keep = false): Promise<File | string | null> {
  const text = takeSharedText(keep);
  if (text) return text;
  if (typeof caches === "undefined") return null;
  try {
    const c = await caches.open("shared-slip");
    const res = await c.match("slip");
    if (!res) return null;
    const fresh = Date.now() - Number(res.headers.get("x-at") ?? 0) <= 3600_000;
    if (!keep || !fresh) await c.delete("slip");
    if (!fresh) return null;
    if (res.headers.get("content-type") === "text/plain") return await res.text();   // shared text, such as a FanDuel share link
    return new File([await res.blob()], decodeURIComponent(res.headers.get("x-name") ?? "slip"), { type: res.headers.get("content-type") ?? "image/png" });
  } catch { return null; }
}
/** An iPhone can't share to a web app, so a Shortcut in its share menu reads the screenshot on the phone (Apple's "Extract
 * Text from Image") and opens /bets#slip=<the text>. Called before the app renders: the text is held in this browser until My
 * bets takes it (it's after the #, so it never reaches the server in the address), and the address is tidied. */
const SLIP_TEXT = "shared-slip-text";
export function holdSharedText() {
  const m = window.location.hash.match(/^#slip=([\s\S]*)$/);
  if (!m) return;
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  try {
    const text = decodeURIComponent(m[1].replace(/\+/g, " ")).slice(0, 20000);
    if (text.trim()) localStorage.setItem(SLIP_TEXT, JSON.stringify({ text, at: Date.now() }));
  } catch { /* a garbled link, or storage off: nothing to open */ }
}
function takeSharedText(keep: boolean): string | null {
  try {
    const held = JSON.parse(localStorage.getItem(SLIP_TEXT) ?? "null") as { text: string; at: number } | null;
    if (!held) return null;
    const fresh = Date.now() - held.at <= 3600_000;
    if (!keep || !fresh) localStorage.removeItem(SLIP_TEXT);
    return fresh ? held.text : null;
  } catch { return null; }
}
/** A slip's text, from either reader, read against the sportsbooks' layouts (backend slip_text) and matched to the board. */
export const readSlipText = (text: string) =>
  call<ScreenDraft>("bets/read-slip-text", { method: "POST", body: JSON.stringify({ text: text.slice(0, 20000) }) });
/** The free way, when Claude isn't set up: OCR reads the screenshot or photo on this device (Tesseract.js, loaded only when needed),
 * and only its text goes to the server, which knows bet365's, FanDuel's, DraftKings' and Fanatics' layouts (backend slip_text). */
export async function readSlipOnDevice(file: Blob, { prepared = false } = {}): Promise<ScreenDraft> {
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("eng");
  try {
    if (!prepared) {
      // cleaned up first (a photo of a screen reads far better: glare, reflections, what's beside the phone); the image as
      // it is if that finds no legs, or the browser can't decode it
      const clean = await createImageBitmap(file).then(forOcr, () => null);
      if (clean) {
        const draft = await readSlipText((await worker.recognize(clean)).data.text);
        if (draft.legs.length) return draft;
      }
    }
    return await readSlipText((await worker.recognize(file)).data.text);
  } finally { await worker.terminate(); }
}
/** A slip's picture made ready for OCR: grey, about 2000px wide, dark text on white, and each pixel made black or white
 * against the brightness around it (an adaptive threshold), so uneven light and glare across a photo don't wash text out. */
export function forOcr(img: ImageBitmap): HTMLCanvasElement {
  const scale = Math.min(3, 2000 / img.width);
  const c = document.createElement("canvas");
  const w = (c.width = Math.round(img.width * scale)), h = (c.height = Math.round(img.height * scale));
  const ctx = c.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h), d = px.data, grey = new Float32Array(w * h);
  let total = 0;
  for (let i = 0; i < w * h; i++) total += grey[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2];
  if (total / (w * h) < 128) for (let i = 0; i < grey.length; i++) grey[i] = 255 - grey[i];   // a dark-mode slip
  const sums = new Float64Array((w + 1) * (h + 1));   // running totals, so each pixel's neighbourhood mean is four lookups
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += grey[y * w + x]; sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + row; }
  }
  const r = Math.max(8, Math.round(w * 0.04));
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const mean = (sums[y1 * (w + 1) + x1] - sums[y0 * (w + 1) + x1] - sums[y1 * (w + 1) + x0] + sums[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
      const v = grey[y * w + x] < mean * 0.88 ? 0 : 255, j = 4 * (y * w + x);
      d[j] = d[j + 1] = d[j + 2] = v; d[j + 3] = 255;
    }
  }
  ctx.putImageData(px, 0, 0);
  return c;
}
/** A DraftKings share link's post id (a DraftKings Social post: backend share_links.find_dk_post), or null. */
export const dkPost = (text: string) =>
  text.match(/(?:draftkings\.com\/(?:[a-z]{2}\/)?social|dksb:\/\/sb\/social(?:web)?)\/post\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)?.[1].toLowerCase() ?? null;
/** A DraftKings share link read on this device, when Claude isn't set up: the server fetches the post's preview image (its
 * small link-preview picture of the slip), and OCR reads it here at three times the size, which it needs for text that small. */
export async function readDkLinkOnDevice(post: string): Promise<ScreenDraft> {
  const res = await fetch(`/api/me/bets/dk-preview/${post}`, { credentials: "same-origin", headers: { "X-Requested-With": "fetch" } });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(typeof body.detail === "string" ? body.detail : "Couldn't open that DraftKings link. Upload a screenshot of the slip instead.");
  }
  const img = await createImageBitmap(await res.blob());
  const canvas = document.createElement("canvas");
  canvas.width = img.width * 3; canvas.height = img.height * 3;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#262626";   // the card's own dark grey, under its transparent corners
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  // light and grey text on a dark card, as dark text on white, stretched to full contrast: Tesseract misses the grey otherwise
  const px = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = px.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const v = Math.max(0, Math.min(255, 255 - (lum - 40) * (255 / 140)));
    d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
  }
  ctx.putImageData(px, 0, 0);
  const big = await new Promise<Blob>((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error("Couldn't read that DraftKings link."))), "image/png"));
  return readSlipOnDevice(big, { prepared: true });   // already prepared for its small, grey text
}

/** A screenshot as a data URL the server accepts: under 5 MB, re-encoded as JPEG (scaled down if need be) when it's bigger. */
export async function screenshotDataUrl(file: File): Promise<string> {
  const read = (blob: Blob) => new Promise<string>((ok, fail) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = fail; r.readAsDataURL(blob); });
  const types = ["image/png", "image/jpeg", "image/webp", "image/gif"];
  if (types.includes(file.type) && file.size < 4.5 * 1024 * 1024) return read(file);
  const img = await createImageBitmap(file);
  const scale = Math.min(1, 2400 / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
  canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.85);
}
/** Anything the site can't grade (a spread, a total, another sport, a boost), before its event starts; marked by hand. */
export const addCustomBet = (b: { book: string; description: string; startsAt: string; league: "nfl" | "nba" | "oth"; odds: number; stake: number; tags: string[]; promo?: PromoBody }) =>
  call<TrackedBet>("bets", { method: "POST", body: JSON.stringify({ kind: "custom", book: b.book, description: b.description, starts_at: b.startsAt,
    league: b.league, odds: b.odds, stake: b.stake, tags: b.tags, ...(b.promo ?? { bonus: false }) }) });

/** Sportsbooks to suggest when typing one in; the bettor can type any other. */
export const COMMON_BOOKS = ["DraftKings", "FanDuel", "BetMGM", "Caesars", "Fanatics", "ESPN BET", "BetRivers", "Hard Rock", "bet365", "PrizePicks", "Underdog"];
