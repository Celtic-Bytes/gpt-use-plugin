# ChatGPT sign-in and quota retrieval

This document explains how the plugin retrieves ChatGPT quota windows and how they differ from
OpenCode usage statistics. To enable and configure the feature, see the
[README](../README.md#install-local-package).

## OpenCode handles sign-in

Users connect their OpenAI account in OpenCode. The plugin does not start its own OAuth flow, ask
for passwords or keys, or require Codex CLI. OpenCode handles sign-in, stores the connection, and
refreshes its tokens when needed. The plugin does not read the database or credential files, and
it does not refresh tokens itself: a separate refresh could invalidate the credential OpenCode
stores.

With `codexQuota: true`, [`refreshQuota`](../src/tui.tsx) lists credentials from the connected
OpenCode server through `context.client.credential.list({ signal })`. In
[`resolveQuotaCredential`](../src/codex.ts), the plugin considers only `oauth` entries for the
`openai` integration with a non-empty access token and `metadata.accountID`. It prefers the active
account if it meets those requirements; otherwise, it selects the first compatible entry. This
does not change the account OpenCode uses to run models.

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

When enabled, the TUI reads quota on startup and roughly every 90 seconds. Opening `/openai-use`
also triggers a refresh if there is no successful reading or if the last one is more than
15 seconds old, without starting a second request while one is already in progress. If usable
quota data is unavailable, the sidebar and compact line show "Quota unavailable" instead of
estimating it from local usage.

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
