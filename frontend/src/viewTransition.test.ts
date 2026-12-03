import { describe, expect, it, vi } from "vitest";
import { gameTransitionName, withTransition } from "./viewTransition";

describe("view transitions", () => {
  it("names a game's card and header the same, as a valid CSS name", () => {
    expect(gameTransitionName("2026_13_KC_LA")).toBe("game-2026_13_KC_LA");
    expect(gameTransitionName("0022600123")).toBe("game-0022600123");
    expect(gameTransitionName("a b/c")).toBe("game-a_b_c");
  });
  it("just runs the update where the browser can't animate it", () => {
    const update = vi.fn();
    withTransition(update);
    expect(update).toHaveBeenCalledOnce();
  });
});
