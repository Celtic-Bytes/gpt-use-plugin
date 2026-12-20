import { it, expect } from "vitest";
import type {
  CodexQuotaReason,
  CodexQuotaResult,
  CodexQuotaSnapshot,
  CodexQuotaWindow,
} from "../src/codex.ts";
import {
  advanceQuotaState,
  filterUnexpiredWindows,
  initialQuotaTrackerState,
  isTransientQuotaFailure,
  quotaEventFromResult,
  renderQuotaDisplay,
  type QuotaReadEvent,
  type QuotaTrackerState,
} from "../src/quota-state.ts";

const NOW = 1_750_000_000_000;
const ACCOUNT = "acct_123";
const OTHER_ACCOUNT = "acct_456";
/** Unix seconds of a reset one hour after NOW. */
const FUTURE_RESET = Math.floor(NOW / 1000) + 3600;
/** Unix seconds of a reset one minute before NOW. */
const PAST_RESET = Math.floor(NOW / 1000) - 60;

function window(overrides: Partial<CodexQuotaWindow> = {}): CodexQuotaWindow {
  return {
    limitId: "main",
    role: "primary",
    usedPercent: 42.5,
    windowDurationMins: 300,
    resetsAt: FUTURE_RESET,
    ...overrides,
  };
}

function snapshot(overrides: Partial<CodexQuotaSnapshot> = {}): CodexQuotaSnapshot {
  return { label: "ChatGPT account", windows: [window()], retrievedAt: NOW, ...overrides };
}

function failEvent(reason: CodexQuotaReason, account?: string): QuotaReadEvent {
  return { kind: "fail", reason, account };
}

/** State after a success (the retention precondition). */
function afterSuccess(snap = snapshot()): QuotaTrackerState {
  return advanceQuotaState(initialQuotaTrackerState, {
    kind: "ok",
    snapshot: snap,
    account: ACCOUNT,
  });
}

// ---- isTransientQuotaFailure -------------------------------------------------

it("isTransientQuotaFailure: network, timeout, 429 and 5xx are transient", () => {
  for (const reason of ["network-error", "timeout", "rate-limited", "server-error"] as const) {
    expect(isTransientQuotaFailure(reason)).toBe(true);
  }
});

it("isTransientQuotaFailure: every other reason is immediate", () => {
  const immediate: CodexQuotaReason[] = [
    "disabled",
    "no-compatible-credential",
    "no-openai-login",
    "api-key-only",
    "incompatible-oauth",
    "credential-lookup-failed",
    "auth-failed",
    "access-denied",
    "http-error",
    "invalid-response",
    "malformed-payload",
    "no-quota-data",
  ];
  for (const reason of immediate) expect(isTransientQuotaFailure(reason)).toBe(false);
});

// ---- filterUnexpiredWindows ---------------------------------------------------

it("filterUnexpiredWindows: keeps unknown-reset and future-reset windows", () => {
  const windows = [
    window({ role: "primary", resetsAt: FUTURE_RESET }),
    window({ role: "secondary", resetsAt: undefined }),
  ];
  expect(filterUnexpiredWindows(windows, NOW)).toEqual(windows);
});

it("filterUnexpiredWindows: drops windows at or after their reset", () => {
  const atReset = window({ resetsAt: FUTURE_RESET });
  // Exactly AT the reset and after it are both expired ("at/after").
  expect(filterUnexpiredWindows([atReset], FUTURE_RESET * 1000)).toEqual([]);
  expect(filterUnexpiredWindows([atReset], FUTURE_RESET * 1000 + 1)).toEqual([]);
  expect(filterUnexpiredWindows([window({ resetsAt: PAST_RESET })], NOW)).toEqual([]);
});

it("filterUnexpiredWindows: mixed windows keep only the unexpired ones", () => {
  const kept = window({ role: "primary", resetsAt: FUTURE_RESET });
  const dropped = window({ role: "secondary", resetsAt: PAST_RESET });
  expect(filterUnexpiredWindows([dropped, kept], NOW)).toEqual([kept]);
});

it("filterUnexpiredWindows: a real 0% remaining is never dropped by age", () => {
  const exhausted = window({ usedPercent: 100, resetsAt: FUTURE_RESET });
  // 30 minutes on: the reset is still ahead, so the exhausted window stays.
  const kept = filterUnexpiredWindows([exhausted], NOW + 30 * 60_000);
  expect(kept).toEqual([exhausted]);
  expect(kept[0].usedPercent).toBe(100); // preserved, never coerced to unknown
});

// ---- quotaEventFromResult -----------------------------------------------------

it("quotaEventFromResult: maps settled results and passes the account through", () => {
  const snap = snapshot();
  const okResult: CodexQuotaResult = { ok: true, data: snap };
  expect(quotaEventFromResult(okResult, ACCOUNT)).toEqual({
    kind: "ok",
    snapshot: snap,
    account: ACCOUNT,
  });
  const failResult: CodexQuotaResult = { ok: false, reason: "timeout" };
  expect(quotaEventFromResult(failResult)).toEqual({
    kind: "fail",
    reason: "timeout",
    account: undefined,
  });
});

// ---- renderQuotaDisplay: initial state ----------------------------------------

it("renderQuotaDisplay: no read settled yet renders nothing", () => {
  expect(renderQuotaDisplay(initialQuotaTrackerState, NOW)).toBe(undefined);
});

// ---- advanceQuotaState: the retention policy ----------------------------------

it("policy: a failure without a prior success shows the immediate reason", () => {
  const state = advanceQuotaState(initialQuotaTrackerState, failEvent("network-error", ACCOUNT));
  expect(state.snapshot).toBe(undefined);
  expect(renderQuotaDisplay(state, NOW)).toEqual({
    kind: "unavailable",
    reason: "network-error",
  });
});

it("policy: a success renders fresh and retains the snapshot", () => {
  const state = afterSuccess();
  expect(state.transientFailures).toBe(0);
  const display = renderQuotaDisplay(state, NOW);
  expect(display).toEqual({ kind: "fresh", snapshot: snapshot() });
});

it("policy: first and second consecutive transient failures stay stale with the warning", () => {
  const snap = snapshot();
  let state = afterSuccess(snap);
  state = advanceQuotaState(state, failEvent("network-error", ACCOUNT));
  expect(state.transientFailures).toBe(1);
  expect(renderQuotaDisplay(state, NOW)).toEqual({
    kind: "stale",
    snapshot: { ...snap, windows: snap.windows },
    reason: "network-error",
  });
  // The ORIGINAL retrievedAt is retained (age is computed from it).
  const display = renderQuotaDisplay(state, NOW);
  expect(display?.kind === "stale" && display.snapshot.retrievedAt).toBe(NOW);

  state = advanceQuotaState(state, failEvent("timeout", ACCOUNT));
  expect(state.transientFailures).toBe(2);
  expect(renderQuotaDisplay(state, NOW)?.kind).toBe("stale");

  // 429 and 5xx are transient too.
  for (const reason of ["rate-limited", "server-error"] as const) {
    const s = advanceQuotaState(afterSuccess(), failEvent(reason, ACCOUNT));
    expect(renderQuotaDisplay(s, NOW)?.kind).toBe("stale");
  }
});

it("policy: the third consecutive transient failure shows the immediate reason and drops the snapshot", () => {
  let state = afterSuccess();
  state = advanceQuotaState(state, failEvent("network-error", ACCOUNT));
  state = advanceQuotaState(state, failEvent("network-error", ACCOUNT));
  state = advanceQuotaState(state, failEvent("server-error", ACCOUNT));
  expect(state.snapshot).toBe(undefined);
  expect(state.transientFailures).toBe(0);
  expect(renderQuotaDisplay(state, NOW)).toEqual({
    kind: "unavailable",
    reason: "server-error",
  });
});

it("policy: a successful refresh resets the failure count", () => {
  // Two transient failures, then a success, then one more: still stale
  // (the count restarted at 1 instead of continuing at 3).
  let state = afterSuccess();
  state = advanceQuotaState(state, failEvent("network-error", ACCOUNT));
  state = advanceQuotaState(state, failEvent("network-error", ACCOUNT));
  expect(state.transientFailures).toBe(2);
  state = advanceQuotaState(state, { kind: "ok", snapshot: snapshot(), account: ACCOUNT });
  expect(state.transientFailures).toBe(0);
  state = advanceQuotaState(state, failEvent("network-error", ACCOUNT));
  expect(state.transientFailures).toBe(1);
  expect(renderQuotaDisplay(state, NOW)?.kind).toBe("stale");
});

it("policy: a failure of a different account never retains or shows the old snapshot", () => {
  let state = afterSuccess();
  state = advanceQuotaState(state, failEvent("network-error", OTHER_ACCOUNT));
  expect(state.snapshot).toBe(undefined);
  expect(renderQuotaDisplay(state, NOW)).toEqual({
    kind: "unavailable",
    reason: "network-error",
  });
  // And the old account cannot resume retention afterwards.
  state = advanceQuotaState(state, failEvent("network-error", ACCOUNT));
  expect(renderQuotaDisplay(state, NOW)?.kind).toBe("unavailable");
});

it("policy: an unknown account identity never retains the snapshot", () => {
  let state = afterSuccess();
  state = advanceQuotaState(state, failEvent("network-error")); // account not confirmed
  expect(state.snapshot).toBe(undefined);
  expect(renderQuotaDisplay(state, NOW)).toEqual({
    kind: "unavailable",
    reason: "network-error",
  });
});

it("policy: a retained snapshot without a confirmed account is fail-closed", () => {
  // A success that announced no account, then a transient failure of a
  // known account: the identity of the retained data is unconfirmed.
  let state = advanceQuotaState(initialQuotaTrackerState, {
    kind: "ok",
    snapshot: snapshot(),
  });
  expect(renderQuotaDisplay(state, NOW)?.kind).toBe("fresh");
  state = advanceQuotaState(state, failEvent("network-error", ACCOUNT));
  expect(state.snapshot).toBe(undefined);
  expect(renderQuotaDisplay(state, NOW)?.kind).toBe("unavailable");
});

it("policy: non-transient failures show the immediate reason even for the same account", () => {
  const immediate: CodexQuotaReason[] = [
    "auth-failed",
    "access-denied",
    "credential-lookup-failed",
    "no-openai-login",
    "api-key-only",
    "incompatible-oauth",
    "http-error",
    "invalid-response",
    "malformed-payload",
    "no-quota-data",
    "disabled",
  ];
  for (const reason of immediate) {
    let state = afterSuccess();
    state = advanceQuotaState(state, failEvent(reason, ACCOUNT));
    expect(state.snapshot).toBe(undefined);
    expect(renderQuotaDisplay(state, NOW)).toEqual({ kind: "unavailable", reason });
  }
});

// ---- stale rendering: reset expiry and age ------------------------------------

it("stale: a window that resets while the warning shows disappears at the boundary", () => {
  let state = afterSuccess();
  state = advanceQuotaState(state, failEvent("network-error", ACCOUNT));
  // Just before the reset: still stale.
  expect(renderQuotaDisplay(state, FUTURE_RESET * 1000 - 1)?.kind).toBe("stale");
  // Exactly at and after the reset: expired stale data is never shown.
  expect(renderQuotaDisplay(state, FUTURE_RESET * 1000)?.kind).toBe("unavailable");
  expect(renderQuotaDisplay(state, FUTURE_RESET * 1000 + 1)?.kind).toBe("unavailable");
});

it("stale: only the expired windows are dropped, the rest stay visible", () => {
  const snap = snapshot({
    windows: [
      window({ role: "primary", resetsAt: FUTURE_RESET }),
      window({ role: "secondary", resetsAt: PAST_RESET }),
    ],
  });
  let state = afterSuccess(snap);
  state = advanceQuotaState(state, failEvent("timeout", ACCOUNT));
  const display = renderQuotaDisplay(state, NOW);
  expect(display?.kind).toBe("stale");
  if (display?.kind !== "stale") throw new Error("unreachable");
  expect(display.snapshot.windows).toHaveLength(1);
  expect(display.snapshot.windows[0].role).toBe("primary");
  // The original snapshot is untouched (purity).
  expect(snap.windows).toHaveLength(2);
});

it("stale: stale with every window expired renders the reason", () => {
  const snap = snapshot({ windows: [window({ resetsAt: PAST_RESET })] });
  let state = afterSuccess(snap);
  state = advanceQuotaState(state, failEvent("network-error", ACCOUNT));
  expect(renderQuotaDisplay(state, NOW)).toEqual({
    kind: "unavailable",
    reason: "network-error",
  });
});

it("stale: age alone never drops a retained snapshot (no generic cutoff)", () => {
  // Retrieved 24h ago, reset still an hour away: age decides nothing.
  const old = snapshot({
    retrievedAt: NOW - 24 * 3600_000,
    windows: [window({ resetsAt: FUTURE_RESET })],
  });
  let state = afterSuccess(old);
  state = advanceQuotaState(state, failEvent("network-error", ACCOUNT));
  const display = renderQuotaDisplay(state, NOW);
  expect(display?.kind).toBe("stale");
  if (display?.kind !== "stale") throw new Error("unreachable");
  expect(display.snapshot.retrievedAt).toBe(NOW - 24 * 3600_000); // original age
});

it("stale: a real 0% remaining survives the stale rendering untouched", () => {
  const snap = snapshot({ windows: [window({ usedPercent: 100, resetsAt: FUTURE_RESET })] });
  let state = afterSuccess(snap);
  state = advanceQuotaState(state, failEvent("network-error", ACCOUNT));
  const display = renderQuotaDisplay(state, NOW);
  expect(display?.kind).toBe("stale");
  if (display?.kind !== "stale") throw new Error("unreachable");
  expect(display.snapshot.windows[0].usedPercent).toBe(100);
});

// ---- purity and privacy --------------------------------------------------------

it("purity: the fold and the render never mutate the input state or snapshot", () => {
  const snap = snapshot();
  const state: QuotaTrackerState = {
    snapshot: snap,
    account: ACCOUNT,
    transientFailures: 0,
    lastFailure: undefined,
  };
  const next = advanceQuotaState(state, failEvent("network-error", ACCOUNT));
  expect(state.transientFailures).toBe(0);
  expect(state.lastFailure).toBe(undefined);
  expect(state.snapshot).toBe(snap);
  const display = renderQuotaDisplay(next, NOW);
  expect(snap.windows).toHaveLength(1);
  expect(snap.retrievedAt).toBe(NOW);
  expect(display?.kind === "stale" && display.snapshot.retrievedAt).toBe(NOW);
});

it("privacy: no account identity ever appears in rendered data", () => {
  let state = afterSuccess();
  state = advanceQuotaState(state, failEvent("network-error", ACCOUNT));
  const display = renderQuotaDisplay(state, NOW);
  expect(display?.kind).toBe("stale");
  expect(JSON.stringify(display)).not.toContain(ACCOUNT);
  expect(JSON.stringify(display)).not.toContain(OTHER_ACCOUNT);
});
