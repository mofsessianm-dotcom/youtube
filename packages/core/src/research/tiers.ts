import type { SourcesConfig } from '../config/m1';

export type SourceKindName =
  | 'sec_filing'
  | 'court_record'
  | 'company_statement'
  | 'official_data'
  | 'trade_press'
  | 'news'
  | 'other';

export interface SourceClass {
  tier: 1 | 2 | 3;
  kind: SourceKindName;
  publisher: string;
  /** Wikipedia and friends: navigation only, never stored or cited. */
  neverCite: boolean;
}

export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

const onDomain = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/**
 * Tier and kind for a URL from config/sources.json: tier 1 for filings, courts, official data
 * and the company's own domains; tier 2 for established news and trade press; tier 3 for the
 * rest. The publisher is the registrable-looking host (for the two-publisher allegation rule).
 */
export function classifySource(
  url: string,
  cfg: SourcesConfig,
  companyDomains: readonly string[] = [],
): SourceClass {
  const host = hostOf(url) ?? '';
  const publisher = host.split('.').slice(-2).join('.') || host;
  const neverCite = cfg.neverCite.some((d) => onDomain(host, d));
  const make = (tier: 1 | 2 | 3, kind: SourceKindName): SourceClass => ({
    tier,
    kind,
    publisher:
      tier === 1 || tier === 2
        ? (matchedDomain(host, cfg, companyDomains) ?? publisher)
        : publisher,
    neverCite,
  });
  if (cfg.tier1.secDomains.some((d) => onDomain(host, d))) return make(1, 'sec_filing');
  if (cfg.tier1.courtDomains.some((d) => onDomain(host, d))) return make(1, 'court_record');
  if (companyDomains.some((d) => d && onDomain(host, d.toLowerCase().replace(/^www\./, '')))) {
    return make(1, 'company_statement');
  }
  if (
    cfg.tier1.officialDomains.some((d) => onDomain(host, d)) ||
    cfg.tier1.officialSuffixes.some((suffix) => host.endsWith(suffix))
  ) {
    return make(1, 'official_data');
  }
  if (cfg.tier2.newsDomains.some((d) => onDomain(host, d))) return make(2, 'news');
  if (cfg.tier2.tradePressDomains.some((d) => onDomain(host, d))) return make(2, 'trade_press');
  return make(3, 'other');
}

function matchedDomain(
  host: string,
  cfg: SourcesConfig,
  companyDomains: readonly string[],
): string | null {
  const all = [
    ...cfg.tier1.secDomains,
    ...cfg.tier1.courtDomains,
    ...cfg.tier1.officialDomains,
    ...cfg.tier2.newsDomains,
    ...cfg.tier2.tradePressDomains,
    ...companyDomains.map((d) => d.toLowerCase().replace(/^www\./, '')),
  ];
  return all.find((d) => onDomain(host, d)) ?? null;
}
