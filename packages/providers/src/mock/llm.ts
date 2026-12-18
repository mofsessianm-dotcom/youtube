import type {
  FetchedDocument,
  LlmCallOptions,
  LlmJsonResult,
  LlmMessage,
  LlmProvider,
  LlmResult,
  LlmUsage,
  WebSearchHit,
} from '@tbbe/core';
import type { z } from 'zod';

export interface MockLlmReply {
  /** For completeJson: the structured answer (validated against the caller's schema). */
  data?: unknown;
  text?: string;
  usage?: Partial<LlmUsage>;
  toolCalls?: { name: string; input: unknown }[];
  webSearchResults?: WebSearchHit[];
  fetchedDocuments?: FetchedDocument[];
}

export interface MockLlmRequest {
  messages: LlmMessage[];
  options: LlmCallOptions;
  json: boolean;
}

export type MockLlmHandler = (request: MockLlmRequest) => MockLlmReply | Promise<MockLlmReply>;

export interface MockLlmCall {
  purpose: string;
  model: string;
  json: boolean;
}

/**
 * Deterministic stand-in for the Messages API. Answers come from a handler registered for the
 * call's `purpose` (usually the stage name). Usage is reported like the real API, so costs and
 * the budget guard behave exactly as they will live, at $0 real spend.
 */
export class MockLlmProvider implements LlmProvider {
  readonly name = 'mock';
  readonly calls: MockLlmCall[] = [];

  constructor(private readonly handlers: Record<string, MockLlmHandler>) {}

  async complete(messages: LlmMessage[], options: LlmCallOptions): Promise<LlmResult> {
    const reply = await this.reply({ messages, options, json: false });
    const text =
      reply.text ?? (reply.data === undefined ? 'mock response' : JSON.stringify(reply.data));
    return this.result(messages, options, text, reply);
  }

  async completeJson<S extends z.ZodType>(
    schema: S,
    messages: LlmMessage[],
    options: LlmCallOptions,
  ): Promise<LlmJsonResult<z.infer<S>>> {
    const reply = await this.reply({ messages, options, json: true });
    const raw: unknown = reply.data ?? JSON.parse(reply.text ?? 'null');
    const data = schema.parse(raw);
    return { ...this.result(messages, options, JSON.stringify(raw), reply), data };
  }

  private async reply(request: MockLlmRequest): Promise<MockLlmReply> {
    const handler = this.handlers[request.options.purpose];
    if (!handler) {
      throw new Error(
        `MockLlmProvider has no handler for purpose "${request.options.purpose}". ` +
          'Register one in packages/providers/src/mock/llm-handlers.ts.',
      );
    }
    this.calls.push({
      purpose: request.options.purpose,
      model: request.options.model,
      json: request.json,
    });
    return handler(request);
  }

  private result(
    messages: LlmMessage[],
    options: LlmCallOptions,
    text: string,
    reply: MockLlmReply,
  ): LlmResult {
    const prompt = (options.system ?? '') + messages.map((m) => m.content).join('\n');
    const usage: LlmUsage = {
      inputTokens: Math.ceil(prompt.length / 4),
      outputTokens: Math.ceil(text.length / 4),
      ...reply.usage,
    };
    return {
      text,
      model: options.model,
      stopReason: reply.toolCalls?.length ? 'tool_use' : 'end_turn',
      usage,
      ...(reply.toolCalls ? { toolCalls: reply.toolCalls } : {}),
      ...(reply.webSearchResults ? { webSearchResults: reply.webSearchResults } : {}),
      ...(reply.fetchedDocuments ? { fetchedDocuments: reply.fetchedDocuments } : {}),
    };
  }
}
