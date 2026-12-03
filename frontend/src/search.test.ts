import { describe, expect, it } from "vitest";
import { matchScore, rank } from "./search";

describe("search matching", () => {
  it("needs every typed word somewhere", () => {
    expect(matchScore("Justin Jefferson", "jus jeff")).toBeGreaterThan(0);
    expect(matchScore("Justin Jefferson", "jus kelce")).toBe(0);
    expect(matchScore("anything", "  ")).toBe(0);
  });
  it("ranks a start of the name over a start of a later word over mid-word", () => {
    const start = matchScore("Kelce", "ke"), word = matchScore("Travis Kelce", "ke"), mid = matchScore("Mike Evans", "ke");
    expect(start).toBeGreaterThan(word);
    expect(word).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(0);
  });
  it("ignores case and accents", () => {
    expect(matchScore("Nikola Jokić", "jokic")).toBeGreaterThan(0);
  });
  it("keeps the given order when nothing is typed, and on ties", () => {
    const pages = ["Best props", "Parlays", "Projections", "Prop market"];
    expect(rank(pages, "", (p) => p, 2)).toEqual(["Best props", "Parlays"]);
    expect(rank(pages, "pro", (p) => p, 5)).toEqual(["Projections", "Prop market", "Best props"]);
  });
});
