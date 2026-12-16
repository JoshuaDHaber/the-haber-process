import { createContext, useContext, type MouseEvent, type ReactNode } from "react";

/** Opens a team's drawer, where a page has one (the NFL app provides it); null elsewhere, so team names stay plain text. */
export const TeamDrawerContext = createContext<((team: string) => void) | null>(null);
export const useTeamDrawer = () => useContext(TeamDrawerContext);

/** A team's name that opens its drawer: a button that reads as the text around it (a dotted underline says it opens
 *  something). Its name is its visible text, so it reads the same inside a heading and voice control can say it. Without a drawer on the page, the plain text. Inside a clickable row or card, the click stops here. */
export default function TeamLink({ team, children, className = "" }: { team: string; children?: ReactNode; className?: string }) {
  const open = useTeamDrawer();
  if (!open) return <>{children ?? team}</>;
  const click = (e: MouseEvent) => { e.stopPropagation(); open(team); };
  return (
    <button type="button" className={`team-link ${className}`.trim()} onClick={click} aria-haspopup="dialog" title={`${team}: record, results and next game`}>
      {children ?? team}
    </button>
  );
}
