/**
 * ChatGPT quota adapter: reads the real usage windows of the user's ChatGPT
 * account from the OpenCode-stored ChatGPT login (the `chatgpt-browser` /
 * `chatgpt-headless` "Codex" sign-in methods), using the same backend
 * endpoint the official Codex CLI polls:
 *
 *   GET https://chatgpt.com/backend-api/wham/usage
 *
 * That endpoint is undocumented and carries no stability guarantee; when it
 * changes or refuses the request the adapter degrades to a clear "quota
 * unavailable" state and never invents data.
 *
 * Design constraints (binding):
 * - Enabled exclusively by the caller (plugin option `codexQuota: true`).
 * - Credentials come only from OpenCode's own stored connections, via the
 *   official SDK client seam (`client.credential.list()`). No credential
 *   files, no environment scraping, no login flows, no prompt or model
 *   calls.
 * - The plugin NEVER refreshes tokens itself. OpenAI rotates refresh
 *   tokens and OpenCode persists the rotated pair on its own refreshes, so
 *   a second consumer refreshing the stored token would invalidate it and
 *   break the user's login. An expired or rejected access token is
 *   reported as `auth-failed`; OpenCode renews the stored token on the next
 *   OpenAI model call, after which the periodic read succeeds.
 * - Fresh data only. On any failure the previous snapshot must not be shown
 *   (callers clear it). No raw plan, credit, email, user, or account
 *   details are retained; only normalized quota windows.
 * - The access token is held in memory for a single request; it is never
 *   returned in results, logged, or persisted by this module.
 */
import type { CredentialEntry } from "@opencode/client";

/** The (undocumented) usage endpoint polled by the official Codex CLI. */
export const USAGE_ENDPOINT = "https://chatgpt.com/backend-api/wham/usage";
/** User-Agent sent with the request (the official client's default). */
export const USER_AGENT = "codex-cli";
/** Fixed deadline for the whole read, in milliseconds. */
export const DEFAULT_DEADLINE_MS = 6000;
/** Maximum accepted response size, in bytes. */
export const MAX_RESPONSE_BYTES = 256 * 1024;
/** Maximum number of windows retained (the main bucket holds two). */
export const MAX_WINDOWS = 2;

/** Why the quota read did not produce fresh data. */
export type CodexQuotaReason =
  | "disabled"
  | "no-compatible-credential"
  | "auth-failed"
  | "access-denied"
  | "rate-limited"
  | "http-error"
  | "timeout"
  | "network-error"
  | "invalid-response";

/**
 * Role of a window inside the main rate-limit bucket. `wham/usage` reports
 * a `primary_window` and (for plans with two windows) a `secondary_window`;
 * which period each one is is identified by its `limit_window_seconds`,
 * never by its position.
 */
export type CodexWindowRole = "primary" | "secondary";

/** One normalized quota window. Only display-safe fields. */
export interface CodexQuotaWindow {
  /** Sanitized, bounded, ASCII-stable bucket identifier. */
  readonly limitId: string;
  /** Which window of the bucket this is; with `limitId` it is the stable
   * per-window identity (the bucket yields at most one window per role). */
  readonly role: CodexWindowRole;
  /** Optional user-facing bucket label from the source (sanitized). */
  readonly limitName?: string;
  /** 0-100 inclusive; null when the source did not report a usable value.
   * Unknown stays null and is never coerced to 0. */
  readonly usedPercent: number | null;
  /** Positive finite window length in minutes, when reported. */
  readonly windowDurationMins?: number;
  /** Unix seconds of the next reset, when reported. */
  readonly resetsAt?: number;
}

/**
 * A fresh, in-memory snapshot of the ChatGPT account quota. `label` is the
 * explicit scope: the ChatGPT account linked through the OpenCode login.
 */
export interface CodexQuotaSnapshot {
  readonly label: "ChatGPT account";
  readonly windows: readonly CodexQuotaWindow[];
  /** Epoch ms when the fresh read completed. */
  readonly retrievedAt: number;
}

export type CodexQuotaResult =
  | { readonly ok: true; readonly data: CodexQuotaSnapshot }
  | { readonly ok: false; readonly reason: CodexQuotaReason };

/** Default fallback panel URLs, by sign-in style. Links shown to the user;
 * the plugin never fetches them. */
export const FALLBACK_DASHBOARD_URLS = Object.freeze({
  /** Modern "Sign in with ChatGPT". */
  modern: "https://chatgpt.com/settings/usage",
  /** Codex sign-in (the one this adapter reads). */
  codex: "https://chatgpt.com/codex/settings/usage",
  /** API usage and billing (separate from rate limits). */
  api: "https://platform.openai.com/usage",
});

/** The credential fields the quota read needs, nothing else. */
export interface QuotaCredential {
  /** OAuth access token, used in memory for a single request only. */
  readonly access: string;
  /** ChatGPT account id from the stored credential metadata. */
  readonly accountID: string;
}

/**
 * Pick the OpenCode-stored ChatGPT login usable for the quota read: an
 * `openai` OAuth credential whose metadata carries a non-empty
 * `accountID` string. The active credential is preferred, but any stored
 * compatible one works (the read never changes model routing). Returns
 * undefined when none exists; never throws.
 */
export function resolveQuotaCredential(
  entries: readonly CredentialEntry[],
): QuotaCredential | undefined {
  let best: { access: string; accountID: string } | undefined;
  let bestActive = false;
  for (const entry of entries) {
    if (entry.integrationID !== "openai") continue;
    if (entry.value.type !== "oauth") continue;
    const meta = entry.value.metadata;
    const accountID = meta !== undefined && typeof meta === "object" ? meta.accountID : undefined;
    if (typeof accountID !== "string") continue;
    const trimmed = accountID.trim();
    if (trimmed.length === 0) continue;
    const access = entry.value.access;
    if (typeof access !== "string" || access.length === 0) continue;
    const active = entry.active === true;
    if (active && !bestActive) {
      best = { access, accountID: trimmed };
      bestActive = true;
    } else if (best === undefined) {
      best = { access, accountID: trimmed };
    }
  }
  return best;
}

/** Clamp a reported percentage into [0, 100] (the endpoint can exceed 100
 * in edge cases); non-finite input stays unknown (null). */
function normalizePercent(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, value));
}

/** Normalize one `wham/usage` window object; undefined when not an object.
 * Missing or null fields stay missing/null — unknown is never coerced. */
function normalizeWindow(raw: unknown, role: CodexWindowRole): CodexQuotaWindow | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const o = raw as Record<string, unknown>;
  const seconds = o.limit_window_seconds;
  const resetAt = o.reset_at;
  return {
    limitId: "main",
    role,
    usedPercent: normalizePercent(o.used_percent),
    ...(typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
      ? { windowDurationMins: seconds / 60 }
      : {}),
    ...(typeof resetAt === "number" && Number.isFinite(resetAt) && resetAt > 0
      ? { resetsAt: resetAt }
      : {}),
  };
}

/**
 * Parse a `wham/usage` payload into the main-bucket windows (primary and
 * secondary). Model-specific caps (`additional_rate_limits`) and the
 * code-review limit are deliberately not surfaced: the sidebar shows the
 * account's main quota only. Returns an empty array when no recognizable
 * window exists; never throws.
 */
export function parseUsagePayload(raw: unknown): CodexQuotaWindow[] {
  if (typeof raw !== "object" || raw === null) return [];
  const rateLimit = (raw as Record<string, unknown>).rate_limit;
  if (typeof rateLimit !== "object" || rateLimit === null) return [];
  const rl = rateLimit as Record<string, unknown>;
  const out: CodexQuotaWindow[] = [];
  const primary = normalizeWindow(rl.primary_window, "primary");
  if (primary !== undefined) out.push(primary);
  const secondary = normalizeWindow(rl.secondary_window, "secondary");
  if (secondary !== undefined) out.push(secondary);
  return out.slice(0, MAX_WINDOWS);
}

export interface CodexQuotaReadOptions {
  /** Must be exactly `true` (plugin option `codexQuota: true`); otherwise the read is disabled. */
  readonly enabled?: boolean;
  /** Injectable credential seam (tests substitute a scripted list); the
   * TUI wires it to `client.credential.list()`. When absent, no compatible
   * credential can be found and the read fails closed. */
  readonly listCredentials?: () => Promise<readonly CredentialEntry[]>;
  /** Injectable fetch (tests); defaults to the global fetch. */
  readonly fetch?: typeof fetch;
  /** Injectable clock; defaults to `Date.now`. */
  readonly now?: () => number;
  /** Injectable deadline in ms; defaults to {@link DEFAULT_DEADLINE_MS}. */
  readonly deadlineMs?: number;
  /** Abort the in-flight read. */
  readonly signal?: AbortSignal;
}

/** Map an HTTP status to a failure reason (2xx handled by the caller). */
function reasonForStatus(status: number): CodexQuotaReason {
  if (status === 401) return "auth-failed";
  if (status === 403) return "access-denied";
  if (status === 429) return "rate-limited";
  return "http-error";
}

/**
 * Read fresh ChatGPT quota windows for the OpenCode-stored ChatGPT login.
 *
 * Sequence: list stored credentials via the injected seam, pick the
 * compatible one, then a single GET to {@link USAGE_ENDPOINT} with the
 * access token, the account id, and the official client's user agent.
 * Redirections are refused, the body must be JSON within the size cap, and
 * the deadline bounds the whole request. On 401 the read fails as
 * `auth-failed` without retrying: OpenCode renews the stored token on its
 * next OpenAI model call (see module header). Never throws; resolves with a
 * typed result, and never leaks tokens into the result.
 */
export async function readCodexQuota(
  options: CodexQuotaReadOptions = {},
): Promise<CodexQuotaResult> {
  if (options.enabled !== true) return { ok: false, reason: "disabled" };
  if (options.signal?.aborted) return { ok: false, reason: "network-error" };
  const listCredentials = options.listCredentials;
  if (listCredentials === undefined) return { ok: false, reason: "no-compatible-credential" };

  let entries: readonly CredentialEntry[];
  try {
    entries = await listCredentials();
  } catch {
    return { ok: false, reason: "network-error" };
  }
  const credential = resolveQuotaCredential(entries);
  if (credential === undefined) return { ok: false, reason: "no-compatible-credential" };

  const fetchFn = options.fetch ?? fetch;
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const now = options.now ?? Date.now;

  // One abort controller for both the deadline and the caller's signal;
  // flags tell which one fired so the reason stays accurate.
  const controller = new AbortController();
  let timedOut = false;
  const onTimeout = (): void => {
    timedOut = true;
    controller.abort();
  };
  const onExternal = (): void => controller.abort();
  const timer = setTimeout(onTimeout, deadlineMs);
  const external = options.signal;
  if (external !== undefined && !external.aborted)
    external.addEventListener("abort", onExternal, { once: true });

  try {
    const response = await fetchFn(USAGE_ENDPOINT, {
      method: "GET",
      redirect: "error",
      signal: controller.signal,
      headers: {
        authorization: `Bearer ${credential.access}`,
        "chatgpt-account-id": credential.accountID,
        "user-agent": USER_AGENT,
        accept: "application/json",
      },
    });

    if (response.status < 200 || response.status >= 300) {
      return { ok: false, reason: reasonForStatus(response.status) };
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!/json/i.test(contentType)) return { ok: false, reason: "invalid-response" };
    const contentLength = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
      return { ok: false, reason: "invalid-response" };
    }
    const text = await response.text();
    if (new TextEncoder().encode(text).length > MAX_RESPONSE_BYTES) {
      return { ok: false, reason: "invalid-response" };
    }
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return { ok: false, reason: "invalid-response" };
    }
    const windows = parseUsagePayload(payload);
    if (windows.length === 0) return { ok: false, reason: "invalid-response" };
    return { ok: true, data: { label: "ChatGPT account", windows, retrievedAt: now() } };
  } catch {
    // Timeout, external abort, or a transport-level failure (DNS, TLS,
    // refused connection, redirected request). The caller discards results
    // after an external abort, so the reason only needs to be honest.
    return { ok: false, reason: timedOut ? "timeout" : "network-error" };
  } finally {
    clearTimeout(timer);
    if (external !== undefined) external.removeEventListener("abort", onExternal);
  }
}
