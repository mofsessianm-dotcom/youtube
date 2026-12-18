const COMPANY_SUFFIXES =
  /\b(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|llc|lp|holdings?|group|the|sa|ag|nv)\b/g;

/** "Blockbuster, Inc." and "blockbuster" compare equal. */
export function normaliseCompany(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(COMPANY_SUFFIXES, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOPWORDS = new Set(
  'a an and are as at be by for from has have how in into is it its of on or that the their this to was were what when which who why will with after before over under its one'.split(
    ' ',
  ),
);

/** Content words of a phrase, crudely stemmed, for overlap checks. */
export function contentTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w))
      .map((w) => w.replace(/(ing|ed|es|s)$/, '')),
  );
}

/** Jaccard overlap of two phrases' content words, 0..1. */
export function overlap(a: string, b: string): number {
  const x = contentTokens(a);
  const y = contentTokens(b);
  if (x.size === 0 && y.size === 0) return 0;
  let shared = 0;
  for (const t of x) if (y.has(t)) shared++;
  return shared / (x.size + y.size - shared);
}
