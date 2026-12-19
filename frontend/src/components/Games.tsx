import { IconCalendarOff } from "@tabler/icons-react";
import type { CSSProperties, ReactNode } from "react";
import type { Game, InjuryReport, MoneylineGame, Pick } from "../api";
import { KIND_LABEL, kickoff, pct, weatherShort, weatherText, notableWeather } from "../format";
import { gameStatusCounts } from "./Injuries";
import { favored } from "./Moneylines";
import { blowoutAt } from "./Blowout";
import TeamLogo from "./TeamLogo";
import { gameTeams, getLeague, leagueOfGame } from "../league";
import { matchupColors, shadeVars } from "../teams";
import { BookName } from "./BookBadge";
import { FavStar, InjuryIcon, WeatherIcon } from "./icons";
import EmptyState from "./EmptyState";
import { localWhen } from "../sync";
import { favoritesFirst, useFavorites } from "../favorites";
import SideLabel from "./SideLabel";
import { routeClick } from "./NavLink";
import { gameTransitionName } from "../viewTransition";
import Tick from "./Tick";
import { playKey } from "../priceMemory";
import { started } from "../moneyline";

interface Props {
  games: Game[];
  /** Next week's schedule, previewed under a slate that's down to its last game or two. */
  nextGames?: Game[];
  /** Teams on bye that week, shown under its games. */
  nextByes?: { team: string; record?: string | null }[];
  /** Positive-EV plays across the slate, any order. */
  picks: Pick[];
  moneylines: MoneylineGame[];
  injuries?: InjuryReport;
  onOpen: (gameId: string) => void;
  /** When the next scheduled sync runs, for an empty slate to say when to check back. */
  nextUpdate?: string | null;
}

/** "Dome", "19 mph" (with a wind icon), "72°F": the one weather fact worth a glance on a tile. */
function weatherBit(g: Game): ReactNode {
  const w = g.weather;
  if (!w) return null;
  if (w.indoor) return weatherText(w);
  if (notableWeather(w)) { const { icon, text } = weatherShort(w); return <span className="with-icon"><WeatherIcon name={icon} />{text}</span>; }
  return w.temp != null ? `${Math.round(w.temp)}°F` : null;
}

/** A tile for a game that has started: its matchup and a way into its pregame projections (its prices are off the board). */
function StartedTile({ g, onOpen, favs }: { g: Game; onOpen: Props["onOpen"]; favs: string[] }) {
  const [away, home] = gameTeams(g.game_id);
  const fav = (team: string) => favs.includes(team) && <span className="gt-fav" title="Your team" aria-label="Your team"><FavStar on size={14} /></span>;
  return (
    <a className={`gt gt-started${leagueOfGame(g.game_id) === "nhl" ? " gt-long" : ""}`} style={{ viewTransitionName: gameTransitionName(g.game_id) } as CSSProperties} href={`#game=${encodeURIComponent(g.game_id)}`} onClick={routeClick(() => onOpen(g.game_id))} aria-label={`Open ${g.label}, started`}>
      <span className="gt-top"><span>{kickoff(g.gameday, g.gametime)}</span><span className="badge">Started</span></span>
      <span className="gt-match">
        <span className="gt-team"><TeamLogo team={away} /><span><span className="gt-abbr">{fav(away)}<b>{away}</b>{g.records?.[away] && <span className="gt-rec">{g.records[away].overall}</span>}</span></span></span>
        <span className="gt-at">@</span>
        <span className="gt-team home"><span><span className="gt-abbr">{g.records?.[home] && <span className="gt-rec">{g.records[home].overall}</span>}<b>{home}</b>{fav(home)}</span></span><TeamLogo team={home} /></span>
      </span>
      <span className="gt-go">Projections →</span>
    </a>
  );
}

function Tile({ g, picks, ml, injuries, onOpen, favs }: { g: Game; picks: Pick[]; ml?: MoneylineGame; injuries?: InjuryReport; onOpen: Props["onOpen"]; favs: string[] }) {
  const [away, home] = gameTeams(g.game_id);
  const top = picks[0];
  const inj = injuries ? gameStatusCounts([...(injuries.teams[away] ?? []), ...(injuries.teams[home] ?? [])]) : null;
  const injText = inj && [inj.out && `${inj.out} out`, inj.doubtful && `${inj.doubtful} doubtful`, inj.questionable && `${inj.questionable} questionable`, inj.dayToDay && `${inj.dayToDay} day-to-day`].filter(Boolean).join(" · ");
  const [a, h] = ml?.sides ?? [];
  const wx = weatherBit(g);
  const blow = blowoutAt(ml);
  const [awayColor, homeColor] = matchupColors(away, home);
  const fav = (team: string) => favs.includes(team) && <span className="gt-fav" title="Your team" aria-label="Your team"><FavStar on size={14} /></span>;
  const longRecords = leagueOfGame(g.game_id) === "nhl";   // hockey's W-L-OTL; an NFL tie keeps the usual layout
  const rec = (team: string, at: "home" | "road") => {
    const r = g.records?.[team];
    return r && <span className="gt-rec" title={`${r.overall} this season${r[at] ? ` · ${r[at]} ${at === "home" ? "at home" : "on the road"}` : ""}`}>{r.overall}</span>;
  };
  return (
    <a className={`gt${longRecords ? " gt-long" : ""}`} style={{ viewTransitionName: gameTransitionName(g.game_id) } as CSSProperties} href={`#game=${encodeURIComponent(g.game_id)}`} onClick={routeClick(() => onOpen(g.game_id))} aria-label={`Open ${g.label}`}>
      <span className="gt-top"><span>{kickoff(g.gameday, g.gametime)}</span>{wx && <span>{wx}</span>}</span>
      <span className="gt-match">
        <span className="gt-team"><TeamLogo team={away} /><span><span className="gt-abbr">{fav(away)}<b>{away}</b>{rec(away, "road")}</span>{a && <small>{pct(a.prob, 0)}</small>}</span></span>
        <span className="gt-at">@</span>
        <span className="gt-team home"><span><span className="gt-abbr">{rec(home, "home")}<b>{home}</b>{fav(home)}</span>{h && <small>{pct(h.prob, 0)}</small>}</span><TeamLogo team={home} /></span>
      </span>
      {a && h
        ? <span className="ml-bar gt-bar" aria-hidden><i className="tbar" style={{ width: `${a.prob * 100}%`, ...shadeVars(awayColor) }} /><i className="tbar" style={{ width: `${h.prob * 100}%`, ...shadeVars(homeColor) }} /></span>
        : <span className="gt-bar gt-bar-empty" aria-hidden />}
      <span className="gt-line mut">{ml ? (ml.spread != null ? `Spread: ${favored(ml, ml.spread)}` : `Model: ${favored(ml, ml.margin)}`) : "No moneyline yet"}{ml?.total != null && ` · Total ${ml.total}`}</span>
      {blow && <span className={`gt-line gt-blow mut${blow.p >= 0.3 ? " hot" : ""}`} title="Chance the game is decided by 20 or more points, either way">20+ pt blowout: <b>{pct(blow.p, 0)}</b></span>}
      <span className="gt-prop">
        <span className="tile-label">Top prop</span>
        {top ? <>
          <span className="gt-prop-main"><b>{top.name}</b> <SideLabel kind={top.kind} side={top.side} line={top.line} /></span>
          <span className="mut">{KIND_LABEL[top.kind]} · <Tick id={playKey(top)} what="odds" v={top.odds} /> <BookName book={top.book} size={14} /> · <span className="ev-text"><Tick id={playKey(top)} what="ev" v={top.ev} /> EV</span></span>
        </> : <span className="mut">No +EV props yet</span>}
      </span>
      <span className="gt-foot">
        <span>{picks.length ? `${picks.length} +EV prop${picks.length === 1 ? "" : "s"}` : ""}</span>
        <span>{inj == null ? "" : injText ? <span className="with-icon"><InjuryIcon size={14} stroke={1.75} aria-hidden />{injText}</span> : getLeague() !== "nfl" ? "No injuries listed" : "No game statuses yet"}</span>
      </span>
      <span className="gt-go">Game overview →</span>
    </a>
  );
}

/** A slate this small is the tail of the week (Monday night): next week's schedule fills the page under it. */
const PREVIEW_UNDER = 3;

/** Next week's games, kickoff and matchup only: no projections or lines until the week's first sync. */
function NextWeek({ games, byes = [] }: { games: Game[]; byes?: Props["nextByes"] }) {
  const { teams: favs } = useFavorites();
  const days = new Map<string, Game[]>();
  for (const g of games) days.set(g.gameday, [...(days.get(g.gameday) ?? []), g]);
  const dayName = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
  return (
    <section className="next-week" aria-label="Next week's games">
      <h2 className="parlay-h">Next week <small>projections and props arrive with the first sync after this week's games</small></h2>
      <div className="card next-week-list">
        {[...days].map(([d, gs]) => (
          <div key={d} className="nw-day">
            <h3>{dayName(d)}</h3>
            <ul>
              {gs.map((g) => {
                const [away, home] = gameTeams(g.game_id);
                return (
                  <li key={g.game_id}>
                    <span className="nw-time mut">{g.gametime ? kickoff(g.gameday, g.gametime).replace(/^\S+\s/, "") : ""}</span>
                    <span className="nw-team"><TeamLogo team={away} size={22} /><b>{away}</b>{favs.includes(away) && <span className="gt-fav" title="Your team"><FavStar on size={12} /></span>}<small className="mut">{g.records?.[away]?.overall}</small></span>
                    <span className="mut">@</span>
                    <span className="nw-team"><TeamLogo team={home} size={22} /><b>{home}</b>{favs.includes(home) && <span className="gt-fav" title="Your team"><FavStar on size={12} /></span>}<small className="mut">{g.records?.[home]?.overall}</small></span>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {byes.length > 0 && (
          <div className="nw-day nw-byes">
            <h3>Bye</h3>
            <ul>
              {byes.map((b) => (
                <li key={b.team}><span className="nw-team"><TeamLogo team={b.team} size={22} /><b>{b.team}</b>{b.record && <small className="mut">{b.record}</small>}</span></li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

/** The slate: one tile per game with its win chances, top prop and injury count. A tile opens that game's overview. */
export default function Games({ games, nextGames = [], nextByes = [], picks, moneylines, injuries, onOpen, nextUpdate }: Props) {
  const { teams: favs } = useFavorites();
  if (!games.length) return <>
    <EmptyState icon={IconCalendarOff} title="No games on the slate yet">They appear after the next scheduled update{nextUpdate ? `, ${localWhen(nextUpdate)}` : ""}.</EmptyState>
    {nextGames.length > 0 && <NextWeek games={nextGames} byes={nextByes} />}
  </>;
  const nba = getLeague() !== "nfl";   // a daily league: the next two dates, not a week
  const byGame = new Map<string, Pick[]>();
  for (const p of [...picks].filter((p) => !p.flagged).sort((x, y) => y.ev - x.ev)) byGame.set(p.game_id, [...(byGame.get(p.game_id) ?? []), p]);
  const mlByGame = new Map(moneylines.map((m) => [m.game_id, m]));
  // a game that has started drops to the bottom, under its own header, so its projections can be checked as it plays
  const now = Date.now();
  const upcoming = games.filter((g) => !started(g, now));
  const begun = games.filter((g) => started(g, now));
  return (
    <>
    {upcoming.length > 0 && <section className="gt-grid" aria-label={nba ? "Upcoming games" : "This week's games"}>
      {favoritesFirst(upcoming, favs).map((g) => <Tile key={g.game_id} g={g} picks={byGame.get(g.game_id) ?? []} ml={mlByGame.get(g.game_id)} injuries={injuries} onOpen={onOpen} favs={favs} />)}
    </section>}
    {begun.length > 0 && <section className="gt-started-sec" aria-labelledby="gt-started-h">
      <h2 id="gt-started-h" className="parlay-h">Started <small>· {begun.length} · props and prices are off the board; the pregame projections stay up</small></h2>
      <div className="gt-grid">{favoritesFirst(begun, favs).map((g) => <StartedTile key={g.game_id} g={g} onOpen={onOpen} favs={favs} />)}</div>
    </section>}
    {games.length < PREVIEW_UNDER && nextGames.length > 0 && <NextWeek games={nextGames} byes={nextByes} />}
    </>
  );
}
