// Matching for the ⌘K search box (components/CommandSearch.tsx).

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** How well `text` matches what was typed: 0 for no match (every word typed must appear somewhere), more for a better one.
 *  A word that starts the text beats one that starts a later word, which beats one found mid-word; an exact match gets a
 *  little more. So "kc" finds "KC @ LA" first, and "jeff" finds "Justin Jefferson". */
export function matchScore(text: string, typed: string): number {
  const t = fold(text), words = fold(typed).split(/\s+/).filter(Boolean);
  if (!words.length) return 0;
  let score = 0;
  for (const w of words) {
    const i = t.indexOf(w);
    if (i < 0) return 0;
    score += i === 0 ? 3 : new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(t) ? 2 : 1;
  }
  return score + (t === fold(typed).trim() ? 2 : 0);
}

/** The items that match, best first (ties keep their order); everything, in order, when nothing is typed. */
export function rank<T>(items: T[], typed: string, text: (t: T) => string, limit: number): T[] {
  if (!typed.trim()) return items.slice(0, limit);
  return items.map((it, i) => ({ it, i, s: matchScore(text(it), typed) })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i).slice(0, limit).map((x) => x.it);
}

/** Ask the search box to open, from anywhere (the top bar's button). */
export const openSearch = () => window.dispatchEvent(new Event("search:open"));
