import type { League } from "./league";

/** A top-bar group: one entry along the top (and in the phone's bottom bar), with its sections as sub-tabs on the page.
 *  Each section keeps its own URL (/props, /parlays, /soft-spots, ...), so old links open their group at that sub-tab. */
export interface NavGroup<T extends string> {
  key: string;
  label: string;
  /** The group's sections, in sub-tab order; the first is where the group opens on a first visit. */
  tabs: readonly T[];
}

/** The group a section belongs to (none for the account pages: My bets, Preferences, Admin). */
export const groupOf = <T extends string>(groups: readonly NavGroup<T>[], tab: T) => groups.find((g) => g.tabs.includes(tab));

// the sub-tab each group was last left on, this visit: going back to Picks returns to Parlays if that's where you were
const last = new Map<string, string>();

/** Where a group opens: the sub-tab last used in it this visit, else its first. */
export function groupTarget<T extends string>(league: League, g: NavGroup<T>): T {
  const t = last.get(`${league}:${g.key}`) as T | undefined;
  return t && g.tabs.includes(t) ? t : g.tabs[0];
}

/** Remember the open section as its group's place to come back to. */
export function rememberTab<T extends string>(league: League, groups: readonly NavGroup<T>[], tab: T) {
  const g = groupOf(groups, tab);
  if (g) last.set(`${league}:${g.key}`, tab);
}

/** For tests. */
export const forgetTabs = () => last.clear();
