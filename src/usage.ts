/**
 * Local OpenAI usage: typed results and aggregation for the OpenCode
 * session-stats endpoint (OpenCode-recorded usage and estimates, not
 * official billing and not provider remaining quota).
 *
 * The stats function is injected so callers (and tests) control transport;
 * this module never opens sockets, reads databases, or touches credentials.
 */
import type { SessionStatsInfo } from "@opencode/client";

/** One day in milliseconds. */
export const DAY_MS = 24 * 3600 * 1000;

/** Default look-back window for local stats, in days. */
export const DEFAULT_WINDOW_DAYS = 30;

/** Token counters as recorded by OpenCode. Each counter is independent. */
export interface TokenTotals {
  /** Recorded input tokens (shown separately; no claim about cache inclusion). */
  input: number;
  /** Recorded output tokens (shown separately; no claim about cache inclusion). */
  output: number;
  /** Recorded reasoning tokens. Not added into input/output totals. */
  reasoning: number;
  /** Recorded cache-read tokens. Not added into input/output totals. */
  cacheRead: number;
  /** Recorded cache-write tokens. Not added into input/output totals. */
  cacheWrite: number;
}

/**
 * Aggregated OpenAI usage recorded by OpenCode over the window.
 *
 * `hasData` distinguishes "no recorded usage" (false) from "recorded usage
 * that happens to total zero" (true). Callers must not present the former as
 * a $0.00 bill. The data is server-wide and may cover multiple credentials
 * and auth methods; it must never be presented as attributable to a specific
 * API key, billing account, subscription balance, or the current workspace
 * unless the scope is independently known.
 */
export interface LocalOpenAIUsage {
  readonly providerID: "openai";
  /** Number of distinct OpenAI model rows recorded in the window. */
  readonly modelCount: number;
  /** Numeric USD estimate (OpenCode estimate, not official billing). */
  readonly costUSD: number;
  readonly tokens: TokenTotals;
  readonly hasData: boolean;
  readonly range: { from: number; to: number };
}

/** Result of fetching local usage: either data or a transport error. */
export type LocalUsageResult =
  | { readonly ok: true; readonly data: LocalOpenAIUsage }
  | { readonly ok: false; readonly reason: "error"; readonly error: unknown };

/**
 * Injected stats transport. Matches the OpenCode client call:
 * `client.experimental.session.stats({from, to, tools: "none"}, {signal})`
 * which resolves to `SessionStatsInfo` directly (not wrapped in `.data`).
 */
export type StatsFn = (
  input: { from: number; to: number; tools: "none" },
  options: { signal?: AbortSignal },
) => Promise<SessionStatsInfo>;

/** Dependencies for {@link fetchLocalOpenAIUsage}. */
export interface LocalUsageDeps {
  /** The session-stats transport (injected; see {@link StatsFn}). */
  stats: StatsFn;
  /** Clock returning epoch ms. Defaults to `Date.now`. */
  now?: () => number;
  /** Look-back window in days. Defaults to {@link DEFAULT_WINDOW_DAYS}. */
  windowDays?: number;
}

/**
 * Coerce a recorded counter into a safe number. Malformed input (non-number,
 * non-finite, or negative) contributes 0 instead of fabricating data; valid
 * zero is preserved as zero.
 */
function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * Aggregate the OpenAI rows of a `SessionStatsInfo` snapshot.
 *
 * Rules:
 * - Only `models` entries with `model.providerID === "openai"` are summed.
 * - `cost` is a numeric USD estimate; input/output are shown separately and
 *   reasoning/cache counters are kept apart (never folded into totals).
 * - Valid zero values are preserved; missing or non-finite values contribute
 *   0 instead of fabricating data.
 * - An empty OpenAI row set means "no recorded usage" (`hasData: false`).
 */
export function aggregateLocalOpenAI(
  stats: SessionStatsInfo,
  now: number,
  windowDays: number = DEFAULT_WINDOW_DAYS,
): LocalOpenAIUsage {
  const from = now - windowDays * DAY_MS;
  const to = now;
  const rows = Array.isArray(stats?.models) ? stats.models : [];

  let modelCount = 0;
  let costUSD = 0;
  const tokens: TokenTotals = {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
  };

  for (const row of rows) {
    if (!row || row.model?.providerID !== "openai") continue;
    modelCount += 1;
    costUSD += finite(row.cost);
    const t = row.tokens;
    if (t) {
      tokens.input += finite(t.input);
      tokens.output += finite(t.output);
      tokens.reasoning += finite(t.reasoning);
      tokens.cacheRead += finite(t.cache?.read);
      tokens.cacheWrite += finite(t.cache?.write);
    }
  }

  return {
    providerID: "openai",
    modelCount,
    costUSD,
    tokens,
    hasData: modelCount > 0,
    range: { from, to },
  };
}

/**
 * Fetch and aggregate local OpenAI usage over the window.
 *
 * Transport errors (including aborts) are returned as `{ok:false}` so the
 * caller can distinguish "no data" from "the read failed".
 */
export async function fetchLocalOpenAIUsage(
  deps: LocalUsageDeps,
  options?: { signal?: AbortSignal },
): Promise<LocalUsageResult> {
  const now = (deps.now ?? Date.now)();
  const windowDays = deps.windowDays ?? DEFAULT_WINDOW_DAYS;
  const from = now - windowDays * DAY_MS;
  const to = now;
  try {
    const stats = await deps.stats({ from, to, tools: "none" }, { signal: options?.signal });
    return { ok: true, data: aggregateLocalOpenAI(stats, now, windowDays) };
  } catch (error) {
    return { ok: false, reason: "error", error };
  }
}
