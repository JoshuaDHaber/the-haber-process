/** Which league the page shows. One league is on screen at a time, so shared code (API paths, team colors and
 * logos) reads it from here instead of every component passing it down; main.tsx remounts the app on a switch. */
import { leagueFromPath } from "./route";

export type League = "nfl" | "nba" | "nhl";
/** The NBA and NHL: a slate of game dates and per-minute projections, sharing one shell (NbaApp.tsx). */
export type DailyLeague = "nba" | "nhl";
export const LEAGUES: League[] = ["nfl", "nba", "nhl"];
export const LEAGUE_NAME: Record<League, string> = { nfl: "NFL", nba: "NBA", nhl: "NHL" };
export const isDaily = (l: League): l is DailyLeague => l !== "nfl";
const KEY = "league";
/** NBA game ids carry the date: 2027_20261020_BOS_DET (NFL ids: 2026_07_BUF_KC); NHL ids are the NBA's behind "nhl_". */
const NBA_GAME = /^\d{4}_\d{8}_/;
const NHL_GAME = /^nhl_/;
/** The league a game id belongs to. */
export const leagueOfGame = (id: string): League => (NHL_GAME.test(id) ? "nhl" : NBA_GAME.test(id) ? "nba" : "nfl");
/** Where a league's data lives under /api: /api/nba/..., /api/nhl/..., the NFL's at the top. */
export const apiPrefix = (l: League) => (l === "nfl" ? "" : `${l}/`);

function initial(): League {
  if (typeof window === "undefined") return "nfl";   // tests have no window
  const path = leagueFromPath();
  if (path) return path;   // /nba/... is the NBA, /nhl/... the NHL, any other section the NFL; the front page falls through
  const game = new URLSearchParams(window.location.hash.slice(1)).get("game");
  if (game) return leagueOfGame(game);   // a shared game link opens in its own league
  try { const l = localStorage.getItem(KEY); return l === "nba" || l === "nhl" ? l : "nfl"; } catch { return "nfl"; }
}

let current: League = initial();
export const getLeague = () => current;
export function setLeague(l: League) {
  current = l;
  try { localStorage.setItem(KEY, l); } catch { /* private mode: not remembered */ }
}

/** [away, home] from any league's game id: they're always its last two parts ("2026_09_KC_DEN", "nhl_2027_20261212_BOS_NYR"). */
export const gameTeams = (gameId: string) => gameId.split("_").slice(-2);
