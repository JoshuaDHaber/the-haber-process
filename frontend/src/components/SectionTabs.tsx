import { useOverflowFade } from "../useOverflowFade";
import { useTopbarHeight } from "./GameTabs";
import { routeClick } from "./NavLink";

/** A group's sections as a row of sub-tabs under the top bar (Picks: Best props · Parlays · Who's Hot · Promos). Each is a
 *  real link to its own URL, so it opens in a new tab and Back steps through them; styled like the game page's tabs. */
export default function SectionTabs<T extends string>({ label, tabs, tab, href, onTab }: {
  label: string; tabs: [T, string][]; tab: T; href: (t: T) => string; onTab: (t: T) => void;
}) {
  useTopbarHeight();   // on phones the row sticks right under the top bar
  const { ref, onScroll, className: fade } = useOverflowFade<HTMLElement>("[aria-current=page]", [tab]);
  return (
    <nav ref={ref} className={`go-tabs sec-tabs${fade}`} aria-label={`${label} sections`} onScroll={onScroll}>
      {tabs.map(([k, name]) => (
        <a key={k} href={href(k)} className={k === tab ? "on" : undefined} aria-current={k === tab ? "page" : undefined} onClick={routeClick(() => onTab(k))}>
          {name}
        </a>
      ))}
    </nav>
  );
}
