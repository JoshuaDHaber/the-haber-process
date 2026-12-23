import { IconCalendarOff } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { api, type BacktestStat, type Filters, type Game, type InjuryReport, type Kind, type NbaMeta } from "./api";
import { useAuth, useSettingsReady } from "./auth";
import { metaQuery, slateQueries } from "./slateQueries";
import BookSelect from "./components/BookSelect";
import GamePills from "./components/GamePills";
import Freshness, { StaleBanner, latestFetch, oddsLevel } from "./components/Freshness";
import LiveIntro, { type LiveFacts } from "./components/LiveIntro";
import { routeClick } from "./components/NavLink";
import { useBetSlip } from "./BetSlipContext";
import { type DrawerPick, useSelectedPlayer } from "./playerHash";
import { TeamDrawerContext } from "./components/TeamLink";
import { teamSearch } from "./teams";
import HotBoard, { hotTiles, useHotBoard } from "./components/HotBoard";
import HowToRead from "./components/HowToRead";
import PageHead from "./components/PageHead";
import ResponsibleGaming from "./components/ResponsibleGaming";
import TopBar from "./components/TopBar";
import BetSlip from "./components/BetSlip";
import Controls from "./components/Controls";
import Games from "./components/Games";
import { started } from "./moneyline";
import GradesCard, { TrackRecord } from "./components/GradesCard";
import { GameInjuries } from "./components/Injuries";
import NbaGameOverview from "./components/NbaGameOverview";
import ParlayTiles from "./components/ParlayTiles";
import PicksTable from "./components/PicksTable";
import ProjectionsTable from "./components/ProjectionsTable";
import EmptyState, { LoadError } from "./components/EmptyState";
import TopTiles, { type Tile } from "./components/TopTiles";
import { KIND_LABEL, NBA_KINDS, NHL_KINDS, easternToday, isYesNo, americanOdds, fmtProj, fmtSd, matchup, playLabel, projCaption, timeAgo } from "./format";
import { importOrReload } from "./staleChunk";
import { About, KingBoard, MarketBoard, Methodology, MyBets, PlayerCompare, Preferences, SoftSpots, TokenBoard } from "./lazyPages";
import { localWhen } from "./sync";
import { filterParams, filtersFromUrl, leaguePath, param, setParams, useDocumentTitle, useSection } from "./route";
import NotFound from "./components/NotFound";
import { useDebounced } from "./useDebounced";
import { useParlayBoard } from "./useParlayBoard";
import Skeleton from "./components/Skeleton";
import { BASE } from "./env";
import { PREFERRED_GAME_BOOK, useBoardBook, usePref } from "./prefs";
import { groupOf, groupTarget, rememberTab, type NavGroup } from "./nav";
import SectionTabs from "./components/SectionTabs";
import { withTransition } from "./viewTransition";
import Tick from "./components/Tick";
import { playKey } from "./priceMemory";
import CommandSearch, { searchPages } from "./components/CommandSearch";
import { useLeague } from "./LeagueContext";

const PlayerDrawer = lazy(() => importOrReload(() => import("./components/PlayerDrawer")));
const TeamDrawer = lazy(() => importOrReload(() => import("./components/TeamDrawer")));
const AdminPage = lazy(() => importOrReload(() => import("./components/AdminPage")));

type Tab = "games" | "picks" | "hot" | "parlays" | "promos" | "injuries" | "spots" | "market" | "projections" | "compare" | "check" | "admin" | "about" | "account" | "bets";
/** The top bar's five groups (the phone's bottom bar has the first three, the rest under More). Picks and Research show
 *  their sections as sub-tabs on the page; every section keeps its own URL. My bets, Preferences and Admin live in the
 *  account menu. */
const GROUPS: NavGroup<Tab>[] = [
  { key: "games", label: "Games", tabs: ["games"] },
  { key: "picks", label: "Picks", tabs: ["picks", "parlays", "hot", "promos"] },
  { key: "research", label: "Research", tabs: ["projections", "compare", "spots", "market", "injuries"] },
  { key: "model", label: "Model", tabs: ["check"] },
  { key: "about", label: "About", tabs: ["about"] },
];
/** The NHL's groups: the same, without Promos (its book promotions are basketball's). */
const NHL_GROUPS: NavGroup<Tab>[] = [
  { key: "games", label: "Games", tabs: ["games"] },
  { key: "picks", label: "Picks", tabs: ["picks", "parlays", "hot"] },
  { key: "research", label: "Research", tabs: ["projections", "compare", "spots", "market", "injuries"] },
  { key: "model", label: "Model", tabs: ["check"] },
  { key: "about", label: "About", tabs: ["about"] },
];
/** The owner's Admin page, along the top only when the account menu doesn't carry it (the admin password, or localhost). */
const ADMIN_GROUP: NavGroup<Tab> = { key: "admin", label: "Admin", tabs: ["admin"] };
/** Each section's name as a sub-tab. */
const SUB_LABEL: Partial<Record<Tab, string>> = { picks: "Best props", parlays: "Parlays", hot: "Who's Hot", promos: "Promos", projections: "Projections",
  compare: "Compare", spots: "Soft spots", market: "Market", injuries: "Injuries" };
/** Each section's path under /nba: /nba/props, /nba/parlays, ... (Games is the front page). */
const SLUGS: Record<Tab, string> = { games: "", picks: "props", hot: "hot", parlays: "parlays", promos: "promos", injuries: "injuries", spots: "soft-spots", market: "market", projections: "projections", compare: "compare",
  check: "model", about: "about", admin: "admin", account: "account", bets: "bets" };
/** Each section's page title (Best props and Parlays add their sportsbook picker). */
const TITLE: Record<Tab, string> = { games: "Games", picks: "Best props", hot: "Who's Hot", parlays: "Parlays", promos: "Promos", injuries: "Injury report", spots: "Soft spots", market: "Prop market", projections: "Projections",
  compare: "Compare players", check: "Model check", about: "About this project", admin: "Admin", account: "Preferences", bets: "My bets" };
/** The book promotions the Promos page prices, each behind a pill. */
type Promo = "early-win" | "king";
const PROMOS: [Promo, string][] = [["early-win", "Early win"], ["king", "King of the Court"]];
const gameFromHash = () => new URLSearchParams(window.location.hash.slice(1)).get("game");
/** "Tue Oct 20" from an Eastern date. */
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

/** What differs between the two daily leagues. */
const LEAGUE_INFO = {
  nba: { name: "NBA", kinds: NBA_KINDS as readonly Kind[], groups: GROUPS, keyName: "ODDS_API_KEY_NBA", start: "tip-off", syncs: "10 AM, 2 PM and 6 PM ET" },
  nhl: { name: "NHL", kinds: NHL_KINDS as readonly Kind[], groups: NHL_GROUPS, keyName: "ODDS_API_KEY_NHL", start: "puck drop", syncs: "10:30 AM, 2:30 PM and 5:30 PM ET" },
} as const;

/** A daily league (the NBA or the NHL): the next two game dates' moneylines, player props and projections, and injuries. */
export default function NbaApp({ league = "nba" }: { league?: "nba" | "nhl" }) {
  const { setLeague } = useLeague();
  const info = LEAGUE_INFO[league];
  const [tab, goSection, knownSection] = useSection<Tab>(SLUGS, league, "games");
  // the NHL has no Promos page: its path is not found there
  const knownPath = knownSection && !(league === "nhl" && tab === "promos");
  const [gameId, setGameId] = useState<string | null>(gameFromHash);
  const pushedGame = useRef(false);
  useEffect(() => {
    const sync = () => { const id = gameFromHash(); pushedGame.current = !!id; setGameId(id); };
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  const openGame = (id: string | null) => {
    if (id === gameId) return;
    pushedGame.current = !!id;
    const url = window.location.pathname + window.location.search + (id ? `#game=${encodeURIComponent(id)}` : "");
    if (id) window.history.pushState(null, "", url); else window.history.replaceState(null, "", url);
    withTransition(() => { setGameId(id); window.scrollTo({ top: 0 }); });
  };
  const goTab = (t: Tab) => withTransition(() => { pushedGame.current = false; setGameId(null); goSection(t); window.scrollTo({ top: 0 }); });
  const boardBook = useBoardBook();
  const [filters, setFilters] = useState<Filters>(() => filtersFromUrl(boardBook));
  // the account's sportsbook can arrive after the page opens (signing in on a new device): follow it, unless the board's book
  // was changed here or came from a link
  const lastBoardBook = useRef(boardBook);
  useEffect(() => {
    const was = lastBoardBook.current;
    lastBoardBook.current = boardBook;
    if (was !== boardBook) setFilters((f) => (f.book === was ? { ...f, book: boardBook } : f));
  }, [boardBook]);
  const { selected, team: openTeam, open: openPlayer, openTeam: selectTeam, close: closePlayer, leave: leaveDrawer, remember: rememberKind } = useSelectedPlayer();
  // the game page's sportsbook: a preference, remembered in this browser and the account (prefs.ts)
  const [gameBook, setGameBook] = usePref("game_book");
  const user = useAuth()?.user;
  // which game date to show: null follows today (or the next date with games), "all" shows both
  const [datePick, setDatePick] = useState<string | null>(() => param("date"));
  // which promotion the Promos page shows (Early win by default)
  const [promo, setPromo] = useState<Promo>(() => (param("promo") === "king" ? "king" : "early-win"));

  // the games page's four reads go out as one request (slateQueries.ts); on a signed-in visit they wait for the account's
  // sportsbook, so the board isn't fetched at a stale book first
  const settingsReady = useSettingsReady();
  const meta = useQuery({ ...metaQuery<NbaMeta>(league), enabled: settingsReady || tab !== "games" || !!gameId });
  // the slate as this visit fetched it, or still fresh from before (not a copy saved on an earlier visit, which may
  // lack a game added since): only that sends a game link elsewhere
  const metaFresh = meta.isFetchedAfterMount || (!!meta.data && !meta.isStale);
  useDocumentTitle(!knownPath ? "Page not found" : gameId ? meta.data?.games.find((g) => g.game_id === gameId)?.label : TITLE[tab], info.name);
  // odds over six hours old: the slip asks the bettor to check prices before handing legs to a book
  const { setStaleSince } = useBetSlip();
  const oddsAt = meta.data ? latestFetch(meta.data.odds) : undefined;
  const stale = !!oddsAt && oddsLevel(oddsAt) === "stale";
  useEffect(() => setStaleSince(stale ? oddsAt! : null), [stale, oddsAt, setStaleSince]);
  const gameOpen = !!gameId && (!metaFresh || !meta.data || meta.data.games.some((g) => g.game_id === gameId));
  useEffect(() => {
    if (!gameId || !metaFresh || !meta.data || meta.data.games.some((g) => g.game_id === gameId)) return;
    pushedGame.current = false;
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    setGameId(null);
  }, [gameId, meta.data, metaFresh]);
  const dates = useMemo(() => [...new Set((meta.data?.games ?? []).map((g) => g.gameday))].sort(), [meta.data]);
  const today = easternToday();
  // the Games page keeps a date whose games have all started (they sit at the bottom); the boards move on to the next date still to play
  const openDates = useMemo(() => [...new Set((meta.data?.games ?? []).filter((g) => !started(g)).map((g) => g.gameday))].sort(), [meta.data]);
  const follow = tab === "games" || !openDates.length ? dates : openDates;
  const date = datePick === "all" || (datePick && follow.includes(datePick)) ? datePick : follow.includes(today) ? today : follow[0] ?? "all";
  // every game on the date, started ones too, for the Games page; the boards get only the games still to start
  const allDateGames = useMemo(() => (meta.data?.games ?? []).filter((g) => date === "all" || g.gameday === date), [meta.data, date]);
  const dateGames = useMemo(() => allDateGames.filter((g) => !started(g)), [allDateGames]);
  const pickDate = (d: string) => { setDatePick(d); setParlayGames([]); if (filters.game !== "all") setFilters({ ...filters, game: "all" }); };
  const datedFilters = useMemo(() => ({ ...filters, date: date === "all" ? undefined : date }), [filters, date]);
  const debounced = useDebounced(datedFilters, 250);
  const onSlate = tab === "games" && !gameOpen;
  const [parlayGames, setParlayGames] = useState<string[]>(() => (tab === "parlays" && param("games")?.split(",").filter(Boolean)) || []);
  const chosenGames = useMemo(() => parlayGames.filter((id) => dateGames.some((g) => g.game_id === id)), [parlayGames, dateGames]);
  const board = useParlayBoard(meta.data?.books ?? [], chosenGames, tab === "parlays" && !gameOpen, undefined,
    date === "all" ? undefined : dateGames.map((g) => g.game_id));
  // a shared parlays link names its book
  useEffect(() => { const b = param("book"); if (tab === "parlays" && b) board.setBook(b); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // keep the query string in step with what's on screen, so the URL always reopens this view
  useEffect(() => {
    if (gameId) return;
    const dated = { date: datePick && datePick !== today ? datePick : null };
    setParams(tab === "picks" || tab === "projections" || tab === "hot" ? { ...filterParams(filters, tab !== "projections", boardBook), ...(tab === "hot" && { side: null }), ...dated }
      : tab === "parlays" ? { book: board.pickedBook, games: parlayGames.join(",") || null, ...dated }
      : tab === "games" || tab === "injuries" ? dated
      : tab === "promos" ? { ...dated, promo: promo === "early-win" ? null : promo } : {});
  }, [tab, gameId, filters, board.pickedBook, parlayGames, datePick, today, boardBook, promo]);
  const picks = useQuery({ queryKey: ["picks", debounced], queryFn: () => api.picks(debounced), enabled: tab === "picks", placeholderData: (p) => p });
  // the filters follow a new account book a render late (the effect above), so the board's book is worked out the same way
  const book = filters.book === lastBoardBook.current ? boardBook : filters.book;
  const slate = slateQueries<NbaMeta>(league, book, debounced.marketWeight);
  const slatePicks = useQuery({ ...slate.picks, enabled: onSlate && settingsReady });
  const moneylines = useQuery({ ...slate.moneylines, enabled: onSlate && settingsReady, placeholderData: (p) => p });
  const injuries = useQuery({ ...slate.injuries, enabled: tab === "injuries" || (onSlate && settingsReady), refetchInterval: 15 * 60_000 });
  const hot = useHotBoard(debounced, tab === "hot");
  const projections = useQuery({ queryKey: ["projections", debounced], queryFn: () => api.projections(debounced), enabled: tab === "projections", placeholderData: (p) => p });

  if (meta.isLoading) return <div className="wrap"><Skeleton kind="page" /></div>;
  if (meta.error || !meta.data) return (
    <div className="wrap">
      <TopBar />
      <p className="err">The reaction stalled: can't reach the {info.name} API right now. Try again in a minute.</p>
    </div>
  );
  const m = meta.data;
  const select = (id: string, kind: Kind, pick?: DrawerPick) => openPlayer({ id, kind, pick });
  const tiles: Tile[] = tab === "picks"
    // by Kelly, not EV: EV makes a 1-point edge on a +2500 long shot look like the best play on the board
    ? [...(picks.data ?? [])].sort((a, b) => b.kelly - a.kelly).slice(0, 3).map((p) => ({
      key: `${p.player_id}-${p.kind}-${p.side}`, label: KIND_LABEL[p.kind], name: p.name, meta: `${p.pos} ${p.team} ${matchup(p.opp, p.home)}`,
      value: <>{playLabel(p.kind, p.side, p.line)} <em><Tick id={playKey(p)} what="ev" v={p.ev} /> EV</em></>, caption: `${americanOdds(p.odds)} at ${p.book}`,
      onClick: () => select(p.player_id, p.kind, { side: p.side, line: p.line, book: p.book }),
    }))
    : tab === "projections"
      ? (filters.kind === "all" ? info.kinds.map((k) => (projections.data ?? []).filter((p) => p.kind === k).sort((a, b) => b.mu - a.mu)[0])
        : [...(projections.data ?? [])].sort((a, b) => b.mu - a.mu).slice(0, 3)).filter(Boolean).map((p) => ({
        key: `${p.player_id}-${p.kind}`, label: filters.kind === "all" ? `Top ${KIND_LABEL[p.kind].toLowerCase()}` : KIND_LABEL[p.kind], name: p.name,
        meta: `${p.pos} ${p.team} ${matchup(p.opp, p.home)}`, value: <>{fmtProj(p.kind, p.mu)} {!isYesNo(p.kind) && <em>{fmtSd(p.kind, p.sd)}</em>}</>, caption: projCaption(p.kind),
        onClick: () => select(p.player_id, p.kind),
      }))
      : tab === "hot" ? hotTiles(hot.query.data ?? [], (p) => select(p.player_id, p.kind, { side: p.side, line: p.line, book: p.book }))
      : [];
  const openedGame = gameId ? m.games.find((g) => g.game_id === gameId) : undefined;
  const pageBook = gameBook === "all" || m.books.includes(gameBook) ? gameBook : m.books.includes(PREFERRED_GAME_BOOK) ? PREFERRED_GAME_BOOK : m.books[0] ?? "all";
  const drawerBook = openedGame ? pageBook : filters.book;
  const setDrawerBook = (b: string) => (openedGame ? setGameBook(b) : setFilters({ ...filters, book: b }));
  const hasLines = Object.keys(m.odds).length > 0;
  const hasProps = info.kinds.some((k) => m.odds[k]?.lines);
  const latestOdds = oddsAt;
  const pricedPage = knownPath && (!!openedGame || tab === "games" || tab === "picks" || tab === "hot" || tab === "parlays" || tab === "promos");
  const href = (t: Tab) => leaguePath(league, SLUGS[t]);
  // the top bar shows groups: each opens at the sub-tab last used in it this visit
  const groups = m.can_write && !user?.is_admin ? [...info.groups, ADMIN_GROUP] : info.groups;
  const group = knownPath ? groupOf(groups, tab) : undefined;
  if (group) rememberTab(league, groups, tab);
  const groupTab = (k: string): Tab => { const g = groups.find((x) => x.key === k); return g ? groupTarget(league, g) : (k as Tab); };
  const onGroup = (k: string) => goTab(groupTab(k));
  const groupHref = (k: string) => href(groupTab(k));
  // when the next scheduled sync runs, for empty boards to say when to check back
  const nextUpdate = m.auto_sync?.enabled ? m.auto_sync.next_at : null;
  const facts: LiveFacts = { runAt: m.run?.created_at, odds: m.odds, books: m.books, autoSync: m.auto_sync };
  const promoPills = (
    <div className="seg small" role="group" aria-label="Promotion">
      {PROMOS.map(([k, label]) => <button key={k} className={promo === k ? "on" : ""} aria-pressed={promo === k} onClick={() => setPromo(k)}>{label}</button>)}
    </div>
  );
  const seasonLabel = m.run ? `${m.run.season - 1}-${String(m.run.season).slice(2)}` : "";

  return (
    <TeamDrawerContext.Provider value={selectTeam}>
    <div className="wrap">
      <TopBar tabs={groups.map((g): [string, string] => [g.key, g.label])} home="games" tab={knownPath ? group?.key ?? tab : undefined} onTab={onGroup} href={groupHref} />
      <main id="main" tabIndex={-1}>
      <p className="statusline">
        {m.run ? `${seasonLabel} · ${m.run.slate.map(day).join(" & ")} · projections ${timeAgo(m.run.created_at)}` : "No projections yet"}
        {latestOdds && <> · <Freshness at={latestOdds} /></>}
        {m.auto_sync?.enabled && m.auto_sync.next_at && ` · next update ${localWhen(m.auto_sync.next_at)}`}
      </p>

      {tab === "games" && knownPath && !openedGame && <LiveIntro facts={facts} league={league} aboutHref={href("about")} onAbout={() => goTab("about")} modelHref={href("check")} onModel={() => goTab("check")} />}

      {!m.run && <div className="banner">No {info.name} projections yet. They appear after the next scheduled sync{m.auto_sync?.next_at ? ` (${localWhen(m.auto_sync.next_at)})` : ""}.</div>}
      {m.run && !hasLines && (tab === "games" || tab === "picks" || tab === "parlays" || tab === "promos") && (
        <div className="banner">{m.has_odds_key ? "No sportsbook lines are loaded yet. Moneylines come with every sync; player props are fetched the day of each game, once books post them."
          : `No ${info.name} odds key is set (${info.keyName}), so there are projections but no lines.`}</div>
      )}
      {m.run && hasLines && !hasProps && (tab === "picks" || tab === "hot" || tab === "parlays") && (
        <div className="banner">Player props aren't loaded yet. They're fetched the day of each game ({info.syncs} syncs).</div>
      )}


      {stale && pricedPage && <StaleBanner at={latestOdds!} nextAt={nextUpdate} />}

      <div className={stale ? "odds-stale" : undefined}>
      {openedGame ? (
        <NbaGameOverview key={openedGame.game_id} game={openedGame} books={m.books} book={pageBook} onBook={setGameBook} marketWeight={debounced.marketWeight}
          onBack={() => (pushedGame.current ? window.history.back() : openGame(null))} onSelect={select} />
      ) : !knownPath ? <NotFound home={href("games")} homeLabel="Go to the games" onHome={() => goTab("games")} /> : <>
        {group && group.tabs.length > 1 && <SectionTabs label={group.label} tabs={group.tabs.map((t): [Tab, string] => [t, SUB_LABEL[t] ?? TITLE[t]])} tab={tab} href={href} onTab={goTab} />}
        <PageHead
          title={tab === "picks" ? <>Best props at <BookSelect inline books={m.books} book={filters.book} allLabel="every book" onChange={(b) => setFilters({ ...filters, book: b })} /></>
            : tab === "hot" ? <>Who's Hot at <BookSelect inline books={m.books} book={filters.book} allLabel="every book" onChange={(b) => setFilters({ ...filters, book: b })} /></>
            : tab === "promos" ? <>Promos at <BookSelect inline books={m.books} book={filters.book} allLabel="every book" onChange={(b) => setFilters({ ...filters, book: b })} /></>
            : tab === "parlays" && board.book ? <>Parlays at <BookSelect inline books={m.books} book={board.book} onChange={board.setBook} /></>
            : TITLE[tab]}
          aside={follow.length > 1 && tab !== "compare" && tab !== "check" && tab !== "about" && tab !== "account" && tab !== "bets" && (
            <select value={date} onChange={(e) => pickDate(e.target.value)} aria-label="Game date">
              {follow.map((d) => <option key={d} value={d}>{d === today ? `Today, ${day(d)}` : day(d)}</option>)}
              <option value="all">All dates</option>
            </select>
          )} />
        <TopTiles tiles={tiles} />
        {/* sections loaded on first open (lazyPages.ts) show a skeleton while their code arrives */}
        <Suspense fallback={<Skeleton kind="cards" label="Loading this page…" />}>
        {tab === "games" && <Games games={allDateGames} picks={slatePicks.data ?? []} moneylines={moneylines.data ?? []} injuries={injuries.data} onOpen={openGame} nextUpdate={nextUpdate} />}
        {(tab === "picks" || tab === "projections" || tab === "hot") && <Controls filters={filters} onChange={setFilters} games={dateGames} showPickControls={tab === "picks"} allMarkets={tab === "hot" ? "All markets" : undefined} />}
      {tab === "picks" && !!picks.data?.length && <HowToRead />}
        {tab === "picks" && (picks.isLoading ? <Skeleton kind="rows" /> : picks.error && !picks.data ? <LoadError what="best props" retry={picks.refetch} /> :
          <PicksTable picks={picks.data ?? []} busy={picks.isPlaceholderData} filters={filters} onFilters={setFilters} onSelect={(p) => select(p.player_id, p.kind, { side: p.side, line: p.line, book: p.book })} />)}
        {tab === "hot" && <HotBoard board={hot} onSelect={(p) => select(p.player_id, p.kind, { side: p.side, line: p.line, book: p.book })} />}
        {tab === "promos" && (promo === "king"
          ? <KingBoard gameday={date === "all" ? undefined : date} book={debounced.book} pills={promoPills} games={dateGames} nextUpdate={nextUpdate}
            onSelect={(pid, p) => select(pid, "pra", p ? { side: p.side, line: p.line, book: p.book } : undefined)} />
          : <TokenBoard book={debounced.book} marketWeight={debounced.marketWeight} gameIds={dateGames.map((g) => g.game_id)} pills={promoPills} nextUpdate={nextUpdate} />)}
        {tab === "parlays" && (board.loading ? <Skeleton kind="cards" /> : board.failed ? <LoadError what="parlays" retry={board.retry} /> :
          <ParlayTiles book={board.book} parlayCounts={board.parlayCounts} onBook={board.setBook} games={dateGames} selectedGames={chosenGames} onGames={setParlayGames} parlays={board.parlays}
            tdParlays={board.tdParlays} ladders={board.ladders} altProps={board.altProps} laddersLoading={board.laddersLoading} starterParlays={board.starterParlays} startersLoading={board.startersLoading}
              laddersFailed={board.laddersFailed} startersFailed={board.startersFailed} retryLines={board.retryLines} onSelect={select} />)}
        {tab === "injuries" && (injuries.isLoading ? <Skeleton kind="cards" count={2} /> : injuries.error || !injuries.data ? <LoadError what="the injury report" retry={injuries.refetch} /> :
          <NbaInjuries report={injuries.data} games={dateGames} onSelect={select} start={info.start} reserve={league === "nhl"} />)}
        {tab === "spots" && <SoftSpots league={league} games={dateGames} onSelect={(id, kind) => select(id, kind)} />}
        {tab === "market" && <MarketBoard league={league} games={dateGames} onSelect={(id, kind) => select(id, kind)} />}
        {tab === "projections" && (projections.isLoading ? <Skeleton kind="rows" /> : projections.error && !projections.data ? <LoadError what="projections" retry={projections.refetch} /> :
          <ProjectionsTable league={league} rows={projections.data ?? []} busy={projections.isPlaceholderData} filters={filters} onSelect={(p) => select(p.player_id, p.kind)} />)}
        {tab === "compare" && <PlayerCompare onSelect={select} />}
        {tab === "check" && <div className="stack">{m.can_write && <><TrackRecord league={league} /><GradesCard league={league} /></>}<NbaBacktest backtest={m.backtest} kinds={info.kinds} name={info.name} /><Methodology league={league} /></div>}
        {tab === "about" && <About facts={facts} modelHref={href("check")} onModel={() => goTab("check")} />}
        {tab === "admin" && <Suspense fallback={<Skeleton kind="cards" />}><AdminPage embedded /></Suspense>}
        {tab === "account" && <Preferences books={m.books} />}
        {tab === "bets" && <MyBets />}
        </Suspense>
      </>}

      </div>
      </main>

      <footer>
        Projections and win chances, not betting advice.{tab !== "check" && <> <a href={href("check")} onClick={routeClick(() => goTab("check"))}>How the numbers work →</a></>}
        <span className="signoff">Bread from air, picks from stats. Built by JD Haber. <a className="footer-link" href={href("about")} onClick={routeClick(() => goTab("about"))}>About</a><a className="footer-link" href={`${BASE}privacy`}>Privacy</a></span>
        <ResponsibleGaming />
      </footer>

      {selected && (
        <Suspense fallback={null}>
          <PlayerDrawer playerId={selected.id} initialKind={selected.kind} pick={selected.pick} marketWeight={debounced.marketWeight} book={drawerBook} onBookChange={setDrawerBook}
            onKindChange={rememberKind} onClose={closePlayer} />
        </Suspense>
      )}
      {!selected && openTeam && (
        <Suspense fallback={null}>
          <TeamDrawer team={openTeam} book={drawerBook} openGameId={openedGame?.game_id ?? null} onSelect={(id, kind) => openPlayer({ id, kind })}
            onClose={closePlayer} onGame={(id) => { leaveDrawer(); openGame(id); }} />
        </Suspense>
      )}
      <CommandSearch league={league} games={m.games} teams={teamSearch(league, selectTeam)} onGame={openGame} onPlayer={(id, kind) => openPlayer({ id, kind })}
        pages={[...searchPages(groups, (t) => SUB_LABEL[t] ?? TITLE[t], goTab, [["bets", "My bets"], ["account", "Preferences"]]),
          ...(["nfl", "nba", "nhl"] as const).filter((l) => l !== league).map((l) => ({ key: `league-${l}`, label: l.toUpperCase(), group: "Switch league", go: () => setLeague(l) }))]} />
      <BetSlip />
    </div>
    </TeamDrawerContext.Provider>
  );
}

/** Every slate game's injury report from ESPN, both teams side by side. */
function NbaInjuries({ report, games, onSelect, start, reserve }: { report: InjuryReport; games: Game[]; onSelect: (id: string, kind: Kind) => void; start: string;
  /** the NHL lists injured reserve, behind a toggle as the NFL's IR is */ reserve: boolean }) {
  const [game, setGame] = useState("all");
  const [showReserve, setShowReserve] = useState(false);
  const shown = games.filter((g) => game === "all" || g.game_id === game);
  return (
    <div className="stack">
      <section className="controls" aria-label="Injury filters">
        <GamePills games={games} selected={game === "all" ? [] : [game]} onChange={(ids) => setGame(ids[0] ?? "all")} label="Game" />
        {reserve && <div className="row"><label className="check"><input type="checkbox" checked={showReserve} onChange={(e) => setShowReserve(e.target.checked)} /> Show IR</label></div>}
        <p className="td-note nba-note">
          <b>Out</b>{reserve ? <> and <b>IR</b></> : ""} players aren't projected. <b>Day-to-day</b> players are, and are often decided close to {start}.
          {report.fetched_at && <> Checked {timeAgo(report.fetched_at)} (ESPN).</>} Players with projections link to them.
        </p>
      </section>
      {!shown.length ? <EmptyState icon={IconCalendarOff} title="No games on the slate">Injury reports show up here once the games are set.</EmptyState> : (
        <div className="inj-grid">{shown.map((g) => <GameInjuries key={g.game_id} game={g} report={report} showReserve={showReserve} onSelect={onSelect} />)}</div>
      )}
    </div>
  );
}

/** The walk-forward backtest from the latest run (app/nba/model.py): the model's average miss against a plain last-10 average. */
function NbaBacktest({ backtest, kinds, name }: { backtest: Record<string, BacktestStat>; kinds: readonly Kind[]; name: string }) {
  const rows = kinds.filter((k) => backtest[k]);
  const rmse = rows.some((k) => backtest[k].metric === "rmse");
  if (!rows.length) return null;
  return (
    <div className="card prose">
      <h3>Backtest</h3>
      <p>{name === "NHL" ? "Every game since the start of last season" : "Every game since last October"}, projected from only the games before it.{rmse && " Hockey counts are small, so the miss is root-mean-square: it weighs the big misses a plain average hides."} The books' lines are sharper than either column; the graded picks above are the real test.</p>
      <div className="scroll"><table className="calib" aria-label={`${name} backtest`}>
        <thead><tr><th>Stat</th><th>Games</th><th>Model {rmse ? "RMSE" : "MAE"}</th><th>Last-10 {rmse ? "RMSE" : "MAE"}</th><th>Bias</th></tr></thead>
        <tbody>
          {rows.map((k) => {
            const b = backtest[k];
            const d = b.metric === "brier" ? 4 : 2;   // double-doubles: Brier score of the chance, against the player's last-10 rate
            return (
              <tr key={k}><td>{KIND_LABEL[k]}{b.metric === "brier" && <span className="mut"> (Brier)</span>}</td><td>{b.n.toLocaleString()}</td>
                <td className={b.mae_model <= b.mae_naive ? "good" : ""}>{b.mae_model.toFixed(d)}</td><td>{b.mae_naive.toFixed(d)}</td>
                <td>{Number(b.bias.toFixed(d)) === 0 ? (0).toFixed(d) : `${b.bias > 0 ? "+" : "−"}${Math.abs(b.bias).toFixed(d)}`}</td></tr>
            );
          })}
        </tbody>
      </table></div>
    </div>
  );
}
