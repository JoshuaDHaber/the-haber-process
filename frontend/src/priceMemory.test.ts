import { beforeEach, describe, expect, it } from "vitest";
import { CUE_MS, forgetValues, noteValue } from "./priceMemory";

beforeEach(forgetValues);

describe("price moves", () => {
  it("marks nothing the first time a price is seen, or while it holds", () => {
    expect(noteValue("a", 110, 0)).toBeNull();
    expect(noteValue("a", 110, 1000)).toBeNull();
  });
  it("marks a move, better or worse for the bettor, for a minute", () => {
    noteValue("a", -110, 0);
    expect(noteValue("a", -105, 1000)).toEqual({ prev: -110, at: 1000, better: true });
    expect(noteValue("a", -105, 1000 + CUE_MS - 1)?.better).toBe(true);
    expect(noteValue("a", -105, 1000 + CUE_MS)).toBeNull();
    expect(noteValue("a", -120, 2000 + CUE_MS)).toEqual({ prev: -105, at: 2000 + CUE_MS, better: false });
  });
  it("ignores EV wobble in the last decimal", () => {
    noteValue("ev", 0.0521, 0);
    expect(noteValue("ev", 0.0524, 10)).toBeNull();
    expect(noteValue("ev", 0.061, 20)?.better).toBe(true);
  });
  it("keeps showing a move to every place that shows the same price", () => {
    noteValue("a", 100, 0);
    expect(noteValue("a", 120, 10)).not.toBeNull();
    expect(noteValue("a", 120, 11)).not.toBeNull();   // the tile and the table row
  });
});
