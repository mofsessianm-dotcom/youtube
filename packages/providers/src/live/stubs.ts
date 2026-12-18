import { NotImplementedError } from '@tbbe/core';
import type { EdgarProvider, LlmProvider, YouTubeProvider } from '@tbbe/core';

const later = (what: string) => () =>
  Promise.reject(
    new NotImplementedError(
      `The live ${what} provider arrives in milestone 1. Use PROVIDERS=mock.`,
    ),
  );

/** Live adapters arrive in milestone 1. Until then every call fails fast and says so. */
export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic';
  constructor(readonly options: { apiKey: string }) {}
  complete = later('Anthropic');
  completeJson = later('Anthropic');
}

export class YouTubeDataApiProvider implements YouTubeProvider {
  readonly name = 'youtube';
  constructor(readonly options: { apiKey: string }) {}
  searchVideos = later('YouTube');
  getVideoStats = later('YouTube');
  getChannelStats = later('YouTube');
  listChannelUploads = later('YouTube');
}

export class SecEdgarProvider implements EdgarProvider {
  readonly name = 'sec-edgar';
  constructor(readonly options: { userAgent: string }) {}
  tickerToCik = later('EDGAR');
  searchCompanies = later('EDGAR');
  getSubmissions = later('EDGAR');
  getCompanyFacts = later('EDGAR');
  getFilingText = later('EDGAR');
}
