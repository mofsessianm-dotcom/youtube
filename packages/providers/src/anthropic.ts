import Anthropic from "@anthropic-ai/sdk";
import type { LlmProvider, LlmRequest, LlmResponse, LlmUsage, ProvidersConfig } from "@tbbe/core";

type ContentBlock = { type: string; text?: string };

/** Claude through the Messages API, with the web search and web fetch server tools when asked for. */
export class AnthropicProvider implements LlmProvider {
  readonly name = "anthropic";
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    private readonly toolTypes: ProvidersConfig["anthropic"],
  ) {
    this.client = new Anthropic({ apiKey, maxRetries: 0 });
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const tools: Record<string, unknown>[] = [];
    if (request.webSearch) {
      tools.push({
        type: this.toolTypes.webSearchToolType,
        name: "web_search",
        ...(request.webSearch.maxUses ? { max_uses: request.webSearch.maxUses } : {}),
      });
    }
    if (request.webFetch) {
      tools.push({
        type: this.toolTypes.webFetchToolType,
        name: "web_fetch",
        ...(request.webFetch.maxUses ? { max_uses: request.webFetch.maxUses } : {}),
        ...(request.webFetch.maxContentTokens ? { max_content_tokens: request.webFetch.maxContentTokens } : {}),
      });
    }

    const messages: { role: "user" | "assistant"; content: unknown }[] = request.messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));
    const usage: LlmUsage = { inputTokens: 0, outputTokens: 0, webSearchRequests: 0, webFetchRequests: 0 };
    const texts: string[] = [];
    let model = request.model;
    let stopReason: string | undefined;

    // Long server-tool turns can pause; continue them a bounded number of times.
    for (let turn = 0; turn < 5; turn++) {
      const response = (await this.client.messages.create(
        {
          model: request.model,
          max_tokens: request.maxTokens ?? 4096,
          ...(request.system ? { system: request.system } : {}),
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
          messages: messages as never,
          ...(tools.length > 0 ? { tools: tools as never } : {}),
        },
        { signal: request.signal },
      )) as unknown as {
        model: string;
        stop_reason: string | null;
        content: ContentBlock[];
        usage: {
          input_tokens: number;
          output_tokens: number;
          cache_read_input_tokens?: number | null;
          cache_creation_input_tokens?: number | null;
          server_tool_use?: { web_search_requests?: number; web_fetch_requests?: number } | null;
        };
      };

      model = response.model;
      stopReason = response.stop_reason ?? undefined;
      usage.inputTokens +=
        response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0);
      usage.outputTokens += response.usage.output_tokens;
      usage.webSearchRequests += response.usage.server_tool_use?.web_search_requests ?? 0;
      usage.webFetchRequests += response.usage.server_tool_use?.web_fetch_requests ?? 0;
      for (const block of response.content) if (block.type === "text" && block.text) texts.push(block.text);

      if (response.stop_reason !== "pause_turn") break;
      messages.push({ role: "assistant", content: response.content });
    }

    return { text: texts.join(""), usage, model, stopReason };
  }
}
