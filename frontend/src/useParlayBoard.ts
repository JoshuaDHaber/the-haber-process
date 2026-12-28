import { useQueries, useQuery } from "@tanstack/react-query";
import { sharedClient } from "./queryClients";
import { useMemo, useRef } from "react";
import { api, type Filters } from "./api";
import { getLeague } from "./league";
import { isOffshore } from "./legalBooks";
import { moneylinePicks } from "./moneyline";
import { bestAcrossBooks, bestLadderProps, buildBalancedLadders, buildLadderParlays, buildStarterParlays, starterTargets, buildTdParlays, buildThreesLadders, filterGames, ladderPlayRungs, ladderPlayTargets, ladderTargets, LADDER_PLAYERS_PER_TEAM, moneylineRungs, parlaysByBook, playsAtBook, THREES_CANDIDATES, type Parlay, type ParlayLeg } from "./parlays";

/** Failed and still without data, a retry in flight included: retrying puts a query back to "loading", and the page mustn't
 *  drop what it already shows for that. */
const isLost = (q: { data?: unknown; errorUpdateCount: number }) => !q.data && q.errorUpdateCount > 0;
const isFirstLoad = (q: { data?: unknown; isLoading: boolean; errorUpdateCount: number }) => q.isLoading && !isLost(q);

/** The last finished tiles for the same games, to keep on show while a recovered book's players bring in more line ladders. */
function useKept(key: string, tiles: Parlay[] | null): Parlay[] | null {
  const kept = useRef<{ key: string; tiles: Parlay[] } | null>(null);
  if (tiles) kept.current = { key, tiles };
  return tiles ?? (kept.current?.key === key && kept.current.tiles.length ? kept.current.tiles : null);
}

// Parlays rank by win probability, not EV, so they price every play (any EV) at the default market weight
export const PARLAY_FILTERS: Filters = { kind: "all", side: "all", game: "all", book: "all", q: "", minEv: -1, marketWeight: null, flagged: false };

/**
 * Every parlay tile for the chosen games (none = every game), one list across every US-licensed sportsbook: likely plays, touchdowns,
 * ladders, starters and single alternate props. Players are chosen from all the books' main lines, each tile is built at every
 * book from that book's own prices, and the best version is shown (parlays.ts bestAcrossBooks), so a tile's legs are always at one book.
 * `slateGames` narrows "every game" when none are chosen (the NBA's date filter).
 * The per-book picks and line ladders are fetched for the whole slate and shared through the query cache, so the Parlays tab and a game page reuse them.
 */
export function useParlayBoard(allBooks: string[], chosenGames: string[], enabled: boolean, slateGames?: string[]) {
  // the page chooses the book here, so it never sends anyone to an offshore one, whether or not their state is set
  const books = allBooks.filter((b) => !isOffshore(b));
  // one pricing per sportsbook, so every parlay's legs sit at a single book
  const parlayQueries = useQueries({
    queries: books.map((book) => ({ queryKey: ["parlay-picks", book], queryFn: () => api.picks({ ...PARLAY_FILTERS, book }, 1000), enabled })),
  });
  // each book's moneylines, which join its props as legs (a likely winner is as good a leg as a likely over)
  const mlQueries = useQueries({
    queries: books.map((book) => ({ queryKey: ["parlay-ml", book], queryFn: () => api.moneylines(book, null), enabled })),
  });
  // anytime-TD picks per book (the plain picks above leave TDs out); the daily leagues have no touchdown market
  const league = getLeague();
  const hasTd = league === "nfl";
  const tdQueries = useQueries({
    queries: books.map((book) => ({ queryKey: ["parlay-td", book], queryFn: () => api.picks({ ...PARLAY_FILTERS, kind: "td", book }, 1000), enabled: enabled && hasTd })),
  });
  // same-game correlations from the league's latest run (without them, legs are priced as independent)
  const corrQuery = useQuery({ queryKey: [league === "nfl" ? "correlations" : `${league}-correlations`], queryFn: () => api.correlations(league),
    enabled, staleTime: 10 * 60_000 }, sharedClient);   // shared with the bet slip, which reads every league
  const corr = corrQuery.data?.pairs;
  const loading = parlayQueries.some(isFirstLoad);
  // no book's props came back: the page says the load failed, rather than that there aren't enough likely plays
  const failed = parlayQueries.length > 0 && parlayQueries.every(isLost);
  // some of a book's prices (props, moneylines or touchdowns) are missing: the tiles are chosen without them, and the page says so
  const lostBooks = books.filter((_, i) => [parlayQueries[i], mlQueries[i], tdQueries[i]].some((q) => q && isLost(q)));
  const retry = () => Promise.all([...parlayQueries, ...mlQueries, ...tdQueries].filter(isLost).map((q) => q.refetch())).then((rs) => ({ error: rs.length && rs.every((r) => r.error) ? rs[0].error : null }));
  const parlayStamp = parlayQueries.map((q) => q.dataUpdatedAt).join() + mlQueries.map((q) => q.dataUpdatedAt).join();
  const allPicksByBook = useMemo(() => Object.fromEntries(books.map((b, i) => [b, [...parlayQueries[i]?.data ?? [],
    ...moneylinePicks(mlQueries[i]?.data ?? []).filter((p) => p.book === b)] as ParlayLeg[]])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [books.join(), parlayStamp]);
  const pool = chosenGames.length ? chosenGames : slateGames ?? [];
  const poolKey = pool.join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const gamePicks = useMemo(() => filterGames(allPicksByBook, pool), [allPicksByBook, poolKey]);
  // every book's plays together: who is worth a line ladder doesn't depend on which book posted his main line
  const pooled = useMemo(() => Object.values(gamePicks).flat(), [gamePicks]);
  const parlays = useMemo(() => bestAcrossBooks(parlaysByBook(gamePicks, corr)), [gamePicks, corr]);
  // a tile's version at every book, the best of each kept
  const best = (build: (book: string) => Parlay[], earlier: Parlay[] = []) => bestAcrossBooks(Object.fromEntries(Object.keys(gamePicks).map((b) => [b, build(b)])), earlier);
  // ladder parlays need each likely player's line ladder (alternate lines); shares the drawer's and slip's query cache
  const targets = useMemo(() => ladderTargets(pooled, Math.min(24, Math.max(12, chosenGames.length * 8))), [pooled, chosenGames]);
  const ladderQueries = useQueries({
    queries: targets.map((t) => ({ queryKey: ["ladder", t.player_id, t.kind, 0], queryFn: () => api.lines(t.player_id, t.kind, 0), enabled })),
  });
  const ladderStamp = ladderQueries.map((q) => q.dataUpdatedAt).join();
  const ladderEntries = useMemo(() => targets.map((base, i) => ({ base, ladder: ladderQueries[i]?.data })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [targets, ladderStamp]);
  // NBA: the likeliest main-line plays of either side can be ladder legs too; their ladders are pulled for the betslip links
  const playTargets = useMemo(() => ladderPlayTargets(pooled), [pooled]);
  const playQueries = useQueries({
    queries: playTargets.map((t) => ({ queryKey: ["ladder", t.player_id, t.kind, 0], queryFn: () => api.lines(t.player_id, t.kind, 0), enabled })),
  });
  const playStamp = playQueries.map((q) => q.dataUpdatedAt).join();
  // NBA: threes-only ladders from the likeliest threes overs (their ladders share the cache with the ones above)
  const threesTargets = useMemo(() => (hasTd ? [] : ladderTargets(pooled, THREES_CANDIDATES, LADDER_PLAYERS_PER_TEAM, ["threes"])), [hasTd, pooled]);
  const threesQueries = useQueries({
    queries: threesTargets.map((t) => ({ queryKey: ["ladder", t.player_id, t.kind, 0], queryFn: () => api.lines(t.player_id, t.kind, 0), enabled })),
  });
  const threesStamp = threesQueries.map((q) => q.dataUpdatedAt).join();
  // tiles wait for every ladder they search, or they'd show moneyline-only parlays first and swap under the reader's finger
  // (and searching every book again as each ladder lands would be wasted work)
  const laddersPending = [...ladderQueries, ...playQueries, ...threesQueries].some(isFirstLoad);
  const builtLadders = useMemo(() => {
    if (laddersPending) return null;
    const mls = Object.fromEntries(Object.entries(gamePicks).map(([b, ps]) => [b, moneylineRungs(ps, b)]));
    const plays = Object.fromEntries(Object.entries(gamePicks).map(([b, ps]) => [b, ladderPlayRungs(
      playsAtBook(playTargets, ps).flatMap((base, i) => (base ? [{ base, ladder: playQueries[i]?.data }] : [])), b)]));
    // the NBA's likely plays lead the likely tiles, so a ladder shares at most one player with each of them where it can
    const likely = playTargets.length ? parlays : [];
    const mixed = best((b) => buildLadderParlays(ladderEntries, b, corr, mls[b], plays[b], likely), likely);
    const threes = best((b) => buildThreesLadders(threesTargets.map((base, i) => ({ base, ladder: threesQueries[i]?.data })), b, mixed, corr), mixed);
    // with games chosen, one more ladder per game that uses both teams
    const both = best((b) => buildBalancedLadders(ladderEntries, b, chosenGames.slice(0, 4), [...likely, ...mixed], corr, mls[b], plays[b]), [...likely, ...mixed]);
    return [...mixed, ...threes, ...both];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laddersPending, gamePicks, ladderEntries, playTargets, playStamp, threesTargets, threesStamp, parlays, chosenGames, corr]);
  const tdStamp = tdQueries.map((q) => q.dataUpdatedAt).join();
  const tdParlays = useMemo(() => (hasTd ? best((b) => buildTdParlays(tdQueries[books.indexOf(b)]?.data ?? [], b, chosenGames, corr)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasTd, books.join(), gamePicks, chosenGames, tdStamp, corr]);
  // starter parlays: the biggest roles' ladders, pulled separately (most aren't among the likeliest overs above); shares the ladder cache
  const starterTargetList = useMemo(() => starterTargets(pooled), [pooled]);
  const starterQueries = useQueries({
    queries: starterTargetList.map((t) => ({ queryKey: ["ladder", t.player_id, t.kind, 0], queryFn: () => api.lines(t.player_id, t.kind, 0), enabled })),
  });
  const starterStamp = starterQueries.map((q) => q.dataUpdatedAt).join();
  const startersPending = starterQueries.some(isFirstLoad);
  const builtStarters = useMemo(() => {
    if (startersPending) return null;
    const entries = starterTargetList.map((base, i) => ({ base, ladder: starterQueries[i]?.data }));
    return best((b) => buildStarterParlays(entries, b, corr));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startersPending, gamePicks, starterTargetList, starterStamp, corr]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const altProps = useMemo(() => bestLadderProps(ladderEntries, books), [books.join(), ladderEntries]);

  const keptLadders = useKept(`${league}|${poolKey}`, builtLadders), keptStarters = useKept(`${league}|${poolKey}`, builtStarters);

  // players whose lines didn't load: the tiles are built without them, so the page says so and offers to try again
  const lost = (qs: typeof ladderQueries) => qs.filter(isLost);
  const lostLadders = lost([...ladderQueries, ...playQueries, ...threesQueries]), lostStarters = lost(starterQueries);
  const retryLines = () => Promise.all([...lostLadders, ...lostStarters].map((q) => q.refetch())).then((rs) => ({ error: rs.find((r) => r.error)?.error ?? null }));

  return {
    loading, failed, retry, lostBooks, parlays, tdParlays, altProps,
    ladders: keptLadders ?? [], laddersLoading: !keptLadders, starterParlays: keptStarters ?? [], startersLoading: !keptStarters,
    laddersFailed: lostLadders.length > 0, startersFailed: lostStarters.length > 0, retryLines,
  };
}
