import { describe, expect, it } from "vitest";
import type { Projection } from "./api";
import { q1Rows } from "./period";

const row = (o: Partial<Projection>): Projection => ({
  player_id: "a", name: "A", pos: "WR", team: "KC", opp: "BUF", home: true, kind: "rec", mu: 60, sd: 25, vol: 8, eff: 7.5,
  spread: 3, status: "", game_id: "g", gameday: "2026-12-20", gametime: "13:00", last5: [50, 70], ...o,
});

describe("q1Rows", () => {
  it("swaps in the first quarter and cuts volume by the same share", () => {
    const [r] = q1Rows([row({ q1_mu: 15, q1_sd: 12, q1_last5: [0, 21] })]);
    expect(r).toMatchObject({ mu: 15, sd: 12, last5: [0, 21], vol: 2, eff: 7.5 });
  });
  it("leaves out rows without a first-quarter projection", () => {
    expect(q1Rows([row({ kind: "td" }), row({ q1_mu: null, q1_sd: null })])).toEqual([]);
  });
  it("shows no recent first quarters rather than failing on an older run", () => {
    expect(q1Rows([row({ q1_mu: 10, q1_sd: 8 })])[0].last5).toEqual([]);
  });
});
