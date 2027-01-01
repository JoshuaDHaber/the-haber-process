import { describe, expect, it } from "vitest";
import type { Leg } from "./slip";
import { cleanStakes, parseStake, removedFrom, restoreLegs, clashesWith, clusterConflicts, priceDrift, withLinks, conflicts, decodeSlip, encodeSlip, isBookUrl, shareUrl, slipFromHash, slipLinksText, combinedLink, openProgress, linkStatus, alternativesAtBook, bookCoverage, bookOptions, groupByBook, legId, rebook, legLink, parlay, sameGame, slipHitChance, slipText, toAmerican, toDecimal, toWin } from "./slip";

const leg = (o: Partial<Leg> = {}): Leg => ({
  id: "x", playerId: "p1", name: "Test Back", team: "AAA", opp: "BBB", home: true, kind: "rush", side: "Over", line: 60.5,
  odds: 100, book: "DraftKings", link: null, eventLink: null, alt: false, prob: 0.5, ev: 0, gameId: "g1", ...o,
});

const cl = (urls: string[]) => urls.map((url, i) => ({ url, gameId: `g${i}`, eventLink: null }));

describe("odds math", () => {
  it("converts between American and decimal odds", () => {
    expect(toDecimal(150)).toBeCloseTo(2.5);
    expect(toDecimal(-200)).toBeCloseTo(1.5);
    expect(toAmerican(2.5)).toBe(150);
    expect(toAmerican(1.5)).toBe(-200);
  });
  it("multiplies parlay legs", () => {
    const p = parlay([leg({ odds: 100 }), leg({ odds: 100 }), leg({ odds: -200 })], 10);
    expect(p.decimal).toBeCloseTo(2 * 2 * 1.5);
    expect(p.american).toBe(500);
    expect(p.payout).toBeCloseTo(60);
    expect(p.profit).toBeCloseTo(50);
  });
  it("computes single-bet winnings", () => {
    expect(toWin(-110, 11)).toBeCloseTo(10);
    expect(toWin(250, 10)).toBeCloseTo(25);
  });
});

describe("links", () => {
  it("prefers the direct betslip link", () => {
    expect(legLink(leg({ link: "https://sportsbook.fanduel.com/addToBetslip?x=1", eventLink: "https://sportsbook.fanduel.com/game", book: "FanDuel" }), "")).toBe("https://sportsbook.fanduel.com/addToBetslip?x=1");
  });
  it("fills the state placeholder, or falls back to the game page when state is unknown", () => {
    const l = leg({ link: "https://sports.{state}.betmgm.com/a", eventLink: "https://sports.betmgm.com/e", book: "BetMGM" });
    expect(legLink(l, "NJ")).toBe("https://sports.nj.betmgm.com/a");
    expect(legLink(l, "")).toBe("https://sports.betmgm.com/e");
  });
  it("skips links with unresolved template tokens and falls back to the book page", () => {
    const l = leg({ link: "https://x/?coupon={pickType}|1|{wagerAmount}", book: "DraftKings" });
    expect(legLink(l, "pa")).toContain("draftkings.com");
  });
  it("returns null for books we have no page for", () => {
    expect(legLink(leg({ book: "Mystery Book" }), "pa")).toBeNull();
  });
});

describe("slip helpers", () => {
  it("builds stable ids and groups by book", () => {
    expect(legId({ playerId: "p", kind: "rush", side: "Over", line: 50.5, book: "A" })).toBe("p|rush|Over|50.5|A");
    expect(groupByBook([leg({ book: "A" }), leg({ book: "B" }), leg({ book: "A" })]).map(([b, ls]) => [b, ls.length])).toEqual([["A", 2], ["B", 1]]);
  });
  it("detects same-game legs", () => {
    expect(sameGame([leg({ gameId: "g1" }), leg({ gameId: "g1" })])).toBe(true);
    expect(sameGame([leg({ gameId: "g1" }), leg({ gameId: "g2" })])).toBe(false);
  });
  it("formats a copyable slip", () => {
    expect(slipText([leg()])).toBe("DraftKings\n  - Test Back Over 60.5 Rushing yds (vs BBB) +100 @ DraftKings");
  });
});

const ladder = {
  kind: "rush", mu: 50, sd: 20, game_id: "g1", alt_fetched_at: null,
  quotes: [
    { line: 60.5, book: "DraftKings", alt: false, event_link: "https://dk/e", over: { odds: -110, prob: 0.4, ev: -0.1, link: "https://dk/o" }, under: { odds: -110, prob: 0.6, ev: 0.1, link: null } },
    { line: 60.5, book: "FanDuel", alt: false, event_link: null, over: { odds: -105, prob: 0.4, ev: -0.05, link: "https://fd/o" }, under: null },
    { line: 55.5, book: "BetMGM", alt: true, event_link: null, over: { odds: -150, prob: 0.5, ev: -0.2, link: null }, under: null },
  ],
} as const;

describe("rebooking", () => {
  it("lists only books offering the exact line and side, best price first", () => {
    const opts = bookOptions(ladder as any, { line: 60.5, side: "Over" });
    expect(opts.map((o) => o.book)).toEqual(["FanDuel", "DraftKings"]);
    expect(bookOptions(ladder as any, { line: 60.5, side: "Under" }).map((o) => o.book)).toEqual(["DraftKings"]);
    expect(bookOptions(undefined, { line: 60.5, side: "Over" })).toEqual([]);
  });
  it("moves a leg to another book, updating price, links and id", () => {
    const l = leg({ book: "DraftKings", odds: -110, line: 60.5, side: "Over" });
    const moved = rebook(l, bookOptions(ladder as any, l)[0]);
    expect(moved).toMatchObject({ book: "FanDuel", odds: -105, link: "https://fd/o" });
    expect(moved.id).toBe("p1|rush|Over|60.5|FanDuel");
    expect(moved.name).toBe(l.name);
  });
  it("suggests the nearest lines a book does offer", () => {
    const l = { line: 58.5, side: "Over" as const };
    expect(alternativesAtBook(ladder as any, l, "DraftKings").map((o) => o.line)).toEqual([60.5]);
    expect(alternativesAtBook(ladder as any, l, "BetMGM").map((o) => o.line)).toEqual([55.5]);
    expect(alternativesAtBook(ladder as any, l, "Nowhere")).toEqual([]);
    expect(alternativesAtBook(ladder as any, { line: 60.5, side: "Under" }, "FanDuel")).toEqual([]);
  });
  it("re-lines a leg when swapping to a suggestion", () => {
    const l = leg({ book: "FanDuel", line: 58.5, side: "Over" });
    const o = alternativesAtBook(ladder as any, l, "DraftKings")[0];
    expect(rebook(l, o)).toMatchObject({ book: "DraftKings", line: 60.5, id: "p1|rush|Over|60.5|DraftKings" });
  });
  it("counts how many legs each book can take", () => {
    const cov = bookCoverage({ a: [{ book: "X" }, { book: "Y" }] as any, b: [{ book: "X" }] as any });
    expect(cov).toEqual([{ book: "X", count: 2 }, { book: "Y", count: 1 }]);
  });
});

describe("link status", () => {
  it("classifies links by whether they can add the leg to the slip", () => {
    expect(linkStatus({ link: "https://sportsbook.fanduel.com/addToBetslip?x=1" }, "")).toBe("direct");
    expect(linkStatus({ link: null }, "pa")).toBe("missing");
    expect(linkStatus({ link: "https://sports.{state}.betmgm.com/a" }, "")).toBe("needs-state");
    expect(linkStatus({ link: "https://sports.{state}.betmgm.com/a" }, "NJ")).toBe("direct");
    expect(linkStatus({ link: "https://x/?c={pickType}|1" }, "pa")).toBe("missing");
  });
});

describe("open-all stepping", () => {
  const a = leg({ id: "a", book: "DraftKings", link: "https://dk/a" });
  const b = leg({ id: "b", book: "DraftKings", link: "https://dk/b" });
  const c = leg({ id: "c", book: "DraftKings", link: null });
  const d = leg({ id: "d", book: "FanDuel", link: "https://fd/d" });
  it("tracks which linked legs at a book are still to open", () => {
    expect(openProgress([a, b, c, d], "DraftKings", "", [])).toMatchObject({ done: 0, skipped: 1 });
    const p = openProgress([a, b, c, d], "DraftKings", "", ["a"]);
    expect(p.done).toBe(1);
    expect(p.remaining.map((l) => l.id)).toEqual(["b"]);
  });
  it("is finished once every linked leg was opened", () => {
    expect(openProgress([a, b], "DraftKings", "", ["a", "b"]).remaining).toEqual([]);
  });
});

describe("combined links", () => {
  it("builds one FanDuel URL carrying every selection", () => {
    const c = combinedLink("FanDuel", cl([
      "https://sportsbook.fanduel.com/addToBetslip?marketId=42.1&selectionId=11",
      "https://sportsbook.fanduel.com/addToBetslip?marketId=42.2&selectionId=22",
    ]));
    expect(c?.url).toBe("https://sportsbook.fanduel.com/addToBetslip?marketId[0]=42.1&selectionId[0]=11&marketId[1]=42.2&selectionId[1]=22");
    expect(c?.count).toBe(2);
  });
  const dkA = "https://sportsbook.draftkings.com/?outcomes=0QA1%232_13L1Q1Q20";
  const dkB = "https://sportsbook.draftkings.com/?outcomes=0QA3%234_13L1Q2Q20";
  const ev = "https://sportsbook.draftkings.com/event/34118064";
  it("puts DraftKings outcome ids on the game page, '+'-joined on desktop and ','-joined on phones", () => {
    const legs = [{ url: dkA, gameId: "g1", eventLink: ev }, { url: dkB, gameId: "g1", eventLink: ev }];
    expect(combinedLink("DraftKings", legs, false)?.url).toBe("https://sportsbook.draftkings.com/event/34118064?outcomes=0QA1%232_13L1Q1Q20+0QA3%234_13L1Q2Q20");
    expect(combinedLink("DraftKings", legs, true)?.url).toBe("https://sportsbook.draftkings.com/event/34118064?outcomes=0QA1%232_13L1Q1Q20,0QA3%234_13L1Q2Q20");
    expect(combinedLink("DraftKings", legs, true)?.count).toBe(2);
  });
  it("falls back to the featured page when no DraftKings game page is known", () => {
    const c = combinedLink("DraftKings", [{ url: dkA, gameId: "g1", eventLink: null }, { url: dkB, gameId: "g2", eventLink: null }], false);
    expect(c?.url).toBe("https://sportsbook.draftkings.com/featured?outcomes=0QA1%232_13L1Q1Q20+0QA3%234_13L1Q2Q20");
  });
  it("declines when it can't combine safely", () => {
    expect(combinedLink("FanDuel", cl(["https://x/addToBetslip?marketId=1&selectionId=2"]))).toBeNull(); // single leg
    expect(combinedLink("FanDuel", cl(["https://x/addToBetslip?marketId=1&selectionId=2", "https://x/addToBetslip?marketId=1&selectionId=3"]))).toBeNull(); // same market twice
    expect(combinedLink("BetMGM", cl(["https://a", "https://b"]))).toBeNull(); // format unknown
    expect(combinedLink("FanDuel", cl(["https://x/y", "https://x/z"]))).toBeNull(); // missing ids
    expect(combinedLink("DraftKings", cl(["https://sportsbook.draftkings.com/event/1", dkB]))).toBeNull(); // missing outcome id
  });
});

describe("copy slip links", () => {
  const dk = (id: string, o: string) => leg({ id, book: "DraftKings", gameId: id, link: `https://sportsbook.draftkings.com/?outcomes=${o}` });
  const fd = (id: string, m: string, s: string) => leg({ id, book: "FanDuel", link: `https://sportsbook.fanduel.com/addToBetslip?marketId=${m}&selectionId=${s}` });
  it("copies the bare combined URL for a single book", () => {
    expect(slipLinksText([dk("a", "A1"), dk("b", "B2")], "", false)).toBe("https://sportsbook.draftkings.com/featured?outcomes=A1+B2");
  });
  it("copies the single link for a one-leg slip", () => {
    expect(slipLinksText([dk("a", "A1")], "")).toBe("https://sportsbook.draftkings.com/?outcomes=A1");
  });
  it("labels each book when several are on the slip", () => {
    const t = slipLinksText([dk("a", "A1"), dk("b", "B2"), fd("c", "42.1", "9")], "");
    expect(t).toBe("DraftKings:\nhttps://sportsbook.draftkings.com/featured?outcomes=A1+B2\n\nFanDuel:\nhttps://sportsbook.fanduel.com/addToBetslip?marketId=42.1&selectionId=9");
  });
  it("lists individual links for books without a combined format, and skips unlinked legs", () => {
    const m = (id: string, u: string) => leg({ id, book: "BetMGM", link: u });
    expect(slipLinksText([m("a", "https://sports.betmgm.com/a"), m("b", "https://sports.betmgm.com/b"), leg({ id: "z", book: "BetMGM", link: null })], ""))
      .toBe("BetMGM:\nhttps://sports.betmgm.com/a\nhttps://sports.betmgm.com/b");
  });
  it("is empty when nothing has a link", () => {
    expect(slipLinksText([leg({ link: null })], "")).toBe("");
  });
});

describe("sharing a slip", () => {
  const legs = [
    leg({ id: "p1|rush|Over|60.5|DraftKings", book: "DraftKings", link: "https://sportsbook.draftkings.com/?outcomes=A%231_13Q1Q20", eventLink: "https://sportsbook.draftkings.com/event/1", prob: 0.43217, ev: -0.1 }),
    leg({ id: "p2|pass|Under|220.5|FanDuel", playerId: "p2", name: "José Núñez", kind: "pass", side: "Under", line: 220.5, odds: -114, book: "FanDuel", link: null, alt: true }),
  ];
  it("round-trips a slip, including accents, links, state and ids", () => {
    const back = decodeSlip(encodeSlip(legs, "nj"))!;
    expect(back.state).toBe("NJ");
    expect(back.legs).toHaveLength(2);
    expect(back.legs[0]).toMatchObject({ playerId: "p1", side: "Over", line: 60.5, odds: 100, book: "DraftKings", id: "p1|rush|Over|60.5|DraftKings", prob: 0.4322 });
    expect(back.legs[0].link).toBe("https://sportsbook.draftkings.com/?outcomes=A%231_13Q1Q20");
    expect(back.legs[1]).toMatchObject({ name: "José Núñez", side: "Under", alt: true, link: null });
  });
  it("builds a share URL and reads it back from the hash", () => {
    const url = shareUrl("http://192.168.1.5:8000/", legs, "");
    expect(url.startsWith("http://192.168.1.5:8000/#slip=")).toBe(true);
    expect(slipFromHash(url.slice(url.indexOf("#")))?.legs).toHaveLength(2);
    expect(slipFromHash("#other=1")).toBeNull();
  });
  it("rejects malformed or oversized payloads", () => {
    expect(decodeSlip("not-base64!!")).toBeNull();
    expect(decodeSlip(btoa(JSON.stringify({ v: 2, l: [] })))).toBeNull();
    expect(decodeSlip(btoa(JSON.stringify({ v: 1, l: [["too", "short"]] })))).toBeNull();
  });
  it("drops links that are not sportsbook URLs", () => {
    const evil = leg({ link: "https://evil.example.com/steal", eventLink: "http://sportsbook.draftkings.com/insecure" });
    const back = decodeSlip(encodeSlip([evil], ""))!;
    expect(back.legs[0].link).toBeNull();
    expect(back.legs[0].eventLink).toBeNull();
  });
  it("only follows https links on known sportsbook domains", () => {
    expect(isBookUrl("https://sportsbook.fanduel.com/addToBetslip?marketId=1&selectionId=2")).toBe(true);
    expect(isBookUrl("https://draftkings.com.evil.io/x")).toBe(false);
    expect(isBookUrl("javascript:alert(1)")).toBe(false);
  });
});

describe("anytime TD legs", () => {
  const tdLeg = leg({ kind: "td", side: "Over", line: 0.5, odds: 150, book: "FanDuel", name: "Test Back" });
  it("reads naturally in the copied slip text", () => {
    expect(slipText([tdLeg])).toBe("FanDuel\n  - Test Back Anytime TD (vs BBB) +150 @ FanDuel");
  });
  it("survives a trip through a shared phone link", () => {
    const back = decodeSlip(encodeSlip([tdLeg], ""))!;
    expect(back.legs[0]).toMatchObject({ kind: "td", side: "Over", line: 0.5, odds: 150 });
  });
});

describe("passing TD and longest reception legs", () => {
  it("survive a trip through a shared phone link", () => {
    const legs = [leg({ kind: "ptd", side: "Over", line: 1.5, odds: -130 }), leg({ kind: "lng", side: "Under", line: 24.5, odds: -115, playerId: "p2" })];
    const back = decodeSlip(encodeSlip(legs, ""))!;
    expect(back.legs.map((l) => [l.kind, l.side, l.line])).toEqual([["ptd", "Over", 1.5], ["lng", "Under", 24.5]]);
  });
});

describe("slip hit chance", () => {
  const corr = { "team|pass:QB|rec:WR": 0.36 };
  const qb = leg({ playerId: "qb", kind: "pass", prob: 0.6 });
  const wr = leg({ playerId: "wr", kind: "rec", prob: 0.6 });
  it("prices same-game legs with their correlation once it knows the players' positions", () => {
    expect(slipHitChance([qb, wr], { qb: "QB", wr: "WR" }, corr)).toBeGreaterThan(0.4);
  });
  it("treats a leg whose position is unknown, or another game's, as independent", () => {
    expect(slipHitChance([qb, wr], { qb: "QB" }, corr)).toBeCloseTo(0.36, 12);
    expect(slipHitChance([qb, { ...wr, gameId: "g2" }], { qb: "QB", wr: "WR" }, corr)).toBeCloseTo(0.36, 12);
    expect(slipHitChance([qb, wr], { qb: "QB", wr: "WR" })).toBeCloseTo(0.36, 12);
  });
});

describe("NBA same-game slip", () => {
  // one guard's points and threes, from the NBA table (keys use the position group, whatever ESPN's listed position)
  const corr = { "same|pts:G|threes:G": 0.68, "same|pts:C|reb:C": 0.35 };
  const pts = leg({ playerId: "g1", kind: "pts", line: 24.5, prob: 0.5 });
  const threes = leg({ playerId: "g1", kind: "threes", line: 2.5, prob: 0.45 });
  it("prices one player's points and threes above the legs multiplied", () => {
    const hit = slipHitChance([pts, threes], { g1: "PG" }, corr);
    expect(hit).toBeGreaterThan(0.5 * 0.45 + 0.08);
    expect(hit).toBeLessThan(0.45);
  });
  it("takes the position group from listings like G-F or F-C", () => {
    expect(slipHitChance([pts, threes], { g1: "SG" }, corr)).toBeCloseTo(slipHitChance([pts, threes], { g1: "G-F" }, corr), 12);
    const c = { pts: leg({ playerId: "c1", kind: "pts" }), reb: leg({ playerId: "c1", kind: "reb" }) };
    expect(slipHitChance([c.pts, c.reb], { c1: "C" }, corr)).toBeGreaterThan(0.25);
    expect(slipHitChance([c.pts, c.reb], { c1: "F-C" }, corr)).toBeCloseTo(0.25, 12);
  });
  it("prices an NBA and an NFL same-game pair from one merged table", () => {
    const merged = { ...corr, "team|pass:QB|rec:WR": 0.3 };
    const qb = leg({ playerId: "qb", kind: "pass", gameId: "n1", prob: 0.5 }), wr = leg({ playerId: "wr", kind: "rec", gameId: "n1", prob: 0.5 });
    const both = slipHitChance([pts, threes, qb, wr], { g1: "PG", qb: "QB", wr: "WR" }, merged);
    expect(both).toBeCloseTo(slipHitChance([pts, threes], { g1: "PG" }, merged) * slipHitChance([qb, wr], { qb: "QB", wr: "WR" }, merged), 12);
  });
});

describe("same-player clashes", () => {
  const a = leg({ id: "a", side: "Over", line: 60.5 });
  const b = leg({ id: "b", side: "Under", line: 60.5 });
  const c = leg({ id: "c", side: "Over", line: 70.5 });
  const d = leg({ id: "d", kind: "td", line: 0.5 });
  const e = leg({ id: "e", playerId: "p2" });
  it("flags one player's same market twice at a book: both sides, or two lines", () => {
    expect(conflicts([a, b, e]).map((g) => g.map((l) => l.id))).toEqual([["a", "b"]]);
    expect(conflicts([a, c]).map((g) => g.map((l) => l.id))).toEqual([["a", "c"]]);
  });
  it("allows different markets for a player, and the same bet at different books", () => {
    expect(conflicts([a, d, e])).toEqual([]);
    expect(conflicts([a, leg({ id: "f", book: "FanDuel" })])).toEqual([]);
  });
  it("says whether adding a leg would clash", () => {
    expect(clashesWith([a, e], b)).toBe(true);
    expect(clashesWith([a, e], a)).toBe(false);
    expect(clashesWith([a, e], d)).toBe(false);
  });
  it("groups a clash's legs together where the first one was", () => {
    expect(clusterConflicts([a, e, c, d]).map((r) => r.map((l) => l.id))).toEqual([["a", "c"], ["e"], ["d"]]);
  });
});

describe("price drift", () => {
  const at = (o: Partial<Leg>) => leg({ line: 60.5, side: "Over", ...o });
  it("says nothing while loading, when the price is unchanged, or when no book prices the market", () => {
    expect(priceDrift(undefined, at({ odds: -110 }))).toBeNull();
    expect(priceDrift(ladder as any, at({ odds: -110 }))).toBeNull();
    expect(priceDrift({ ...ladder, quotes: [] } as any, at({ odds: -110 }))).toBeNull();
  });
  it("reports a new price at the leg's book, better or worse for the bettor", () => {
    const worse = priceDrift(ladder as any, at({ odds: 100 }));
    expect(worse).toMatchObject({ kind: "moved", was: 100, better: false, now: { book: "DraftKings", odds: -110, link: "https://dk/o" } });
    expect(priceDrift(ladder as any, at({ odds: -125 }))).toMatchObject({ kind: "moved", was: -125, better: true });
    expect(priceDrift(ladder as any, at({ book: "FanDuel", odds: -110 }))).toMatchObject({ kind: "moved", better: true, now: { odds: -105 } });
  });
  it("updating to the new quote keeps the leg's id", () => {
    const l = at({ odds: 100 });
    const l2 = { ...l, id: legId(l) };
    const d = priceDrift(ladder as any, l2);
    expect(d?.kind).toBe("moved");
    if (d?.kind === "moved") expect(rebook(l2, d.now)).toMatchObject({ id: l2.id, odds: -110, prob: 0.4 });
  });
  it("marks a line the book no longer offers: another line, the other side, or the book gone", () => {
    expect(priceDrift(ladder as any, at({ line: 70.5 }))).toEqual({ kind: "gone" });
    expect(priceDrift(ladder as any, at({ side: "Under", book: "FanDuel" }))).toEqual({ kind: "gone" });
    expect(priceDrift(ladder as any, at({ book: "Caesars" }))).toEqual({ kind: "gone" });
  });
  it("attaches fresh links without touching the price", () => {
    expect(withLinks(at({ odds: 100 }), { link: "https://dk/o", eventLink: "https://dk/e" }))
      .toMatchObject({ odds: 100, link: "https://dk/o", eventLink: "https://dk/e" });
  });
});

describe("undoing a removal", () => {
  const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => leg({ id }));
  it("puts removed legs back where they were", () => {
    const removed = removedFrom([a, b, c, d], ["b", "d"]);
    expect(removed.map((r) => [r.leg.id, r.index])).toEqual([["b", 1], ["d", 3]]);
    expect(restoreLegs([a, c], removed).map((l) => l.id)).toEqual(["a", "b", "c", "d"]);
  });
  it("restores a cleared slip in its original order", () => {
    expect(restoreLegs([], removedFrom([a, b, c], ["a", "b", "c"])).map((l) => l.id)).toEqual(["a", "b", "c"]);
  });
  it("keeps legs added since, and skips any already back", () => {
    const e = leg({ id: "e" });
    expect(restoreLegs([e, b], removedFrom([a, b, c], ["a", "b", "c"])).map((l) => l.id)).toEqual(["a", "e", "c", "b"]);
  });
});

describe("stakes", () => {
  it("reads typed amounts", () => {
    expect(parseStake("10")).toBe(10);
    expect(parseStake("$12.505")).toBe(12.51);
    expect(parseStake("1,000")).toBe(1000);
    expect(parseStake(" .5 ")).toBe(0.5);
  });
  it("treats blank, junk and negatives as no stake", () => {
    expect(parseStake("")).toBe(0);
    expect(parseStake("abc")).toBe(0);
    expect(parseStake("-5")).toBe(0);
  });
  it("loads saved stakes, and none from older slips", () => {
    expect(cleanStakes(undefined)).toEqual({});
    expect(cleanStakes([5])).toEqual({});
    expect(cleanStakes({ DraftKings: 25, FanDuel: "x", BetMGM: -1, Caesars: NaN, Fanatics: 0 })).toEqual({ DraftKings: 25, Fanatics: 0 });
  });
});
