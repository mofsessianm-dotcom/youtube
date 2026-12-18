/**
 * Pulls named items out of a 10-K's plain text (e.g. "Item 1A. Risk Factors" and "Item 7.
 * Management's Discussion and Analysis"). The table of contents repeats the headings, so the
 * longest span for each item wins. Returns the whole text if no headings are found.
 */
export function extractTenKItems(text: string, items: string[], maxCharsPerItem: number): string {
  const heading = /^\s*item\s+(\d{1,2}[a-c]?)\s*[.:\u2014-]/gim;
  const marks: { item: string; index: number }[] = [];
  for (const m of text.matchAll(heading))
    marks.push({ item: m[1]!.toUpperCase(), index: m.index ?? 0 });
  if (marks.length === 0) return text.slice(0, maxCharsPerItem * items.length);
  const wanted = new Set(items.map((i) => i.toUpperCase()));
  const best = new Map<string, string>();
  marks.forEach((mark, i) => {
    if (!wanted.has(mark.item)) return;
    const end = marks[i + 1]?.index ?? text.length;
    const span = text.slice(mark.index, end).trim();
    if (span.length > (best.get(mark.item)?.length ?? 0)) best.set(mark.item, span);
  });
  const parts = items.map((i) => best.get(i.toUpperCase())).filter((p): p is string => Boolean(p));
  if (parts.length === 0) return text.slice(0, maxCharsPerItem * items.length);
  return parts.map((p) => p.slice(0, maxCharsPerItem)).join('\n\n');
}
