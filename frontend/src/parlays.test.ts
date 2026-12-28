import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Ladder, LadderRow, Pick } from "./api";
import { bestAcrossBooks, bestLadderProps, playsAtBook, buildBalancedLadders, buildStarterParlays, starterTargets, spreadRungs, STARTER_MIN_LEGS, STARTER_MAX_LEGS, STARTER_MIN_ODDS, STARTER_PER_TEAM, buildTdParlays, buildThreesLadders, buildLadderParlays, ladderPlayRungs, ladderPlayTargets, LADDER_MARGIN, ladderProps, candidates, filterGames, ladderRungs, ladderTargets, parlaysByBook, pickToLeg, priceParlay, recommendParlays, THREES_MAX_TILES_PER_PLAYER, THREES_PLAYERS, type Parlay } from "./parlays";
import { setLeague } from "./league";
import { toAmerican, toDecimal } from "./slip";

const pick = (o: Partial<Pick> = {}): Pick => ({
  player_id: "p1", name: "Test Back", pos: "RB", team: "AAA", opp: "BBB", home: true, kind: "rush", mu: 60, sd: 20, status: "",
  game_id: "g1", gameday: "2026-10-11", gametime: "13:00", side: "Under", line: 70.5, odds: -110, book: "DraftKings",
  p_model: 0.7, p_mkt: 0.6, prob: 0.65, ev: 0.1, kelly: 0.02, books: 4, edge_yds: 10, flagged: false, last5: [], ...o,
});

/** n picks, each in its own game, probabilities falling from 0.8 */
const slate = (n: number, o: (i: number) => Partial<Pick> = () => ({})) =>
  Array.from({ length: n }, (_, i) => pick({ player_id: `p${i}`, game_id: `g${i}`, prob: 0.8 - i * 0.01, ev: 0.3 - i * 0.01, ...o(i) }));

describe("candidates", () => {
  it("keeps only likely, unflagged, non-TD plays at sane prices", () => {
    const keep = pick();
    const rows = [keep, pick({ prob: 0.55 }), pick({ flagged: true }), pick({ kind: "td" }), pick({ odds: -450 })];
    expect(candidates(rows)).toEqual([keep]);
  });
});

describe("priceParlay", () => {
  it("multiplies leg prices and probabilities", () => {
    const p = priceParlay([pick({ odds: 100, prob: 0.6 }), pick({ odds: 100, prob: 0.6 }), pick({ odds: -200, prob: 0.8 })]);
    expect(p.decimal).toBeCloseTo(6);
    expect(p.american).toBe(500);
    expect(p.prob).toBeCloseTo(0.288);
    expect(p.ev).toBeCloseTo(0.288 * 6 - 1);
    expect(p.book).toBe("DraftKings");
  });

  it("refuses legs from different books", () => {
    expect(() => priceParlay([pick(), pick({ book: "FanDuel" })])).toThrow();
  });
});

describe("recommendParlays", () => {
  it("builds the safest 3-leg from the likeliest plays", () => {
    const [safest] = recommendParlays(slate(8));
    expect(safest.key).toBe("safest");
    expect(safest.legs.map((l) => l.player_id)).toEqual(["p0", "p1", "p2"]);
  });

  it("never uses a player twice in a parlay", () => {
    const rows = [...slate(6), pick({ player_id: "p1", game_id: "g1", kind: "rec", prob: 0.85 }), pick({ player_id: "p1", game_id: "g1", line: 60.5, prob: 0.84 })];
    for (const parlay of recommendParlays(rows)) {
      const players = parlay.legs.map((l) => l.player_id);
      expect(new Set(players).size).toBe(players.length);
    }
  });

  it("combines several likely plays from one game, and flags the parlay as same-game", () => {
    const oneGame = Array.from({ length: 4 }, (_, i) => pick({ player_id: `q${i}`, game_id: "g9", prob: 0.75 - i * 0.01 }));
    const [safest] = recommendParlays(oneGame);
    expect(safest.legs.map((l) => l.player_id)).toEqual(["q0", "q1", "q2"]);
    expect(safest.sameGame).toBe(true);
    expect(recommendParlays(slate(4))[0].sameGame).toBe(false);
  });

  it("ranks the value parlay by expected return, not probability", () => {
    const rows = slate(8, (i) => (i === 7 ? { ev: 0.9, prob: 0.62 } : {}));
    const value = recommendParlays(rows).find((p) => p.key === "value")!;
    expect(value.legs[0].player_id).toBe("p7");
  });

  it("drops tiles without enough eligible legs and tiles that repeat another", () => {
    expect(recommendParlays(slate(2))).toEqual([]);
    const keys = recommendParlays(slate(3)).map((p) => p.key);
    expect(keys).toEqual(["safest"]); // value is the same three legs; overs and the 5-leg don't have enough
  });

  it("keeps the 3-leg tiles to one shared player, and says the 5-leg extends the likeliest", () => {
    const tiles = recommendParlays(slate(10, (i) => ({ side: i % 3 ? "Under" : "Over" })));
    const threes = tiles.filter((p) => p.legs.length === 3);
    for (const a of threes) for (const b of threes) {
      if (a === b) continue;
      expect(a.legs.filter((l) => b.legs.some((m) => m.player_id === l.player_id)).length).toBeLessThanOrEqual(1);
    }
    expect(tiles[0].title).toBe("Likeliest 3-leg");
    expect(tiles.find((p) => p.key === "payout")?.extends).toBe("safest");
  });

  it("only offers an overs parlay when there are three overs", () => {
    const rows = slate(6, (i) => ({ side: i % 2 ? "Over" : "Under" }));
    expect(recommendParlays(rows).some((p) => p.key === "overs")).toBe(true);
    expect(recommendParlays(slate(6)).some((p) => p.key === "overs")).toBe(false);
  });
});

describe("per-book parlays", () => {
  const at = (book: string, odds: number) => slate(4, () => ({ book, odds }));
  it("builds each book's parlays only from that book's quotes, and skips books without enough legs", () => {
    const by = parlaysByBook({ DraftKings: at("DraftKings", -110), FanDuel: [...at("FanDuel", 100), ...at("DraftKings", 500)], Thin: at("Thin", 100).slice(0, 2) });
    expect(Object.keys(by).sort()).toEqual(["DraftKings", "FanDuel"]);
    for (const [book, ps] of Object.entries(by)) for (const p of ps) expect(p.legs.every((l) => l.book === book)).toBe(true);
  });
});

describe("pickToLeg", () => {
  it("carries the pick's bet onto a betslip leg", () => {
    const p = pick({ side: "Over", line: 54.5, odds: -120 });
    const leg = pickToLeg(p);
    expect(leg.id).toBe("p1|rush|Over|54.5|DraftKings");
    expect(leg).toMatchObject({ playerId: "p1", side: "Over", line: 54.5, odds: -120, book: "DraftKings", gameId: "g1", link: null });
  });
});

const rung = (line: number, odds: number, prob: number, o: Partial<LadderRow> = {}): LadderRow =>
  ({ line, book: "DraftKings", alt: true, event_link: null, over: { odds, prob, ev: 0, link: `https://sportsbook.draftkings.com/?outcomes=${line}` }, under: null, ...o });
const ladder = (...quotes: LadderRow[]): Ladder => ({ kind: "rush", mu: 60, sd: 20, game_id: "g1", alt_fetched_at: null, quotes });
const over = (o: Partial<Pick> = {}) => pick({ side: "Over", p_model: 0.8, ...o });

describe("ladder rungs", () => {
  it("keeps this book's likely overs at sane prices, with the rung's own link", () => {
    const l = ladder(rung(30.5, -250, 0.75), rung(30.5, -300, 0.75), rung(20.5, -900, 0.9), rung(60.5, 120, 0.4), rung(40.5, -200, 0.7, { book: "FanDuel" }));
    const rungs = ladderRungs(over(), l, "DraftKings");
    expect(rungs.map((r) => [r.line, r.odds])).toEqual([[30.5, -250]]); // best price per line; -900 too short, +120 too unlikely, FanDuel skipped
    expect(rungs[0]).toMatchObject({ side: "Over", alt: true, link: "https://sportsbook.draftkings.com/?outcomes=30.5" });
  });
  it("drops rungs without a usable betslip link", () => {
    const noLink = rung(25.5, -200, 0.75, { over: { odds: -200, prob: 0.75, ev: 0, link: null } });
    const template = rung(35.5, -200, 0.75, { over: { odds: -200, prob: 0.75, ev: 0, link: "https://{state}.betrivers.com/?coupon={pickType}|1|{wagerAmount}" } });
    const needsState = rung(45.5, -200, 0.75, { over: { odds: -200, prob: 0.75, ev: 0, link: "https://sports.{state}.betmgm.com/en/sports?options=6:1-2-3&type=Single" } });
    expect(ladderRungs(over(), ladder(noLink, template, needsState, rung(55.5, -200, 0.75)), "DraftKings").map((r) => r.line)).toEqual([45.5, 55.5]);
  });
  it("leaves out rungs flagged as long shots", () => {
    const flagged = rung(25.5, -200, 0.75, { over: { odds: -200, prob: 0.75, ev: 0, link: "https://sportsbook.draftkings.com/?outcomes=25.5", flag: "long shot" } });
    expect(ladderRungs(over(), ladder(flagged, rung(35.5, -200, 0.75)), "DraftKings").map((r) => r.line)).toEqual([35.5]);
  });
  it("blends the model's probability with the book's price", () => {
    const [r] = ladderRungs(over(), ladder(rung(30.5, -200, 0.9)), "DraftKings");
    expect(r.prob).toBeCloseTo(0.65 * 0.9 + 0.35 * (1 / 1.5));
  });
});

describe("ladder targets", () => {
  it("takes one likely, unflagged rush/receiving over per player", () => {
    const rows = [over({ player_id: "a", prob: 0.6 }), over({ player_id: "a", kind: "rec", prob: 0.9 }), over({ player_id: "b", prob: 0.7 }),
      over({ player_id: "c", flagged: true }), pick({ player_id: "d", side: "Under" }), over({ player_id: "e", kind: "pass" }), over({ player_id: "f", kind: "td" })];
    expect(ladderTargets(rows).map((p) => p.player_id)).toEqual(["a", "b"]);
    expect(ladderTargets(rows, 1)).toHaveLength(1);
  });

  it("uses points, rebounds, assists and threes on the NBA side", () => {
    const rows = [over({ player_id: "a", kind: "pts", prob: 0.7 }), over({ player_id: "b", kind: "threes", prob: 0.65 }), over({ player_id: "c", kind: "rush", prob: 0.9 })];
    setLeague("nba");
    try {
      expect(ladderTargets(rows).map((p) => p.player_id)).toEqual(["a", "b"]);
    } finally {
      setLeague("nfl");
    }
    expect(ladderTargets(rows).map((p) => p.player_id)).toEqual(["c"]);
  });

  it("ranks by the blended chance, so a play the market disagrees with drops down", () => {
    const rows = [over({ player_id: "franklin", p_model: 0.63, p_mkt: 0.52, prob: 0.59 }), over({ player_id: "harvey", p_model: 0.6, p_mkt: 0.6, prob: 0.6 })];
    expect(ladderTargets(rows).map((p) => p.player_id)).toEqual(["harvey", "franklin"]);
  });
});

describe("ladder parlays", () => {
  const entry = (id: string, ...quotes: LadderRow[]) => ({ base: over({ player_id: id, name: id, game_id: "g1" }), ladder: ladder(...quotes) });

  it("lands each parlay in its price band using different players, even from one game", () => {
    const entries = [entry("a", rung(30.5, -200, 0.72)), entry("b", rung(40.5, -150, 0.66)), entry("c", rung(50.5, -180, 0.7)), entry("d", rung(20.5, -300, 0.78))];
    const parlays = buildLadderParlays(entries, "DraftKings");
    expect(parlays.length).toBeGreaterThan(0);
    for (const p of parlays) {
      expect(p.american).toBeGreaterThanOrEqual(100);
      expect(p.american).toBeLessThanOrEqual(300);
      expect(new Set(p.legs.map((l) => l.player_id)).size).toBe(p.legs.length);
      expect(p.legs.length).toBeGreaterThanOrEqual(2);
      expect(p.sameGame).toBe(true);
      expect(p.book).toBe("DraftKings");
    }
    expect(parlays[0].key).toBe("ladder-1");
  });

  it("picks the likeliest combination in a band", () => {
    // a+b and a+c both land in +100..+150; b is likelier than c
    const entries = [entry("a", rung(30.5, -200, 0.7)), entry("b", rung(30.5, -180, 0.75)), entry("c", rung(30.5, -180, 0.6))];
    const [first] = buildLadderParlays(entries, "DraftKings");
    expect(first.legs.map((l) => l.player_id).sort()).toEqual(["a", "b"]);
  });

  it("can choose between several rungs of one player but never uses two", () => {
    const entries = [entry("a", rung(20.5, -400, 0.8), rung(30.5, -250, 0.7), rung(40.5, -150, 0.62)), entry("b", rung(30.5, -200, 0.7))];
    for (const p of buildLadderParlays(entries, "DraftKings")) expect(p.legs.filter((l) => l.player_id === "a").length).toBeLessThanOrEqual(1);
  });

  it("returns nothing when no combination reaches +100, and only reads the chosen book", () => {
    expect(buildLadderParlays([entry("a", rung(10.5, -400, 0.85)), entry("b", rung(10.5, -400, 0.85))], "DraftKings")).toEqual([]);
    expect(buildLadderParlays([entry("a", rung(30.5, -150, 0.7)), entry("b", rung(30.5, -150, 0.7))], "FanDuel")).toEqual([]);
  });

  it("varies the players from one band's ladder to the next when it can", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const entries = ids.map((id, i) => entry(id, rung(30.5, -200 + i * 10, 0.74 - i * 0.01), rung(40.5, -130 + i * 5, 0.64 - i * 0.005)));
    const ladders = buildLadderParlays(entries, "DraftKings");
    expect(ladders.length).toBeGreaterThan(1);
    for (let i = 1; i < ladders.length; i++) for (let j = 0; j < i; j++) {
      const shared = ladders[i].legs.filter((l) => ladders[j].legs.some((m) => m.player_id === l.player_id)).length;
      expect(shared).toBeLessThanOrEqual(1);
    }
  });

  it("prices the combined odds from the rung prices", () => {
    const [p] = buildLadderParlays([entry("a", rung(30.5, -200, 0.72)), entry("b", rung(40.5, -150, 0.66))], "DraftKings");
    expect(p.decimal).toBeCloseTo(toDecimal(-200) * toDecimal(-150));
    expect(p.american).toBe(toAmerican(p.decimal));
  });

  it("gives every leg of every ladder parlay a betslip link", () => {
    const entries = [entry("a", rung(30.5, -200, 0.72), rung(35.5, -200, 0.72, { over: { odds: -100, prob: 0.9, ev: 0, link: null } })),
      entry("b", rung(40.5, -150, 0.66)), entry("c", rung(20.5, -300, 0.78))];
    const parlays = buildLadderParlays(entries, "DraftKings");
    expect(parlays.length).toBeGreaterThan(0);
    for (const p of parlays) for (const l of p.legs) expect(pickToLeg(l).link).toBeTruthy();
  });

  it("carries rung links onto the betslip leg", () => {
    const [p] = buildLadderParlays([entry("a", rung(30.5, -200, 0.72)), entry("b", rung(40.5, -150, 0.66))], "DraftKings");
    expect(pickToLeg(p.legs[0])).toMatchObject({ alt: true, link: expect.stringContaining("draftkings.com") });
  });
});

describe("filterGames", () => {
  const by = { A: slate(4), B: slate(2) };
  it("keeps only the chosen games in every book, and everything when none are chosen", () => {
    const f = filterGames(by, ["g1", "g3"]);
    expect(f.A.map((p) => p.game_id)).toEqual(["g1", "g3"]);
    expect(f.B.map((p) => p.game_id)).toEqual(["g1"]);
    expect(filterGames(by, [])).toBe(by);
  });
  it("builds parlays only from the chosen games", () => {
    const ps = recommendParlays(filterGames({ A: slate(6) }, ["g2", "g3", "g4", "g5"]).A);
    for (const p of ps) for (const l of p.legs) expect(["g2", "g3", "g4", "g5"]).toContain(l.game_id);
    expect(recommendParlays(filterGames({ A: slate(6) }, ["g0", "g1"]).A)).toEqual([]); // two plays aren't enough for a 3-leg parlay
  });
});

describe("balanced ladders", () => {
  const e = (id: string, team: string, game: string, ...quotes: LadderRow[]) => ({ base: over({ player_id: id, name: id, team, game_id: game }), ladder: ladder(...quotes) });
  // TB's rungs are likelier than DAL's, so the plain ladders are all TB
  const G1 = "2026_05_TB_DAL", G2 = "2026_05_NE_BUF";
  const entries = [
    e("t1", "TB", G1, rung(20.5, -240, 0.8)), e("t2", "TB", G1, rung(20.5, -240, 0.78)), e("t3", "TB", G1, rung(25.5, -150, 0.72)),
    e("d1", "DAL", G1, rung(60.5, -280, 0.7)), e("d2", "DAL", G1, rung(40.5, -330, 0.68)),
    e("o1", "NE", G2, rung(30.5, -200, 0.8)), e("o2", "NE", G2, rung(30.5, -200, 0.8)),
  ];
  it("puts at least one player from each team in the game's ladder", () => {
    const plain = buildLadderParlays(entries, "DraftKings");
    expect(plain.some((p) => p.legs.every((l) => l.team === "TB"))).toBe(true);
    const [both] = buildBalancedLadders(entries, "DraftKings", [G1], plain);
    expect(both.key).toBe(`both-${G1}`);
    expect(both.title).toBe("TB @ DAL, both teams");
    expect(new Set(both.legs.map((l) => l.team))).toEqual(new Set(["TB", "DAL"]));
    expect(both.american).toBeGreaterThanOrEqual(100);
    expect(both.american).toBeLessThanOrEqual(300);
  });
  it("skips games where one side has nothing usable, and tiles that repeat an existing one", () => {
    expect(buildBalancedLadders(entries, "DraftKings", [G2])).toEqual([]);
    const [both] = buildBalancedLadders(entries, "DraftKings", [G1]);
    expect(buildBalancedLadders(entries, "DraftKings", [G1], [both])).toEqual([]);
  });
});

describe("threes ladders", () => {
  const t = (id: string, ...quotes: LadderRow[]) => ({ base: over({ player_id: id, name: id, kind: "threes" }), ladder: ladder(...quotes) });
  it("builds only from threes rungs, at least as likely as each band asks", () => {
    const es = [t("a", rung(0.5, -250, 0.8), rung(2.5, 120, 0.5)), t("b", rung(0.5, -250, 0.8)), t("c", rung(1.5, -250, 0.8)),
      { base: over({ player_id: "d", name: "d" }), ladder: ladder(rung(10.5, -250, 0.9)) }];
    const parlays = buildThreesLadders(es, "DraftKings");
    expect(parlays.map((p) => p.key)).toEqual(["threes-2"]); // two -250 legs fall just short of +100
    expect(parlays[0].legs.map((l) => [l.player_id, l.line])).toEqual([["a", 0.5], ["b", 0.5], ["c", 1.5]]);
    for (const p of parlays) expect(p.legs.every((l) => l.kind === "threes" && l.prob >= 0.7)).toBe(true);
  });
  it("stacks short-priced 1+ rungs for the cheap band and takes 2+ lines in fewer legs for the dear one", () => {
    const es = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"].map((id) => t(id, rung(0.5, -600, 0.9), rung(1.5, -180, 0.66)));
    const parlays = buildThreesLadders(es, "DraftKings");
    const cheap = parlays.find((p) => p.key === "threes-1")!, dear = parlays.find((p) => p.key === "threes-3")!;
    expect(cheap.legs.length).toBeGreaterThan(4);
    expect(cheap.legs.every((l) => l.line === 0.5)).toBe(true);
    expect(dear.legs.length).toBeLessThanOrEqual(4);
    expect(dear.legs.some((l) => l.line === 1.5)).toBe(true);
    expect(buildThreesLadders([t("a", rung(0.5, -1500, 0.97)), t("b", rung(0.5, -1500, 0.97))], "DraftKings")).toEqual([]);
  });
  it("fills its 12 players from the likeliest that have a usable rung, past the ones that don't", () => {
    const none = Array.from({ length: 6 }, (_, i) => t(`x${i}`, rung(0.5, -1500, 0.97)));   // 1+ too short: nothing usable
    const usable = Array.from({ length: 14 }, (_, i) => t(`u${i}`, rung(0.5, -600, 0.9), rung(1.5, -180, 0.66)));
    const used = new Set(buildThreesLadders([...none, ...usable], "DraftKings").flatMap((p) => p.legs.map((l) => l.player_id)));
    expect(used.size).toBeGreaterThan(0);
    expect([...used].every((id) => id.startsWith("u") && Number(id.slice(1)) < THREES_PLAYERS)).toBe(true);   // the first 12 usable
  });
  it("puts no player in more than two threes tiles", () => {
    // three standouts and a field of weaker shooters: without the cap the standouts lead every tile
    const stars = ["s1", "s2", "s3"].map((id) => t(id, rung(0.5, -700, 0.95), rung(1.5, -150, 0.75)));
    const field = ["f1", "f2", "f3", "f4", "f5", "f6"].map((id) => t(id, rung(0.5, -600, 0.88), rung(1.5, -180, 0.66)));
    const parlays = buildThreesLadders([...stars, ...field], "DraftKings");
    expect(parlays.length).toBe(3);
    const count = new Map<string, number>();
    for (const p of parlays) for (const l of p.legs) count.set(l.player_id, (count.get(l.player_id) ?? 0) + 1);
    expect(Math.max(...count.values())).toBeLessThanOrEqual(THREES_MAX_TILES_PER_PLAYER);
  });
  it("skips a combination already shown", () => {
    const es = [t("a", rung(0.5, -250, 0.8)), t("b", rung(0.5, -250, 0.8)), t("c", rung(0.5, -250, 0.8))];
    const parlays = buildThreesLadders(es, "DraftKings");
    expect(parlays.length).toBeGreaterThan(0);
    expect(buildThreesLadders(es, "DraftKings", parlays)).toEqual([]);
  });
});

describe("ladder props", () => {
  it("lists each player's likeliest linked rung at or above the bar, best first", () => {
    const es = [{ base: over({ player_id: "a", name: "A" }), ladder: ladder(rung(59.5, -280, 0.74), rung(69.5, -182, 0.62)) },
      { base: over({ player_id: "b", name: "B" }), ladder: ladder(rung(39.5, -330, 0.78)) },
      { base: over({ player_id: "c", name: "C" }), ladder: ladder(rung(19.5, -150, 0.5)) }];
    const props = ladderProps(es, "DraftKings");
    expect(props.map((p) => [p.player_id, p.line])).toEqual([["b", 39.5], ["a", 59.5]]);
    expect(ladderProps(es, "DraftKings", 0.65, 1)).toHaveLength(1);
  });
});

describe("ladder targets per team", () => {
  it("keeps one team's players from crowding out the other side", () => {
    const rows = [...Array.from({ length: 8 }, (_, i) => over({ player_id: `t${i}`, team: "TB", prob: 0.9 - i * 0.01 })),
      ...Array.from({ length: 3 }, (_, i) => over({ player_id: `d${i}`, team: "DAL", prob: 0.5 - i * 0.01 }))];
    const ids = ladderTargets(rows, 12).map((p) => p.player_id);
    expect(ids.filter((i) => i.startsWith("t"))).toHaveLength(6);
    expect(ids.filter((i) => i.startsWith("d"))).toHaveLength(3);
  });
});

describe("anytime TD parlays", () => {
  const td = (id: string, game: string, team: string, prob: number, o: Partial<Pick> = {}) =>
    pick({ player_id: id, name: id, game_id: game, team, kind: "td", side: "Over", line: 0.5, odds: 150, prob, ev: 0.1, ...o });
  const A = "2026_05_TB_DAL", B = "2026_05_NE_BUF", C = "2026_05_GB_CHI";
  const rows = [td("a1", A, "TB", 0.5), td("a2", A, "TB", 0.45), td("a3", A, "DAL", 0.42), td("a4", A, "DAL", 0.3),
    td("b1", B, "NE", 0.4), td("b2", B, "BUF", 0.38), td("c1", C, "GB", 0.55), td("c2", C, "CHI", 0.2)];

  it("parlays the likeliest scorer on each team for a chosen game", () => {
    const [p] = buildTdParlays(rows, "DraftKings", [A]);
    expect(p.key).toBe(`td-${A}`);
    expect(p.title).toBe("TB @ DAL: top TD each team");
    expect(p.legs.map((l) => l.player_id)).toEqual(["a1", "a3"]);
    expect(p.sameGame).toBe(true);
    expect(p.prob).toBeCloseTo(0.5 * 0.42);
    expect(p.decimal).toBeCloseTo(2.5 * 2.5);
  });

  it("with several games chosen, adds the likeliest scorer from each game", () => {
    const ps = buildTdParlays(rows, "DraftKings", [A, B]);
    expect(ps.map((p) => p.key)).toEqual([`td-${A}`, `td-${B}`, "td-games"]);
    const cross = ps[2];
    expect(cross.legs.map((l) => l.player_id)).toEqual(["a1", "b1"]);
    expect(cross.sameGame).toBe(false);
  });

  it("by default parlays the top scorer in every game, limited to the likeliest five", () => {
    const [p] = buildTdParlays(rows, "DraftKings");
    expect(p.key).toBe("td-games");
    expect(p.legs.map((l) => l.player_id)).toEqual(["c1", "a1", "b1"]);
    const many = Array.from({ length: 8 }, (_, i) => td(`x${i}`, `2026_05_A${i}_B${i}`, `A${i}`, 0.5 - i * 0.01));
    expect(buildTdParlays(many, "DraftKings")[0].legs).toHaveLength(5);
  });

  it("ignores other books, flagged plays and under-sides, and needs two legs", () => {
    const messy = [td("a1", A, "TB", 0.5, { book: "FanDuel" }), td("a3", A, "DAL", 0.42, { flagged: true }), td("a5", A, "DAL", 0.4, { side: "Under" })];
    expect(buildTdParlays(messy, "DraftKings", [A])).toEqual([]);
    expect(buildTdParlays([td("a1", A, "TB", 0.5)], "DraftKings", [A])).toEqual([]);
  });

  it("a single chosen game gets no cross-game tile", () => {
    expect(buildTdParlays(rows, "DraftKings", [A]).map((p) => p.key)).toEqual([`td-${A}`]);
  });
});

describe("same-game correlation", () => {
  const corr = { "team|pass:QB|rec:WR": 0.36, "opp|rush:RB|rush:RB": -0.19 };
  const qb = pick({ player_id: "qb", kind: "pass", pos: "QB", side: "Over", prob: 0.6 });
  const wr = pick({ player_id: "wr", kind: "rec", pos: "WR", side: "Over", prob: 0.6 });

  it("prices a quarterback and his receiver together above the legs multiplied, and leaves other games alone", () => {
    expect(priceParlay([qb, wr]).prob).toBeCloseTo(0.36, 12);
    const stacked = priceParlay([qb, wr], corr);
    expect(stacked.prob).toBeGreaterThan(0.4);
    expect(stacked.ev).toBeCloseTo(stacked.prob * stacked.decimal - 1, 12);
    expect(priceParlay([qb, { ...wr, game_id: "g2" }], corr).prob).toBeCloseTo(0.36, 12);
  });

  it("lets the ladder search prefer a combination whose legs move together", () => {
    // every pair lands in the same band at the same price; c is the likeliest alone
    const entry = (id: string, o: Partial<Pick>, prob: number) =>
      ({ base: over({ player_id: id, name: id, game_id: "g1", ...o }), ladder: ladder(rung(30.5, -200, prob)) });
    const entries = [entry("a", { kind: "rush", pos: "RB" }, 0.7), entry("b", { kind: "rush", pos: "RB", team: "BBB" }, 0.7),
      entry("c", { kind: "rush", pos: "RB" }, 0.72)];
    expect(buildLadderParlays(entries, "DraftKings")[0].legs.map((l) => l.player_id).sort()).toEqual(["a", "c"]);
    // b is the other team's back: pulled apart from a and c by the real table, so a+c stays ahead; with a positive sign b
    // pairs best with the likelier of the two
    const pro = { "opp|rush:RB|rush:RB": 0.3 };
    expect(buildLadderParlays(entries, "DraftKings", pro)[0].legs.map((l) => l.player_id).sort()).toEqual(["b", "c"]);
    expect(buildLadderParlays(entries, "DraftKings", corr)[0].legs.map((l) => l.player_id).sort()).toEqual(["a", "c"]);
  });
});

describe("starter parlays", () => {
  // each player in his own game and team, entries biggest role first (as starterTargets orders them)
  const entry = (id: string, ...quotes: LadderRow[]) =>
    ({ base: over({ player_id: id, name: id, game_id: `g-${id}`, team: id }), ladder: ladder(...quotes) });
  const plusRungs = () => [rung(40.5, -180, 0.66), rung(50.5, -130, 0.6), rung(60.5, 110, 0.52)];

  it("builds a 4-, 5- and 6-leg tile, every leg at the price floor or longer, one per player", () => {
    const entries = ["a", "b", "c", "d", "e", "f", "g"].map((id) => entry(id, ...plusRungs(), rung(20.5, -350, 0.85)));
    const parlays = buildStarterParlays(entries, "DraftKings");
    expect(parlays.map((p) => p.legs.length)).toEqual([4, 5, 6]);
    for (const p of parlays) {
      expect(p.title).toContain(`${p.legs.length}-leg`);
      expect(p.legs.length).toBeGreaterThanOrEqual(STARTER_MIN_LEGS);
      expect(p.legs.length).toBeLessThanOrEqual(STARTER_MAX_LEGS);
      expect(p.decimal).toBeGreaterThanOrEqual(4);
      expect(p.legs.every((l) => l.odds >= STARTER_MIN_ODDS)).toBe(true);
      expect(new Set(p.legs.map((l) => l.player_id)).size).toBe(p.legs.length);
    }
  });

  it("says when a longer tile is the shorter one plus a leg", () => {
    const parlays = buildStarterParlays(["a", "b", "c", "d", "e"].map((id) => entry(id, ...plusRungs())), "DraftKings");
    const five = parlays.find((p) => p.legs.length === 5);
    expect(five?.extends).toBe("starters-4");
    expect(five?.blurb).toMatch(/^The 4-leg plus [a-e]\./);
  });

  it("builds nothing with fewer than four usable players", () => {
    expect(buildStarterParlays([entry("a", ...plusRungs()), entry("b", ...plusRungs()), entry("c", ...plusRungs()),
      entry("x", rung(20.5, -900, 0.95))], "DraftKings")).toEqual([]);
  });

  it("targets the biggest roles, whatever the matchup, in the starter markets only", () => {
    let n = 0;   // every player on his own team, so the per-team cap stays out of it
    const t = () => ({ team: `T${n++}` });
    const rows = [
      // receiving: the starter projects 80, the backup 15 (and is likelier, being a small line); grades don't matter
      over({ player_id: "wr1", kind: "rec", mu: 80, prob: 0.55, dvp_rank: 30, dvp_n: 30, ...t() }), over({ player_id: "wr4", kind: "rec", mu: 15, prob: 0.8, ...t() }),
      over({ player_id: "wr2", kind: "rec", mu: 50, prob: 0.6, dvp_rank: 1, dvp_n: 30, ...t() }),
      // passing: every QB's yards dwarf a receiver's, so the percentile is what compares them
      over({ player_id: "qb1", kind: "pass", mu: 280, prob: 0.55, ...t() }), over({ player_id: "qb2", kind: "pass", mu: 190, prob: 0.6, ...t() }),
      // a back in two markets is targeted in the one where his role is biggest
      over({ player_id: "rb", kind: "rush", mu: 40, prob: 0.6, ...t() }), over({ player_id: "rb", kind: "rr", mu: 70, prob: 0.58, ...t() }),
      over({ player_id: "rb2", kind: "rush", mu: 70, prob: 0.6, ...t() }), over({ player_id: "rb3", kind: "rr", mu: 30, prob: 0.6, ...t() }),
      over({ player_id: "flag", kind: "rec", mu: 99, flagged: true, ...t() }), over({ player_id: "td", kind: "td", ...t() }),
      pick({ player_id: "under", kind: "rec", side: "Under", mu: 99, ...t() }),
    ];
    const got = starterTargets(rows);
    // rec percentiles: wr4 0, wr2 1/3, wr1 2/3, flagged 1; rb2 (rush), rb (rr) and qb1 top their markets; ties go to the likelier play
    expect(got.map((p) => p.player_id)).toEqual(["rb2", "rb", "qb1", "wr1", "wr2", "wr4", "qb2", "rb3"]);
    expect(got.find((p) => p.player_id === "rb")?.kind).toBe("rr");
    expect(starterTargets(rows, 2).map((p) => p.player_id)).toEqual(["rb2", "rb"]);
  });

  it("caps each team at STARTER_PER_TEAM players", () => {
    const rows = Array.from({ length: 6 }, (_, i) => over({ player_id: `r${i}`, kind: "rec", mu: 10 * i }));
    expect(starterTargets(rows)).toHaveLength(STARTER_PER_TEAM);
  });

  it("ranks NBA rebounds by role too, so a starting center beats a guard's small line", () => {
    setLeague("nba");
    try {
      const rows = [over({ player_id: "c", kind: "reb", mu: 11, prob: 0.55, team: "C" }), over({ player_id: "g", kind: "reb", mu: 3, prob: 0.75, team: "G" }),
        over({ player_id: "x", kind: "rush", mu: 99 })];
      expect(starterTargets(rows).map((p) => p.player_id)).toEqual(["c", "g"]);
    } finally {
      setLeague("nfl");
    }
  });

  it("spreads a player's kept rungs from his shortest line to his longest", () => {
    const rs = [10, 20, 30, 40, 50, 60, 70].map((line) => over({ line })) as Parameters<typeof spreadRungs>[0];
    expect(spreadRungs(rs, 3).map((r) => r.line)).toEqual([10, 40, 70]);
    expect(spreadRungs(rs.slice(0, 2), 3)).toHaveLength(2);
  });
});

describe("NBA parlay rules", () => {
  beforeEach(() => setLeague("nba"));
  afterEach(() => setLeague("nfl"));
  const under = (id: string, o: Partial<Pick> = {}) => pick({ player_id: id, name: id, game_id: `g-${id}`, kind: "stl", side: "Under", line: 1.5, odds: -200, prob: 0.76, p_mkt: 0.64, ...o });
  const underRow = (odds: number, link: string | null = "https://sportsbook.draftkings.com/?outcomes=u"): LadderRow =>
    ({ line: 1.5, book: "DraftKings", alt: false, event_link: null, over: { odds: 150, prob: 0.24, ev: 0, link }, under: { odds, prob: 0.76, ev: 0, link } });
  const ptsOver = (id: string, o: Partial<Pick> = {}) => pick({ player_id: id, name: id, game_id: `g-${id}`, kind: "pts", side: "Over", ...o });

  it("leads with a 2-leg that the 3-leg extends, in the NBA only", () => {
    const [two, three] = recommendParlays(slate(6));
    expect(two).toMatchObject({ key: "two", title: "Likeliest 2-leg" });
    expect(two.legs.map((l) => l.player_id)).toEqual(["p0", "p1"]);
    expect(three).toMatchObject({ key: "safest", extends: "two" });
    expect(recommendParlays(slate(2)).map((p) => p.key)).toEqual(["two"]);
    setLeague("nfl");
    expect(recommendParlays(slate(6)).some((p) => p.key === "two")).toBe(false);
  });

  it("keeps plays the books give under 60% out of Best value", () => {
    const rows = slate(9, (i) => (i > 5 ? { ev: 0.9 - i * 0.01, prob: 0.62, p_mkt: i === 6 ? 0.55 : 0.61 } : { p_mkt: 0.65 }));
    const value = () => recommendParlays(rows).find((p) => p.key === "value")!.legs.map((l) => l.player_id);
    expect(value().slice(0, 2)).toEqual(["p7", "p8"]);
    setLeague("nfl");
    expect(value()[0]).toBe("p6");
  });

  it("takes the book's margin off an alternate price before blending it in", () => {
    const [r] = ladderRungs(over(), ladder(rung(30.5, -200, 0.9)), "DraftKings");
    expect(r.p_mkt).toBeCloseTo(2 / 3 / (1 + LADDER_MARGIN));
    expect(r.prob).toBeCloseTo(0.65 * 0.9 + 0.35 * (2 / 3) / (1 + LADDER_MARGIN));
  });

  it("offers the likeliest plays of either side to the ladders, one per player and no moneylines, in the NBA only", () => {
    const rows = [under("a"), under("a", { kind: "blk", prob: 0.7 }), ptsOver("b", { prob: 0.72 }), pick({ player_id: "T@g", kind: "ml", side: "Over", prob: 0.8 }), under("c", { flagged: true })];
    expect(ladderPlayTargets(rows).map((p) => p.player_id)).toEqual(["a", "b"]);
    setLeague("nfl");
    expect(ladderPlayTargets(rows)).toEqual([]);
  });

  it("gives an under its own betslip link, and drops one without a link or at another price", () => {
    const [[leg]] = ladderPlayRungs([{ base: under("a"), ladder: ladder(underRow(-200)) }], "DraftKings");
    expect(leg).toMatchObject({ side: "Under", line: 1.5, odds: -200, prob: 0.76, link: "https://sportsbook.draftkings.com/?outcomes=u" });
    for (const l of [ladder(underRow(-200, null)), ladder(underRow(-180)), undefined]) expect(ladderPlayRungs([{ base: under("a"), ladder: l }], "DraftKings")).toEqual([]);
    expect(ladderPlayRungs([{ base: under("a"), ladder: ladder(underRow(-200)) }], "FanDuel")).toEqual([]);
  });

  it("builds ladders from unders and overs together, three legs at most, a player once", () => {
    const plays = ladderPlayRungs(["a", "b", "c", "d"].map((id) => ({ base: under(id), ladder: ladder(underRow(-200)) })), "DraftKings");
    const entries = ["a", "e"].map((id) => ({ base: ptsOver(id, { prob: 0.62 }), ladder: ladder(rung(10.5, -200, 0.7)) }));
    const tiles = buildLadderParlays(entries, "DraftKings", undefined, [], plays);
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles[0].legs.every((l) => l.side === "Under")).toBe(true);   // the likelier legs win the band
    expect(tiles[0].blurb).toContain("overs and unders");
    for (const p of tiles) {
      expect(p.legs.length).toBeLessThanOrEqual(3);
      expect(new Set(p.legs.map((l) => l.player_id)).size).toBe(p.legs.length);
    }
  });

  it("shares at most one player with the likely tiles when it can", () => {
    const plays = ladderPlayRungs(["a", "b", "c"].map((id, i) => ({ base: under(id, { prob: 0.8 - i * 0.02 }), ladder: ladder(underRow(-200)) })), "DraftKings");
    const two = { key: "two", title: "", blurb: "", legs: plays.slice(0, 2).map((r) => r[0]), ...priceParlay(plays.slice(0, 2).map((r) => r[0])) };
    const free = buildLadderParlays([], "DraftKings", undefined, [], plays)[0], kept = buildLadderParlays([], "DraftKings", undefined, [], plays, [two])[0];
    expect(free.legs.map((l) => l.player_id)).toEqual(["a", "b"]);
    expect(kept.legs.map((l) => l.player_id)).toEqual(["a", "c"]);
  });

  it("gives a game's both-teams ladder the next combination when the likeliest is already a likely tile", () => {
    const G = "2027_20261223_TOR_MEM", at = (id: string, team: string, prob: number) => ({ base: under(id, { team, game_id: G, prob }), ladder: ladder(underRow(-200)) });
    const plays = ladderPlayRungs([at("m1", "MEM", 0.8), at("t1", "TOR", 0.78), at("t2", "TOR", 0.7)], "DraftKings");
    const legs = plays.slice(0, 2).map((r) => r[0]), two = { key: "two", title: "", blurb: "", legs, ...priceParlay(legs) };
    const ids = (existing: Parlay[]) => buildBalancedLadders([], "DraftKings", [G], existing, undefined, [], plays)[0].legs.map((l) => l.player_id);
    expect(ids([])).toEqual(["m1", "t1"]);
    expect(ids([two])).toEqual(["m1", "t2"]);
  });

  it("names only markets the ladder uses", () => {
    const legs = ["a", "b"].map((id) => [{ ...under(id, { side: "Over" }) }]);
    expect(buildLadderParlays([], "DraftKings", undefined, [], legs)[0].blurb).toMatch(/^Likely overs, on/);
  });

  it("still finds a fresh ladder when the likeliest combinations all overlap the likely tiles, and never repeats one", () => {
    const plays = ladderPlayRungs(Array.from({ length: 12 }, (_, i) => ({ base: under(`u${i}`, { prob: 0.82 - i * 0.01 }), ladder: ladder(underRow(-200)) })), "DraftKings");
    const tile = (n: number) => { const legs = plays.slice(0, n).map((r) => r[0]); return { key: `t${n}`, title: "", blurb: "", legs, ...priceParlay(legs) }; };
    const likely = [tile(2), tile(3), tile(5)];
    for (const p of buildLadderParlays([], "DraftKings", undefined, [], plays, likely))
      for (const t of likely.slice(0, 2)) expect(p.legs.filter((l) => t.legs.some((m) => m.player_id === l.player_id)).length).toBeLessThanOrEqual(1);
    const three = plays.slice(0, 3), only = [three.map((r) => r[0])].map((legs) => ({ key: "safest", title: "", blurb: "", legs, ...priceParlay(legs) }));
    expect(buildLadderParlays([], "DraftKings", undefined, [], three, only).some((p) => p.legs.length === 3)).toBe(false);
  });
});

describe("one list across every book", () => {
  beforeEach(() => setLeague("nhl"));
  afterEach(() => setLeague("nfl"));
  const tile = (key: string, book: string, ids: string[], o: Partial<Parlay> = {}): Parlay => {
    const legs = ids.map((id) => pick({ player_id: id, game_id: id, book }));
    return { key, title: key, blurb: "b", legs, ...priceParlay(legs), ...o };
  };

  it("shows the same bet at the book that pays most", () => {
    const at = (book: string, odds: number) => slate(3, () => ({ book, odds }));
    const [p] = bestAcrossBooks(parlaysByBook({ DraftKings: at("DraftKings", -120), FanDuel: at("FanDuel", -105), BetMGM: at("BetMGM", -130) }));
    expect(p.book).toBe("FanDuel");
    expect(new Set(p.legs.map((l) => l.book))).toEqual(new Set(["FanDuel"]));
  });

  it("doesn't trade much hit chance for a longer price, except in Best value", () => {
    const by = (key: string) => ({ A: [tile(key, "A", ["a", "b", "c"], { prob: 0.4, ev: 0.02 })], B: [tile(key, "B", ["d", "e", "f"], { prob: 0.3, ev: 0.2 })] });
    expect(bestAcrossBooks(by("safest"))[0].book).toBe("A");
    expect(bestAcrossBooks(by("value"))[0].book).toBe("B");
  });

  it("never repeats a bet at another book, or one already shown", () => {
    const by = { A: [tile("safest", "A", ["a", "b", "c"])], B: [tile("value", "B", ["a", "b", "c"])] };
    expect(bestAcrossBooks(by).map((p) => p.key)).toEqual(["safest"]);
    expect(bestAcrossBooks({ B: by.B }, by.A)).toEqual([]);
  });

  it("prefers a version with different players from the tiles before it", () => {
    const out = bestAcrossBooks({ A: [tile("safest", "A", ["a", "b", "c"]), tile("overs", "A", ["a", "b", "d"], { ev: 0.5 })], B: [tile("overs", "B", ["x", "y", "z"], { ev: 0.1 })] });
    expect(out.map((p) => p.book)).toEqual(["A", "B"]);
  });

  it("says a tile extends another only when that one is on show", () => {
    const five = (ids: string[]) => tile("payout", "A", ids, { extends: "safest", blurb: "The 3-leg plus two.", plainBlurb: "Five plays." });
    const three = tile("safest", "B", ["a", "b", "c"]);
    expect(bestAcrossBooks({ A: [five(["a", "b", "c", "d", "e"])], B: [three] })[1]).toMatchObject({ extends: "safest", blurb: "The 3-leg plus two." });
    expect(bestAcrossBooks({ A: [five(["a", "b", "x", "d", "e"])], B: [three] })[1]).toMatchObject({ extends: undefined, blurb: "Five plays." });
  });

  it("keeps the tiles in order when books have different ones", () => {
    const out = bestAcrossBooks({ A: [tile("ladder-2", "A", ["a", "b"])], B: [tile("ladder-1", "B", ["c", "d"]), tile("ladder-3", "B", ["e", "f"])] });
    expect(out.map((p) => p.key)).toEqual(["ladder-1", "ladder-2", "ladder-3"]);
  });

  // VGK @ MIN, Dec 28, 2026: FanDuel posted shots, points and assists only as alternates, so its own main lines named nobody
  it("builds at a book that posts a player only on alternate lines", () => {
    const row = (book: string, line: number, odds: number, alt: boolean) => ({ line, book, alt, event_link: null, over: { odds, prob: 0.7, ev: 0, link: "https://book.example/addToBetslip?id=1", p_model: 0.7, p_curve: null, off_curve: null, flag: "" }, under: null }) as unknown as LadderRow;
    const pooled = ["a", "b", "c", "d"].map((id) => pick({ player_id: id, kind: "sog", side: "Over", line: 2.5, team: id < "c" ? "VGK" : "MIN" }));
    const entries = ladderTargets(pooled).map((base) => ({ base, ladder: { quotes: [row("DraftKings", 2.5, 100, false), row("FanDuel", 1.5, -180, true)] } as unknown as Ladder }));
    expect(entries).toHaveLength(4);
    const [ladder] = buildLadderParlays(entries, "FanDuel");
    expect(ladder.book).toBe("FanDuel");
    expect(ladder.legs.every((l) => l.alt && l.book === "FanDuel" && l.line === 1.5)).toBe(true);
    expect(bestLadderProps(entries, ["DraftKings", "FanDuel"]).every((l) => l.book === "FanDuel")).toBe(true);
  });

  it("prices a pooled play at each book's own line", () => {
    const [t] = [pick({ player_id: "a", odds: -150 })];
    const own = pick({ player_id: "a", book: "FanDuel", odds: -120, line: 71.5 });
    expect(playsAtBook([t, pick({ player_id: "b" })], [own, pick({ player_id: "a", side: "Over", book: "FanDuel" })])).toEqual([own, null]);
  });
});
