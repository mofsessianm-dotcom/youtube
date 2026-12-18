import type { EdgarCompanyFacts, EdgarFactValue } from '../providers/types';

/** Concepts worth a documentary's charts, in display order (first match per group wins). */
const CONCEPT_GROUPS: { label: string; concepts: string[] }[] = [
  {
    label: 'Revenue',
    concepts: [
      'us-gaap:Revenues',
      'us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax',
      'us-gaap:SalesRevenueNet',
      'us-gaap:SalesRevenueGoodsNet',
    ],
  },
  { label: 'Operating income', concepts: ['us-gaap:OperatingIncomeLoss'] },
  { label: 'Net income', concepts: ['us-gaap:NetIncomeLoss', 'us-gaap:ProfitLoss'] },
  { label: 'Total assets', concepts: ['us-gaap:Assets'] },
  { label: 'Cash', concepts: ['us-gaap:CashAndCashEquivalentsAtCarryingValue'] },
  { label: 'Long-term debt', concepts: ['us-gaap:LongTermDebt', 'us-gaap:LongTermDebtNoncurrent'] },
];

const ANNUAL_FORMS = new Set(['10-K', '10-K405', '20-F', '40-F', '10-KT']);

export interface FactLine {
  /** The exact line in the snapshot (an excerpt quotes it verbatim). */
  text: string;
  locator: string;
}

/** Full-year values reported in annual filings, one per fiscal year (latest filing wins). */
function annualValues(values: EdgarFactValue[], years: number): EdgarFactValue[] {
  const byEnd = new Map<string, EdgarFactValue>();
  for (const v of values) {
    if (!ANNUAL_FORMS.has(v.form)) continue;
    // Duration facts must span roughly a year; instant facts (assets, cash) have no start.
    if (v.start) {
      const days = (Date.parse(v.end) - Date.parse(v.start)) / 86_400_000;
      if (days < 350 || days > 380) continue;
    }
    const prev = byEnd.get(v.end);
    if (!prev || v.filed > prev.filed) byEnd.set(v.end, v);
  }
  return [...byEnd.values()]
    .sort((a, b) => b.end.localeCompare(a.end))
    .slice(0, years)
    .reverse();
}

const amount = (val: number, unit: string) => `${val.toLocaleString('en-US')} ${unit}`;

/**
 * A plain-text snapshot of a company's key annual financials from SEC XBRL company facts:
 * one line per concept and fiscal year, each citing the filing that reported it.
 */
export function buildFactsSnapshot(
  facts: EdgarCompanyFacts,
  years: number,
): { text: string; lines: FactLine[] } {
  const lines: FactLine[] = [];
  for (const group of CONCEPT_GROUPS) {
    for (const qualified of group.concepts) {
      const [taxonomy, concept] = qualified.split(':') as [string, string];
      const entry = facts.facts[taxonomy]?.[concept];
      if (!entry) continue;
      const [unit, values] =
        Object.entries(entry.units).find(([u]) => u === 'USD') ??
        Object.entries(entry.units)[0] ??
        [];
      if (!unit || !values) continue;
      const annual = annualValues(values, years);
      if (annual.length === 0) continue;
      for (const v of annual) {
        const period = v.start ? `${v.start} to ${v.end}` : `as of ${v.end}`;
        const text = `${group.label} (${qualified}), fiscal year ended ${v.end}: ${amount(v.val, unit)} (period ${period}; reported in ${v.form} filed ${v.filed}${v.accn ? `, accession ${v.accn}` : ''}).`;
        lines.push({ text, locator: `${qualified}, fiscal year ended ${v.end}` });
      }
      break;
    }
  }
  const header = `${facts.entityName} (CIK ${facts.cik}): annual financial data from SEC XBRL company facts.`;
  return { text: [header, ...lines.map((l) => l.text)].join('\n'), lines };
}
