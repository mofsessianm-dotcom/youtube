import { describe, expect, it } from 'vitest';
import { extractTenKItems } from '../src/research/sections';
import { checkVerbatim, normaliseForMatch } from '../src/research/verbatim';
import { buildFactsSnapshot } from '../src/research/xbrl';
import type { EdgarCompanyFacts } from '../src/providers/types';

describe('verbatim check', () => {
  const source =
    'Net sales rose 22\u00a0percent in fiscal 2025, to $3.8 billion.\n\nThe CEO said \u201cwe bet the company\u201d.';
  it('accepts exact quotes despite whitespace, curly quotes and non-breaking spaces', () => {
    expect(
      checkVerbatim('Net sales rose 22 percent in fiscal 2025, to $3.8 billion.', source).ok,
    ).toBe(true);
    expect(checkVerbatim('The CEO said "we bet the company".', source).ok).toBe(true);
    expect(normaliseForMatch('a\u2014b\u2019s')).toBe("a-b's");
  });
  it('rejects paraphrases, ellipses and fragments', () => {
    expect(
      checkVerbatim('Net sales rose 23 percent in fiscal 2025, to $3.8 billion.', source),
    ).toEqual({
      ok: false,
      reason: 'not found in the source',
    });
    expect(checkVerbatim('Net sales rose 22 percent ... to $3.8 billion.', source).reason).toBe(
      'contains an ellipsis',
    );
    expect(checkVerbatim('22 percent', source).reason).toMatch(/shorter/);
  });
});

describe('XBRL facts snapshot', () => {
  const facts: EdgarCompanyFacts = {
    cik: '0000000001',
    entityName: 'Acme Widgets Inc',
    facts: {
      'us-gaap': {
        Revenues: {
          label: 'Revenues',
          units: {
            USD: [
              {
                start: '2024-01-01',
                end: '2024-12-31',
                val: 3_100_000_000,
                accn: 'a1',
                fy: 2024,
                fp: 'FY',
                form: '10-K',
                filed: '2025-02-20',
              },
              {
                start: '2024-10-01',
                end: '2024-12-31',
                val: 900_000_000,
                accn: 'a1',
                fy: 2024,
                fp: 'Q4',
                form: '10-K',
                filed: '2025-02-20',
              },
              {
                start: '2025-01-01',
                end: '2025-12-31',
                val: 3_800_000_000,
                accn: 'a2',
                fy: 2025,
                fp: 'FY',
                form: '10-K',
                filed: '2026-02-20',
              },
              {
                start: '2025-01-01',
                end: '2025-03-31',
                val: 800_000_000,
                accn: 'q1',
                fy: 2025,
                fp: 'Q1',
                form: '10-Q',
                filed: '2025-05-01',
              },
            ],
          },
        },
        Assets: {
          label: 'Assets',
          units: {
            USD: [
              {
                end: '2025-12-31',
                val: 5_000_000_000,
                accn: 'a2',
                fy: 2025,
                fp: 'FY',
                form: '10-K',
                filed: '2026-02-20',
              },
            ],
          },
        },
      },
    },
  };

  it('keeps full-year values from annual filings, one line per year, each quotable', () => {
    const snap = buildFactsSnapshot(facts, 12);
    expect(snap.lines.map((l) => l.locator)).toEqual([
      'us-gaap:Revenues, fiscal year ended 2024-12-31',
      'us-gaap:Revenues, fiscal year ended 2025-12-31',
      'us-gaap:Assets, fiscal year ended 2025-12-31',
    ]);
    expect(snap.lines[1]!.text).toBe(
      'Revenue (us-gaap:Revenues), fiscal year ended 2025-12-31: 3,800,000,000 USD (period 2025-01-01 to 2025-12-31; reported in 10-K filed 2026-02-20, accession a2).',
    );
    for (const line of snap.lines) expect(snap.text).toContain(line.text);
  });
});

describe('10-K items', () => {
  const tenK = [
    'Table of Contents',
    'Item 1A. Risk Factors 9',
    'Item 7. MD&A 30',
    'Item 1A. Risk Factors',
    'Our results depend on one store format.',
    'Item 2. Properties',
    'We lease our stores.',
    'Item 7. Management Discussion',
    'Net sales increased 22 percent.',
    'Item 8. Financial Statements',
  ].join('\n');
  it('takes the body of each item, not the table of contents entry', () => {
    const out = extractTenKItems(tenK, ['1A', '7'], 10_000);
    expect(out).toContain('Our results depend on one store format.');
    expect(out).toContain('Net sales increased 22 percent.');
    expect(out).not.toContain('We lease our stores.');
  });
  it('falls back to the start of the text when there are no item headings', () => {
    expect(extractTenKItems('plain text only', ['1A'], 5)).toBe('plain');
  });
});
