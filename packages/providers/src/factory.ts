import { type Env, type Providers, resolveFromRoot } from '@tbbe/core';
import { FixtureStore } from './fixtures';
import { AnthropicProvider } from './live/anthropic';
import { SecEdgarProvider } from './live/edgar';
import { YouTubeDataApiProvider } from './live/youtube';
import { MockEdgarProvider } from './mock/edgar';
import { MockLlmProvider, type MockLlmHandler } from './mock/llm';
import { DEFAULT_MOCK_LLM_HANDLERS } from './mock/llm-handlers';
import { MockYouTubeProvider } from './mock/youtube';

export interface CreateProvidersOptions {
  /** Models that get server-side refusal fallbacks (from config: pricing.fallbacks keys). */
  fallbackModels?: readonly string[];
  /** Extra or replacement mock LLM handlers (tests). */
  mockLlmHandlers?: Record<string, MockLlmHandler>;
}

export type ProviderEnv = Pick<
  Env,
  'PROVIDERS' | 'ANTHROPIC_API_KEY' | 'YOUTUBE_API_KEY' | 'SEC_USER_AGENT'
> &
  Partial<Pick<Env, 'FIXTURES' | 'FIXTURES_DIR'>>;

/** Picks mock or live implementations from PROVIDERS. Mock is the default everywhere. */
export function createProviders(env: ProviderEnv, options: CreateProvidersOptions = {}): Providers {
  if (env.PROVIDERS === 'live') {
    const mode = env.FIXTURES ?? 'off';
    const fixtures =
      mode === 'off'
        ? undefined
        : new FixtureStore(
            resolveFromRoot(env.FIXTURES_DIR ?? './packages/providers/fixtures'),
            mode,
          );
    // The env schema guarantees these are set in live mode.
    return {
      llm: new AnthropicProvider({
        apiKey: env.ANTHROPIC_API_KEY!,
        fallbackModels: options.fallbackModels ?? [],
        ...(fixtures ? { fixtures } : {}),
      }),
      youtube: new YouTubeDataApiProvider({
        apiKey: env.YOUTUBE_API_KEY!,
        ...(fixtures ? { fixtures } : {}),
      }),
      edgar: new SecEdgarProvider({
        userAgent: env.SEC_USER_AGENT!,
        ...(fixtures ? { fixtures } : {}),
      }),
    };
  }
  return {
    llm: new MockLlmProvider({ ...DEFAULT_MOCK_LLM_HANDLERS, ...options.mockLlmHandlers }),
    youtube: new MockYouTubeProvider(),
    edgar: new MockEdgarProvider(),
  };
}
