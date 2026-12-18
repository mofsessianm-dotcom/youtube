import type {
  EdgarCompanyFacts,
  EdgarCompanyMatch,
  EdgarFilingText,
  EdgarProvider,
  EdgarSubmissions,
} from '@tbbe/core';

/** A fictional 10-K: table of contents, then Items 1, 1A and 7 with quotable sentences. */
function mockTenK(name: string): string {
  return [
    `${name} Annual Report on Form 10-K for the fiscal year ended December 31, 2025`,
    'Table of Contents',
    'Item 1. Business 3',
    'Item 1A. Risk Factors 9',
    'Item 7. Management Discussion and Analysis 30',
    'Item 1. Business',
    `${name} designs and sells widgets through 412 superstores in 38 states.`,
    'Item 1A. Risk Factors',
    'Our results depend on a single store format, and a failure of that format would materially harm our business.',
    'In 2004 we committed most of our capital to converting existing stores to the superstore format.',
    'Item 7. Management Discussion and Analysis',
    'Net sales increased 22 percent in fiscal 2025, to $3.8 billion, driven by new superstores.',
    'We closed 61 smaller stores during the year and recorded charges of $214 million.',
    'Item 8. Financial Statements',
    'See the accompanying notes.',
  ].join('\n\n');
}

const COMPANIES: Record<string, { cik: string; name: string }> = {
  ACME: { cik: '0000000001', name: 'Acme Widgets Inc (mock)' },
};

/** Fake data.sec.gov with one fictional company. Unknown CIKs fail like a 404. */
export class MockEdgarProvider implements EdgarProvider {
  readonly name = 'mock-edgar';

  async tickerToCik(ticker: string): Promise<string | null> {
    return COMPANIES[ticker.toUpperCase()]?.cik ?? null;
  }

  async searchCompanies(query: string, limit = 5): Promise<EdgarCompanyMatch[]> {
    const q = query.toLowerCase();
    return Object.entries(COMPANIES)
      .filter(([, c]) => c.name.toLowerCase().includes(q))
      .slice(0, limit)
      .map(([ticker, c]) => ({ cik: c.cik, ticker, title: c.name }));
  }

  async getFilingText(
    cik: string,
    accessionNumber: string,
    primaryDocument: string,
  ): Promise<EdgarFilingText> {
    const company = this.find(cik);
    return {
      url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accessionNumber.replace(/-/g, '')}/${primaryDocument}`,
      text: mockTenK(company.name),
    };
  }

  async getSubmissions(cik: string): Promise<EdgarSubmissions> {
    const company = this.find(cik);
    return {
      cik,
      name: company.name,
      tickers: ['ACME'],
      website: 'https://www.acme-widgets.example',
      investorWebsite: 'https://investors.acme-widgets.example',
      filings: [
        ...[2025, 2024, 2023, 2022, 2021].map((year) => ({
          accessionNumber: `0000000001-${String(year + 1).slice(2)}-000010`,
          form: '10-K',
          filingDate: `${year + 1}-02-20`,
          reportDate: `${year}-12-31`,
          primaryDocument: `acme-10k-${year}.htm`,
        })),
        {
          accessionNumber: '0000000001-25-000042',
          form: '8-K',
          filingDate: '2025-06-03',
          reportDate: '2025-06-02',
          primaryDocument: 'acme-8k.htm',
        },
      ],
    };
  }

  async getCompanyFacts(cik: string): Promise<EdgarCompanyFacts> {
    const company = this.find(cik);
    const revenue = [2021, 2022, 2023, 2024, 2025].map((fy, i) => ({
      end: `${fy}-12-31`,
      val: 2_000_000_000 + i * 450_000_000,
      fy,
      fp: 'FY',
      form: '10-K',
      filed: `${fy + 1}-02-20`,
    }));
    return {
      cik,
      entityName: company.name,
      facts: { 'us-gaap': { Revenues: { label: 'Revenues', units: { USD: revenue } } } },
    };
  }

  private find(cik: string) {
    const company = Object.values(COMPANIES).find((c) => c.cik === cik);
    if (!company)
      throw Object.assign(new Error(`EDGAR has no company with CIK ${cik}`), { status: 404 });
    return company;
  }
}
