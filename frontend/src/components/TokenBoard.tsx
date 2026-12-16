import { IconCalendarOff, IconClock } from "@tabler/icons-react";
import TeamLink from "./TeamLink";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import { api, type InjuryReport, type LeadGame, type LeadToken, type MoneylineGame, type MoneylineSide } from "../api";
import { kickoff, matchup, pct, slatePhrase } from "../format";
import type { League } from "../league";
import { useLeague } from "../LeagueContext";
import { usePref } from "../prefs";
import { sidePick } from "../moneyline";
import { checkBack, localWhen } from "../sync";
import { useSort } from "../useSort";
import { BookName } from "./BookBadge";
import EmptyState, { LoadError } from "./EmptyState";
import HowToRead from "./HowToRead";
import { keyInjuries, keyWho } from "./Injuries";
import Info from "./Info";
import { favored, MoneylineAdd } from "./Moneylines";
import Skeleton from "./Skeleton";
import SortBar from "./SortBar";
import { PickAvatar } from "./TeamLogo";
import Tick from "./Tick";

/** Per league: the leads an early-win promo might ask for, FanDuel's own (backend nba/lead.THRESHOLD, engine/early_win.THRESHOLD),
 *  and how far back the largest leads the chances are fitted on go. NFL leads under 14 run high (touchdowns jump the score by 7). */
const LEAD_SETUP: Record<Exclude<League, "nhl">, { leads: number[]; fanduel: number; since: string; news: string }> = {
  nba: { leads: [5, 8, 10, 12, 15], fanduel: 10, since: "2018-19", news: "an injury or rest day" },
  nfl: { leads: [14, 17, 21], fanduel: 17, since: "2018", news: "an injury or a quarterback change" },
};
const lastName = (name: string) => name.split(" ").slice(1).join(" ") || name;
/** "J. Williams": the short name, with an initial when another key player on the slate shares the last name. */
const shortName = (name: string, shared: Set<string>) => (shared.has(lastName(name)) ? `${name[0]}.\u00a0${lastName(name)}` : lastName(name));
/** The injury badges' colour for each status group (Injuries.tsx badge(): out, doubtful, questionable or day-to-day). */
const TONE: Record<string, string> = { Out: "out", Doubtful: "doubt", Questionable: "quest", "Day-to-day": "quest" };

/** "Out: White · Day-to-day: Wembanyama": a team's key injuries (the game pages' Key injuries: rotation players out or in
 *  doubt), most minutes first, by last name (an initial when one is shared on the slate). Screen readers get one label
 *  with full names; the hover title adds position and injury. The prices already move with them: the line is here so a
 *  big absence, or one newer than the odds, is in view when picking a side. */
function KeyOuts({ report, team, shared }: { report: InjuryReport | undefined; team: string; shared: Set<string> }) {
  const groups = keyInjuries(report, team);
  if (!groups.length) return null;
  const label = `Key injuries: ${groups.map((g) => `${g.status}: ${g.players.map((p) => p.name).join(", ")}`).join("; ")}`;
  return (
    <span className="tok-inj" role="note" aria-label={label}>
      {groups.map((g, i) => (
        <span key={g.status} aria-hidden>{i > 0 && " ·\u00a0"}<b className={TONE[g.status]}>{g.status}:</b>{"\u00a0"}
          {g.players.map((p, j) => <span key={p.player_id} title={`${p.name}, ${p.pos}${p.injury ? ` (${p.injury})` : ""}`}>{j > 0 && ", "}{shortName(p.name, shared)}</span>)}</span>
      ))}
    </span>
  );
}

/** Model and market this far apart (in win chance) usually means news the model hasn't seen (LEAD_SETUP's news). */
const SPLIT = 0.12;

type Row = { g: MoneylineGame; s: MoneylineSide; opp: string; name: string; ev: number; p_cash: number; p_lead: number };

/** "Up 10 in 6 of 14", "3 lost", "BOS trailed 10 in 9 of 15": a team's season against the token's lead, then its opponent's
 *  games behind by that much (how often the team across the floor lets a lead like this happen). */
function SeasonRecord({ s, opp }: { s: MoneylineSide; opp: string }) {
  const t = s.token!;
  const own = !t.games ? <>No games yet</> : <>Up {t.threshold} in <b>{t.up}</b> of {t.games}{t.up > 0 && <><br />{t.up_lost} of them lost</>}</>;
  return <>{own}{t.opp_trailed != null && t.opp_games > 0 && <><br />{opp} trailed {t.threshold} in <b>{t.opp_trailed}</b>{"\u00a0"}of{"\u00a0"}{t.opp_games}</>}</>;
}

const shortDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** "Dec 10 @ TOR: led by 6, trailed by 14, lost": one recent game, for the marks' tooltips and the screen-reader label. */
const gameWords = (g: LeadGame) => `${shortDate(g.date)} ${g.home ? "vs" : "@"} ${g.opp}: led by ${g.lead}, trailed by ${g.opp_lead}, ${g.won ? "won" : "lost"}`;

/** A team's last games against the lead, oldest first: did it lead by that much (green Y), did it trail by that much (orange
 *  Y)? Both can happen in one game. The rows name the team, so "trailed" never reads as the opponent's; each mark's title
 *  has the game, and the screen-reader label reads the counts and then every game. */
function LeadForm({ t, team }: { t: LeadToken; team: string }) {
  const n = t.threshold;
  if (!t.recent?.length) return <span className="mut">{t.games ? "–" : "No games yet"}</span>;
  const led = t.recent.filter((g) => g.lead >= n).length, trailed = t.recent.filter((g) => g.opp_lead >= n).length;
  return (
    <span className="lead-form" role="img"
      aria-label={`${team}'s last ${t.recent.length} games, oldest first: led by ${n} in ${led}, trailed by ${n} in ${trailed}. ${t.recent.map(gameWords).join("; ")}.`}>
      <span className="lf-label" aria-hidden>{team} led {n}</span>
      <span className="wl" aria-hidden>{t.recent.map((g, i) => <i key={i} className={g.lead >= n ? "w" : undefined} title={gameWords(g)}>{g.lead >= n ? "Y" : "N"}</i>)}</span>
      <span className="lf-label" aria-hidden>{team} trailed {n}</span>
      <span className="wl" aria-hidden>{t.recent.map((g, i) => <i key={i} className={g.opp_lead >= n ? "x" : undefined} title={gameWords(g)}>{g.opp_lead >= n ? "Y" : "N"}</i>)}</span>
    </span>
  );
}

/** Every side on the slate priced for an early-win token: the chance it goes up by the lead, the chance the bet cashes (up by
 *  the lead or a win) and that bet's EV at the board's book, best first. */
export default function TokenBoard({ book, marketWeight, gameIds, pills, nextUpdate }: { book: string; marketWeight: number | null; gameIds: string[]; pills: ReactNode; nextUpdate?: string | null }) {
  const { league } = useLeague();
  // hockey has no early-win tokens (the NHL shows no Promos page)
  const { leads, fanduel, since, news } = LEAD_SETUP[league === "nhl" ? "nba" : league];
  const [lead, setLead] = useState<number>(fanduel);
  const q = useQuery({ queryKey: ["moneylines", book, marketWeight, lead], queryFn: () => api.moneylines(book, marketWeight, lead), placeholderData: (p) => p });
  // the game pages' report (same key, so usually already cached): each team's key outs under its name
  // NBA only: the NFL report has no playing time, so a ruled-out NFL starter (no props once out) can't be told from a
  // backup, and a line of only the questionable would mislead
  const showOuts = league === "nba";
  const injuries = useQuery({ queryKey: ["injuries"], queryFn: api.injuries, refetchInterval: 15 * 60_000, enabled: showOuts });
  const injuriesFailed = showOuts && !!injuries.error && !injuries.data;
  const slate = useMemo(() => (q.data ?? []).filter((g) => gameIds.includes(g.game_id)), [q.data, gameIds]);
  // last names more than one key player on the slate has: those get an initial
  const shared = useMemo(() => {
    const seen = new Map<string, number>();
    for (const g of slate) for (const s of g.sides) for (const grp of keyInjuries(injuries.data, s.team))
      for (const p of grp.players) seen.set(lastName(p.name), (seen.get(lastName(p.name)) ?? 0) + 1);
    return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k));
  }, [slate, injuries.data]);
  // games with no spread yet, so no lead chances: the whole board when it's empty, or a note under it when it isn't
  const unpriced = useMemo(() => slate.filter((g) => !g.sides.some((s) => s.token)), [slate]);
  const rows = useMemo<Row[]>(() => slate.flatMap((g) => g.sides
    .filter((s) => s.token)
    .map((s) => ({ g, s, opp: g.sides.find((x) => x.team !== s.team)?.team ?? "", name: s.name,
      ev: s.token!.ev ?? -Infinity, p_cash: s.token!.p_cash, p_lead: s.token!.p_lead }))), [slate]);
  const { sorted, toggle, arrow } = useSort(rows, "ev");
  // by game: both sides of a matchup together (away, then home, like its label), the games in the order of their best side
  // under the current sort, so the underdog's token and the favorite's moneyline read side by side
  const [byGame, group] = usePref("token_by_game");   // follows the account, like Best props' one pick per player
  const games = useMemo(() => {
    const out = new Map<string, Row[]>();
    for (const r of sorted) out.set(r.g.game_id, [...(out.get(r.g.game_id) ?? []), r]);
    return [...out.values()].map((rs) => [...rs].sort((a, b) => a.g.sides.indexOf(a.s) - b.g.sides.indexOf(b.s)));
  }, [sorted]);
  // the lead picker and primer explain columns, so they come with the rows: an empty board leads with its message, and a
  // cold load doesn't show them only to take them away
  // one team-side row: the same in both views, but by game the matchup line under the name is the group's header's
  const row = ({ g, s, opp }: Row) => {
    const t = s.token!;
    const split = s.p_mkt != null && Math.abs(s.p_model - s.p_mkt) >= SPLIT;
    return (
      <tr key={`${g.game_id}-${s.team}`}>
        <td>
          <div className="pcell">
            <PickAvatar name={s.name} kind="ml" team={s.team} gameId={g.game_id} size={34} />
            <div>
              <b><TeamLink team={s.team}>{s.name}</TeamLink></b> <span className="mut">{s.team}</span>
              {split && <span className="badge warn flag" title={`The team model gives ${s.team} ${pct(s.p_model, 0)} to win, the books ${pct(s.p_mkt!, 0)}: check the injury report`}>Model ≠ market</span>}
              {!byGame && <><br /><span className="mut">{matchup(opp, s.home)} · {kickoff(g.gameday, g.gametime)}</span></>}
              {showOuts && <KeyOuts report={injuries.data} team={s.team} shared={shared} />}
            </div>
          </div>
        </td>
        <td data-label="This season" className="mut" title={`Games this season, how many the team led by ${lead} at some point, how many of those it still lost, and how many of ${opp}'s games it trailed by ${lead} in`}><SeasonRecord s={s} opp={opp} /></td>
        {hasForm && <td data-label="Last 5"><LeadForm t={t} team={s.team} /></td>}
        <td>{s.odds == null ? <span className="mut">no line</span> : <><b><Tick id={`ml|${g.game_id}|${s.team}|${s.book}`} what="odds" v={s.odds} /></b><br /><span className="mut"><BookName book={s.book!} size={14} /></span></>}</td>
        <td data-label={`Up ${lead}`}><b>{pct(t.p_lead, 0)}</b><span className="meter" aria-hidden><i style={{ width: `${Math.min(100, t.p_lead * 100)}%` }} /></span></td>
        <td data-label="Win prob">{pct(s.prob, 0)}</td>
        <td data-label="Cashes"><b>{pct(t.p_cash, 0)}</b></td>
        <td className="c-ev">{t.ev == null ? <span className="mut">–</span> : <span className={`ev-pill${t.ev < 0 ? " neg" : ""}`}><Tick id={`token|${g.game_id}|${s.team}|${s.book}`} what="ev" v={t.ev} /></span>}
          <MoneylineAdd pick={sidePick(g, s)} /></td>
      </tr>
    );
  };
  const failed = !!q.error && !q.data;
  const empty = !q.isLoading && !failed && !sorted.length;
  const hasRows = sorted.length > 0;
  // a run stored before the recent games and the opponents' records were kept has neither: the column and its primer line
  // wait for the next update, which one board note says
  const hasForm = rows.some((r) => r.s.token!.recent?.length);
  return (
    <div className="board">
      <div className="hot-bar">
        {pills}
        {hasRows && <div className="seg small" role="group" aria-label="Lead the token needs">
          <span className="mut seg-label">Pays once up by</span>
          {leads.map((n) => <button key={n} className={lead === n ? "on" : ""} aria-pressed={lead === n} onClick={() => setLead(n)}>{n}</button>)}
        </div>}
        {hasRows && <div className="seg small" role="group" aria-label="Group the rows">
          <span className="mut seg-label">Show</span>
          <button className={!byGame ? "on" : ""} aria-pressed={!byGame} onClick={() => group(false)}>List</button>
          <button className={byGame ? "on" : ""} aria-pressed={byGame} onClick={() => group(true)}>By game</button>
        </div>}
      </div>
      {hasRows && <HowToRead storageKey="how-to-read-token-dismissed">
        <ol>
          <li>An early-win token pays a moneyline as a winner once the team goes up by {lead}, whatever happens after. So the bet cashes if the team goes up {lead} <b>or</b> wins.</li>
          <li><b>Up {lead}</b> is the chance the team leads by {lead}+ at some point; <b>Cashes</b> adds the games it wins without ever getting there. Both come from the market spread, fitted on every game's largest lead since {since}.</li>
          <li><b>Token EV</b> <Info term="ev" /> is the bet's return with the token at the price shown. It's highest on underdogs: a favorite that goes up {lead} usually wins anyway, so the token adds little.</li>
          {hasForm && <li><b>This season</b> adds how often the opponent fell behind by {lead}, and <b>Last 5</b> marks each recent game the team led or trailed by {lead}. They show who's in form, but the spread already prices most of it in: the chances don't move with them.</li>}
          {byGame && <li><b>By game</b> puts each matchup's two teams together, away then home; the games follow their better team under the sort.</li>}
          {showOuts && !injuriesFailed && <li>Under each team, its key injuries: the {keyWho()} who are out or in doubt. The prices already move with them; check one that looks newer than the odds.</li>}
          <li><b>Model ≠ market</b> marks a game where the team model and the books disagree by {Math.round(SPLIT * 100)}+ points, usually {news}. Check the news before trusting either.</li>
        </ol>
      </HowToRead>}
      {q.isLoading ? <Skeleton kind="rows" /> : failed ? <LoadError what="the early-win board" retry={q.refetch} /> : empty ? (
        unpriced.length ? (
          <EmptyState icon={IconClock} title={`${slatePhrase(unpriced.map((g) => g.gameday))} ${unpriced.length === 1 ? "isn't" : "aren't"} priced yet`}
            preview={unpriced} columns={["Spread", `Up ${lead}`, "Token EV"]} league={league}>
            Lead chances need a spread, and the books haven't posted one yet. {checkBack(nextUpdate)}
          </EmptyState>
        ) : (
          <EmptyState icon={IconCalendarOff} title="No games on the slate yet">They appear after the next scheduled update{nextUpdate ? `, ${localWhen(nextUpdate)}` : ""}.</EmptyState>
        )
      ) : <>
        {/* the injuries under each team come from the injury report: a failure says so above the board, which still stands */}
        {injuriesFailed && <LoadError compact what="the injury report" retry={injuries.refetch} />}
        <SortBar toggle={toggle} arrow={arrow} options={[["ev", "Token EV"], ["p_cash", "Cashes"], ["p_lead", `Up ${lead}`], ["name", "Team"]]} />
        <div className={`card scroll cards${q.isPlaceholderData ? " refreshing" : ""}`} aria-busy={q.isPlaceholderData}>
          <table className={`t-hot t-hot-teams t-token${hasForm ? " has-form" : ""}`}>
            <thead>
              <tr>
                <th scope="col">Team</th><th scope="col">This season</th>{hasForm && <th scope="col">Last 5</th>}<th scope="col">Price</th>
                <th scope="col">Up {lead}</th><th scope="col">Win prob <Info term="winProb" /></th><th scope="col">Cashes</th><th scope="col">Token EV <Info term="ev" /></th>
              </tr>
            </thead>
            {byGame ? games.map((rs) => {
              const g = rs[0].g;
              return (
                <tbody key={g.game_id} className="game-group">
                  <tr className="game-h">
                    <th colSpan={hasForm ? 8 : 7} scope="rowgroup">
                      <b>{g.label}</b> <span className="mut">· {kickoff(g.gameday, g.gametime)}{g.spread != null && <> · {favored(g, g.spread)}</>}</span>
                    </th>
                  </tr>
                  {rs.map(row)}
                </tbody>
              );
            }) : <tbody>{sorted.map(row)}</tbody>}
          </table>
        </div>
        {!hasForm && <p className="mut board-note">Each team's last 5 games and how often its opponent trailed by {lead} fill in at the next update{nextUpdate ? `, ${localWhen(nextUpdate)}` : ""}.</p>}
        {unpriced.length > 0 && <p className="mut board-note">Not priced yet: {unpriced.map((g) => g.label).join(", ")}. They join the board once the books post a spread.</p>}
      </>}
    </div>
  );
}
