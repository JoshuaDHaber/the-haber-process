import { lazy, type ComponentType } from "react";
import { importOrReload } from "./staleChunk";

// Sections the front page never shows, loaded the first time someone opens them, so the first visit downloads the games
// page and little else. My bets carries the charting library (Recharts and its d3 helpers, most of the old single bundle);
// the player drawer shares that chunk. A tab left open across a deploy reloads to the new build (staleChunk.ts).
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any props: each page keeps its own prop types through T
const page = <T extends ComponentType<any>>(load: () => Promise<{ default: T }>) => lazy(() => importOrReload(load));

const loaders = {
  MyBets: () => import("./components/MyBets"),
  Preferences: () => import("./components/Preferences"),
  ModelCheck: () => import("./components/ModelCheck"),
  Methodology: () => import("./components/Methodology"),
  About: () => import("./components/About"),
  PlayerCompare: () => import("./components/PlayerCompare"),
  SoftSpots: () => import("./components/SoftSpots"),
  MarketBoard: () => import("./components/MarketBoard"),
  TokenBoard: () => import("./components/TokenBoard"),
  EndzoneBoard: () => import("./components/EndzoneBoard"),
  KingBoard: () => import("./components/KingBoard"),
};

export const MyBets = page(loaders.MyBets);
export const Preferences = page(loaders.Preferences);
export const ModelCheck = page(loaders.ModelCheck);
export const Methodology = page(loaders.Methodology);
export const About = page(loaders.About);
export const PlayerCompare = page(loaders.PlayerCompare);
export const SoftSpots = page(loaders.SoftSpots);
export const MarketBoard = page(loaders.MarketBoard);
export const TokenBoard = page(loaders.TokenBoard);
export const EndzoneBoard = page(loaders.EndzoneBoard);
export const KingBoard = page(loaders.KingBoard);

/** Once the page has loaded and the browser is idle, fetch the other sections and the player drawer ahead of time, so the
 *  first click on one doesn't wait on the network. The drawer brings the charting chunk, which My bets then reuses; it
 *  arrives after the games page is up instead of before it. */
export function prefetchPages() {
  [...Object.values(loaders), () => import("./components/PlayerDrawer")].forEach((load) => void load().catch(() => {}));
}
