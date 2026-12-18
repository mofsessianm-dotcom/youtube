import type {
  EdgarCompanyFacts,
  EdgarCompanyMatch,
  EdgarFilingText,
  EdgarProvider,
  EdgarSubmissions,
} from '@tbbe/core';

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
      text: `${company.name} Annual Report on Form 10-K\n\nItem 1A. Risk Factors\n\nOur business depends on a small number of widget suppliers.`,
    };
  }

  async getSubmissions(cik: string): Promise<EdgarSubmissions> {
    const company = this.find(cik);
    return {
      cik,
      name: company.name,
      tickers: ['ACME'],
      filings: [
        {
          accessionNumber: '0000000001-26-000010',
          form: '10-K',
          filingDate: '2026-02-20',
          reportDate: '2025-12-31',
          primaryDocument: 'acme-10k-2025.htm',
        },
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
