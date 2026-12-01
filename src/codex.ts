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
  // The main bucket holds at most these two windows; no further bounding.
  return out;
}

export interface CodexQuotaReadOptions {
  /** Must be exactly `true` (plugin option `codexQuota: true`); otherwise the read is disabled. */
  readonly enabled?: boolean;
  /** Injectable credential seam (tests substitute a scripted list); the
   * TUI wires it to `client.credential.list({ signal })`. The shared
   * {@link AbortSignal} bounds and cancels the lookup within the whole-read
   * deadline. When absent, no compatible credential can be found and the
   * read fails closed. No-argument doubles remain valid. */
  readonly listCredentials?: (signal: AbortSignal) => Promise<readonly CredentialEntry[]>;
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

  const fetchFn = options.fetch ?? fetch;
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const now = options.now ?? Date.now;

  // One abort controller bounds the WHOLE read — credential lookup and the
  // request — from the start, with a single deadline (no reset between
  // stages). Both the credential seam and the fetch receive this signal, so
  // a hung or slow credential lookup can no longer run past the deadline or
  // survive a cancellation.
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

  // The single typed mapping for any cancellation (deadline or external).
  // It reads `timedOut` at settle time, so a lookup or request that rejects
  // right after the deadline reports "timeout", not "network-error".
  const cancelled = (): CodexQuotaResult => ({
    ok: false,
    reason: timedOut ? "timeout" : "network-error",
  });

  // The async work: credential lookup, then the single GET, with all the
  // response guards. It re-checks the shared signal after EVERY await — the
  // credential list, the response, and the body — so a late result never
  // advances past a cancellation (a late fetch must not have its body read,
  // a late body must not be encoded or parsed). One outer guard maps every
  // failure — a rejecting lookup, a transport failure (DNS, TLS, refused
  // connection, redirected request, an abort landing on fetch or the body
  // read), or an unexpected runtime error — to a typed reason; this never
  // throws.
  const operation = (async (): Promise<CodexQuotaResult> => {
    try {
      const entries = await listCredentials(controller.signal);
      // Cancelled while the lookup was in flight: settle now; a late
      // credential list must not advance into a request.
      if (controller.signal.aborted) return cancelled();

      const credential = resolveQuotaCredential(entries);
      if (credential === undefined) return { ok: false, reason: "no-compatible-credential" };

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
      // A late response must not be inspected after a cancellation.
      if (controller.signal.aborted) return cancelled();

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
      // A late body must not be encoded or parsed after a cancellation.
      if (controller.signal.aborted) return cancelled();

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
      // The deadline may have fired while the body was being read; a late
      // success must not be presented as a fresh read.
      if (controller.signal.aborted) return cancelled();
      return { ok: true, data: { label: "ChatGPT account", windows, retrievedAt: now() } };
    } catch {
      return cancelled();
    }
  })();

  // A single typed cancellation: resolves the moment the shared signal
  // aborts (deadline or external), so the read settles at cancellation even
  // if the work never settles or ignores its signal. The named listener is
  // removed on every terminal path by the finally below.
  let settleCancellation!: (result: CodexQuotaResult) => void;
  const onCancellation = (): void => settleCancellation(cancelled());
  const cancellation = new Promise<CodexQuotaResult>((resolve) => {
    settleCancellation = resolve;
    if (controller.signal.aborted) {
      resolve(cancelled());
      return;
    }
    controller.signal.addEventListener("abort", onCancellation, { once: true });
  });

  try {
    // One race: whichever of the work and the typed cancellation settles
    // first decides the result. The work never throws (every failure maps to
    // a typed reason), so the race always settles.
    return await Promise.race([operation, cancellation]);
  } finally {
    clearTimeout(timer);
    controller.signal.removeEventListener("abort", onCancellation);
    if (external !== undefined) external.removeEventListener("abort", onExternal);
  }
}
