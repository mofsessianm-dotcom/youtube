import { FatalError, type Env, type Providers, type StudioConfig } from "@tbbe/core";
import { AnthropicProvider } from "./anthropic";
import { ClaudeCliProvider } from "./claude-cli";
import { SecEdgarProvider } from "./edgar";
import { MockEdgarProvider, MockLlmProvider, MockYouTubeProvider } from "./mock";
import { YouTubeDataApiProvider } from "./youtube";

export { AnthropicProvider } from "./anthropic";
export { ClaudeCliProvider } from "./claude-cli";
export { SecEdgarProvider, padCik } from "./edgar";
export { RateLimiter, getJson } from "./http";
export { MockEdgarProvider, MockLlmProvider, MockYouTubeProvider, type MockLlmHandler } from "./mock";
export { YouTubeDataApiProvider, parseIsoDuration } from "./youtube";

export interface CreateProvidersOptions {
  /** Use the local Claude Code CLI instead of the API (experimental, supervised runs only). */
  llm?: "api" | "claude-cli";
}

export function createProviders(env: Env, config: StudioConfig, options: CreateProvidersOptions = {}): Providers {
  if (env.PROVIDERS === "mock") {
    return { mode: "mock", llm: new MockLlmProvider(), youtube: new MockYouTubeProvider(), edgar: new MockEdgarProvider() };
  }
  if (!env.YOUTUBE_API_KEY || !env.SEC_USER_AGENT) {
    throw new FatalError("Live mode needs YOUTUBE_API_KEY and SEC_USER_AGENT");
  }
  let llm;
  if (options.llm === "claude-cli") {
    llm = new ClaudeCliProvider();
  } else {
    if (!env.ANTHROPIC_API_KEY) throw new FatalError("Live mode needs ANTHROPIC_API_KEY");
    llm = new AnthropicProvider(env.ANTHROPIC_API_KEY, config.providers.anthropic);
  }
  return {
    mode: "live",
    llm,
    youtube: new YouTubeDataApiProvider(env.YOUTUBE_API_KEY),
    edgar: new SecEdgarProvider(env.SEC_USER_AGENT),
  };
}
