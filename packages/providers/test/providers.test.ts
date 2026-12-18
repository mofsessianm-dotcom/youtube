import { describe, expect, it } from "vitest";
import { FatalError } from "@tbbe/core";
import { MockLlmProvider, MockYouTubeProvider, RateLimiter, SecEdgarProvider, padCik, parseIsoDuration } from "../src/index";

describe("providers", () => {
  it("parses YouTube durations", () => {
    expect(parseIsoDuration("PT12M3S")).toBe(723);
    expect(parseIsoDuration("PT1H")).toBe(3600);
    expect(parseIsoDuration("P1DT1S")).toBe(86401);
    expect(parseIsoDuration("garbage")).toBeNull();
  });

  it("pads SEC CIKs to ten digits", () => {
    expect(padCik(320193)).toBe("0000320193");
    expect(padCik("CIK0000320193")).toBe("0000320193");
  });

  it("refuses an SEC user agent without a contact email", () => {
    expect(() => new SecEdgarProvider("my tool")).toThrow(FatalError);
    expect(() => new SecEdgarProvider("TBBE research jane@example.com")).not.toThrow();
  });

  it("spaces out rate-limited calls", async () => {
    const limiter = new RateLimiter(20);
    const start = Date.now();
    for (let i = 0; i < 4; i++) await limiter.wait();
    expect(Date.now() - start).toBeGreaterThanOrEqual(140);
  });

  it("gives deterministic mock data and records LLM calls", async () => {
    const youtube = new MockYouTubeProvider();
    const a = await youtube.searchVideos("toys r us collapse", 5);
    const b = await youtube.searchVideos("toys r us collapse", 5);
    expect(a).toEqual(b);
    expect(a.quota).toEqual({ searchCalls: 1, units: 0 });

    const llm = new MockLlmProvider().on("topic.discover", () => '{"ok":true}');
    const res = await llm.complete({ model: "claude-sonnet-5-5", purpose: "topic.discover", messages: [{ role: "user", content: "hi" }] });
    expect(res.text).toBe('{"ok":true}');
    expect(llm.calls).toHaveLength(1);
  });
});
