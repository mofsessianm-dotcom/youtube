import type { ModelPurpose } from '../config/m1';
import type { LlmCallOptions } from '../providers/types';
import type { EngineConfig } from './types';

/** Call options for a purpose from config/models.json (model, effort, max tokens, tool limits). */
export function llmOptions(
  config: EngineConfig,
  purpose: ModelPurpose,
  extra: Partial<LlmCallOptions> = {},
): LlmCallOptions {
  const call = config.models.purposes[purpose];
  if (!call) throw new Error(`config/models.json has no entry for ${purpose}`);
  return {
    purpose,
    model: call.model,
    maxTokens: call.maxTokens,
    ...(call.effort ? { effort: call.effort } : {}),
    ...(call.webSearchMaxUses ? { webSearch: { maxUses: call.webSearchMaxUses } } : {}),
    ...(call.webFetchMaxUses
      ? {
          webFetch: {
            maxUses: call.webFetchMaxUses,
            ...(call.maxContentTokens ? { maxContentTokens: call.maxContentTokens } : {}),
          },
        }
      : {}),
    ...extra,
  };
}

export function concurrencyFor(config: EngineConfig, purpose: ModelPurpose, fallback = 3): number {
  return config.models.purposes[purpose]?.concurrency ?? fallback;
}
