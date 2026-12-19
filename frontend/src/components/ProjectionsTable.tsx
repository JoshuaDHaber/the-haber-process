import { IconClock, IconFilterOff } from "@tabler/icons-react";
import { useRef, useState } from "react";
import type { Filters, GameWeather, Projection } from "../api";
import type { League } from "../league";
import { isYesNo, KIND_LABEL, effText, fmtProj, fmtSd, matchup, signed } from "../format";
import { useIncremental } from "../useIncremental";
import { filtersNarrowed } from "../route";
import { useSort } from "../useSort";
import EmptyState from "./EmptyState";
import Avatar from "./Avatar";
import SortBar, { SortTh } from "./SortBar";
import Spark from "./Spark";
import WeatherNote from "./WeatherNote";
import MatchupGrade from "./MatchupGrade";
import { PERIODS, q1Rows, setPeriod, usePeriod } from "../period";

const Q1_KINDS = new Set(["rush", "rec", "pass", "recs"]);

export const THIN_TITLE = "Only a game or two of history (a rookie, or back from IR): a rough guess, shown for reference and never priced";

/** filters: the board's, so an empty board can point at the ones hiding rows (a game page has none).
 *  limit: show only the top rows in the current sort, with a "Show all" button (a game page; the boards scroll on instead). */
/** Full game or first quarter (NFL): one choice for every projections table, kept while the page is open. */
function PeriodSeg() {
  const period = usePeriod();
  return (
    <div className="seg small" role="group" aria-label="Period">
      {PERIODS.map(([p, label]) => <button key={p} data-period={p} className={period === p ? "on" : ""} aria-pressed={period === p} onClick={() => setPeriod(p)}>{label}</button>)}
    </div>
  );
}

export default function ProjectionsTable({ rows: allRows, onSelect, weather = {}, league = "nfl", filters, busy = false, limit }: { rows: Projection[]; onSelect: (p: Projection) => void; busy?: boolean;
  weather?: Record<string, GameWeather | null | undefined>; league?: League; filters?: Filters; limit?: number }) {
  const nba = league === "nba", nhl = league === "nhl";
  const period = usePeriod();
  const q1 = league === "nfl" && period === "q1";
  const rows = q1 ? q1Rows(allRows) : allRows;
  // hockey has no point spread worth showing (the puck line is always 1.5)
  const sortOpts: [string, string][] = [["mu", "Proj"], ["vol", nhl ? "TOI" : nba ? "Minutes" : "Volume"], ["eff", nhl ? "Per 60" : nba ? "Per 36" : "Efficiency"], ...(nhl ? [] : [["spread", "Spread"] as [string, string]]), ["name", "Name"]];
  const { sorted, toggle, arrow, sortOf } = useSort(rows, "mu");
  const [showAll, setShowAll] = useState(false);
  const capped = limit !== undefined && !showAll && sorted.length > limit;
  const { visible: incremental, more: moreRows, showMore, sentinel } = useIncremental(sorted);
  const visible = capped ? sorted.slice(0, limit) : incremental;
  const more = !capped && moreRows;
  const th = (key: string, label: string, title?: string) => (
    <SortTh k={key} label={label} title={title} toggle={toggle} arrow={arrow} sortOf={sortOf} />
  );
  // the filter chips above already clear each filter (and "Clear all"), so the message points there instead of repeating them
  const dropped = q1 && allRows.some((r) => !Q1_KINDS.has(r.kind));
  const board = useRef<HTMLDivElement>(null);
  // the button goes away with the empty state: focus moves to the picker's Full game, not the page
  const backToGame = <button type="button" className="chip-btn" onClick={() => {
    setPeriod("game");
    requestAnimationFrame(() => board.current?.querySelector<HTMLButtonElement>('[data-period="game"]')?.focus());
  }}>Show full game</button>;
  const head = league === "nfl" && <>
    <PeriodSeg />
    {/* the rows swap silently otherwise: say which period and how many rows */}
    <p className="sr-only" role="status">{q1 ? `Showing first-quarter projections, ${rows.length} rows` : "Showing full-game projections"}</p>
    {q1 && rows.length > 0 && <p className="mut board-note">First quarter: each full-game projection times the share his position usually gets in the first quarter, a bigger share for a favorite's passing game.
      No book lines are fetched for these, so they're for reference and never priced.{dropped && " Rush + rec, longest-play and touchdown markets have no first-quarter projection."}</p>}
  </>;
  if (!rows.length) return (
    <div className="board" ref={board}>
    {head}
    {q1 && allRows.length > 0 ? (
      allRows.some((r) => Q1_KINDS.has(r.kind))
        ? <EmptyState icon={IconClock} title="No first-quarter projections in this run" action={backToGame}>They come with the next projections sync. Full-game projections are ready now.</EmptyState>
        : <EmptyState icon={IconFilterOff} title="No first-quarter projections for this market" action={backToGame}>First-quarter projections cover rushing, receiving and passing yards, and receptions.</EmptyState>
    ) : (
    <EmptyState icon={IconFilterOff} title="No projections match these filters">
      {filters && filtersNarrowed(filters) ? "Remove a filter above, or try another market or game." : "Try another market."}
    </EmptyState>
    )}
    </div>
  );
  return (
    <div className="board" ref={board}>
    {head}
    <SortBar toggle={toggle} arrow={arrow} options={sortOpts} />
    <div className={`card scroll cards${busy ? " refreshing" : ""}`} aria-busy={busy}>
      <table className="t-proj">
        <thead>
          <tr>
            {th("name", "Player")}<th scope="col">Market</th><th scope="col">Game</th>
            {th("mu", "Proj")}{th("sd", "SD")}{nhl ? th("vol", "TOI", "Projected time on ice, in minutes") : nba ? th("vol", "Minutes", "Projected minutes") : th("vol", "Volume", q1 ? "Projected first-quarter carries / targets / attempts" : "Projected carries / targets / attempts; for longest reception, expected catches")}
            {nhl ? th("eff", "Per 60 · xG", "Per 60 minutes on ice, after the opponent adjustment; for anytime goal, expected goals") : nba ? th("eff", "Per 36", "Per 36 minutes, after the opponent adjustment") : th("eff", "Yds/att · E[TD]", "Yards per carry/target/attempt; for receptions, catch rate; for passing TDs, TDs per attempt; for longest reception, yards per catch; for anytime TD, expected touchdowns")}{!nhl && th("spread", "Spread", "Team spread (positive = favorite)")}<th scope="col">Last 5</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((p) => (
            <tr key={`${p.player_id}-${p.kind}`} className="clickable" onClick={() => onSelect(p)} tabIndex={0}
              onKeyDown={(e) => e.key === "Enter" && onSelect(p)}>
              <td>
                <div className="pcell">
                  <Avatar name={p.name} size={34} />
                  <div><b>{p.name}</b> <span className="pos-tag">{p.pos}</span>&nbsp;<span className="mut">{p.team}</span>{p.status && <span className="q"> {p.status}</span>}{p.thin && <> <span className="badge" title={THIN_TITLE}>Thin history</span></>}</div>
                </div>
              </td>
              <td>{q1 ? `1Q ${KIND_LABEL[p.kind]}` : KIND_LABEL[p.kind]}</td>
              <td>{matchup(p.opp, p.home)}<span className="row-ctx">{!isYesNo(p.kind) && <WeatherNote weather={weather[p.game_id]} wx={p.wx} />}
                <MatchupGrade kind={p.kind} pos={p.pos} opp={p.opp} rank={p.dvp_rank} n={p.dvp_n} factor={p.dvp} slot={p.dvp_slot} /></span></td>
              <td data-label="Proj"><b>{fmtProj(p.kind, p.mu)}</b></td>
              <td data-label="SD">{isYesNo(p.kind) ? "–" : fmtSd(p.kind, p.sd)}</td>
              <td data-label={nhl ? "TOI" : nba ? "Minutes" : "Volume"}>{p.vol.toFixed(1)}</td>
              <td data-label={nhl ? "Per 60 · xG" : nba ? "Per 36" : "Yds/att · E[TD]"}>{isYesNo(p.kind) ? (nba ? "–" : p.eff.toFixed(2)) : effText(p.kind, p.eff)[1]}</td>
              {!nhl && <td data-label="Spread">{signed(p.spread)}</td>}
              <td data-label="Last 5"><Spark values={p.last5} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {limit !== undefined && sorted.length > limit && (
      <button className="link go-more" onClick={() => setShowAll(!showAll)}>{showAll ? "Show fewer" : `Show all ${sorted.length} projections`}</button>
    )}
    {more && (
      <div ref={sentinel} className="more-rows">
        <button className="primary outline" onClick={showMore}>Show more ({visible.length.toLocaleString()} of {sorted.length.toLocaleString()})</button>
      </div>
    )}
    </div>
  );
}
