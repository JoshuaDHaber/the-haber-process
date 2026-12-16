import { useQuery } from "@tanstack/react-query";
import { TOOLTIP_STYLE } from "../chartTooltip";
import { useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell as BarCell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, type Kind, type MoneylineGame, type SoftSpot, type TeamDetail, type TeamGame } from "../api";
import { useBetSlip } from "../BetSlipContext";
import { KIND_LABEL, kickoff, matchup, pct, timeAgo } from "../format";
import { sidePick, started } from "../moneyline";
import { BookName } from "./BookBadge";
import { LoadError } from "./EmptyState";
import { ShareTable } from "./GameContext";
import { keyInjuries, keyWho } from "./Injuries";
import { matchupText } from "./MatchupGrade";
import { spotWho } from "./SoftSpots";
import { MoneylineAdd } from "./Moneylines";
import Sheet from "./Sheet";
import Skeleton from "./Skeleton";
import TeamLogo from "./TeamLogo";
import Tick from "./Tick";

interface Props {
  team: string;
  /** The page's sportsbook ("all": the best price anywhere), for the next game's moneyline. */
  book: string;
  onSelect: (id: string, kind: Kind) => void;
  /** Open the next game's page (it's on the slate). */
  onGame: (gameId: string) => void;
  /** The game page open under the drawer, if any: its own link isn't offered there. */
  openGameId: string | null;
  onClose: () => void;
}

/** Games in the margin chart: about a half season, so the bars stay readable on a phone. */
const CHART_GAMES = 10;
/** Results listed before "Show all". */
const LIST_GAMES = 6;
/** Depth slots shown at each end of the defense's grades. */
const SPOTS = 3;

const coarse = () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
const result = (g: TeamGame) => (g.pf > g.pa ? "W" : g.pf < g.pa ? "L" : "T");
/** The team's spread as a line: favored by 3.5 is "−3.5", an underdog "+3.5". */
export const spreadText = (s: number | null) => (s == null ? null : s === 0 ? "PK" : s > 0 ? `−${s}` : `+${-s}`);
const atsWord = { W: "covered", L: "didn't cover", P: "push" } as const;
const ouWord = { O: "over", U: "under", P: "push" } as const;
/** "W3" as words: "won 3 straight", "lost 1". */
const streakText = (s: string | null) => {
  if (!s) return null;
  const n = Number(s.slice(1)), word = s[0] === "W" ? "won" : s[0] === "L" ? "lost" : "tied";
  return n > 1 ? `${word} ${n} straight` : `${word} last game`;
};
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
/** "12-5" (a tie: "12-5-1"), or hockey's "12-5-2": wins, regulation losses, and losses after regulation. */
export function recordOf(games: TeamGame[], hockey: boolean) {
  const w = games.filter((g) => g.pf > g.pa).length, l = games.filter((g) => g.pf < g.pa).length;
  if (hockey) { const otl = games.filter((g) => g.pf < g.pa && g.ot).length; return `${w}-${l - otl}-${otl}`; }
  const t = games.length - w - l;
  return `${w}-${l}${t ? `-${t}` : ""}`;
}
const shortDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
/** A game's label on the chart: the NFL's week ("W14"), else its date ("12/14"). */
const tickOf = (g: TeamGame) => (g.week != null ? `W${g.week}` : `${Number(g.date.slice(5, 7))}/${Number(g.date.slice(8))}`);
const whenOf = (g: TeamGame) => (g.week != null ? `Week ${g.week}` : shortDate(g.date));
const cap = (x: string) => x[0].toUpperCase() + x.slice(1);

/** A team's drawer: its record (NFL: also against the spread and over/under), its next game with the moneyline, how its last
 *  games went (margins, then the scores, the NFL's with the closing lines), and, when it's on the slate, its key injuries,
 *  how its defense grades by depth slot (NBA/NHL: by position), and who gets the ball (NBA/NHL: the game script read). */
export default function TeamDrawer({ team, book, onSelect, onGame, openGameId, onClose }: Props) {
  const q = useQuery({ queryKey: ["team", team, book], queryFn: () => api.team(team, book),
    // a new book keeps this team's numbers up while the price reloads; a new team starts clean
    placeholderData: (prev) => (prev?.team === team ? prev : undefined) });
  const slip = useBetSlip();
  const d = q.data;
  return (
    <Sheet label={d ? `${d.name}: team detail` : "Team detail"} overlayClass={slip.staleSince ? "odds-stale" : ""} onClose={onClose}>
      {q.isPending && <Skeleton kind="panel" label="Loading the team…" />}
      {q.isError && !d && <LoadError what="this team" retry={q.refetch} />}
      {d && (
        <div className={q.isPlaceholderData ? "refreshing" : undefined} aria-busy={q.isPlaceholderData}>
          <div className="player-head">
            <span className="team-avatar"><TeamLogo team={d.team} league={d.league} size={64} /></span>
            <div>
              <h2>{d.name}</h2>
              <div className="mut">{d.team} · {d.season_label ?? d.season} season{streakText(d.streak) && ` · ${streakText(d.streak)}`}{d.bye_week != null && ` · bye week ${d.bye_week}`}</div>
            </div>
          </div>
          <Facts d={d} />
          <NextGame d={d} book={book} stale={slip.staleSince} onGame={onGame} here={d.next?.game_id === openGameId} />
          {d.next && !d.next.on_slate && (
            <p className="mut board-note">{d.next.week != null
              ? <>{d.team} isn't on this week's slate, so its price, key injuries, defense grades and usage fill in with week {d.next.week}'s update.</>
              : <>{d.team}'s next game isn't on the slate yet, so its price, key injuries and defense grades fill in once it is, a day or two before.</>}</p>
          )}
          <Form d={d} />
          <Results d={d} />
          {d.next?.on_slate && <Injuries team={d.team} onSelect={onSelect} />}
          {d.defense.length > 0 && <Defense spots={d.defense} team={d.team} nfl={d.league === "nfl"} />}
          {d.usage && d.league !== "nfl" && d.usage.script.length > 0 && (
            <section className="td-sec" aria-labelledby="td-usage-h">
              <h3 id="td-usage-h" className="sub-h">Game script <small className="mut">· from the {d.league === "nhl" ? "moneyline" : "spread"} and total</small></h3>
              <ul className="ctx-script">{d.usage.script.map((s) => <li key={s}>{s}</li>)}</ul>
            </section>
          )}
          {d.usage && d.league === "nfl" && (
            <section className="td-sec" aria-labelledby="td-usage-h">
              <h3 id="td-usage-h" className="sub-h">Who gets the ball <small className="mut">· share of targets and carries, last 5 games</small></h3>
              {d.usage.script.length > 0 && <ul className="ctx-script">{d.usage.script.map((s) => <li key={s}>{s}</li>)}</ul>}
              <div className="card ctx-team td-usage"><ShareTable rows={d.usage.players} team={d.team} onSelect={onSelect} /></div>
            </section>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** Record (with home and road), then the NFL's against the spread and over/under, or the NBA's and NHL's last 10 and average
 *  margin (their schedules carry no lines), and points (goals) per game. */
function Facts({ d }: { d: TeamDetail }) {
  const pf = avg(d.games.map((g) => g.pf)), pa = avg(d.games.map((g) => g.pa));
  const rec = d.record, hockey = d.league === "nhl", digits = hockey ? 2 : 1;
  const last = d.games.slice(-10);
  return (
    <div className="facts td-facts">
      <div><span className="mut">Record</span><b>{rec?.overall ?? "–"}</b>{rec?.home && <small className="mut">{rec.home} home · {rec.road} road</small>}</div>
      {d.league === "nfl" ? <>
        <div><span className="mut">Against the spread</span><b>{d.ats ?? "–"}</b></div>
        <div><span className="mut">Over / under</span><b>{d.ou ?? "–"}</b></div>
      </> : <>
        <div><span className="mut">Last {last.length || 10}</span><b>{last.length ? recordOf(last, hockey) : "–"}</b></div>
        <div><span className="mut">Margin per game</span><b>{pf != null && pa != null ? `${pf - pa >= 0 ? "+" : "−"}${Math.abs(pf - pa).toFixed(digits)}` : "–"}</b></div>
      </>}
      <div><span className="mut">{hockey ? "Goals" : "Points"} per game</span><b>{pf != null ? pf.toFixed(digits) : "–"}</b>{pa != null && <small className="mut">{pa.toFixed(digits)} allowed</small>}</div>
    </div>
  );
}

/** The next game: when and where, the lines, and (on the slate) the win chance and best moneyline to slip, and its page. */
function NextGame({ d, book, stale, onGame, here }: { d: TeamDetail; book: string; stale: string | null; onGame: (id: string) => void; here: boolean }) {
  const n = d.next;
  if (!n) return <div className="verdict none mut">No regular-season games left for {d.team} this season.</div>;
  const s = n.moneyline;
  const lines = [n.spread != null && `${d.team} ${spreadText(n.spread)}`, n.total != null && `total ${n.total}`].filter(Boolean).join(" · ");
  // the shape sidePick wants: this side and its opponent
  const g: MoneylineGame = { game_id: n.game_id, label: n.home ? `${n.opp} @ ${d.team}` : `${d.team} @ ${n.opp}`, gameday: n.gameday, gametime: n.gametime,
    margin: 0, spread: null, sides: s ? [s, { ...s, team: n.opp, name: n.opp, home: !s.home }] : [] };
  const pick = s && !started(g) ? sidePick(g, s) : null;
  const plus = !!s?.ev && s.ev > 0;
  const at = book !== "all" ? ` at ${book}` : "";
  return (
    <section className={`verdict td-next${plus ? " plus" : ""}`} aria-label="Next game">
      <div className="v-label">Next game{n.week != null ? ` · week ${n.week}` : ""}</div>
      <div className="v-main">
        <div className="v-play"><b>{matchup(n.opp, n.home)}</b> <span className="mut">{kickoff(n.gameday, n.gametime)}</span></div>
        {s?.odds != null && s.book && <div className="v-price"><span className="odds"><Tick id={`ml|${n.game_id}|${d.team}|${s.book}`} what="odds" v={s.odds} /></span><BookName book={s.book} size={16} /></div>}
      </div>
      {s ? (
        <div className="v-stats">
          <span>Win prob <b>{pct(s.prob, 0)}</b></span>
          {s.p_mkt != null && <span>Market <b>{pct(s.p_mkt, 0)}</b></span>}
          {s.ev != null ? <span>EV <b className={`ev-text ${plus ? "pos" : ""}`}><Tick id={`ml|${n.game_id}|${d.team}|${s.book}`} what="ev" v={s.ev} /></b></span>
            : <span className="mut">No moneyline posted{at} yet</span>}
          {lines && <span className="mut">{lines}</span>}
        </div>
      ) : (n.on_slate || lines) ? <div className="v-stats">{n.on_slate && <span className="mut">No moneyline posted{at} yet</span>}{lines && <span className="mut">{lines}</span>}</div> : null}
      {stale && s?.odds != null && <p className="v-stale">This price is from {timeAgo(stale)}. Check it at the book before betting.</p>}
      {(pick || (n.on_slate && !here)) && (
        <div className="td-acts">
          {pick && <span className="td-add"><MoneylineAdd pick={pick} /><span className="mut">{d.team} moneyline</span></span>}
          {n.on_slate && !here && <button type="button" className="link strong" onClick={() => onGame(n.game_id)}>Open the game page →</button>}
        </div>
      )}
    </section>
  );
}

/** The last games' point margins as bars, green for a win: the shape of the season at a glance. */
function Form({ d }: { d: TeamDetail }) {
  const games = d.games.slice(-CHART_GAMES);
  const [tip, setTip] = useState(false);
  const timer = useRef<number>();
  if (!games.length) return <p className="mut board-note">{d.team} hasn't played yet this season.</p>;
  const hockey = d.league === "nhl";
  const bars = games.map((g) => ({ ...g, label: tickOf(g), margin: g.pf - g.pa }));
  const byLabel = new Map(bars.map((b) => [b.label, b]));
  const covered = games.filter((g) => g.ats === "W").length, lined = games.filter((g) => g.ats).length;
  const tap = () => { if (!coarse()) return; setTip(true); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setTip(false), 2500); };
  return (
    <section className="td-sec" aria-labelledby="td-form-h">
      <h3 id="td-form-h" className="log-h">Last {games.length} games · {hockey ? "goal" : "point"} margin
        <span className="hit-sum"><b>{recordOf(games, hockey)}</b>{lined > 0 && <> · covered <b>{covered} of {lined}</b></>}</span></h3>
      <div className="chart" onClick={tap} role="img"
        aria-label={`${d.team}'s last ${games.length} games, oldest first: ${bars.map((b) => `${whenOf(b)} ${matchup(b.opp, b.home)}, ${result(b) === "W" ? "won" : result(b) === "L" ? "lost" : "tied"} ${b.pf}-${b.pa}${b.ot ? ` in ${b.ot === "SO" ? "a shootout" : "overtime"}` : ""}`).join("; ")}`}>
        <ResponsiveContainer width="100%" height={180}>
          <BarChart data={bars} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--line)" />
            <XAxis dataKey="label" interval={0} height={34} tickLine={false}
              tick={(p: { x: number; y: number; payload: { value: string } }) => <FormTick {...p} g={byLabel.get(p.payload.value)} />} />
            <YAxis tick={{ fontSize: 11, fill: "var(--mut)" }} allowDecimals={false} />
            <Tooltip active={coarse() ? tip : undefined} cursor={{ fill: "var(--chip)" }}
              formatter={(_v: number, _n: string, item: { payload?: TeamGame }) => [gameLine(item.payload!, d.team), ""]} separator=""
              labelFormatter={(l: string) => { const b = byLabel.get(l); return b ? `${whenOf(b)} ${matchup(b.opp, b.home)}` : l; }}
              {...TOOLTIP_STYLE} />
            <ReferenceLine y={0} stroke="var(--mut)" />
            <Bar dataKey="margin" radius={[3, 3, 3, 3]} isAnimationActive={false}>
              {bars.map((b) => <BarCell key={b.label} fill={b.margin > 0 ? "var(--good)" : "var(--mut)"} fillOpacity={b.margin > 0 ? 1 : 0.45} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

/** "Won 27-20 · −3.5, covered · total 44.5, over": one game in words, for the tooltip. */
function gameLine(g: TeamGame, team: string) {
  const r = result(g);
  return [`${r === "W" ? "Won" : r === "L" ? "Lost" : "Tied"} ${g.pf}-${g.pa}${g.ot ? ` (${g.ot})` : ""}`,
    g.spread != null && g.ats && `${team} ${spreadText(g.spread)}, ${atsWord[g.ats]}`,
    g.total != null && g.ou && `total ${g.total}, ${ouWord[g.ou]}`].filter(Boolean).join(" · ");
}

function FormTick({ x, y, g }: { x: number; y: number; g?: TeamGame & { label: string } }) {
  if (!g) return null;
  return (
    <text x={x} y={y + 10} textAnchor="middle" fontSize={10} fill="var(--mut)">
      <tspan x={x}>{g.label}</tspan>
      <tspan x={x} dy={12} fill="var(--ink)">{g.opp}</tspan>
    </text>
  );
}

/** The season's scores, newest first; the NFL's with the closing spread and total and how each went. */
function Results({ d }: { d: TeamDetail }) {
  const { games, team } = d, nfl = d.league === "nfl";
  const [all, setAll] = useState(false);
  if (!games.length) return null;
  const rows = [...games].reverse();
  const shown = all ? rows : rows.slice(0, LIST_GAMES);
  return (
    <section className="td-sec" aria-labelledby="td-res-h">
      <h3 id="td-res-h" className="sub-h">Results <span className="mut">· {games.length}</span></h3>
      <div className="card td-results">
        <table>
          <caption className="sr-only">{team}'s games this season, newest first{nfl ? ": the score, its closing spread against the result, and the total against the points scored" : ""}</caption>
          <thead><tr>{nfl ? <th scope="col"><abbr title="Week">Wk</abbr></th> : <th scope="col">Date</th>}<th scope="col">Game</th><th scope="col">Score</th>
            {nfl && <><th scope="col">Spread</th><th scope="col">Total</th></>}</tr></thead>
          <tbody>
            {shown.map((g) => {
              const r = result(g);
              return (
                <tr key={g.week ?? g.date}>
                  <td className="mut">{nfl ? g.week : shortDate(g.date)}</td>
                  <td>{matchup(g.opp, g.home)}</td>
                  <td><b className={`td-r${r === "W" ? " w" : ""}`}>{r}</b> {g.pf}-{g.pa}{g.ot && <small className="td-mark" title={g.ot === "SO" ? "shootout" : "overtime"}>
                    <span aria-hidden>{g.ot}</span><span className="sr-only">{g.ot === "SO" ? "in a shootout" : "in overtime"}</span></small>}</td>
                  {nfl && <>
                    <td>{g.spread == null ? <span className="mut">–</span> : <>{spreadText(g.spread)} <Mark v={g.ats} words={atsWord} /></>}</td>
                    <td>{g.total == null ? <span className="mut">–</span> : <>{g.total} <Mark v={g.ou} words={ouWord} /></>}</td>
                  </>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > LIST_GAMES && (
        <button type="button" className="chip-btn td-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${rows.length}`}</button>
      )}
    </section>
  );
}

/** A small mark for how a game went against a line: its letter, with the word for screen readers and on hover. */
function Mark<K extends string>({ v, words }: { v: K | null; words: Record<K, string> }) {
  if (!v) return null;
  const good = v === "W", bad = v === "L";
  return <small className={`td-mark${good ? " w" : bad ? " l" : ""}`} title={words[v]}><span aria-hidden>{v}</span><span className="sr-only">{words[v]}</span></small>;
}

/** Its key injuries (the game pages' rule: players with props who are out or in doubt), each opening his drawer. */
function Injuries({ team, onSelect }: { team: string; onSelect: (id: string, kind: Kind) => void }) {
  const q = useQuery({ queryKey: ["injuries"], queryFn: api.injuries, refetchInterval: 15 * 60_000 });
  const head = <h3 id="td-inj-h" className="sub-h">Key injuries <small className="mut">· {keyWho()} who are out or in doubt</small></h3>;
  if (q.isPending) return <section className="td-sec" aria-labelledby="td-inj-h">{head}<Skeleton kind="rows" count={1} label="Loading the injury report…" /></section>;
  if (q.isError && !q.data) return <section className="td-sec" aria-labelledby="td-inj-h">{head}<LoadError compact what="the injury report" retry={q.refetch} /></section>;
  const groups = keyInjuries(q.data, team);
  return (
    <section className="td-sec" aria-labelledby="td-inj-h">
      {head}
      {groups.length ? (
        <ul className="td-inj">
          {groups.flatMap((grp) => grp.players.map((p) => (
            <li key={p.player_id}>
              <span className={`inj-badge ${grp.status === "Out" ? "out" : grp.status === "Doubtful" ? "doubt" : "quest"}`}>{grp.status}</span>
              {p.kind ? <button type="button" className="link strong" onClick={() => onSelect(p.player_id, p.kind!)}>{p.name}</button> : <b>{p.name}</b>}
              <span className="mut">{p.pos}{p.injury ? ` · ${p.injury}` : ""}</span>
            </li>
          )))}
        </ul>
      ) : <p className="mut inj-none">No {keyWho()} out or in doubt.</p>}
    </section>
  );
}

/** How its defense grades: the depth slots and markets it's softest and toughest against, by what those players do against
 *  it vs their usual. Context, not an edge: the projections already use it. */
function Defense({ spots, team, nfl }: { spots: SoftSpot[]; team: string; nfl: boolean }) {
  const byRank = [...spots].sort((a, b) => a.rank / a.n - b.rank / b.n);
  const soft = byRank.slice(0, SPOTS), tough = byRank.slice(-SPOTS).reverse().filter((s) => !soft.includes(s));
  const row = (s: SoftSpot) => {
    const off = Math.round((s.factor - 1) * 100);
    const tone = s.grade === "A" || s.grade === "B" ? " up" : s.grade === "D" || s.grade === "F" ? " down" : "";
    return (
      <li key={`${s.key}-${s.kind}`} title={`${matchupText(s.kind, s.key.replace(/\d+$/, ""), team, s.rank, s.n, s.factor, s.key)} Context, not an edge: the projections already use this defense.`}>
        <span className={`row-meta mgrade td-grade${tone}`}>{s.grade}</span>
        <span><b>{nfl ? s.key : cap(spotWho(s.key))}</b> {KIND_LABEL[s.kind].toLowerCase()}</span>
        <span className="mut td-off">{off >= 0 ? "+" : "−"}{Math.abs(off)}% vs usual{s.allowed != null && ` · ${s.allowed.toFixed(1)} a game`}
          <span className="sr-only">. {matchupText(s.kind, s.key.replace(/\d+$/, ""), team, s.rank, s.n, s.factor, s.key)}</span></span>
      </li>
    );
  };
  return (
    <section className="td-sec" aria-labelledby="td-def-h">
      <h3 id="td-def-h" className="sub-h">{team}'s defense <small className="mut">· what each {nfl ? "depth slot" : "position"} does against it vs their usual</small></h3>
      <div className="td-def">
        <div><h4 className="mut">Softest against</h4><ul>{soft.map(row)}</ul></div>
        {tough.length > 0 && <div><h4 className="mut">Toughest against</h4><ul>{tough.map(row)}</ul></div>}
      </div>
      <p className="mut board-note">A is the softest fifth of the league for that {nfl ? "slot" : "position"}, F the toughest. Context, not an edge: the projections already use it.</p>
    </section>
  );
}
