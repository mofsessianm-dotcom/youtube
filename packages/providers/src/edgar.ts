import { FatalError, type EdgarCompany, type EdgarProvider } from "@tbbe/core";
import { RateLimiter, getJson } from "./http";

export function padCik(cik: string | number): string {
  const digits = String(cik).replace(/\D/g, "");
  if (!digits) throw new FatalError(`Invalid CIK: ${cik}`);
  return digits.padStart(10, "0");
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[.,'"]/g, "")
    .replace(/\b(inc|corp|corporation|co|company|ltd|plc|holdings|group|the)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * SEC EDGAR: free filings data. The SEC requires a declared User-Agent with contact
 * details and allows at most 10 requests a second; we stay under that.
 */
export class SecEdgarProvider implements EdgarProvider {
  readonly name = "sec-edgar";
  private readonly limiter = new RateLimiter(8);
  private tickers: EdgarCompany[] | null = null;

  constructor(private readonly userAgent: string) {
    if (!/\S+@\S+/.test(userAgent)) throw new FatalError("SEC_USER_AGENT must include a contact email address");
  }

  private async get<T>(url: string): Promise<T> {
    await this.limiter.wait();
    return getJson<T>("sec-edgar", url, { headers: { "User-Agent": this.userAgent, Accept: "application/json" } });
  }

  private async loadTickers(): Promise<EdgarCompany[]> {
    if (this.tickers) return this.tickers;
    const data = await this.get<Record<string, { cik_str: number; ticker: string; title: string }>>(
      "https://www.sec.gov/files/company_tickers.json",
    );
    this.tickers = Object.values(data).map((c) => ({ cik: padCik(c.cik_str), ticker: c.ticker, title: c.title }));
    return this.tickers;
  }

  async findCompany(query: string): Promise<EdgarCompany | null> {
    const companies = await this.loadTickers();
    const q = query.trim();
    const byTicker = companies.find((c) => c.ticker.toLowerCase() === q.toLowerCase());
    if (byTicker) return byTicker;
    const nq = normalize(q);
    if (!nq) return null;
    return companies.find((c) => normalize(c.title) === nq) ?? companies.find((c) => normalize(c.title).startsWith(nq)) ?? null;
  }

  getSubmissions(cik: string): Promise<Record<string, unknown>> {
    return this.get(`https://data.sec.gov/submissions/CIK${padCik(cik)}.json`);
  }

  getCompanyFacts(cik: string): Promise<Record<string, unknown>> {
    return this.get(`https://data.sec.gov/api/xbrl/companyfacts/CIK${padCik(cik)}.json`);
  }
}
