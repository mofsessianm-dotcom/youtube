import { ZodError, z } from "zod";
import { describe, expect, it } from "vitest";
import {
  BudgetExceededError,
  FatalError,
  ProviderHttpError,
  RetryableError,
  STAGE_NAMES,
  StageRegistry,
  buildTimeline,
  canonicalJson,
  estimateLlmCostUsd,
  extractJson,
  findRepoRoot,
  getPipeline,
  hashJson,
  idempotencyKey,
  isRetryable,
  llmCost,
  loadEnv,
  loadStudioConfig,
  redisConnection,
  slugify,
} from "../src/index";

const repoRoot = findRepoRoot();
const config = loadStudioConfig(repoRoot);

describe("hashing", () => {
  it("hashes equal objects the same regardless of key order", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(hashJson({ x: 1, y: [1, 2] })).toBe(hashJson({ y: [1, 2], x: 1 }));
    expect(hashJson({ x: 1 })).not.toBe(hashJson({ x: 2 }));
  });

  it("changes the idempotency key when stage version or input changes", () => {
    const base = idempotencyKey("e1", "test.a", 1, "h1");
    expect(idempotencyKey("e1", "test.a", 2, "h1")).not.toBe(base);
    expect(idempotencyKey("e1", "test.a", 1, "h2")).not.toBe(base);
    expect(idempotencyKey("e1", "test.a", 1, "h1")).toBe(base);
  });
});

describe("error classification", () => {
  it("retries only transient failures", () => {
    expect(isRetryable(new RetryableError("x"))).toBe(true);
    expect(isRetryable(new ProviderHttpError("youtube", 429, "slow down"))).toBe(true);
    expect(isRetryable(new ProviderHttpError("youtube", 503, "down"))).toBe(true);
    expect(isRetryable(Object.assign(new Error("reset"), { code: "ECONNRESET" }))).toBe(true);
    expect(isRetryable({ status: 529 })).toBe(true);

    expect(isRetryable(new ProviderHttpError("youtube", 400, "bad"))).toBe(false);
    expect(isRetryable(new FatalError("x"))).toBe(false);
    expect(isRetryable(new BudgetExceededError("e1", 1, 1, 1))).toBe(false);
    expect(isRetryable(new ZodError([]))).toBe(false);
    expect(isRetryable(new Error("unknown bug"))).toBe(false);
  });
});

describe("config", () => {
  it("loads and validates every config file", () => {
    expect(config.pricing.anthropic.models["claude-opus-5-5"]).toEqual({ inputPerMTok: 4, outputPerMTok: 20 });
    expect(config.providers.anthropic.webSearchToolType).toMatch(/^web_search_/);
    expect(config.scoring.shortlistSize).toBe(5);
    expect(config.brand.channelName).toBe("The Business Behind Everything");
  });

  it("prices LLM usage from config", () => {
    const cost = llmCost(config.pricing, "claude-sonnet-5-5", {
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      webSearchRequests: 10,
      webFetchRequests: 3,
    });
    expect(cost.inputUsd).toBeCloseTo(2);
    expect(cost.outputUsd).toBeCloseTo(1);
    expect(cost.webSearchUsd).toBeCloseTo(0.1);
    expect(cost.totalUsd).toBeCloseTo(3.1);
    expect(estimateLlmCostUsd(config.pricing, "claude-opus-5-5", { inputTokens: 0, maxOutputTokens: 1_000_000, webSearches: 0 })).toBeCloseTo(20);
    expect(() => llmCost(config.pricing, "unknown-model", { inputTokens: 1, outputTokens: 1, webSearchRequests: 0, webFetchRequests: 0 })).toThrow(FatalError);
  });
});

describe("env", () => {
  it("requires API keys only in live mode and never echoes values", () => {
    const base = { DATABASE_URL: "postgres://x", PROVIDERS: "mock" } as NodeJS.ProcessEnv;
    expect(loadEnv(base).PROVIDERS).toBe("mock");
    expect(() => loadEnv({ ...base, PROVIDERS: "live", ANTHROPIC_API_KEY: "sk-secret-value" })).toThrow(/YOUTUBE_API_KEY is required/);
    try {
      loadEnv({ ...base, PROVIDERS: "live", ANTHROPIC_API_KEY: "sk-secret-value" });
    } catch (err) {
      expect((err as Error).message).not.toContain("sk-secret-value");
    }
  });

  it("treats empty strings as unset and resolves the storage root", () => {
    const env = loadEnv({ DATABASE_URL: "postgres://x", ANTHROPIC_API_KEY: "", STORAGE_ROOT: "./data" } as NodeJS.ProcessEnv);
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.storageRoot).toBe(`${repoRoot}/data`);
  });
});

describe("stage registry", () => {
  const stage = (name: string) => ({
    kind: "stage" as const,
    name,
    version: 1,
    description: "",
    paid: false,
    input: z.object({}),
    output: z.object({}),
    run: async () => ({}),
  });

  it("accepts reserved and test stage names only", () => {
    const registry = new StageRegistry();
    registry.register(stage("topic.discover")).register(stage("test.a"));
    expect(registry.has("topic.discover")).toBe(true);
    expect(() => registry.register(stage("made.up"))).toThrow(FatalError);
    expect(() => registry.register(stage("test.a"))).toThrow(/twice/);
    expect(() => registry.get("script.draft")).toThrow(/not implemented/);
  });

  it("reserves every stage the full system needs", () => {
    expect(STAGE_NAMES).toContain("publish.upload");
    expect(STAGE_NAMES).toContain("gate.final");
    for (const stageName of getPipeline("documentary")) expect(STAGE_NAMES).toContain(stageName);
  });
});

describe("helpers", () => {
  it("extracts JSON from model text", () => {
    expect(extractJson('Here you go:\n```json\n{"a": [1, 2]}\n```')).toEqual({ a: [1, 2] });
    expect(extractJson('Result: {"ok": true} thanks')).toEqual({ ok: true });
    expect(() => extractJson("no json here")).toThrow(FatalError);
  });

  it("parses Redis URLs", () => {
    expect(redisConnection("redis://:p%40ss@localhost:6380/2")).toMatchObject({ host: "localhost", port: 6380, password: "p@ss", db: 2 });
  });

  it("makes URL-safe slugs", () => {
    expect(slugify("Why Toys \"R\" Us Collapsed!")).toBe("why-toys-r-us-collapsed");
  });

  it("builds a timeline from the latest run per stage", () => {
    const now = Date.now();
    const run = (stage: string, status: string, attempt: number, t: number) =>
      ({ stage, status, attempt, createdAt: new Date(now + t) }) as never;
    const episode = { pipeline: "m0-demo", status: "running", currentStage: "test.b" } as never;
    const timeline = buildTimeline(episode, [run("test.a", "succeeded", 1, 0), run("test.b", "queued", 1, 1)]);
    expect(timeline.map((t) => [t.stage, t.status])).toEqual([
      ["test.a", "succeeded"],
      ["test.b", "queued"],
      ["test.c", "not_started"],
    ]);
  });
});
