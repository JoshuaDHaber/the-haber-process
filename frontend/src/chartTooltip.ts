import type { CSSProperties } from "react";

/** The charts' tooltip, in the theme's colours. Recharts colours each row with its series' colour and falls back to black
 *  when the bars are coloured per cell (the drawers' game logs), which can't be read on the dark card: rows use the ink. */
export const TOOLTIP_STYLE: { contentStyle: CSSProperties; itemStyle: CSSProperties; labelStyle: CSSProperties } = {
  contentStyle: { background: "var(--card)", border: "1px solid var(--line)", color: "var(--ink)" },
  itemStyle: { color: "var(--ink)" },
  labelStyle: { color: "var(--ink)", fontWeight: 600 },
};
