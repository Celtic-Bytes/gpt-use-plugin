import assert from "node:assert/strict";
import { test } from "node:test";
import type { CredentialEntry } from "@opencode/client";
import {
  DEFAULT_DEADLINE_MS,
  MAX_RESPONSE_BYTES,
  USAGE_ENDPOINT,
  USER_AGENT,
  parseUsagePayload,
  readCodexQuota,
  resolveQuotaCredential,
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
function entry(overrides: {
  integrationID?: string;
  active?: boolean;
  value?: CredentialEntry["value"];
} = {}): CredentialEntry {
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
function fakeFetch(responder: (url: string, init: RequestInit | undefined) => Response | Promise<Response>) {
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

test("resolveQuotaCredential: empty list yields no credential", () => {
  assert.equal(resolveQuotaCredential([]), undefined);
});

test("resolveQuotaCredential: only openai oauth entries with a usable accountID qualify", () => {
  const list = [
    entry({ integrationID: "anthropic" }),
    entry({ value: { type: "key" as const, key: "sk-x" } }),
    entry({ value: oauthValue({ metadata: undefined }) }),
    entry({ value: oauthValue({ metadata: { accountID: 42 } }) }),
    entry({ value: oauthValue({ metadata: { accountID: "   " } }) }),
    entry({ value: oauthValue({ access: "" }) }),
  ];
  assert.equal(resolveQuotaCredential(list), undefined);
});

test("resolveQuotaCredential: active credential is preferred", () => {
  const inactive = entry({ active: false, value: oauthValue({ access: "other" }) });
  const found = resolveQuotaCredential([inactive, entry({ active: true })]);
  assert.deepEqual(found, { access: ACCESS_TOKEN, accountID: ACCOUNT_ID });
});

test("resolveQuotaCredential: a stored non-active credential still works", () => {
  const found = resolveQuotaCredential([entry({ active: false })]);
  assert.deepEqual(found, { access: ACCESS_TOKEN, accountID: ACCOUNT_ID });
});

test("resolveQuotaCredential: accountID is trimmed, never leaked with padding", () => {
  const c = entry({ value: oauthValue({ metadata: { accountID: ` ${ACCOUNT_ID} ` } }) });
  assert.deepEqual(resolveQuotaCredential([c]), { access: ACCESS_TOKEN, accountID: ACCOUNT_ID });
});

// ---- parseUsagePayload (pure) ---------------------------------------------

test("parseUsagePayload: two-window payload maps both windows by duration", () => {
  const out = parseUsagePayload({
    plan_type: "plus",
    rate_limit: {
      allowed: true,
      primary_window: win(42.5, 18000, 1_750_000_900),
      secondary_window: win(12, 604800, 1_750_600_000),
    },
  });
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { limitId: "main", role: "primary", usedPercent: 42.5, windowDurationMins: 300, resetsAt: 1_750_000_900 });
  assert.deepEqual(out[1], { limitId: "main", role: "secondary", usedPercent: 12, windowDurationMins: 10080, resetsAt: 1_750_600_000 });
});

test("parseUsagePayload: single-window plan (secondary null) yields one window", () => {
  const out = parseUsagePayload({
    rate_limit: { allowed: true, primary_window: win(9, 604800, 1_750_000_500), secondary_window: null },
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].role, "primary");
  assert.equal(out[0].windowDurationMins, 10080);
});

test("parseUsagePayload: a 30-day window is classified by its duration", () => {
  const out = parseUsagePayload({
    rate_limit: { primary_window: win(1, 2592000, 1_750_000_000), secondary_window: null },
  });
  assert.equal(out[0].windowDurationMins, 43200);
});

test("parseUsagePayload: window position never identifies the period", () => {
  // Team-style shape: the PRIMARY slot holds the weekly window.
  const out = parseUsagePayload({
    rate_limit: { primary_window: win(9, 604800, 1_750_000_500), secondary_window: null },
  });
  assert.equal(out[0].role, "primary");
  assert.equal(out[0].windowDurationMins, 10080);
});

test("parseUsagePayload: used_percent is clamped into [0, 100]", () => {
  const over = parseUsagePayload({ rate_limit: { primary_window: win(120, 18000, 1) } });
  const under = parseUsagePayload({ rate_limit: { primary_window: win(-5, 18000, 1) } });
  assert.equal(over[0].usedPercent, 100);
  assert.equal(under[0].usedPercent, 0);
});

test("parseUsagePayload: missing or non-numeric fields stay unknown, never coerced", () => {
  const out = parseUsagePayload({
    rate_limit: { primary_window: win(null, null, null), secondary_window: win("x", -1, "soon") },
  });
  assert.equal(out.length, 2);
  assert.equal(out[0].usedPercent, null);
  assert.equal(out[0].windowDurationMins, undefined);
  assert.equal(out[0].resetsAt, undefined);
  assert.equal(out[1].usedPercent, null);
  assert.equal(out[1].windowDurationMins, undefined);
  assert.equal(out[1].resetsAt, undefined);
});

test("parseUsagePayload: model-specific caps and code-review limits are not surfaced", () => {
  const out = parseUsagePayload({
    rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null },
    additional_rate_limits: [{ id: "spark", title: "Spark 5-hour", primary_window: win(50, 18000, 2) }],
    code_review_rate_limit: { primary_window: win(30, 18000, 3) },
  });
  assert.equal(out.length, 1);
});

test("parseUsagePayload: no recognizable window yields an empty list", () => {
  assert.deepEqual(parseUsagePayload(null), []);
  assert.deepEqual(parseUsagePayload("x"), []);
  assert.deepEqual(parseUsagePayload({}), []);
  assert.deepEqual(parseUsagePayload({ rate_limit: null }), []);
  assert.deepEqual(parseUsagePayload({ rate_limit: {} }), []);
  assert.deepEqual(parseUsagePayload({ rate_limit: { primary_window: null, secondary_window: null } }), []);
});

// ---- readCodexQuota: gating and credentials --------------------------------

test("read: disabled when enabled is not exactly true", async () => {
  assert.deepEqual(await read({ enabled: false }), { ok: false, reason: "disabled" });
});

test("read: no credential seam fails closed without fetching", async () => {
  const { fn, calls } = fakeFetch(() => json({}));
  assert.deepEqual(await read({ fetch: fn }), { ok: false, reason: "no-compatible-credential" });
  assert.equal(calls.length, 0);
});

test("read: a credential list failure is a network error", async () => {
  const { fn, calls } = fakeFetch(() => json({}));
  const result = await read({ fetch: fn, listCredentials: async () => {
    throw new Error("rpc down");
  } });
  assert.deepEqual(result, { ok: false, reason: "network-error" });
  assert.equal(calls.length, 0);
});

test("read: no compatible stored credential", async () => {
  const { fn, calls } = fakeFetch(() => json({}));
  const result = await read({ fetch: fn, listCredentials: async () => [entry({ integrationID: "anthropic" })] });
  assert.deepEqual(result, { ok: false, reason: "no-compatible-credential" });
  assert.equal(calls.length, 0);
});

// ---- readCodexQuota: success path ------------------------------------------

test("read: 200 with two windows produces a fresh ChatGPT-account snapshot", async () => {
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
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error("unreachable");
  assert.equal(result.data.label, "ChatGPT account");
  assert.equal(result.data.retrievedAt, NOW);
  assert.equal(result.data.windows.length, 2);
  assert.equal(result.data.windows[0].usedPercent, 42.5);
  assert.equal(result.data.windows[1].windowDurationMins, 10080);
  assert.equal(calls.length, 1);
});

test("read: sends the official headers and refuses redirections", async () => {
  const { fn, calls } = fakeFetch(() => json({ rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null } }));
  await read({ fetch: fn, listCredentials: async () => [entry()] });
  const { url, init } = calls[0];
  assert.equal(url, USAGE_ENDPOINT);
  assert.equal(init?.method, "GET");
  assert.equal(init?.redirect, "error");
  const headers = init?.headers as Record<string, string>;
  assert.equal(headers.authorization, `Bearer ${ACCESS_TOKEN}`);
  assert.equal(headers["chatgpt-account-id"], ACCOUNT_ID);
  assert.equal(headers["user-agent"], USER_AGENT);
  assert.equal(headers.accept, "application/json");
});

test("read: tokens never appear in the result", async () => {
  const { fn } = fakeFetch(() => json({ rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null } }));
  const result = await read({ fetch: fn, listCredentials: async () => [entry()] });
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(ACCESS_TOKEN), "access token leaked into the result");
  assert.ok(!serialized.includes("refresh-token-secret"), "refresh token leaked into the result");
});

// ---- readCodexQuota: HTTP failures -----------------------------------------

test("read: 401 is auth-failed with exactly one request (no refresh, no retry)", async () => {
  const { fn, calls } = fakeFetch(() => json({ error: "unauthorized" }, 401));
  const result = await read({ fetch: fn, listCredentials: async () => [entry()] });
  assert.deepEqual(result, { ok: false, reason: "auth-failed" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, USAGE_ENDPOINT);
  assert.equal(calls[0].init?.method, "GET"); // never a POST to a token endpoint
});

test("read: 403 is access-denied", async () => {
  const { fn } = fakeFetch(() => json({}, 403));
  assert.deepEqual(await read({ fetch: fn, listCredentials: async () => [entry()] }), { ok: false, reason: "access-denied" });
});

test("read: 429 is rate-limited", async () => {
  const { fn } = fakeFetch(() => json({}, 429));
  assert.deepEqual(await read({ fetch: fn, listCredentials: async () => [entry()] }), { ok: false, reason: "rate-limited" });
});

test("read: any other non-2xx is http-error", async () => {
  const { fn } = fakeFetch(() => json({}, 500));
  assert.deepEqual(await read({ fetch: fn, listCredentials: async () => [entry()] }), { ok: false, reason: "http-error" });
});

test("read: a redirect response is refused and reported as http-error", async () => {
  const { fn } = fakeFetch(() => json({}, 302));
  assert.deepEqual(await read({ fetch: fn, listCredentials: async () => [entry()] }), { ok: false, reason: "http-error" });
});

// ---- readCodexQuota: response guards ----------------------------------------

test("read: non-JSON content type is invalid-response", async () => {
  const { fn } = fakeFetch(() => new Response("<html>challenge</html>", { status: 200, headers: { "content-type": "text/html" } }));
  assert.deepEqual(await read({ fetch: fn, listCredentials: async () => [entry()] }), { ok: false, reason: "invalid-response" });
});

test("read: an oversized content-length is refused before reading the body", async () => {
  const { fn } = fakeFetch(() =>
    new Response("", { status: 200, headers: { "content-type": "application/json", "content-length": String(MAX_RESPONSE_BYTES + 1) } }),
  );
  assert.deepEqual(await read({ fetch: fn, listCredentials: async () => [entry()] }), { ok: false, reason: "invalid-response" });
});

test("read: an oversized body is refused after reading", async () => {
  const body = JSON.stringify({ rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null, pad: "x".repeat(MAX_RESPONSE_BYTES) } });
  const { fn } = fakeFetch(() => new Response(body, { status: 200, headers: { "content-type": "application/json" } }));
  assert.deepEqual(await read({ fetch: fn, listCredentials: async () => [entry()] }), { ok: false, reason: "invalid-response" });
});

test("read: malformed JSON is invalid-response", async () => {
  const { fn } = fakeFetch(() => new Response("{nope", { status: 200, headers: { "content-type": "application/json" } }));
  assert.deepEqual(await read({ fetch: fn, listCredentials: async () => [entry()] }), { ok: false, reason: "invalid-response" });
});

test("read: JSON without recognizable windows is invalid-response", async () => {
  const { fn } = fakeFetch(() => json({ credits: { has_credits: false } }));
  assert.deepEqual(await read({ fetch: fn, listCredentials: async () => [entry()] }), { ok: false, reason: "invalid-response" });
});

// ---- readCodexQuota: transport failures -------------------------------------

test("read: a transport failure is network-error", async () => {
  const { fn } = fakeFetch(() => {
    throw new TypeError("fetch failed");
  });
  assert.deepEqual(await read({ fetch: fn, listCredentials: async () => [entry()] }), { ok: false, reason: "network-error" });
});

test("read: an already-aborted signal fails before any request", async () => {
  const { fn, calls } = fakeFetch(() => json({}));
  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(
    await read({ fetch: fn, listCredentials: async () => [entry()], signal: controller.signal }),
    { ok: false, reason: "network-error" },
  );
  assert.equal(calls.length, 0);
});

test("read: the deadline produces timeout, not network-error", async () => {
  const { fn } = fakeFetch((_url, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(new Error("aborted"));
        return;
      }
      signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }),
  );
  assert.deepEqual(await read({ fetch: fn, listCredentials: async () => [entry()], deadlineMs: 50 }), { ok: false, reason: "timeout" });
});

test("read: an external abort mid-flight is network-error, not timeout", async () => {
  const { fn } = fakeFetch((_url, init) =>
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
  const pending = read({ fetch: fn, listCredentials: async () => [entry()], deadlineMs: DEFAULT_DEADLINE_MS, signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  assert.deepEqual(await pending, { ok: false, reason: "network-error" });
});

test("read: the deadline is bounded and does not leak a timer after success", async () => {
  const { fn } = fakeFetch(() => json({ rate_limit: { primary_window: win(1, 18000, 1), secondary_window: null } }));
  const before = Date.now();
  const result = await read({ fetch: fn, listCredentials: async () => [entry()], deadlineMs: 5000 });
  assert.equal(result.ok, true);
  assert.ok(Date.now() - before < 2000, "the successful read must not wait for the deadline");
});
