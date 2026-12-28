import { IconClock } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { api, type Game, type Kind, type WeatherFit } from "../api";
import type { DrawerPick } from "../playerHash";
import { KIND_SHORT, MARKET_TABS, SUB_LABEL, groupOf } from "../format";
import { PARLAY_FILTERS, useParlayBoard } from "../useParlayBoard";
import { started } from "../moneyline";
import GameContext from "./GameContext";
import GameWeather from "./GameWeather";
import GamePlayerSearch from "./GamePlayerSearch";
import { GameInjuries, KeyInjuries, keyWho } from "./Injuries";
import { MoneylineCard } from "./Moneylines";
import ParlayTiles, { LostBooksNote, ParlayTile, topParlay } from "./ParlayTiles";
import PicksTable from "./PicksTable";
import ProjectionsTable from "./ProjectionsTable";
import { checkBack } from "../sync";
import EmptyState, { LoadError } from "./EmptyState";
import Skeleton from "./Skeleton";
import { GameHeader, GamePanel, OverviewBlock, useGameView, type GameView } from "./GameTabs";

interface Props {
  game: Game;
  books: string[];
  /** The page's sportsbook ("all" = best price anywhere): props and moneyline follow it; parlays pick their own book. */
  book: string;
  onBook: (book: string) => void;
  marketWeight: number | null;
  fit?: WeatherFit | null;
  onBack: () => void;
  /** A player picked; `pick` is the play when a priced row was clicked, so the drawer can lead with it. */
  onSelect: (id: string, kind: Kind, pick?: DrawerPick) => void;
}

const VIEWS: readonly GameView[] = ["overview", "props", "parlays", "proj", "script", "inj"];
// once it kicks off its props, prices and parlays are off the board: the page keeps the pregame projections, script and injuries
const STARTED_VIEWS: readonly GameView[] = ["overview", "proj", "script", "inj"];
/** Props shown before "Show all", on the Props tab and the Overview. */
const PROPS_SHOWN = 8;
const OVERVIEW_PROPS = 3;
/** Projections shown before "Show all": a game has 40-odd, about four phone screens each ten. */
const PROJ_SHOWN = 10;

/** Market picker; receiving and passing markets fold into one choice each, with a pill per market below. */
function KindSeg({ value, onChange }: { value: Kind | "all"; onChange: (k: Kind | "all") => void }) {
  const group = groupOf(value);
  return (
    <>
      <div className="seg small" role="group" aria-label="Market">
        {MARKET_TABS.map((k) => typeof k === "object"
          ? <button key={k.label} className={group === k ? "on" : ""} aria-pressed={group === k} onClick={() => group !== k && onChange(k.kinds[0])}>{k.label}</button>
          : <button key={k} className={value === k ? "on" : ""} aria-pressed={value === k} onClick={() => onChange(k)}>{k === "all" ? "All" : KIND_SHORT[k]}</button>)}
      </div>
      {group && (
        <div className="seg small sub" role="group" aria-label={`${group.label} market`}>
          {group.kinds.map((k) => <button key={k} className={value === k ? "on" : ""} aria-pressed={value === k} onClick={() => onChange(k)}>{SUB_LABEL[k] ?? KIND_SHORT[k]}</button>)}
        </div>
      )}
    </>
  );
}

/** One game's page, in tabs under a sticky header: an Overview (win chances, weather, the rundown, the top props and parlay,
 *  key injuries), then its props, parlays, projections, game script and roles, and both injury reports in full. */
export default function GameOverview({ game, books, book, onBook, marketWeight, fit, onBack, onSelect }: Props) {
  const id = game.game_id;
  const begun = started(game);
  const [view, setView] = useGameView(begun ? STARTED_VIEWS : VIEWS);
  const [propKind, setPropKind] = useState<Kind | "all">("all");
  const [projKind, setProjKind] = useState<Kind | "all">("all");
  const [showReserve, setShowReserve] = useState(false);

  const moneylines = useQuery({ queryKey: ["moneylines", book, marketWeight], queryFn: () => api.moneylines(book, marketWeight), enabled: !begun });
  const injuries = useQuery({ queryKey: ["injuries"], queryFn: api.injuries, refetchInterval: 15 * 60_000 });
  const picks = useQuery({
    queryKey: ["game-picks", id, propKind, book, marketWeight],
    queryFn: () => api.picks({ ...PARLAY_FILTERS, kind: propKind, game: id, book, marketWeight, minEv: 0 }, 300),
    placeholderData: (p) => p,
    enabled: !begun,
  });
  // every priced play for the game, for the Overview and the rundown (the same cache entry as the props table on "All")
  const allPicks = useQuery({
    queryKey: ["game-picks", id, "all", book, marketWeight],
    queryFn: () => api.picks({ ...PARLAY_FILTERS, kind: "all", game: id, book, marketWeight, minEv: 0 }, 300),
    enabled: !begun && propKind !== "all",
  });
  const every = propKind === "all" ? picks : allPicks;
  const projections = useQuery({
    queryKey: ["game-projections", id, projKind],
    queryFn: () => api.projections({ ...PARLAY_FILTERS, kind: projKind, game: id }),
    placeholderData: (p) => p,
  });
  // every market for the game, for the player search (same cache entry as the projections table on "All")
  const roster = useQuery({ queryKey: ["game-projections", id, "all"], queryFn: () => api.projections({ ...PARLAY_FILTERS, kind: "all", game: id }) });
  const chosen = useMemo(() => [id], [id]);
  // one list across every book, whatever the page's sportsbook: each parlay carries its own
  const board = useParlayBoard(books, chosen, !begun);
  const parlayCount = board.parlays.length + board.tdParlays.length + board.ladders.length + board.starterParlays.length;
  const top = topParlay([board.parlays, board.tdParlays, board.ladders, board.starterParlays]);

  const ml = moneylines.data?.find((g) => g.game_id === id);
  const atBook = book !== "all" ? ` at ${book}` : "";
  const pickRow = (p: { player_id: string; kind: Kind; side: "Over" | "Under"; line: number; book: string }) => onSelect(p.player_id, p.kind, { side: p.side, line: p.line, book: p.book });
  const noProps = { title: "No positive-EV props for this game yet", body: "Books post props mid-week; the scheduled syncs pick them up." };

  return (
    <div className="stack go">
      <GameHeader game={game} books={books} book={book} onBook={onBook} onBack={onBack} views={begun ? STARTED_VIEWS : VIEWS} view={view} onView={setView}
        counts={begun ? undefined : { props: every.data?.length, parlays: board.loading ? undefined : parlayCount }} />

      <GamePanel view={view}>
      {view === "overview" && begun && <>
        <p className="mut board-note">This game has kicked off, so its props, prices and parlays are off the board. These are the model's pregame projections, to check against how it's going.</p>
        <GamePlayerSearch rows={roster.data ?? []} onSelect={onSelect} />
        <OverviewBlock title="Projections" sub="pregame, highest first" more="All projections" onMore={() => setView("proj")}>
          <KindSeg value={projKind} onChange={setProjKind} />
          {projections.isLoading ? <Skeleton kind="rows" count={PROJ_SHOWN} label="Loading this game's projections…" /> : projections.error && !projections.data ? <LoadError compact what="this game's projections" retry={projections.refetch} /> :
            <ProjectionsTable key={projKind} rows={projections.data ?? []} busy={projections.isPlaceholderData} limit={PROJ_SHOWN} weather={{ [id]: game.weather }} onSelect={(p) => onSelect(p.player_id, p.kind)} />}
        </OverviewBlock>
        <OverviewBlock title="Key injuries" sub={`${keyWho()} who were out or in doubt`} more="Full report" onMore={() => setView("inj")}>
          {injuries.isLoading ? <Skeleton kind="cards" count={1} label="Loading the injury report…" /> : injuries.error || !injuries.data ? <LoadError compact what="the injury report" retry={injuries.refetch} /> :
            <KeyInjuries game={game} report={injuries.data} onSelect={onSelect} />}
        </OverviewBlock>
      </>}
      {view === "overview" && !begun && <>
        <GamePlayerSearch rows={roster.data ?? []} onSelect={onSelect} />
        <div className="go-hero">
          <div className="go-hero-wx"><GameWeather game={game} fit={fit} compact /></div>
          <div className="go-hero-ml">
            {ml ? <MoneylineCard g={ml} records={game.records} /> : moneylines.isLoading ? <Skeleton kind="card" label="Loading win chances…" /> : moneylines.error && !moneylines.data ? <LoadError compact what="win chances" retry={moneylines.refetch} /> : <EmptyState icon={IconClock} compact title="No win chances for this game yet">{checkBack()}</EmptyState>}
          </div>
          <div className="go-hero-rd"><GameContext part="rundown" gameId={id} league="nfl" onSelect={onSelect} ml={ml} weather={game.weather} picks={every.data} /></div>
        </div>

        <OverviewBlock title="Top props" sub={`best EV for this game${atBook}`} more="All props" onMore={() => setView("props")}>
          {every.isLoading ? <Skeleton kind="rows" count={OVERVIEW_PROPS} label="Loading this game's props…" /> : every.error && !every.data ? <LoadError compact what="this game's props" retry={every.refetch} /> :
            <PicksTable picks={every.data ?? []} busy={every.isPlaceholderData} limit={OVERVIEW_PROPS} onMore={() => setView("props")} weather={{ [id]: game.weather }} empty={noProps} onSelect={pickRow} />}
        </OverviewBlock>

        <div className="go-ov-pair">
        <OverviewBlock title="Top parlay" sub={top ? `from this game, best at ${top.book}` : "from this game"} more={parlayCount > 1 ? `All ${parlayCount} parlays` : "Parlays"} onMore={() => setView("parlays")}>
          {!board.loading && !board.failed && <LostBooksNote books={board.lostBooks} retry={board.retry} />}
          {board.loading ? <Skeleton kind="tiles" count={1} label="Building this game's parlays…" /> : board.failed ? <LoadError compact what="parlays" retry={board.retry} />
            : top ? <ParlayTile p={top} onSelect={onSelect} />
            : board.laddersLoading || board.startersLoading ? <Skeleton kind="tiles" count={1} label="Loading alternate lines…" />
            : <EmptyState compact title="No parlays worth a look yet">{parlayCount ? "The ones built from this game all expect to lose money; they're on the Parlays tab." : "Books add props and alternate lines as kickoff nears."}</EmptyState>}
        </OverviewBlock>

        <OverviewBlock title="Key injuries" sub={`${keyWho()} who are out or in doubt`} more="Full report" onMore={() => setView("inj")}>
          {injuries.isLoading ? <Skeleton kind="cards" count={1} label="Loading the injury report…" /> : injuries.error || !injuries.data ? <LoadError compact what="the injury report" retry={injuries.refetch} /> :
            <KeyInjuries game={game} report={injuries.data} onSelect={onSelect} />}
        </OverviewBlock>
        </div>
      </>}

      {view === "props" && (
        <section className="go-sec">
          <h2 className="parlay-h">Best props <small>positive EV for this game{atBook}</small></h2>
          <KindSeg value={propKind} onChange={setPropKind} />
          {picks.isLoading ? <Skeleton kind="rows" /> : picks.error && !picks.data ? <LoadError compact what="this game's props" retry={picks.refetch} /> :
            <PicksTable key={propKind} picks={picks.data ?? []} busy={picks.isPlaceholderData} limit={PROPS_SHOWN} weather={{ [id]: game.weather }} empty={noProps} onSelect={pickRow} />}
        </section>
      )}

      {view === "parlays" && (
        <section className="go-sec">
          <h2 className="parlay-h">Parlays <small>built from this game only, at every book</small></h2>
          {board.loading ? <Skeleton kind="cards" /> : board.failed ? <LoadError compact what="parlays" retry={board.retry} /> :
            <ParlayTiles lostBooks={board.lostBooks} retry={board.retry} games={[game]} selectedGames={chosen} parlays={board.parlays} quietEmpty
              tdParlays={board.tdParlays} ladders={board.ladders} altProps={board.altProps} laddersLoading={board.laddersLoading} starterParlays={board.starterParlays} startersLoading={board.startersLoading}
              laddersFailed={board.laddersFailed} startersFailed={board.startersFailed} retryLines={board.retryLines} onSelect={onSelect} />}
        </section>
      )}

      {view === "proj" && (
        <section className="go-sec">
          <h2 className="parlay-h">Projections</h2>
          <KindSeg value={projKind} onChange={setProjKind} />
          {projections.isLoading ? <Skeleton kind="rows" /> : projections.error && !projections.data ? <LoadError compact what="this game's projections" retry={projections.refetch} /> :
            <ProjectionsTable key={projKind} rows={projections.data ?? []} busy={projections.isPlaceholderData} limit={PROJ_SHOWN} weather={{ [id]: game.weather }} onSelect={(p) => onSelect(p.player_id, p.kind)} />}
        </section>
      )}

      {view === "script" && <GameContext part="roles" gameId={id} league="nfl" onSelect={onSelect} ml={ml} weather={game.weather} picks={every.data} />}

      {view === "inj" && (
        <section className="go-sec">
          <h2 className="parlay-h">Injuries <label className="check go-reserve"><input type="checkbox" checked={showReserve} onChange={(e) => setShowReserve(e.target.checked)} /> Show IR / PUP</label></h2>
          {injuries.isLoading ? <Skeleton kind="cards" count={2} /> : injuries.error || !injuries.data ? <LoadError compact what="the injury report" retry={injuries.refetch} /> :
            <GameInjuries game={game} report={injuries.data} showReserve={showReserve} onSelect={onSelect} />}
        </section>
      )}
      </GamePanel>
    </div>
  );
}
