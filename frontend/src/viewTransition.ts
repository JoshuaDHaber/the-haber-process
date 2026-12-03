import { flushSync } from "react-dom";

// Page changes animate with the browser's View Transitions API: the old page fades into the new one, a game's card grows
// into the game page's header, and the player drawer slides in from the side. Browsers without it, people who ask for
// reduced motion and background tabs just switch at once, as before.

type StartViewTransition = (update: () => void) => { finished: Promise<void> };

const supported = () => typeof document !== "undefined" && "startViewTransition" in document;
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** Run a navigation's state update inside a view transition, so what's on screen animates to the new view. The update
 *  is flushed synchronously, so the browser's "after" snapshot is the new page. */
export function withTransition(update: () => void) {
  if (!supported() || reducedMotion() || document.visibilityState !== "visible") { update(); return; }
  (document.startViewTransition as unknown as StartViewTransition).call(document, () => flushSync(update));
}

/** Back and forward animate too. Every view (the league shells, sections, a game page, its tabs, the player drawer)
 *  follows popstate with its own listener, so this one, registered before any of them, holds the event back and replays
 *  it inside one transition: all of them update in the same "after" frame. */
export function installHistoryTransitions() {
  let replaying = false;
  window.addEventListener("popstate", (e) => {
    if (replaying || !supported()) return;
    e.stopImmediatePropagation();
    withTransition(() => {
      replaying = true;
      try { window.dispatchEvent(new PopStateEvent("popstate", { state: e.state })); } finally { replaying = false; }
    });
  });
}

/** The name that pairs a game's card on the slate with its game page's header, so one grows into the other. */
export const gameTransitionName = (gameId: string) => `game-${gameId.replace(/[^A-Za-z0-9_-]/g, "_")}`;
