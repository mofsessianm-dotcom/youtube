import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { billedResultOf, loadPricing, priceLlmResult, RefusalError, sumUsd } from '@tbbe/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FixtureStore } from '../src/fixtures';
import { AnthropicProvider, FALLBACK_BETA, type MessageParams } from '../src/live/anthropic';

/** A Messages API response shaped like the documented one. */
function message(over: Partial<BetaMessage> & { content?: unknown[] }): BetaMessage {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    stop_reason: 'end_turn',
    stop_sequence: null,
    stop_details: null,
    content: [{ type: 'text', text: 'ok', citations: null }],
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation: null,
      server_tool_use: null,
      iterations: null,
    },
    ...over,
  } as unknown as BetaMessage;
}

function provider(
  responses: BetaMessage[],
  fallbackModels = ['claude-opus-5-5', 'claude-sonnet-5-5'],
) {
  const sent: MessageParams[] = [];
  const queue = [...responses];
  const llm = new AnthropicProvider({
    apiKey: 'test-key',
    fallbackModels,
    send: async (params) => {
      sent.push(structuredClone(params));
      const next = queue.shift();
      if (!next) throw new Error('no more fake responses');
      return next;
    },
  });
  return { llm, sent };
}

const base = { maxTokens: 1000, purpose: 'test' };

describe('AnthropicProvider request building', () => {
  it('opts Opus and Sonnet 5.5 into server-side refusal fallbacks, but not Haiku 5.5', async () => {
    const { llm, sent } = provider([message({}), message({}), message({})]);
    await llm.complete([{ role: 'user', content: 'hi' }], { ...base, model: 'claude-opus-5-5' });
    await llm.complete([{ role: 'user', content: 'hi' }], { ...base, model: 'claude-sonnet-5-5' });
    await llm.complete([{ role: 'user', content: 'hi' }], { ...base, model: 'claude-haiku-5-5' });
    expect(sent[0]).toMatchObject({ betas: [FALLBACK_BETA], fallbacks: 'default' });
    expect(sent[1]).toMatchObject({ betas: [FALLBACK_BETA], fallbacks: 'default' });
    expect(sent[2]).not.toHaveProperty('fallbacks');
    expect(sent[2]).not.toHaveProperty('betas');
    for (const params of sent) {
      expect(params).not.toHaveProperty('temperature');
      expect(params).not.toHaveProperty('thinking');
    }
  });

  it('sends the documented server tool types, strict client tools, effort and system', async () => {
    const { llm, sent } = provider([message({})]);
    await llm.complete([{ role: 'user', content: 'find sources' }], {
      ...base,
      model: 'claude-sonnet-5-5',
      system: 'You are a researcher.',
      effort: 'medium',
      webSearch: { maxUses: 8, blockedDomains: ['wikipedia.org'] },
      webFetch: { maxUses: 1, maxContentTokens: 25000 },
      clientTools: [
        {
          name: 'submit_candidates',
          description: 'Submit source candidates',
          inputSchema: z.object({ urls: z.array(z.string()) }),
        },
      ],
    });
    expect(sent[0]).toMatchObject({
      system: 'You are a researcher.',
      output_config: { effort: 'medium' },
      tools: [
        {
          type: 'web_search_20260318',
          name: 'web_search',
          max_uses: 8,
          blocked_domains: ['wikipedia.org'],
        },
        { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 1, max_content_tokens: 25000 },
        {
          name: 'submit_candidates',
          strict: true,
          input_schema: { type: 'object', additionalProperties: false, required: ['urls'] },
        },
      ],
    });
  });

  it('asks for structured output with a JSON schema and validates the answer', async () => {
    const { llm, sent } = provider([
      message({
        content: [{ type: 'text', text: '{"name":"Netflix","year":2011}', citations: null }],
      }),
    ]);
    const result = await llm.completeJson(
      z.object({ name: z.string(), year: z.number() }),
      [{ role: 'user', content: 'extract' }],
      { ...base, model: 'claude-sonnet-5-5' },
    );
    expect(result.data).toEqual({ name: 'Netflix', year: 2011 });
    expect(sent[0]!.output_config).toMatchObject({
      format: { type: 'json_schema', schema: { type: 'object', additionalProperties: false } },
    });
  });

  it('refuses structured output together with web search (citations are always on)', async () => {
    const { llm } = provider([message({})]);
    await expect(
      llm.completeJson(z.object({ a: z.string() }), [{ role: 'user', content: 'x' }], {
        ...base,
        model: 'claude-sonnet-5-5',
        webSearch: { maxUses: 1 },
      }),
    ).rejects.toThrow(/client tool/);
  });
});

describe('AnthropicProvider response handling', () => {
  it('continues a paused server-tool turn by sending it back unchanged, and sums usage', async () => {
    const paused = message({
      stop_reason: 'pause_turn',
      content: [
        { type: 'server_tool_use', id: 'srv_1', name: 'web_search', input: { query: 'x' } },
      ],
      usage: { ...message({}).usage, input_tokens: 1000, output_tokens: 50 },
    });
    const done = message({
      usage: { ...message({}).usage, input_tokens: 1500, output_tokens: 80 },
    });
    const { llm, sent } = provider([paused, done]);
    const result = await llm.complete([{ role: 'user', content: 'go' }], {
      ...base,
      model: 'claude-sonnet-5-5',
    });
    expect(sent).toHaveLength(2);
    expect(sent[1]!.messages.at(-1)).toEqual({ role: 'assistant', content: paused.content });
    expect(result.attempts).toEqual([
      { model: 'claude-sonnet-5-5', usage: { inputTokens: 2500, outputTokens: 130 } },
    ]);
  });

  it('collects fetched documents, search hits and client tool calls', async () => {
    const { llm } = provider([
      message({
        stop_reason: 'tool_use',
        content: [
          {
            type: 'web_search_tool_result',
            tool_use_id: 'srv_1',
            content: [
              {
                type: 'web_search_result',
                url: 'https://www.sec.gov/x',
                title: 'Filing',
                page_age: 'May 1, 2020',
                encrypted_content: 'e',
              },
            ],
          },
          {
            type: 'web_fetch_tool_result',
            tool_use_id: 'srv_2',
            content: {
              type: 'web_fetch_result',
              url: 'https://www.reuters.com/a',
              retrieved_at: '2026-12-18T10:00:00Z',
              content: {
                type: 'document',
                title: 'Story',
                citations: null,
                source: { type: 'text', media_type: 'text/plain', data: 'Full text of the story.' },
              },
            },
          },
          {
            type: 'web_fetch_tool_result',
            tool_use_id: 'srv_3',
            content: { type: 'web_fetch_tool_result_error', error_code: 'url_not_accessible' },
          },
          {
            type: 'tool_use',
            id: 'tu_1',
            name: 'submit_candidates',
            input: { urls: ['https://www.sec.gov/x'] },
          },
        ],
        usage: {
          ...message({}).usage,
          server_tool_use: { web_search_requests: 1, web_fetch_requests: 2 },
        },
      }),
    ]);
    const result = await llm.complete([{ role: 'user', content: 'go' }], {
      ...base,
      model: 'claude-sonnet-5-5',
    });
    expect(result.webSearchResults).toEqual([
      { url: 'https://www.sec.gov/x', title: 'Filing', pageAge: 'May 1, 2020' },
    ]);
    expect(result.fetchedDocuments).toEqual([
      {
        url: 'https://www.reuters.com/a',
        title: 'Story',
        mediaType: 'text/plain',
        text: 'Full text of the story.',
        retrievedAt: '2026-12-18T10:00:00Z',
      },
    ]);
    expect(result.toolCalls).toEqual([
      { name: 'submit_candidates', input: { urls: ['https://www.sec.gov/x'] } },
    ]);
    expect(result.usage).toMatchObject({ webSearchRequests: 1, webFetchRequests: 2 });
  });

  it("reports each fallback attempt on its own model, priced at that model's rates", async () => {
    const fallback = message({
      model: 'claude-opus-4-8',
      content: [{ type: 'text', text: 'answer', citations: null }],
      usage: {
        ...message({}).usage,
        input_tokens: 1_000_000,
        output_tokens: 0,
        iterations: [
          {
            type: 'message',
            model: 'claude-opus-5-5',
            input_tokens: 1_000_000,
            output_tokens: 100_000,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation: null,
          },
          {
            type: 'fallback_message',
            model: 'claude-opus-4-8',
            input_tokens: 1_000_000,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation: null,
          },
        ],
      } as never,
    });
    const { llm } = provider([fallback]);
    const result = await llm.complete([{ role: 'user', content: 'x' }], {
      ...base,
      model: 'claude-opus-5-5',
    });
    expect(result.model).toBe('claude-opus-4-8');
    expect(result.attempts?.map((a) => a.model)).toEqual(['claude-opus-5-5', 'claude-opus-4-8']);
    const lines = priceLlmResult(loadPricing(), 'anthropic', result);
    expect(sumUsd(lines)).toBeCloseTo(4 + 2 + 5, 6); // Opus 5.5 in+out, then Opus 4.8 input
  });

  it('throws a non-retryable RefusalError that still carries the billed usage', async () => {
    const { llm } = provider([
      message({
        stop_reason: 'refusal',
        content: [],
        stop_details: { type: 'refusal', category: 'cyber', explanation: null } as never,
        usage: { ...message({}).usage, input_tokens: 500, output_tokens: 0 },
      }),
    ]);
    const error = await llm
      .complete([{ role: 'user', content: 'x' }], { ...base, model: 'claude-sonnet-5-5' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RefusalError);
    expect((error as RefusalError).category).toBe('cyber');
    expect(billedResultOf(error)).toMatchObject({ usage: { inputTokens: 500 } });
  });

  it('treats a max_tokens cut-off as a failure with the billed usage attached', async () => {
    const { llm } = provider([message({ stop_reason: 'max_tokens' })]);
    const error = await llm
      .complete([{ role: 'user', content: 'x' }], { ...base, model: 'claude-sonnet-5-5' })
      .catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/raise maxTokens/);
    expect(billedResultOf(error)).toBeDefined();
  });

  it('replays a recorded response without calling the API', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tbbe-anthropic-'));
    try {
      const recorder = new AnthropicProvider({
        apiKey: 'k',
        fixtures: new FixtureStore(dir, 'record'),
        send: async () =>
          message({ content: [{ type: 'text', text: 'recorded', citations: null }] }),
      });
      await recorder.complete([{ role: 'user', content: 'hello' }], {
        ...base,
        model: 'claude-haiku-5-5',
      });
      const replayer = new AnthropicProvider({
        apiKey: 'k',
        fixtures: new FixtureStore(dir, 'replay'),
        send: async () => {
          throw new Error('must not call the API in replay mode');
        },
      });
      const result = await replayer.complete([{ role: 'user', content: 'hello' }], {
        ...base,
        model: 'claude-haiku-5-5',
      });
      expect(result.text).toBe('recorded');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
