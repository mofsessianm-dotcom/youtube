import type { Env, Providers } from '@tbbe/core';
import { AnthropicProvider, SecEdgarProvider, YouTubeDataApiProvider } from './live/stubs';
import { MockEdgarProvider } from './mock/edgar';
import { MockLlmProvider, type MockLlmHandler } from './mock/llm';
import { DEFAULT_MOCK_LLM_HANDLERS } from './mock/llm-handlers';
import { MockYouTubeProvider } from './mock/youtube';

export interface CreateProvidersOptions {
  /** Extra or replacement mock LLM handlers (tests). */
  mockLlmHandlers?: Record<string, MockLlmHandler>;
}

/** Picks mock or live implementations from PROVIDERS. Mock is the default everywhere. */
export function createProviders(
  env: Pick<Env, 'PROVIDERS' | 'ANTHROPIC_API_KEY' | 'YOUTUBE_API_KEY' | 'SEC_USER_AGENT'>,
  options: CreateProvidersOptions = {},
): Providers {
  if (env.PROVIDERS === 'live') {
    // The env schema guarantees these are set in live mode.
    return {
      llm: new AnthropicProvider({ apiKey: env.ANTHROPIC_API_KEY! }),
      youtube: new YouTubeDataApiProvider({ apiKey: env.YOUTUBE_API_KEY! }),
      edgar: new SecEdgarProvider({ userAgent: env.SEC_USER_AGENT! }),
    };
  }
  return {
    llm: new MockLlmProvider({ ...DEFAULT_MOCK_LLM_HANDLERS, ...options.mockLlmHandlers }),
    youtube: new MockYouTubeProvider(),
    edgar: new MockEdgarProvider(),
  };
}
