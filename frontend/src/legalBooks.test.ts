import { describe, expect, it } from "vitest";
import { allowedBooks, isLegal, isOffshore } from "./legalBooks";

describe("legal books", () => {
  it("knows where each book is licensed", () => {
    expect(isLegal("DraftKings", "nj")).toBe(true);
    expect(isLegal("BetRivers", "NC")).toBe(false);
    expect(isLegal("Bovada", "NJ")).toBe(false);   // offshore: legal nowhere
  });

  it("tells the offshore books from the licensed and the unknown", () => {
    expect(["BetOnline.ag", "BetUS", "Bovada", "LowVig.ag", "MyBookie.ag"].every(isOffshore)).toBe(true);
    expect(["DraftKings", "FanDuel", "BetMGM", "BetRivers", "Some New Book"].some(isOffshore)).toBe(false);
  });

  it("lists the books for a state, or every book when unknown or asked for", () => {
    expect(allowedBooks("NH", false)).toEqual(["DraftKings"]);
    expect(allowedBooks("CA", false)).toEqual([]);
    expect(allowedBooks("AR", false)).toEqual(["DraftKings", "FanDuel"]);
    expect(allowedBooks("", false)).toBeNull();
    expect(allowedBooks("NJ", true)).toBeNull();
  });
});
