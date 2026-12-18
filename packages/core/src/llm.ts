import type { z } from "zod";
import { FatalError } from "./errors";
import { approxTokens, estimateLlmCostUsd, llmCost } from "./pricing";
import type { LlmRequest, LlmResponse } from "./providers";
import type { StageContext } from "./stages";

/**
 * The only way stages should call the LLM: checks the budget with an upper-bound
 * estimate first, then records the actual cost from the response's usage.
 */
export async function callLlm(ctx: StageContext<unknown>, request: Omit<LlmRequest, "signal">): Promise<LlmResponse> {
  const { pricing } = ctx.config;
  const promptText = [request.system ?? "", ...request.messages.map((m) => m.content)].join("\n");
  const webSearches = request.webSearch ? (request.webSearch.maxUses ?? 5) : 0;
  const live = ctx.providers.mode === "live";

  if (live) {
    await ctx.budget.charge(
      estimateLlmCostUsd(pricing, request.model, {
        inputTokens: approxTokens(promptText) * (webSearches > 0 || request.webFetch ? 4 : 1),
        maxOutputTokens: request.maxTokens ?? 4096,
        webSearches,
      }),
    );
  }

  const response = await ctx.providers.llm.complete({ ...request, signal: ctx.signal });
  const cost = live ? llmCost(pricing, response.model, response.usage) : { inputUsd: 0, outputUsd: 0, webSearchUsd: 0 };
  const provider = ctx.providers.llm.name;
  await ctx.budget.record({ provider, model: response.model, unit: "input_tokens", quantity: response.usage.inputTokens, usd: cost.inputUsd });
  await ctx.budget.record({ provider, model: response.model, unit: "output_tokens", quantity: response.usage.outputTokens, usd: cost.outputUsd });
  if (response.usage.webSearchRequests > 0) {
    await ctx.budget.record({ provider, model: response.model, unit: "web_searches", quantity: response.usage.webSearchRequests, usd: cost.webSearchUsd });
  }
  return response;
}

/** Pulls the first JSON object or array out of model text, tolerating code fences. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1]! : text;
  const start = candidate.search(/[[{]/);
  if (start === -1) throw new FatalError("The model response contained no JSON");
  const open = candidate[start];
  const close = open === "{" ? "}" : "]";
  const end = candidate.lastIndexOf(close);
  if (end <= start) throw new FatalError("The model response contained incomplete JSON");
  return JSON.parse(candidate.slice(start, end + 1));
}

/** Calls the LLM for structured output; asks once for a corrected answer if validation fails. */
export async function callLlmJson<T>(
  ctx: StageContext<unknown>,
  schema: z.ZodType<T>,
  request: Omit<LlmRequest, "signal">,
): Promise<{ data: T; response: LlmResponse }> {
  const first = await callLlm(ctx, request);
  const attempt = (text: string) => {
    try {
      return schema.safeParse(extractJson(text));
    } catch (err) {
      return { success: false as const, error: err as Error };
    }
  };
  const parsed = attempt(first.text);
  if (parsed.success) return { data: parsed.data, response: first };

  const problem = parsed.error instanceof Error ? parsed.error.message : String(parsed.error);
  const retry = await callLlm(ctx, {
    ...request,
    webSearch: false,
    webFetch: false,
    messages: [
      ...request.messages,
      { role: "assistant", content: first.text },
      { role: "user", content: `That output did not match the required JSON schema (${problem.slice(0, 800)}). Reply with only the corrected JSON.` },
    ],
  });
  const second = attempt(retry.text);
  if (second.success) return { data: second.data, response: retry };
  throw new FatalError(`The model did not return valid JSON for ${request.purpose ?? "this step"}`);
}
