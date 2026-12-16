import type { CSSProperties } from "react";
import { getLeague, type League } from "./league";

/** Team colors (primary, secondary) and logos, keyed by the nflverse abbreviations the API uses. Logos are ESPN's, as linked by nflverse. */
const TEAMS: Record<string, [string, string]> = {
  ARI: ["#97233F", "#FFB612"], ATL: ["#A71930", "#000000"], BAL: ["#241773", "#9E7C0C"], BUF: ["#00338D", "#C60C30"],
  CAR: ["#0085CA", "#101820"], CHI: ["#0B162A", "#C83803"], CIN: ["#FB4F14", "#000000"], CLE: ["#FF3C00", "#311D00"],
  DAL: ["#003594", "#869397"], DEN: ["#FB4F14", "#002244"], DET: ["#0076B6", "#B0B7BC"], GB: ["#203731", "#FFB612"],
  HOU: ["#03202F", "#A71930"], IND: ["#002C5F", "#A2AAAD"], JAX: ["#006778", "#D7A22A"], KC: ["#E31837", "#FFB81C"],
  LA: ["#003594", "#FFA300"], LAC: ["#0080C6", "#FFC20E"], LV: ["#000000", "#A5ACAF"], MIA: ["#008E97", "#FC4C02"],
  MIN: ["#4F2683", "#FFC62F"], NE: ["#002244", "#C60C30"], NO: ["#D3BC8D", "#101820"], NYG: ["#0B2265", "#A71930"],
  NYJ: ["#125740", "#000000"], PHI: ["#004C54", "#A5ACAF"], PIT: ["#FFB612", "#101820"], SEA: ["#002244", "#69BE28"],
  SF: ["#AA0000", "#B3995D"], TB: ["#D50A0A", "#34302B"], TEN: ["#0C2340", "#4B92DB"], WAS: ["#5A1414", "#FFB612"],
};
/** NBA team colors, keyed by ESPN's abbreviations (the NBA API's); from ESPN's team list. */
const NBA_TEAMS: Record<string, [string, string]> = {
  ATL: ["#C8102E", "#FDB927"], BOS: ["#008348", "#BA9653"], BKN: ["#000000", "#FFFFFF"], CHA: ["#008CA8", "#1D1060"],
  CHI: ["#CE1141", "#000000"], CLE: ["#860038", "#BC945C"], DAL: ["#0064B1", "#BBC4CA"], DEN: ["#0E2240", "#FEC524"],
  DET: ["#1D428A", "#C8102E"], GS: ["#FDB927", "#1D428A"], HOU: ["#CE0E2D", "#000000"], IND: ["#0C2340", "#FFD520"],
  LAC: ["#12173F", "#C8102E"], LAL: ["#552583", "#FDB927"], MEM: ["#5D76A9", "#12173F"], MIA: ["#98002E", "#000000"],
  MIL: ["#00471B", "#EEE1C6"], MIN: ["#266092", "#79BC43"], NO: ["#0A2240", "#B4975A"], NY: ["#1D428A", "#F58426"],
  OKC: ["#007AC1", "#EF3B24"], ORL: ["#0150B5", "#9CA0A3"], PHI: ["#1D428A", "#E01234"], PHX: ["#29127A", "#E56020"],
  POR: ["#E03A3E", "#000000"], SAC: ["#5A2D81", "#6A7A82"], SA: ["#000000", "#C4CED4"], TOR: ["#D91244", "#000000"],
  UTAH: ["#4E008E", "#79A3DC"], WSH: ["#E31837", "#002B5C"],
};
/** NHL team colors, keyed by ESPN's abbreviations (the NHL feed's); from ESPN's team list. */
const NHL_TEAMS: Record<string, [string, string]> = {
  ANA: ["#FC4C02", "#000000"], BOS: ["#231F20", "#FDB71A"], BUF: ["#00468B", "#FDB71A"], CGY: ["#DD1A32", "#000000"],
  CAR: ["#E30426", "#000000"], CHI: ["#E31937", "#000000"], COL: ["#860038", "#005EA3"], CBJ: ["#002D62", "#E31937"],
  DAL: ["#20864C", "#000000"], DET: ["#E30526", "#FFFFFF"], EDM: ["#00205B", "#FF4C00"], FLA: ["#E51937", "#002D62"],
  LA: ["#121212", "#A2AAAD"], MIN: ["#124734", "#AE122A"], MTL: ["#C41230", "#013A81"], NSH: ["#FDBA31", "#002D62"],
  NJ: ["#E30B2B", "#000000"], NYI: ["#00529B", "#F47D31"], NYR: ["#0056AE", "#E51937"], OTT: ["#DD1A32", "#B79257"],
  PHI: ["#FE5823", "#000000"], PIT: ["#000000", "#FDB71A"], SJ: ["#00788A", "#070707"], SEA: ["#000D33", "#A3DCE4"],
  STL: ["#0070B9", "#FDB71A"], TB: ["#003E7E", "#FFFFFF"], TOR: ["#003E7E", "#FFFFFF"], UTAH: ["#000000", "#7AB2E1"],
  VAN: ["#003E7E", "#00843D"], VGK: ["#B4975A", "#344043"], WSH: ["#D71830", "#0B1F41"], WPG: ["#002D62", "#C41230"],
};
const BY_LEAGUE: Record<League, Record<string, [string, string]>> = { nfl: TEAMS, nba: NBA_TEAMS, nhl: NHL_TEAMS };
/** The current league's colors (the leagues' abbreviations overlap: DAL, DEN, DET, MIA, ...). */
const colors = () => BY_LEAGUE[getLeague()];
/** ESPN's file names where they differ from nflverse's abbreviations. */
const ESPN_SLUG: Record<string, string> = { LA: "lar", WAS: "wsh" };

/** NFL teams' full names (the search box finds a team's drawer by them). */
export const NFL_NAMES: Record<string, string> = {
  ARI: "Arizona Cardinals", ATL: "Atlanta Falcons", BAL: "Baltimore Ravens", BUF: "Buffalo Bills", CAR: "Carolina Panthers", CHI: "Chicago Bears",
  CIN: "Cincinnati Bengals", CLE: "Cleveland Browns", DAL: "Dallas Cowboys", DEN: "Denver Broncos", DET: "Detroit Lions", GB: "Green Bay Packers",
  HOU: "Houston Texans", IND: "Indianapolis Colts", JAX: "Jacksonville Jaguars", KC: "Kansas City Chiefs", LA: "Los Angeles Rams",
  LAC: "Los Angeles Chargers", LV: "Las Vegas Raiders", MIA: "Miami Dolphins", MIN: "Minnesota Vikings", NE: "New England Patriots",
  NO: "New Orleans Saints", NYG: "New York Giants", NYJ: "New York Jets", PHI: "Philadelphia Eagles", PIT: "Pittsburgh Steelers",
  SEA: "Seattle Seahawks", SF: "San Francisco 49ers", TB: "Tampa Bay Buccaneers", TEN: "Tennessee Titans", WAS: "Washington Commanders",
};

/** NBA and NHL teams' full names, by the ESPN abbreviations their APIs use (the backends' TEAM_NAMES). */
const NBA_NAMES: Record<string, string> = {
  ATL: "Atlanta Hawks", BKN: "Brooklyn Nets", BOS: "Boston Celtics", CHA: "Charlotte Hornets", CHI: "Chicago Bulls", CLE: "Cleveland Cavaliers",
  DAL: "Dallas Mavericks", DEN: "Denver Nuggets", DET: "Detroit Pistons", GS: "Golden State Warriors", HOU: "Houston Rockets", IND: "Indiana Pacers",
  LAC: "Los Angeles Clippers", LAL: "Los Angeles Lakers", MEM: "Memphis Grizzlies", MIA: "Miami Heat", MIL: "Milwaukee Bucks",
  MIN: "Minnesota Timberwolves", NO: "New Orleans Pelicans", NY: "New York Knicks", OKC: "Oklahoma City Thunder", ORL: "Orlando Magic",
  PHI: "Philadelphia 76ers", PHX: "Phoenix Suns", POR: "Portland Trail Blazers", SA: "San Antonio Spurs", SAC: "Sacramento Kings",
  TOR: "Toronto Raptors", UTAH: "Utah Jazz", WSH: "Washington Wizards",
};
const NHL_NAMES: Record<string, string> = {
  ANA: "Anaheim Ducks", BOS: "Boston Bruins", BUF: "Buffalo Sabres", CAR: "Carolina Hurricanes", CBJ: "Columbus Blue Jackets", CGY: "Calgary Flames",
  CHI: "Chicago Blackhawks", COL: "Colorado Avalanche", DAL: "Dallas Stars", DET: "Detroit Red Wings", EDM: "Edmonton Oilers", FLA: "Florida Panthers",
  LA: "Los Angeles Kings", MIN: "Minnesota Wild", MTL: "Montréal Canadiens", NJ: "New Jersey Devils", NSH: "Nashville Predators",
  NYI: "New York Islanders", NYR: "New York Rangers", OTT: "Ottawa Senators", PHI: "Philadelphia Flyers", PIT: "Pittsburgh Penguins",
  SEA: "Seattle Kraken", SJ: "San Jose Sharks", STL: "St Louis Blues", TB: "Tampa Bay Lightning", TOR: "Toronto Maple Leafs", UTAH: "Utah Mammoth",
  VAN: "Vancouver Canucks", VGK: "Vegas Golden Knights", WPG: "Winnipeg Jets", WSH: "Washington Capitals",
};
/** Every league's teams by name: the team drawer's links and the search box's Teams group. */
export const TEAM_NAMES: Record<League, Record<string, string>> = { nfl: NFL_NAMES, nba: NBA_NAMES, nhl: NHL_NAMES };

/** Nicknames the search box also finds a team by. */
export const TEAM_NICKNAMES: Record<League, Record<string, string>> = {
  nfl: { SF: "niners", NE: "pats", TB: "bucs", JAX: "jags", PHI: "birds", WAS: "commies", LV: "vegas", LA: "la rams", LAC: "bolts", GB: "pack" },
  nba: { GS: "dubs", PHI: "sixers", MIN: "wolves", POR: "blazers", CLE: "cavs", DAL: "mavs", SA: "spurs", OKC: "okc", NO: "pels", LAL: "la lakers", LAC: "la clippers" },
  nhl: { TB: "bolts", VGK: "knights vegas", CBJ: "jackets", MTL: "habs montreal", TOR: "leafs", NJ: "devils", CAR: "canes", COL: "avs", PIT: "pens", STL: "st. louis" },
};

/** The search box's Teams group for a league: each team by name, abbreviation and nicknames, opening its drawer. */
export const teamSearch = (league: League, open: (team: string) => void) =>
  Object.entries(TEAM_NAMES[league]).map(([team, name]) => ({ team, name, keywords: TEAM_NICKNAMES[league][team], go: () => open(team) }));

/** Every team in a league, alphabetical by abbreviation (the favorite-team picker). */
export const teamsOf = (league: League) => Object.keys(BY_LEAGUE[league]).sort();

/** A team's logo from ESPN, scaled down by ESPN's image service to `px` (pass about twice the shown size, for sharp
 *  screens): the original files are 500 px, ~40 KB each, against ~4 KB at 80 px. Sizes snap to a few so every logo of
 *  a size shares one cached file. */
export const teamLogo = (team: string, league: League = getLeague(), px = 80) => {
  const file = league !== "nfl" ? (team in BY_LEAGUE[league] ? `${league}/500/${team.toLowerCase()}` : null)
    : team in TEAMS ? `nfl/500/${ESPN_SLUG[team] ?? team.toLowerCase()}` : null;
  if (!file) return null;
  const w = LOGO_SIZES.find((s) => s >= px);
  return w ? `https://a.espncdn.com/combiner/i?img=/i/teamlogos/${file}.png&w=${w}&h=${w}` : `https://a.espncdn.com/i/teamlogos/${file}.png`;
};
const LOGO_SIZES = [40, 80, 160];

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** Relative luminance (0 black .. 1 white). */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const distance = (a: string, b: string) => { const [x, y] = [rgb(a), rgb(b)]; return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };
/** Below this, two colors read as the same team next to each other (navy vs navy). */
const CLASH = 90;
/** Below this, two bars read as one color even when neither team has another to switch to. */
const SAME = 50;
/** Darker than this disappears on the dark theme's navy cards. */
const TOO_DARK = 0.03;
/** Lighter than this disappears on the light theme's white cards (DET, TB and TOR's white secondaries). */
const TOO_LIGHT = 0.8;

export interface TeamShade { light: string; dark: string; ink: string; inkDark: string }
/** White text on a bar color unless it would fall under 3:1 (luminance above 0.30: VGK's gold, the grey fallback, light blues). */
const ink = (c: string) => (luminance(c) > 0.3 ? "#101820" : "#fff");
const shade = (light: string, dark: string): TeamShade => ({ light, dark, ink: ink(light), inkDark: ink(dark) });
const FALLBACK: [string, string] = ["#5b6472", "#9aa3b2"];

/**
 * Each side's bar color in light and dark themes, plus a readable text color on it. The home team switches to its secondary color when the two
 * primaries would look alike, a near-black color is swapped for the secondary on the dark theme, and a near-white one never
 * stands in on the light theme.
 */
export function matchupColors(away: string, home: string): [TeamShade, TeamShade] {
  const [a1, a2] = colors()[away] ?? FALLBACK;
  const [h1, h2] = colors()[home] ?? FALLBACK;
  const pick = (first: string, second: string, other: string) => (distance(first, other) < CLASH && distance(second, other) >= CLASH ? second : first);
  const darkOf = (c: string, alt: string) => (luminance(c) < TOO_DARK ? alt : c);
  const lightOf = (c: string, alt: string) => (luminance(c) > TOO_LIGHT ? alt : c);
  const aLight = lightOf(a1, a2);
  const aDark = darkOf(a1, a2);
  const usual = pick(h1, h2, a1);
  // a near-white pick (DET, TB, TOR's secondary) vanishes on the light theme; when the primary is the only other choice and
  // it clashes, the home side goes neutral grey rather than matching the away team
  const hLight = luminance(usual) <= TOO_LIGHT ? usual : lightOf(h1, h2);
  // on the dark theme a clash never switches to a near-black secondary (ATL next to CHI would turn invisible)
  const hDark = pick(darkOf(h1, h2), darkOf(h2, h1), aDark);
  // still all but the same color as the away side (two reds, two navies): the home side goes to whichever neutral grey stands apart
  const apart = (c: string, other: string) => (distance(c, other) >= SAME ? c
    : [...FALLBACK].sort((x, y) => distance(y, other) - distance(x, other))[0]);
  return [shade(aLight, aDark), shade(apart(hLight, aLight), apart(hDark, aDark))];
}

/** CSS custom properties for one side of a team-colored bar (see .tbar in styles.css). */
export const shadeVars = (s: TeamShade) => ({ "--tc": s.light, "--tc-dark": s.dark, "--ti": s.ink, "--ti-dark": s.inkDark }) as CSSProperties;
