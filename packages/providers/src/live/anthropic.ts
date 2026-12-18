import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type {
  BetaAssistantMessageParam,
  BetaMessage,
  BetaMessageParam,
  MessageCreateParamsNonStreaming,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';
import {
  attachBilledResult,
  type FetchedDocument,
  type LlmAttempt,
  type LlmCallOptions,
  type LlmJsonResult,
  type LlmMessage,
  type LlmProvider,
  type LlmResult,
  type LlmUsage,
  RefusalError,
  RetryableError,
  type WebSearchHit,
} from '@tbbe/core';
import type { z } from 'zod';
import type { FixtureStore } from '../fixtures';

/** Beta header for server-side refusal fallbacks (`fallbacks: "default"`). */
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
export const WEB_SEARCH_TOOL = 'web_search_20260318';
export const WEB_FETCH_TOOL = 'web_fetch_20260318';
/** A long server-tool turn can pause; send it back to continue, at most this many times. */
const MAX_PAUSE_CONTINUES = 4;

export type MessageParams = MessageCreateParamsNonStreaming;
export type SendMessage = (params: MessageParams) => Promise<BetaMessage>;

export interface AnthropicProviderOptions {
  apiKey: string;
  /** Models that get `fallbacks: "default"` (Opus 5.5, Sonnet 5.5). Empty turns fallbacks off. */
  fallbackModels?: readonly string[];
  fixtures?: FixtureStore;
  /** For tests: replaces the SDK call. */
  send?: SendMessage;
}

/** Turns zod into the JSON Schema dialect structured outputs and strict tools accept. */
function jsonSchemaFor(schema: z.ZodType): Record<string, unknown> {
  return betaZodOutputFormat(schema).schema;
}

/**
 * The live LLM provider on the Claude Messages API.
 * - Streams every request to its final message (long outputs never hit HTTP timeouts).
 * - Opus 5.5 / Sonnet 5.5 opt into server-side refusal fallbacks; every attempt's usage is
 *   reported so each is priced at the rates of the model that ran it.
 * - Web search / web fetch run as server tools. Structured output can't be combined with them
 *   (search citations are always on), so those calls hand results back through strict client
 *   tools instead.
 * - Refusals and max_tokens cut-offs throw non-retryable errors that carry the billed usage.
 */
export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic';
  private readonly send: SendMessage;

  constructor(private readonly options: AnthropicProviderOptions) {
    if (options.send) {
      this.send = options.send;
    } else {
      const client = new Anthropic({ apiKey: options.apiKey });
      this.send = (params) => client.beta.messages.stream(params).finalMessage();
    }
  }

  complete(messages: LlmMessage[], options: LlmCallOptions): Promise<LlmResult> {
    return this.run(messages, options, null);
  }

  async completeJson<S extends z.ZodType>(
    schema: S,
    messages: LlmMessage[],
    options: LlmCallOptions,
  ): Promise<LlmJsonResult<z.infer<S>>> {
    if (options.webSearch || options.webFetch) {
      throw new Error(
        `${options.purpose}: structured output can't be combined with web search or fetch (citations are always on); hand results back through a client tool instead`,
      );
    }
    const result = await this.run(messages, options, schema);
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.text);
    } catch {
      throw attachBilledResult(
        new Error(`${options.purpose}: the response was not valid JSON`),
        result,
      );
    }
    const data = schema.safeParse(parsed);
    if (!data.success) {
      throw attachBilledResult(data.error, result);
    }
    return { ...result, data: data.data };
  }

  buildParams(
    messages: LlmMessage[],
    options: LlmCallOptions,
    schema: z.ZodType | null,
  ): MessageParams {
    const tools: NonNullable<MessageParams['tools']> = [];
    if (options.webSearch) {
      tools.push({
        type: WEB_SEARCH_TOOL,
        name: 'web_search',
        max_uses: options.webSearch.maxUses,
        ...(options.webSearch.allowedDomains?.length
          ? { allowed_domains: options.webSearch.allowedDomains }
          : options.webSearch.blockedDomains?.length
            ? { blocked_domains: options.webSearch.blockedDomains }
            : {}),
      });
    }
    if (options.webFetch) {
      tools.push({
        type: WEB_FETCH_TOOL,
        name: 'web_fetch',
        max_uses: options.webFetch.maxUses,
        ...(options.webFetch.maxContentTokens
          ? { max_content_tokens: options.webFetch.maxContentTokens }
          : {}),
      });
    }
    for (const tool of options.clientTools ?? []) {
      tools.push({
        name: tool.name,
        description: tool.description,
        input_schema: jsonSchemaFor(tool.inputSchema) as { type: 'object' },
        strict: true,
      });
    }
    const fallbacks = (this.options.fallbackModels ?? []).includes(options.model);
    const outputConfig = {
      ...(options.effort ? { effort: options.effort } : {}),
      ...(schema
        ? { format: { type: 'json_schema' as const, schema: jsonSchemaFor(schema) } }
        : {}),
    };
    return {
      model: options.model,
      max_tokens: options.maxTokens,
      messages: messages.map((m): BetaMessageParam => ({ role: m.role, content: m.content })),
      ...(options.system ? { system: options.system } : {}),
      ...(tools.length ? { tools } : {}),
      ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {}),
      ...(fallbacks ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
    };
  }

  private async call(params: MessageParams, purpose: string): Promise<BetaMessage> {
    const live = async () => {
      try {
        return await this.send(params);
      } catch (error) {
        // Connection failures carry no HTTP status; mark them retryable explicitly.
        if (error instanceof Anthropic.APIConnectionError) {
          throw new RetryableError(`${purpose}: ${error.message}`, { cause: error });
        }
        throw error;
      }
    };
    return this.options.fixtures
      ? this.options.fixtures.run('anthropic', 'messages', params, live)
      : live();
  }

  private async run(
    messages: LlmMessage[],
    options: LlmCallOptions,
    schema: z.ZodType | null,
  ): Promise<LlmResult> {
    const params = this.buildParams(messages, options, schema);
    const responses: BetaMessage[] = [];
    let current = params;
    for (let i = 0; ; i++) {
      const response = await this.call(current, options.purpose);
      responses.push(response);
      if (response.stop_reason !== 'pause_turn' || i >= MAX_PAUSE_CONTINUES) break;
      // A paused server-tool turn continues when the assistant turn is sent back unchanged.
      current = {
        ...params,
        messages: [
          ...current.messages,
          {
            role: 'assistant',
            content: response.content as BetaAssistantMessageParam['content'],
          },
        ],
      };
    }
    const result = toLlmResult(responses);
    const last = responses.at(-1)!;
    if (last.stop_reason === 'refusal') {
      const category = last.stop_details?.category ?? null;
      throw attachBilledResult(
        new RefusalError(
          `${options.purpose}: the model declined the request${category ? ` (category: ${category})` : ''}${last.stop_details?.explanation ? `: ${last.stop_details.explanation}` : ''}`,
          category,
        ),
        result,
      );
    }
    if (last.stop_reason === 'max_tokens' || last.stop_reason === 'model_context_window_exceeded') {
      throw attachBilledResult(
        new Error(
          `${options.purpose}: the response was cut off (${last.stop_reason}); raise maxTokens in config/models.json`,
        ),
        result,
      );
    }
    if (last.stop_reason === 'pause_turn') {
      throw attachBilledResult(
        new Error(
          `${options.purpose}: the server-tool turn was still paused after ${MAX_PAUSE_CONTINUES} continues`,
        ),
        result,
      );
    }
    return result;
  }
}

type Usage = BetaMessage['usage'];

function usageOf(u: {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens: number; ephemeral_1h_input_tokens: number } | null;
}): LlmUsage {
  const write1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const write5m = u.cache_creation
    ? u.cache_creation.ephemeral_5m_input_tokens
    : (u.cache_creation_input_tokens ?? 0);
  return {
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    ...(u.cache_read_input_tokens ? { cacheReadInputTokens: u.cache_read_input_tokens } : {}),
    ...(write5m ? { cacheCreationInputTokens: write5m } : {}),
    ...(write1h ? { cacheCreation1hInputTokens: write1h } : {}),
  };
}

/**
 * Per-model attempts of one response. Without a fallback, top-level usage is the
 * authoritative total. With one, top-level usage covers only the final attempt, so every
 * `message` / `fallback_message` iteration is priced on its own model.
 */
function attemptsOf(response: BetaMessage): LlmAttempt[] {
  const usage: Usage = response.usage;
  const server = {
    ...(usage.server_tool_use?.web_search_requests
      ? { webSearchRequests: usage.server_tool_use.web_search_requests }
      : {}),
    ...(usage.server_tool_use?.web_fetch_requests
      ? { webFetchRequests: usage.server_tool_use.web_fetch_requests }
      : {}),
  };
  const iterations = usage.iterations ?? [];
  const fellBack = iterations.some((it) => it.type === 'fallback_message');
  if (!fellBack) return [{ model: response.model, usage: { ...usageOf(usage), ...server } }];
  const attempts = iterations
    .filter((it) => it.type === 'message' || it.type === 'fallback_message')
    .map((it) => ({
      model: ('model' in it && it.model) || response.model,
      usage: usageOf(it as Parameters<typeof usageOf>[0]),
    }));
  // Server tool counts are reported once, on the response: attach them to the serving attempt.
  const lastAttempt = attempts.at(-1);
  if (lastAttempt) lastAttempt.usage = { ...lastAttempt.usage, ...server };
  return attempts;
}

/** Folds one or more responses (a paused turn plus its continuations) into an LlmResult. */
export function toLlmResult(responses: BetaMessage[]): LlmResult {
  const last = responses.at(-1)!;
  const text: string[] = [];
  const toolCalls: { name: string; input: unknown }[] = [];
  const hits: WebSearchHit[] = [];
  const documents: FetchedDocument[] = [];
  const attempts: LlmAttempt[] = [];
  for (const response of responses) {
    attempts.push(...attemptsOf(response));
    for (const block of response.content) {
      if (block.type === 'text') text.push(block.text);
      else if (block.type === 'tool_use') toolCalls.push({ name: block.name, input: block.input });
      else if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
        for (const hit of block.content) {
          hits.push({ url: hit.url, title: hit.title, pageAge: hit.page_age ?? null });
        }
      } else if (
        block.type === 'web_fetch_tool_result' &&
        block.content.type === 'web_fetch_result'
      ) {
        const doc = block.content.content;
        const isText = doc.source.type === 'text';
        documents.push({
          url: block.content.url,
          title: doc.title ?? null,
          mediaType: doc.source.media_type,
          text: isText ? doc.source.data : '',
          retrievedAt: block.content.retrieved_at ?? null,
        });
      }
    }
  }
  const merged = mergeAttempts(attempts);
  return {
    text: text.join(''),
    model: last.model,
    stopReason: last.stop_reason ?? 'end_turn',
    usage: merged.at(-1)?.usage ?? { inputTokens: 0, outputTokens: 0 },
    ...(merged.length > 1 || responses.length > 1 ? { attempts: merged } : {}),
    ...(toolCalls.length ? { toolCalls } : {}),
    ...(hits.length ? { webSearchResults: hits } : {}),
    ...(documents.length ? { fetchedDocuments: documents } : {}),
  };
}

/** Sums consecutive attempts on the same model (paused turns, continuations). */
function mergeAttempts(attempts: LlmAttempt[]): LlmAttempt[] {
  const out: LlmAttempt[] = [];
  for (const attempt of attempts) {
    const prev = out.at(-1);
    if (prev && prev.model === attempt.model) {
      const a = prev.usage;
      const b = attempt.usage;
      const sum = (x?: number, y?: number) => (x ?? 0) + (y ?? 0) || undefined;
      prev.usage = {
        inputTokens: a.inputTokens + b.inputTokens,
        outputTokens: a.outputTokens + b.outputTokens,
        ...stripUndefined({
          cacheReadInputTokens: sum(a.cacheReadInputTokens, b.cacheReadInputTokens),
          cacheCreationInputTokens: sum(a.cacheCreationInputTokens, b.cacheCreationInputTokens),
          cacheCreation1hInputTokens: sum(
            a.cacheCreation1hInputTokens,
            b.cacheCreation1hInputTokens,
          ),
          webSearchRequests: sum(a.webSearchRequests, b.webSearchRequests),
          webFetchRequests: sum(a.webFetchRequests, b.webFetchRequests),
        }),
      };
    } else {
      out.push({ model: attempt.model, usage: { ...attempt.usage } });
    }
  }
  return out;
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}
