import { describe, expect, it } from 'vitest';
import { loadJsonConfig } from '../src/config/load';
import {
  callOptions,
  loadEngineConfig,
  MODEL_PURPOSES,
  modelsSchema,
  scoringSchema,
  writingSchema,
} from '../src/config/m1';

describe('milestone 1 config files', () => {
  const config = loadEngineConfig();

  it('loads scoring with the brief weights, 25 candidates and a shortlist of 5', () => {
    expect(config.scoring.weights).toEqual({
      demand: 0.35,
      gap: 0.2,
      sourceability: 0.2,
      story: 0.2,
      evergreen: 0.05,
    });
    expect(config.scoring.discovery.candidates).toBe(25);
    expect(config.scoring.shortlistSize).toBe(5);
    expect(config.scoring.seedThemes).toContain('companies that collapsed after one decision');
  });

  it('loads writing rules: 1,500 to 1,800 words, 150 wpm, 30 s cold open, six beats', () => {
    expect(config.writing.words).toEqual({ min: 1500, max: 1800 });
    expect(config.writing.wordsPerMinute).toBe(150);
    expect(config.writing.coldOpenMaxSeconds).toBe(30);
    expect(config.writing.beats).toEqual([
      'cold_open',
      'context',
      'decision',
      'consequences',
      'turn',
      'meaning',
    ]);
    expect(config.writing.bannedPhrases).toContain('in this video');
  });

  it('loads source tiers with Wikipedia never cited and the brief targets', () => {
    expect(config.sources.neverCite).toContain('wikipedia.org');
    expect(config.sources.targets).toEqual({ minSources: 8, minTier1Public: 3 });
  });

  it('assigns the brief default models', () => {
    expect(config.models.purposes['script.draft']?.model).toBe('claude-opus-5-5');
    expect(config.models.purposes['script.factcheck']?.model).toBe('claude-sonnet-5-5');
    expect(config.models.purposes['research.collect'] ?? null).toBeNull();
    expect(config.models.purposes['research.search']?.model).toBe('claude-sonnet-5-5');
    expect(config.models.purposes['topic.relevance']?.model).toBe('claude-haiku-5-5');
    expect(callOptions(config.models, 'script.draft')).toEqual({
      purpose: 'script.draft',
      model: 'claude-opus-5-5',
      maxTokens: 48000,
      effort: 'high',
    });
    for (const purpose of MODEL_PURPOSES) {
      expect(config.pricing.llm[config.models.purposes[purpose]!.model]).toBeDefined();
    }
  });

  it('rejects weights that do not add up to 1, a missing purpose, and min >= max words', () => {
    const scoring = loadJsonConfig('config/scoring.json', scoringSchema);
    expect(
      scoringSchema.safeParse({ ...scoring, weights: { ...scoring.weights, demand: 0.5 } }).success,
    ).toBe(false);
    const models = loadJsonConfig('config/models.json', modelsSchema);
    const purposes = { ...models.purposes };
    delete purposes['script.draft'];
    expect(modelsSchema.safeParse({ ...models, purposes }).success).toBe(false);
    const writing = loadJsonConfig('config/writing.json', writingSchema);
    expect(writingSchema.safeParse({ ...writing, words: { min: 1800, max: 1500 } }).success).toBe(
      false,
    );
  });
});
