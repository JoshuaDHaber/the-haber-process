import { beforeEach, describe, expect, it } from "vitest";
import { forgetTabs, groupOf, groupTarget, rememberTab, type NavGroup } from "./nav";

type T = "games" | "picks" | "parlays" | "hot" | "projections" | "compare" | "bets";
const GROUPS: NavGroup<T>[] = [
  { key: "games", label: "Games", tabs: ["games"] },
  { key: "picks", label: "Picks", tabs: ["picks", "parlays", "hot"] },
  { key: "research", label: "Research", tabs: ["projections", "compare"] },
];

describe("nav groups", () => {
  beforeEach(forgetTabs);

  it("finds a section's group, and none for the account pages", () => {
    expect(groupOf(GROUPS, "parlays")?.key).toBe("picks");
    expect(groupOf(GROUPS, "bets")).toBeUndefined();
  });

  it("opens a group at its first section until another is used", () => {
    expect(groupTarget("nfl", GROUPS[1])).toBe("picks");
    rememberTab("nfl", GROUPS, "hot");
    expect(groupTarget("nfl", GROUPS[1])).toBe("hot");
  });

  it("keeps each league's place apart", () => {
    rememberTab("nfl", GROUPS, "parlays");
    expect(groupTarget("nba", GROUPS[1])).toBe("picks");
  });

  it("ignores pages outside every group", () => {
    rememberTab("nfl", GROUPS, "bets");
    expect(groupTarget("nfl", GROUPS[1])).toBe("picks");
  });
});
