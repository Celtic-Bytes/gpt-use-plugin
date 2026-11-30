import { it, expect } from "vitest";
import type { SessionStatsInfo } from "@opencode/client";
import {
  DAY_MS,
  DEFAULT_WINDOW_DAYS,
  aggregateLocalOpenAI,
  fetchLocalOpenAIUsage,
} from "../src/usage.ts";

const NOW = 1_750_000_000_000;

function statsWithModels(models: unknown[]): SessionStatsInfo {
  return {
    range: { from: NOW - 30 * DAY_MS, to: NOW },
    sessions: 1,
    subagents: 0,
    prompts: 1,
    steps: 1,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    cost: 0,
    tools: { none: 0 } as never,
    activeDays: 1,
    streak: 1,
    activity: [],
    models: models as never,
  };
}

it("aggregate: only openai provider rows are counted", () => {
  const stats = statsWithModels([
    {
      model: { id: "gpt-5", providerID: "openai" },
      steps: 1,
      tokens: { input: 100, output: 50, reasoning: 5, cache: { read: 10, write: 2 } },
      cost: 0.05,
    },
    {
      model: { id: "claude-x", providerID: "anthropic" },
      steps: 1,
      tokens: { input: 999, output: 999, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 9.99,
    },
    {
      model: { id: "local", providerID: "ollama" },
      steps: 1,
      tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0,
    },
  ]);
  const data = aggregateLocalOpenAI(stats, NOW);
  expect(data.hasData).toBe(true);
  expect(data.modelCount).toBe(1);
  expect(data.costUSD).toBe(0.05);
  expect(data.tokens).toEqual({
    input: 100,
    output: 50,
    reasoning: 5,
    cacheRead: 10,
    cacheWrite: 2,
  });
  expect(data.range).toEqual({ from: NOW - 30 * DAY_MS, to: NOW });
});

it("aggregate: valid zero is preserved as data, not dropped", () => {
  const stats = statsWithModels([
    {
      model: { id: "gpt-5", providerID: "openai" },
      steps: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0,
    },
  ]);
  const data = aggregateLocalOpenAI(stats, NOW);
  expect(data.hasData).toBe(true);
  expect(data.modelCount).toBe(1);
  expect(data.costUSD).toBe(0);
  expect(data.tokens.input).toBe(0);
});

it("aggregate: empty models means no recorded usage, not zero billing", () => {
  const data = aggregateLocalOpenAI(statsWithModels([]), NOW);
  expect(data.hasData).toBe(false);
  expect(data.modelCount).toBe(0);
  expect(data.costUSD).toBe(0);
});

it("aggregate: missing models array means no recorded usage", () => {
  const stats = statsWithModels([]);
  delete (stats as Record<string, unknown>).models;
  const data = aggregateLocalOpenAI(stats, NOW);
  expect(data.hasData).toBe(false);
});

it("aggregate: malformed and nonfinite values never fabricate data", () => {
  const stats = statsWithModels([
    {
      model: { id: "gpt-5", providerID: "openai" },
      steps: 1,
      tokens: {
        input: Number.NaN,
        output: Infinity,
        reasoning: -5,
        cache: { read: "x", write: null },
      },
      cost: Number.POSITIVE_INFINITY,
    },
    { model: { id: "gpt-6", providerID: "openai" }, steps: 1, tokens: undefined, cost: undefined },
    { model: null },
    "garbage",
  ]);
  const data = aggregateLocalOpenAI(stats, NOW);
  expect(data.hasData).toBe(true);
  expect(data.modelCount).toBe(2);
  expect(data.costUSD).toBe(0);
  expect(data.tokens).toEqual({ input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 });
});

it("aggregate: sums across multiple openai rows, cache kept separate", () => {
  const stats = statsWithModels([
    {
      model: { id: "gpt-5", providerID: "openai" },
      steps: 2,
      tokens: { input: 100, output: 20, reasoning: 7, cache: { read: 30, write: 4 } },
      cost: 0.1,
    },
    {
      model: { id: "gpt-5-mini", providerID: "openai" },
      steps: 3,
      tokens: { input: 50, output: 10, reasoning: 3, cache: { read: 15, write: 1 } },
      cost: 0.025,
    },
  ]);
  const data = aggregateLocalOpenAI(stats, NOW);
  expect(data.modelCount).toBe(2);
  expect(data.costUSD).toBe(0.125);
  // input/output are recorded values only; reasoning and cache are never folded in.
  expect(data.tokens.input).toBe(150);
  expect(data.tokens.output).toBe(30);
  expect(data.tokens.reasoning).toBe(10);
  expect(data.tokens.cacheRead).toBe(45);
  expect(data.tokens.cacheWrite).toBe(5);
});

it("aggregate: custom window shifts the range", () => {
  const data = aggregateLocalOpenAI(statsWithModels([]), NOW, 7);
  expect(data.range).toEqual({ from: NOW - 7 * DAY_MS, to: NOW });
});

it("fetchLocalOpenAIUsage: calls stats with the 30-day window and tools none", async () => {
  let seen: { input?: unknown; options?: { signal?: AbortSignal } } = {};
  const stats = async (
    input: { from: number; to: number; tools: "none" },
    options: { signal?: AbortSignal },
  ) => {
    seen = { input, options };
    return statsWithModels([
      {
        model: { id: "gpt-5", providerID: "openai" },
        steps: 1,
        tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
        cost: 0.01,
      },
    ]);
  };
  const controller = new AbortController();
  const result = await fetchLocalOpenAIUsage(
    { stats, now: () => NOW },
    { signal: controller.signal },
  );
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("unreachable");
  expect(result.data.hasData).toBe(true);
  expect(seen.input).toEqual({
    from: NOW - DEFAULT_WINDOW_DAYS * DAY_MS,
    to: NOW,
    tools: "none",
  });
  expect(seen.options?.signal).toBe(controller.signal);
});

it("fetchLocalOpenAIUsage: transport errors are reported, not swallowed as zero", async () => {
  const boom = new Error("connection refused");
  const result = await fetchLocalOpenAIUsage({
    stats: async () => {
      throw boom;
    },
    now: () => NOW,
  });
  expect(result).toEqual({ ok: false, reason: "error", error: boom });
});

it("fetchLocalOpenAIUsage: abort propagates as an error result", async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await fetchLocalOpenAIUsage(
    {
      stats: (_input, options) => {
        return new Promise((_resolve, reject) => {
          if (options.signal?.aborted) {
            reject(new Error("aborted"));
            return;
          }
          options.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        });
      },
      now: () => NOW,
    },
    { signal: controller.signal },
  );
  expect(result.ok).toBe(false);
});
