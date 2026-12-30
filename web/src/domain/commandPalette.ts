export type CommandPaletteGroup = "service" | "resource" | "domain" | "preset" | "action";

export interface CommandPaletteItem {
  id: string;
  group: CommandPaletteGroup;
  label: string;
  subtitle?: string;
  shortcut?: string;
  keywords?: string[];
  badge?: string;
}

const WORD_SPLIT_RE = /[\s\-_./:]+/;

function scoreItem(item: CommandPaletteItem, q: string): number {
  const label = item.label.toLowerCase();
  if (label === q) return 500;
  if (item.badge && item.badge.toLowerCase() === q) return 450;
  if (label.startsWith(q)) return 400;

  if (item.keywords && item.keywords.some((kw) => kw.toLowerCase() === q)) {
    return 350;
  }

  const words = label.split(WORD_SPLIT_RE);
  if (words.some((w) => w.length > 0 && w.startsWith(q))) return 300;

  if (item.keywords && item.keywords.some((kw) => kw.toLowerCase().startsWith(q))) {
    return 250;
  }

  if (label.includes(q)) return 200;

  const subtitle = item.subtitle?.toLowerCase() ?? "";
  if (subtitle.includes(q)) return 100;

  if (item.keywords && item.keywords.some((kw) => kw.toLowerCase().includes(q))) {
    return 100;
  }

  return 0;
}

/**
 * Deterministically filters and ranks command palette items using case-insensitive scoring:
 * exact label > exact badge alias > label prefix > exact keyword > word prefix > keyword prefix
 * > label substring > subtitle/keyword substring.
 * Ties preserve the original input order.
 */
export function filterCommandItems(
  items: CommandPaletteItem[],
  query: string,
  limit = 40
): CommandPaletteItem[] {
  const safeLimit = Math.max(0, Math.floor(limit));
  if (safeLimit === 0 || items.length === 0) return [];

  const q = query.trim().toLowerCase();
  if (!q) {
    return items.slice(0, safeLimit);
  }

  const scored: Array<{ item: CommandPaletteItem; score: number; index: number }> = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const score = scoreItem(item, q);
    if (score > 0) {
      scored.push({ item, score, index: i });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.index - b.index;
  });

  return scored.slice(0, safeLimit).map((entry) => entry.item);
}
