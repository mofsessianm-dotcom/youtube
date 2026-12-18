import type { MockLlmHandler } from './llm';
import { M1_MOCK_HANDLERS } from './m1-handlers';

/**
 * Canned answers by call purpose. Milestone 1 adds one per LLM stage (or replays recorded
 * fixtures). Usage figures are realistic so the cost ledger shows believable numbers.
 */
export const DEFAULT_MOCK_LLM_HANDLERS: Record<string, MockLlmHandler> = {
  'selftest.a': () => ({
    data: { greeting: 'Hello from the selftest: the paid-call path works.' },
    usage: { inputTokens: 1_200, outputTokens: 300 },
  }),
  'live.smoke': () => ({ text: 'OK', usage: { inputTokens: 14, outputTokens: 2 } }),
  ...M1_MOCK_HANDLERS,
};
