import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { budgetedLlm } from '../src/budget/budgeted';
import type { BudgetGuard } from '../src/budget/guard';
import { loadPricing } from '../src/config/pricing';
import { BudgetExceededError } from '../src/errors';
import { createLogger } from '../src/logger';
import type { LlmProvider } from '../src/providers/types';

const pricing = loadPricing();
const logger = createLogger({ level: 'silent' });
const call = {
  messages: [{ role: 'user' as const, content: 'hi' }],
  options: { model: 'claude-sonnet-5-5', maxTokens: 1000, purpose: 'test' },
};

function fakeProvider(): LlmProvider & { completeJson: ReturnType<typeof vi.fn> } {
  return {
    name: 'mock',
    complete: vi.fn(),
    completeJson: vi.fn().mockResolvedValue({
      data: { ok: true },
      text: '{"ok":true}',
      model: 'claude-sonnet-5-5',
      stopReason: 'end_turn',
      usage: { inputTokens: 100, outputTokens: 50 },
    }),
  } as never;
}

describe('budget-wrapped LLM', () => {
  it('never calls the provider when the guard refuses the charge', async () => {
    const inner = fakeProvider();
    const guard = {
      charge: vi.fn().mockRejectedValue(
        new BudgetExceededError({
          episodeId: 'e',
          capUsd: '0.0100',
          spentUsd: '0',
          heldUsd: '0',
          estimateUsd: '0.0100',
        }),
      ),
      record: vi.fn(),
      release: vi.fn(),
    } as unknown as BudgetGuard;
    const llm = budgetedLlm(inner, { guard, pricing, episodeId: 'e', stageRunId: 'r', logger });
    await expect(
      llm.completeJson(z.object({ ok: z.boolean() }), call.messages, call.options),
    ).rejects.toBeInstanceOf(BudgetExceededError);
    expect(inner.completeJson).not.toHaveBeenCalled();
    expect(guard.record).not.toHaveBeenCalled();
  });

  it('charges the estimate, then records the actual cost lines', async () => {
    const inner = fakeProvider();
    const hold = { id: 'h', episodeId: 'e', stageRunId: 'r', usd: 0.01 };
    const guard = {
      charge: vi.fn().mockResolvedValue(hold),
      record: vi.fn(),
      release: vi.fn(),
    } as unknown as BudgetGuard;
    const llm = budgetedLlm(inner, { guard, pricing, episodeId: 'e', stageRunId: 'r', logger });
    await llm.completeJson(z.object({ ok: z.boolean() }), call.messages, call.options);
    expect(guard.charge).toHaveBeenCalledWith(
      expect.objectContaining({ episodeId: 'e', stageRunId: 'r' }),
    );
    expect(guard.record).toHaveBeenCalledWith(hold, [
      expect.objectContaining({
        unit: 'input_tokens',
        quantity: 100,
        usd: 0.0002,
        provider: 'mock',
      }),
      expect.objectContaining({ unit: 'output_tokens', quantity: 50, usd: 0.0005 }),
    ]);
  });

  it('releases the hold when the call fails', async () => {
    const inner = fakeProvider();
    inner.completeJson.mockRejectedValue(new Error('boom'));
    const hold = { id: 'h', episodeId: 'e', stageRunId: 'r', usd: 0.01 };
    const guard = {
      charge: vi.fn().mockResolvedValue(hold),
      record: vi.fn(),
      release: vi.fn(),
    } as unknown as BudgetGuard;
    const llm = budgetedLlm(inner, { guard, pricing, episodeId: 'e', stageRunId: 'r', logger });
    await expect(
      llm.completeJson(z.object({ ok: z.boolean() }), call.messages, call.options),
    ).rejects.toThrow('boom');
    expect(guard.release).toHaveBeenCalledWith(hold);
    expect(guard.record).not.toHaveBeenCalled();
  });
});
