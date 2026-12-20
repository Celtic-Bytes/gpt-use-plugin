import { it, expect, vi } from "vitest";
import type { CredentialEntry } from "@opencode/client";
import {
  DEFAULT_DEADLINE_MS,
  MAX_RESPONSE_BYTES,
  USAGE_ENDPOINT,
  USER_AGENT,
  parseUsagePayload,
  readCodexQuota,
  resolveQuotaCredential,
  scanQuotaCredentials,
  type CodexQuotaReadOptions,
  type CodexQuotaResult,
} from "../src/codex.ts";

const NOW = 1_750_000_000_000;
const ACCESS_TOKEN = "access-token-secret-do-not-leak";
const ACCOUNT_ID = "acct_123";

type OAuthValue = Extract<CredentialEntry["value"], { type: "oauth" }>;

/** Build the default OAuth value (test-only; the branded IDs are plain strings). */
function oauthValue(overrides: Partial<OAuthValue> = {}): OAuthValue {
  return {
    type: "oauth",
    methodID: "chatgpt-browser" as never,
    refresh: "refresh-token-secret-do-not-leak",
    access: ACCESS_TOKEN,
    expires: NOW + 3_600_000,
    metadata: { accountID: ACCOUNT_ID },
    ...overrides,
  };
}

/** Build a stored-credential entry (test-only; the branded IDs are plain strings). */
function entry(
  overrides: {
    integrationID?: string;
    active?: boolean;
    value?: CredentialEntry["value"];
  } = {},
): CredentialEntry {
  return {
    id: "cred_test" as never,
    integrationID: (overrides.integrationID ?? "openai") as never,
    label: "OpenAI",
    active: overrides.active ?? true,
    value: overrides.value ?? oauthValue(),
  };
}

/** Window payload shorthand (wham/usage shape). */
function win(used_percent: unknown, limit_window_seconds: unknown, reset_at: unknown): unknown {
  return { used_percent, limit_window_seconds, reset_at };
}

/** Scripted fake fetch that records every call (test-only; never a real request). */
function fakeFetch(
  responder: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fn = (async (url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    return responder(url, init);
  }) as unknown as typeof fetch;
  return { fn, calls };
}

function json(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...extraHeaders },
  });
}

function read(options: Partial<CodexQuotaReadOptions> = {}): Promise<CodexQuotaResult> {
  return readCodexQuota({ enabled: true, now: () => NOW, ...options });
}

// ---- resolveQuotaCredential (pure) ----------------------------------------

it("resolveQuotaCredential: empty list yields no credential", () => {
  expect(resolveQuotaCredential([])).toBe(undefined);
});

it("resolveQuotaCredential: only openai oauth entries with a usable accountID qualify", () => {
  const list = [
    entry({ integrationID: "anthropic" }),
    entry({ value: { type: "key" as const, key: "sk-x" } }),
    entry({ value: oauthValue({ metadata: undefined }) }),
    entry({ value: oauthValue({ metadata: { accountID: 42 } }) }),
    entry({ value: oauthValue({ metadata: { accountID: "   " } }) }),
    entry({ value: oauthValue({ access: "" }) }),
  ];
  expect(resolveQuotaCredential(list)).toBe(undefined);
});

it("resolveQuotaCredential: active credential is preferred", () => {
  const inactive = entry({ active: false, value: oauthValue({ access: "other" }) });
  const found = resolveQuotaCredential([inactive, entry({ active: true })]);
  expect(found).toEqual({ access: ACCESS_TOKEN, accountID: ACCOUNT_ID });
});

it("resolveQuotaCredential: a stored non-active credential still works", () => {
  const found = resolveQuotaCredential([entry({ active: false })]);
  expect(found).toEqual({ access: ACCESS_TOKEN, accountID: ACCOUNT_ID });
});

it("resolveQuotaCredential: accountID is trimmed, never leaked with padding", () => {
  const c = entry({ value: oauthValue({ metadata: { accountID: ` ${ACCOUNT_ID} ` } }) });
  expect(resolveQuotaCredential([c])).toEqual({ access: ACCESS_TOKEN, accountID: ACCOUNT_ID });
});

// ---- scanQuotaCredentials (pure) --------------------------------------------
//
// Same selection as resolveQuotaCredential (active compatible first, then
// the first compatible), plus the factual classification of an unusable
// stored state.

it("scanQuotaCredentials: resolves the active compatible credential", () => {
  const inactive = entry({ active: false, value: oauthValue({ access: "other" }) });
  const scan = scanQuotaCredentials([inactive, entry({ active: true })]);
  expect(scan).toEqual({
    kind: "resolved",
    credential: { access: ACCESS_TOKEN, accountID: ACCOUNT_ID },
  });
});

it("scanQuotaCredentials: an empty list is no-openai-login", () => {
  expect(scanQuotaCredentials([])).toEqual({ kind: "no-openai-login" });
});

it("scanQuotaCredentials: only foreign integrations are no-openai-login", () => {
  const scan = scanQuotaCredentials([
    entry({ integrationID: "anthropic" }),
    entry({ integrationID: "google" }),
  ]);
  expect(scan).toEqual({ kind: "no-openai-login" });
});

it("scanQuotaCredentials: openai API-key entries only are api-key-only", () => {
  const scan = scanQuotaCredentials([entry({ value: { type: "key" as const, key: "sk-x" } })]);
  expect(scan).toEqual({ kind: "api-key-only" });
});

it("scanQuotaCredentials: unusable oauth entries are incompatible-oauth", () => {
  const scans = [
    scanQuotaCredentials([entry({ value: oauthValue({ metadata: undefined }) })]),
    scanQuotaCredentials([entry({ value: oauthValue({ metadata: { accountID: 42 } }) })]),
    scanQuotaCredentials([entry({ value: oauthValue({ metadata: { accountID: "   " } }) })]),
    scanQuotaCredentials([entry({ value: oauthValue({ access: "" }) })]),
  ];
  for (const scan of scans) expect(scan).toEqual({ kind: "incompatible-oauth" });
});

it("scanQuotaCredentials: incompatible oauth is prioritized over api-key-only", () => {
  const scan = scanQuotaCredentials([
    entry({ value: { type: "key" as const, key: "sk-x" } }),
    entry({ value: oauthValue({ metadata: undefined }) }),
  ]);
  expect(scan).toEqual({ kind: "incompatible-oauth" });
});

it("scanQuotaCredentials: openai entries in no known compatible form stay no-compatible-credential", () => {
  const scan = scanQuotaCredentials([
    entry({ value: { type: "external" as const, methodID: "ext" as never } }),
  ]);
  expect(scan).toEqual({ kind: "no-compatible-credential" });
});

// ---- parseUsagePayload (pure) ---------------------------------------------

it("parseUsagePayload: two-window payload maps both windows by duration", () => {
  const out = parseUsagePayload({
    plan_type: "plus",
    rate_limit: {
      allowed: true,
      primary_window: win(42.5, 18000, 1_750_000_900),
      secondary_window: win(12, 604800, 1_750_600_000),
    },
  });
  expect(out.length).toBe(2);
  expect(out[0]).toEqual({
    limitId: "main",
    role: "primary",
    usedPercent: 42.5,
    windowDurationMins: 300,
    resetsAt: 1_750_000_900,
  });
  expect(out[1]).toEqual({
    limitId: "main",
    role: "secondary",
    usedPercent: 12,
    windowDurationMins: 10080,
    resetsAt: 1_750_600_000,
  });
});

it("parseUsagePayload: single-window plan (secondary null) yields one window", () => {
  const out = parseUsagePayload({
    rate_limit: {
      allowed: true,
      primary_window: win(9, 604800, 1_750_000_500),
      secondary_window: null,
    },
  });
  expect(out.length).toBe(1);
  expect(out[0].role).toBe("primary");
  expect(out[0].windowDurationMins).toBe(10080);
});

it("parseUsagePayload: a 30-day window is classified by its duration", () => {
  const out = parseUsagePayload({
    rate_limit: { primary_window: win(1, 2592000, 1_750_000_000), secondary_window: null },
  });
  expect(out[0].windowDurationMins).toBe(43200);
});

it("parseUsagePayload: window position never identifies the period", () => {
  // Team-style shape: the PRIMARY slot holds the weekly window.
  const out = parseUsagePayload({
    rate_limit: { primary_window: win(9, 604800, 1_750_000_500), secondary_window: null },
  });
  expect(out[0].role).toBe("primary");
  expect(out[0].windowDurationMins).toBe(10080);
});

it("parseUsagePayload: used_percent is clamped into [0, 100]", () => {
  const over = parseUsagePayload({ rate_limit: { primary_window: win(120, 18000, 1) } });
  const under = parseUsagePayload({ rate_limit: { primary_window: win(-5, 18000, 1) } });
  expect(over[0].usedPercent).toBe(100);
  expect(under[0].usedPercent).toBe(0);
});

it("parseUsagePayload: missing or non-numeric fields stay unknown, never coerced", () => {
  const out = parseUsagePayload({
    rate_limit: { primary_window: win(null, null, null), secondary_window: win("x", -1, "soon") },
  });
  expect(out.length).toBe(2);
  expect(out[0].usedPercent).toBe(null);
  expect(out[0].windowDurationMins).toBe(undefined);
  expect(out[0].resetsAt).toBe(undefined);
  expect(out[1].usedPercent).toBe(null);
  expect(out[1].windowDurationMins).toBe(undefined);
  expect(out[1].resetsAt).toBe(undefined);
});

it("parseUsagePayload: model-specific caps and code-review limits are not surfaced", () => {
  const out = parseUsagePayload({
    rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null },
    additional_rate_limits: [
      { id: "spark", title: "Spark 5-hour", primary_window: win(50, 18000, 2) },
    ],
    code_review_rate_limit: { primary_window: win(30, 18000, 3) },
  });
  expect(out.length).toBe(1);
});

it("parseUsagePayload: no recognizable window yields an empty list", () => {
  expect(parseUsagePayload(null)).toEqual([]);
  expect(parseUsagePayload("x")).toEqual([]);
  expect(parseUsagePayload({})).toEqual([]);
  expect(parseUsagePayload({ rate_limit: null })).toEqual([]);
  expect(parseUsagePayload({ rate_limit: {} })).toEqual([]);
  expect(
    parseUsagePayload({ rate_limit: { primary_window: null, secondary_window: null } }),
  ).toEqual([]);
});

// ---- readCodexQuota: gating and credentials --------------------------------

it("read: disabled when enabled is not exactly true", async () => {
  expect(await read({ enabled: false })).toEqual({ ok: false, reason: "disabled" });
});

it("read: no credential seam fails closed without fetching", async () => {
  const { fn, calls } = fakeFetch(() => json({}));
  expect(await read({ fetch: fn })).toEqual({ ok: false, reason: "no-compatible-credential" });
  expect(calls.length).toBe(0);
});

it("read: a credential list failure is credential-lookup-failed, not a network error", async () => {
  const { fn, calls } = fakeFetch(() => json({}));
  const result = await read({
    fetch: fn,
    listCredentials: async () => {
      throw new Error("rpc down");
    },
  });
  expect(result).toEqual({ ok: false, reason: "credential-lookup-failed" });
  expect(calls.length).toBe(0);
});

it("read: stored credentials without an OpenAI login report no-openai-login", async () => {
  const { fn, calls } = fakeFetch(() => json({}));
  const result = await read({
    fetch: fn,
    listCredentials: async () => [entry({ integrationID: "anthropic" })],
  });
  expect(result).toEqual({ ok: false, reason: "no-openai-login" });
  expect(calls.length).toBe(0);
});

it("read: an API-key-only OpenAI setup reports api-key-only", async () => {
  const { fn, calls } = fakeFetch(() => json({}));
  const result = await read({
    fetch: fn,
    listCredentials: async () => [entry({ value: { type: "key" as const, key: "sk-x" } })],
  });
  expect(result).toEqual({ ok: false, reason: "api-key-only" });
  expect(calls.length).toBe(0);
});

it("read: an unusable stored OAuth credential reports incompatible-oauth (over key-only)", async () => {
  const { fn, calls } = fakeFetch(() => json({}));
  const result = await read({
    fetch: fn,
    listCredentials: async () => [
      entry({ value: { type: "key" as const, key: "sk-x" } }),
      entry({ value: oauthValue({ metadata: undefined }) }),
    ],
  });
  expect(result).toEqual({ ok: false, reason: "incompatible-oauth" });
  expect(calls.length).toBe(0);
});

// ---- readCodexQuota: success path ------------------------------------------

it("read: 200 with two windows produces a fresh ChatGPT-account snapshot", async () => {
  const { fn, calls } = fakeFetch(() =>
    json({
      plan_type: "plus",
      rate_limit: {
        primary_window: win(42.5, 18000, 1_750_000_900),
        secondary_window: win(12, 604800, 1_750_600_000),
      },
    }),
  );
  const result = await read({ fetch: fn, listCredentials: async () => [entry()] });
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("unreachable");
  expect(result.data.label).toBe("ChatGPT account");
  expect(result.data.retrievedAt).toBe(NOW);
  expect(result.data.windows.length).toBe(2);
  expect(result.data.windows[0].usedPercent).toBe(42.5);
  expect(result.data.windows[1].windowDurationMins).toBe(10080);
  expect(calls.length).toBe(1);
});

it("read: sends the official headers and refuses redirections", async () => {
  const { fn, calls } = fakeFetch(() =>
    json({ rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null } }),
  );
  await read({ fetch: fn, listCredentials: async () => [entry()] });
  const { url, init } = calls[0];
  expect(url).toBe(USAGE_ENDPOINT);
  expect(init?.method).toBe("GET");
  expect(init?.redirect).toBe("error");
  const headers = init?.headers as Record<string, string>;
  expect(headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
  expect(headers["chatgpt-account-id"]).toBe(ACCOUNT_ID);
  expect(headers["user-agent"]).toBe(USER_AGENT);
  expect(headers.accept).toBe("application/json");
});

it("read: tokens never appear in the result", async () => {
  const { fn } = fakeFetch(() =>
    json({ rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null } }),
  );
  const result = await read({ fetch: fn, listCredentials: async () => [entry()] });
  const serialized = JSON.stringify(result);
  expect(!serialized.includes(ACCESS_TOKEN)).toBeTruthy();
  expect(!serialized.includes("refresh-token-secret")).toBeTruthy();
});

// ---- readCodexQuota: account selection seam ---------------------------------

it("read: the account seam is notified with the account id only, before the request", async () => {
  const order: string[] = [];
  const { fn } = fakeFetch(() => {
    order.push("fetch");
    return json({ rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null } });
  });
  const accountIds: string[] = [];
  const result = await read({
    fetch: fn,
    listCredentials: async () => [entry()],
    onAccountSelected: (accountID) => {
      accountIds.push(accountID);
      order.push("account");
    },
  });
  expect(result.ok).toBe(true);
  expect(accountIds).toEqual([ACCOUNT_ID]);
  // Notified before the request is issued, exactly once per read.
  expect(order).toEqual(["account", "fetch"]);
});

it("read: the account seam never receives the token and stays out of the result", async () => {
  const seen: string[] = [];
  const { fn } = fakeFetch(() =>
    json({ rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null } }),
  );
  const result = await read({
    fetch: fn,
    listCredentials: async () => [entry()],
    onAccountSelected: (accountID) => seen.push(accountID),
  });
  expect(seen).toEqual([ACCOUNT_ID]);
  expect(!seen.join(",").includes(ACCESS_TOKEN)).toBeTruthy();
  // The result carries only normalized windows: not even the account id.
  expect(!JSON.stringify(result).includes(ACCOUNT_ID)).toBeTruthy();
});

it("read: a throwing account seam never fails the read", async () => {
  const { fn } = fakeFetch(() =>
    json({ rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null } }),
  );
  const result = await read({
    fetch: fn,
    listCredentials: async () => [entry()],
    onAccountSelected: () => {
      throw new Error("seam bug");
    },
  });
  expect(result.ok).toBe(true);
});

it("read: the account seam is not called when no credential resolves", async () => {
  const { fn } = fakeFetch(() => json({}));
  let calls = 0;
  const result = await read({
    fetch: fn,
    listCredentials: async () => [entry({ integrationID: "anthropic" })],
    onAccountSelected: () => {
      calls += 1;
    },
  });
  expect(result).toEqual({ ok: false, reason: "no-openai-login" });
  expect(calls).toBe(0);
});

// ---- readCodexQuota: HTTP failures -----------------------------------------

it("read: 401 is auth-failed with exactly one request (no refresh, no retry)", async () => {
  const { fn, calls } = fakeFetch(() => json({ error: "unauthorized" }, 401));
  const result = await read({ fetch: fn, listCredentials: async () => [entry()] });
  expect(result).toEqual({ ok: false, reason: "auth-failed" });
  expect(calls.length).toBe(1);
  expect(calls[0].url).toBe(USAGE_ENDPOINT);
  expect(calls[0].init?.method).toBe("GET"); // never a POST to a token endpoint
});

it("read: 403 is access-denied", async () => {
  const { fn } = fakeFetch(() => json({}, 403));
  expect(await read({ fetch: fn, listCredentials: async () => [entry()] })).toEqual({
    ok: false,
    reason: "access-denied",
  });
});

it("read: 429 is rate-limited", async () => {
  const { fn } = fakeFetch(() => json({}, 429));
  expect(await read({ fetch: fn, listCredentials: async () => [entry()] })).toEqual({
    ok: false,
    reason: "rate-limited",
  });
});

it("read: 5xx is server-error (its own transient category)", async () => {
  const { fn } = fakeFetch(() => json({}, 500));
  expect(await read({ fetch: fn, listCredentials: async () => [entry()] })).toEqual({
    ok: false,
    reason: "server-error",
  });
  const { fn: fn502 } = fakeFetch(() => json({}, 502));
  expect(await read({ fetch: fn502, listCredentials: async () => [entry()] })).toEqual({
    ok: false,
    reason: "server-error",
  });
});

it("read: other non-2xx responses are http-error", async () => {
  const { fn } = fakeFetch(() => json({}, 404));
  expect(await read({ fetch: fn, listCredentials: async () => [entry()] })).toEqual({
    ok: false,
    reason: "http-error",
  });
});

it("read: a redirect response is refused and reported as http-error", async () => {
  const { fn } = fakeFetch(() => json({}, 302));
  expect(await read({ fetch: fn, listCredentials: async () => [entry()] })).toEqual({
    ok: false,
    reason: "http-error",
  });
});

// ---- readCodexQuota: response guards ----------------------------------------

it("read: non-JSON content type is invalid-response", async () => {
  const { fn } = fakeFetch(
    () =>
      new Response("<html>challenge</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
  );
  expect(await read({ fetch: fn, listCredentials: async () => [entry()] })).toEqual({
    ok: false,
    reason: "invalid-response",
  });
});

it("read: an oversized content-length is refused before reading the body", async () => {
  const { fn } = fakeFetch(
    () =>
      new Response("", {
        status: 200,
        headers: {
          "content-type": "application/json",
          "content-length": String(MAX_RESPONSE_BYTES + 1),
        },
      }),
  );
  expect(await read({ fetch: fn, listCredentials: async () => [entry()] })).toEqual({
    ok: false,
    reason: "invalid-response",
  });
});

it("read: an oversized body is refused after reading", async () => {
  const body = JSON.stringify({
    rate_limit: {
      primary_window: win(1, 18000, 1),
      secondary_window: null,
      pad: "x".repeat(MAX_RESPONSE_BYTES),
    },
  });
  const { fn } = fakeFetch(
    () => new Response(body, { status: 200, headers: { "content-type": "application/json" } }),
  );
  expect(await read({ fetch: fn, listCredentials: async () => [entry()] })).toEqual({
    ok: false,
    reason: "invalid-response",
  });
});

it("read: malformed JSON is invalid-response", async () => {
  const { fn } = fakeFetch(
    () => new Response("{nope", { status: 200, headers: { "content-type": "application/json" } }),
  );
  expect(await read({ fetch: fn, listCredentials: async () => [entry()] })).toEqual({
    ok: false,
    reason: "invalid-response",
  });
});

it("read: JSON in an unrecognized shape is malformed-payload", async () => {
  const { fn } = fakeFetch(() => json({ credits: { has_credits: false } }));
  expect(await read({ fetch: fn, listCredentials: async () => [entry()] })).toEqual({
    ok: false,
    reason: "malformed-payload",
  });
});

it("read: a recognized rate_limit without any usable window is no-quota-data", async () => {
  const { fn } = fakeFetch(() => json({ rate_limit: {} }));
  expect(await read({ fetch: fn, listCredentials: async () => [entry()] })).toEqual({
    ok: false,
    reason: "no-quota-data",
  });
  const { fn: fnNulls } = fakeFetch(() =>
    json({ rate_limit: { primary_window: null, secondary_window: null } }),
  );
  expect(await read({ fetch: fnNulls, listCredentials: async () => [entry()] })).toEqual({
    ok: false,
    reason: "no-quota-data",
  });
});

// ---- readCodexQuota: transport failures -------------------------------------

it("read: a transport failure is network-error", async () => {
  const { fn } = fakeFetch(() => {
    throw new TypeError("fetch failed");
  });
  expect(await read({ fetch: fn, listCredentials: async () => [entry()] })).toEqual({
    ok: false,
    reason: "network-error",
  });
});

it("read: an already-aborted signal fails before any request", async () => {
  const { fn, calls } = fakeFetch(() => json({}));
  const controller = new AbortController();
  controller.abort();
  expect(
    await read({ fetch: fn, listCredentials: async () => [entry()], signal: controller.signal }),
  ).toEqual({ ok: false, reason: "network-error" });
  expect(calls.length).toBe(0);
});

it("read: the deadline produces timeout, not network-error", async () => {
  const { fn } = fakeFetch(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(new Error("aborted"));
          return;
        }
        signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
  );
  expect(await read({ fetch: fn, listCredentials: async () => [entry()], deadlineMs: 50 })).toEqual(
    { ok: false, reason: "timeout" },
  );
});

it("read: an external abort mid-flight is network-error, not timeout", async () => {
  const { fn } = fakeFetch(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(new Error("aborted"));
          return;
        }
        signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
  );
  const controller = new AbortController();
  const pending = read({
    fetch: fn,
    listCredentials: async () => [entry()],
    deadlineMs: DEFAULT_DEADLINE_MS,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 20);
  expect(await pending).toEqual({ ok: false, reason: "network-error" });
});

it("read: the deadline is bounded and does not leak a timer after success", async () => {
  const { fn } = fakeFetch(() =>
    json({ rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null } }),
  );
  const before = Date.now();
  const result = await read({
    fetch: fn,
    listCredentials: async () => [entry()],
    deadlineMs: 5000,
  });
  expect(result.ok).toBe(true);
  expect(Date.now() - before < 2000).toBeTruthy();
});

// ---- readCodexQuota: whole-operation deadline and cancellation -------------
//
// These regressions run on deterministic fake timers (no wall-clock
// tolerance): each starts the read WITHOUT awaiting it, asserts pending vs
// settled at explicit fake times, and only awaits once settlement is proven
// — a regression that would hang therefore fails immediately instead of
// only tripping the suite timeout. Real timers are restored in a finally so
// an assertion failure cannot leave fake timers behind.

/** A fetch that hangs until its signal aborts (test-only; never a real request). */
function hangingFetch() {
  return fakeFetch(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(new Error("aborted"));
          return;
        }
        signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
  );
}

/** Tracks whether a promise settled, without consuming it. */
function settlement<T>(promise: Promise<T>): { settled: () => boolean } {
  let done = false;
  void promise.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  return { settled: () => done };
}

it("read: a pending credential lookup is bounded by the shared deadline (timeout, no fetch)", async () => {
  const { fn, calls } = fakeFetch(() => json({}));
  let resolveCredentials!: (entries: readonly CredentialEntry[]) => void;
  vi.useFakeTimers();
  try {
    const pending = read({
      fetch: fn,
      deadlineMs: 40,
      listCredentials: () =>
        new Promise<readonly CredentialEntry[]>((resolve) => {
          resolveCredentials = resolve;
        }),
    });
    const state = settlement(pending);
    await vi.advanceTimersByTimeAsync(39);
    expect(state.settled()).toBe(false); // in flight just before the deadline
    expect(calls.length).toBe(0);
    await vi.advanceTimersByTimeAsync(1); // t=40: the deadline fires
    expect(state.settled()).toBe(true); // settles at the deadline, not on the hung promise
    const result = await pending;
    expect(result).toEqual({ ok: false, reason: "timeout" });
    // A late credential list must not trigger a request after the deadline.
    resolveCredentials([entry()]);
    await vi.advanceTimersByTimeAsync(10);
    expect(calls.length).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("read: an abort while credentials are pending is network-error and cancels the lookup", async () => {
  const { fn, calls } = fakeFetch(() => json({}));
  let resolveCredentials!: (entries: readonly CredentialEntry[]) => void;
  let seenSignal: AbortSignal | undefined;
  const controller = new AbortController();
  vi.useFakeTimers();
  try {
    const pending = read({
      fetch: fn,
      deadlineMs: 5000,
      signal: controller.signal,
      listCredentials: (signal) => {
        seenSignal = signal;
        return new Promise<readonly CredentialEntry[]>((resolve) => {
          resolveCredentials = resolve;
        });
      },
    });
    const state = settlement(pending);
    await vi.advanceTimersByTimeAsync(0); // flush: the seam is called, the read is in flight
    expect(state.settled()).toBe(false);
    expect(seenSignal).toBeDefined();
    expect(seenSignal?.aborted).toBe(false);
    // Abort while the credential lookup is still pending.
    controller.abort();
    await vi.advanceTimersByTimeAsync(0); // flush: the race settles on the abort
    expect(state.settled()).toBe(true); // at the abort, not on the hung promise
    const result = await pending;
    expect(result).toEqual({ ok: false, reason: "network-error" });
    // The seam received the shared signal and it aborted with the read.
    expect(seenSignal?.aborted).toBe(true);
    // A late credential list must not trigger a request after the abort.
    resolveCredentials([entry()]);
    await vi.advanceTimersByTimeAsync(10);
    expect(calls.length).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("read: one shared budget — a delayed credential consumes part of the deadline", async () => {
  const { fn, calls } = hangingFetch();
  vi.useFakeTimers();
  try {
    // The credential lookup takes 40ms, consuming part of the 100ms budget;
    // the request then hangs until the ORIGINAL deadline (no reset).
    const pending = read({
      fetch: fn,
      deadlineMs: 100,
      listCredentials: () =>
        new Promise<readonly CredentialEntry[]>((resolve) => {
          setTimeout(() => resolve([entry()]), 40);
        }),
    });
    const state = settlement(pending);
    await vi.advanceTimersByTimeAsync(39);
    expect(state.settled()).toBe(false);
    expect(calls.length).toBe(0); // no credential yet: no request
    await vi.advanceTimersByTimeAsync(1); // t=40: the credential arrives, the request starts
    expect(calls.length).toBe(1);
    expect(state.settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(59); // t=99: still inside the shared budget
    expect(state.settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1); // t=100: the ORIGINAL deadline fires (no reset)
    expect(state.settled()).toBe(true); // a reset budget would still be in flight at t=100
    const result = await pending;
    expect(result).toEqual({ ok: false, reason: "timeout" });
  } finally {
    vi.useRealTimers();
  }
});

it("read: a fetch that ignores its signal and resolves late never reads the body", async () => {
  vi.useFakeTimers();
  try {
    const body = JSON.stringify({
      rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null },
    });
    const textSpy = vi.fn(async () => body);
    const lateResponse = json({
      rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null },
    });
    lateResponse.text = textSpy;
    const { fn, calls } = fakeFetch(
      () =>
        new Promise<Response>((resolve) => {
          // Deliberately ignores the abort signal; resolves long after the deadline.
          setTimeout(() => resolve(lateResponse), 500);
        }),
    );
    const pending = read({ fetch: fn, deadlineMs: 100, listCredentials: async () => [entry()] });
    const state = settlement(pending);
    await vi.advanceTimersByTimeAsync(99);
    expect(calls.length).toBe(1);
    expect(state.settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1); // t=100: the deadline fires
    expect(state.settled()).toBe(true);
    const result = await pending;
    expect(result).toEqual({ ok: false, reason: "timeout" });
    expect(textSpy).not.toHaveBeenCalled();
    // Even when the late response finally arrives, the guard right after the
    // fetch await stops the read before the body is touched.
    await vi.advanceTimersByTimeAsync(400); // t=500: the late response lands
    expect(textSpy).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("read: a body that resolves late is not encoded or parsed after the deadline", async () => {
  vi.useFakeTimers();
  try {
    const body = JSON.stringify({
      rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null },
    });
    const lateBodyResponse = json({
      rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null },
    });
    lateBodyResponse.text = () =>
      new Promise<string>((resolve) => {
        // Deliberately ignores the abort signal; resolves long after the deadline.
        setTimeout(() => resolve(body), 500);
      });
    // Spied only after the response is built: constructing a Response with a
    // string body itself encodes once internally, which must not count.
    const encodeSpy = vi.spyOn(TextEncoder.prototype, "encode");
    const { fn } = fakeFetch(() => lateBodyResponse);
    const pending = read({ fetch: fn, deadlineMs: 100, listCredentials: async () => [entry()] });
    const state = settlement(pending);
    await vi.advanceTimersByTimeAsync(99);
    expect(state.settled()).toBe(false); // the body is still in flight
    await vi.advanceTimersByTimeAsync(1); // t=100: the deadline fires
    expect(state.settled()).toBe(true);
    const result = await pending;
    expect(result).toEqual({ ok: false, reason: "timeout" });
    // When the late body finally lands, the guard right after the body await
    // stops the read before any encoding or parsing happens.
    await vi.advanceTimersByTimeAsync(400); // t=500: the late body lands
    expect(encodeSpy).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks(); // the encode spy (created above) must not leak
    vi.useRealTimers();
  }
});
