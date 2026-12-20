/**
 * Pure quota-state transitions for the TUI: fold each settled quota read
 * into a small tracker state and project it to what the surfaces render.
 * No I/O, no Solid, no clock access of its own (`nowMs` is injected).
 *
 * Policy (binding):
 * - A successful read always replaces everything (snapshot, account,
 *   failure count, last failure) and resets the count.
 * - The last usable snapshot is retained — with its ORIGINAL retrievedAt —
 *   and rendered as stale alongside the failure warning ONLY across the
 *   first and second consecutive TRANSIENT failures (network, timeout,
 *   429, 5xx) of the SAME confirmed account. There is no generic age
 *   cutoff: age alone never decides, only the reported reset does.
 * - The third consecutive transient failure, an unknown or different
 *   account identity, any non-transient failure, and any failure without a
 *   prior success all render the failure reason immediately; the retention
 *   chain is cleared (a snapshot of another or an unconfirmed account must
 *   never be shown).
 * - Stale windows whose reset has passed (now >= resetsAt, unix seconds)
 *   are never rendered — not even between retries; when no window of the
 *   retained snapshot is unexpired anymore, the reason renders instead.
 * - A real 0% remaining (100% used) passes through untouched, never
 *   coerced to unknown.
 * - The account id is comparison-only tracker state: it never appears in
 *   any rendered output ({@link QuotaDisplay}), results, or logs.
 */
import type {
  CodexQuotaReason,
  CodexQuotaResult,
  CodexQuotaSnapshot,
  CodexQuotaWindow,
} from "./codex.ts";

/**
 * Transient failure reasons: network-level or service-side conditions that
 * may clear on a retry (transport failure, deadline, 429, 5xx). Everything
 * else (configuration, credential states, auth/permission, response-shape
 * guards, other HTTP errors) is treated as immediate.
 */
export function isTransientQuotaFailure(reason: CodexQuotaReason): boolean {
  switch (reason) {
    case "network-error":
    case "timeout":
    case "rate-limited":
    case "server-error":
      return true;
    default:
      return false;
  }
}

/**
 * Drop windows whose reset has passed: a window is expired when its
 * `resetsAt` (unix seconds) is at or before `nowMs`. Windows without a
 * reported reset never expire (there is no factual expiry to apply), and
 * a real 0% remaining is never dropped by age — only by its reset.
 */
export function filterUnexpiredWindows(
  windows: readonly CodexQuotaWindow[],
  nowMs: number,
): CodexQuotaWindow[] {
  return windows.filter((w) => w.resetsAt === undefined || w.resetsAt * 1000 > nowMs);
}

/**
 * Tracker state. `account` is comparison-only internal state (the account
 * of the retained snapshot, confirmed by the read that produced it): it
 * must never be read into rendered data, results, or logs.
 */
export interface QuotaTrackerState {
  /** The last usable snapshot (original retrievedAt); undefined until the
   * first success or after the retention chain is cleared. */
  readonly snapshot: CodexQuotaSnapshot | undefined;
  /** Confirmed account of the retained snapshot; undefined = unconfirmed. */
  readonly account: string | undefined;
  /** Consecutive transient failures since the last success. */
  readonly transientFailures: number;
  /** The most recent failure reason (for renders between reads); cleared
   * by a success. */
  readonly lastFailure: CodexQuotaReason | undefined;
}

/** State before any read has settled (no snapshot, no failure). */
export const initialQuotaTrackerState: QuotaTrackerState = {
  snapshot: undefined,
  account: undefined,
  transientFailures: 0,
  lastFailure: undefined,
};

/**
 * One settled quota read to fold into the tracker. `account` is the account
 * confirmed by THIS read (announced by the adapter's account-selection seam
 * before its request); undefined when the read never got that far (no
 * credential seam failure, credential lookup failure, or no compatible
 * credential).
 */
export type QuotaReadEvent =
  | { readonly kind: "ok"; readonly snapshot: CodexQuotaSnapshot; readonly account?: string }
  | { readonly kind: "fail"; readonly reason: CodexQuotaReason; readonly account?: string };

/** Build the event for a settled {@link CodexQuotaResult}. */
export function quotaEventFromResult(result: CodexQuotaResult, account?: string): QuotaReadEvent {
  return result.ok
    ? { kind: "ok", snapshot: result.data, account }
    : { kind: "fail", reason: result.reason, account };
}

/**
 * Pure fold: apply one settled read to the state. Success resets the chain;
 * a transient failure of the same confirmed account extends it up to two
 * consecutive failures; anything else (third transient failure, unknown or
 * different identity, non-transient reason, no prior success) clears the
 * chain so the reason renders immediately.
 */
export function advanceQuotaState(
  state: QuotaTrackerState,
  event: QuotaReadEvent,
): QuotaTrackerState {
  if (event.kind === "ok") {
    return {
      snapshot: event.snapshot,
      account: event.account,
      transientFailures: 0,
      lastFailure: undefined,
    };
  }
  const sameAccount =
    state.snapshot !== undefined &&
    event.account !== undefined &&
    state.account !== undefined &&
    state.account === event.account;
  if (isTransientQuotaFailure(event.reason) && sameAccount && state.transientFailures + 1 <= 2) {
    // First or second consecutive transient failure of the same confirmed
    // account: retain the snapshot (original retrievedAt) with the warning.
    return {
      snapshot: state.snapshot,
      account: state.account,
      transientFailures: state.transientFailures + 1,
      lastFailure: event.reason,
    };
  }
  // Third consecutive transient failure, unknown/different identity,
  // non-transient failure, or no prior success: immediate reason, chain
  // cleared (restart counting from zero).
  return {
    snapshot: undefined,
    account: undefined,
    transientFailures: 0,
    lastFailure: event.reason,
  };
}

/**
 * What the surfaces render now: fresh data, stale retained data with its
 * failure warning, or the failure reason alone. Carries no account
 * identity. `undefined` means no read has settled yet (the caller renders
 * its own "not read yet" state).
 */
export type QuotaDisplay =
  | { readonly kind: "fresh"; readonly snapshot: CodexQuotaSnapshot }
  | {
      readonly kind: "stale";
      /** The retained snapshot: ORIGINAL retrievedAt, reset-expired windows
       * already filtered out for `nowMs`. */
      readonly snapshot: CodexQuotaSnapshot;
      /** The transient failure that triggered the retention (the warning). */
      readonly reason: CodexQuotaReason;
    }
  | { readonly kind: "unavailable"; readonly reason: CodexQuotaReason };

/**
 * Pure projection of the state for the surfaces at `nowMs`. Fresh data is
 * shown verbatim (a passed reset stays factual there); retained stale data
 * is filtered by the reset boundary at render time, so a window that resets
 * while a failure warning is showing disappears from the stale rendering
 * (and the reason takes over when none is left). No generic age cutoff.
 */
export function renderQuotaDisplay(
  state: QuotaTrackerState,
  nowMs: number,
): QuotaDisplay | undefined {
  const { snapshot, lastFailure } = state;
  if (snapshot === undefined) {
    return lastFailure !== undefined ? { kind: "unavailable", reason: lastFailure } : undefined;
  }
  if (lastFailure === undefined) {
    return { kind: "fresh", snapshot };
  }
  const windows = filterUnexpiredWindows(snapshot.windows, nowMs);
  if (windows.length === 0) return { kind: "unavailable", reason: lastFailure };
  return { kind: "stale", snapshot: { ...snapshot, windows }, reason: lastFailure };
}
