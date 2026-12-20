# ChatGPT sign-in and quota retrieval

This document explains how the plugin retrieves ChatGPT quota windows and how they differ from
OpenCode usage statistics. For setup and configuration, see the
[README](../README.md#install-local-package).

## OpenCode handles sign-in

Users connect their OpenAI account in OpenCode. The plugin does not start its own OAuth flow, ask
for passwords or keys, or require Codex CLI. OpenCode handles sign-in, stores the connection, and
refreshes its tokens when needed. The plugin does not read the database or credential files, and
it does not refresh tokens itself: a separate refresh could invalidate the credential OpenCode
stores.

Quota reads run automatically once installed (the former `codexQuota` option
is no longer part of the normal setup; a legacy explicit `false` still
disables the reads). [`refreshQuota`](../src/tui.tsx) lists
credentials from the connected OpenCode server through
`context.client.credential.list({ signal })`. In
[`resolveQuotaCredential`](../src/codex.ts), the plugin considers only `oauth` entries for the
`openai` integration with a non-empty access token and `metadata.accountID`. It prefers the active
account if it meets those requirements; otherwise, it selects the first compatible entry. These
selection rules are unchanged across versions, and they do not change the account OpenCode uses to
run models.

Credentials created through `chatgpt-browser` or `chatgpt-headless` can include that account ID.
OpenCode 2.4.2 labels these methods
["Codex browser (legacy)" and "Codex device code (legacy)"](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/core/src/plugin/provider/openai.ts).
The plugin checks credential fields, not the method name. The modern
["Sign in with ChatGPT"](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/core/src/plugin/provider/chatgpt.ts)
method does not store `accountID` in those metadata fields, so that connection alone does not
trigger a quota request. An API key does not meet the requirements either.

## How the plugin retrieves quota

[`readCodexQuota`](../src/codex.ts) makes one `GET` request to
`https://chatgpt.com/backend-api/wham/usage` using the built-in `fetch`, with the access token in
`Authorization: Bearer …` and the account ID in `ChatGPT-Account-Id`. The plugin uses the token in
memory for the request and never logs, persists, or returns it. The entire operation, including
credential listing, has a six-second deadline. The request refuses redirects, and the adapter
accepts only JSON responses of at most 256 KiB with at least one recognizable window.

The adapter reads `primary_window` and `secondary_window` from the main `rate_limit` bucket when
present. It uses `used_percent`, `limit_window_seconds`, and `reset_at` to show the percentage
used, window duration, and reset time. It calculates the remaining percentage from the used
percentage; a missing value is not treated as zero. Each window's duration comes from the
response, not its position. The plugin does not display additional per-model or code-review limits.

When quota reads are active, the TUI reads quota on startup and roughly every 90
seconds. Opening `/openai-use` also triggers a refresh if there is no successful
reading or if the last one is more than 15 seconds old, without starting a
second request while one is already in progress. A failed or data-less state
never falls back to local usage: the sidebar and compact line show a specific
localized state instead — the initial loading line, the disabled line, a short
failure reason (with the /connect → OpenAI → Codex guidance for the
login-related states), or the "no usable data" line — while the details dialog
carries the full reason.

## Failure diagnosis, retries, and stale readings

Every failure maps to its own factual reason — never a raw error, never an
invented cause: no stored ChatGPT login, an API-key-only credential, a stored
ChatGPT sign-in the credential scan cannot use (`scanQuotaCredentials` reports
the factual credential category; it does not identify the sign-in method), an
unreadable stored login, a rejected or expired
token, endpoint access denied, rate limiting, a server error, an unexpected
HTTP error, a timeout, a network error, an unrecognized response, a malformed
payload, or "no usable quota windows".

The last successful reading is retained — with its original timestamp and a
visible stale marking ("Stale · last read … ago") — only across the first two
consecutive **transient** failures (network, timeout, 429, 5xx) of the same
confirmed ChatGPT account. The third consecutive transient failure, an account
switch, any non-transient failure, and any failure without a prior success show
the reason immediately and clear the retained data; a snapshot of another or an
unconfirmed account is never shown. Retained windows whose reset has passed are
never rendered — not even between retries — and a real 0% remaining is never
dropped by age.

After three consecutive transient failures, attempts are spaced out with a
bounded backoff (180 seconds, then doubling, capped at 10 minutes) that neither
the periodic refresh nor the dialog's forced one bypasses; the failure itself
is always displayed immediately when it settles, never deferred. A successful
read always replaces the retained data and resets the counters. The account id
is used only for this same-account comparison inside the plugin: it never
appears in any rendered output, result, or log. The policy lives in the pure,
offline-tested [`src/quota-state.ts`](../src/quota-state.ts) helper.

## What local usage means

The plugin calls `context.client.experimental.session.stats` for the last 30 days only when
`/openai-use` opens, subject to a separate freshness check. The
[`src/usage.ts`](../src/usage.ts) adapter sums the `openai` provider's model rows: input, output,
reasoning, and cache tokens, plus an estimated cost in USD. These records come from the
**connected** OpenCode server, which may be remote and may have used several credentials. They
are not a ChatGPT balance, billing data, or a substitute for quota.

## Compatibility risk

OpenCode labels those two sign-in methods "legacy"; that label does not apply to OAuth in
general. The quota endpoint is a separate dependency:
[Codex source code](https://github.com/openai/codex/blob/main/codex-rs/backend-client/src/client/rate_limit_resets.rs)
uses `/wham/usage` for the ChatGPT backend, but that does not make it a public API contract. If
the credentials or response change, the plugin may stop showing quota while local usage
statistics continue to work.

The [quota tests](../tests/codex.test.ts) and [TUI integration tests](../tests/tui.test.tsx) use
simulated credentials and responses. They verify the plugin's behavior, not the endpoint's
current availability for a real account or compatibility with other sign-in methods.
