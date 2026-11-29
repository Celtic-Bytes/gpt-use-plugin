/**
 * Optional, official-only adapter for the local Codex CLI app-server
 * (https://developers.openai.com/codex/app-server, "Auth endpoints" section).
 *
 * Design constraints (binding):
 * - Enabled exclusively by the caller (plugin option `codexQuota: true`).
 *   The account must already be signed in in the local Codex CLI; this
 *   adapter performs no login flow and never executes prompts or models.
 * - Fixed command and args, no shell, user home as cwd (not the project),
 *   stdio transport only (no public listener).
 * - Codex owns its auth. No direct HTTP/fetch, no scraping, no undocumented
 *   endpoints, no secrets copied from OpenCode.
 * - Minimal environment allowlist for the child; never credential or
 *   arbitrary backend URL variables.
 * - Fresh data only. On any failure the previous snapshot must not be shown
 *   (callers clear it). No raw plan, credit, email, or user details are
 *   retained; only normalized quota fields.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { homedir } from "node:os";

/** Client identity sent in `initialize.params.clientInfo`. */
export const CODEX_CLIENT_INFO = Object.freeze({
  name: "openai_use",
  title: "OpenAI Use",
  version: "0.1.0",
});

/** Fixed deadline for the whole read sequence, in milliseconds. */
export const DEFAULT_DEADLINE_MS = 6000;
/** Maximum size of a single JSONL line, in bytes. */
export const MAX_LINE_BYTES = 256 * 1024;
/** Maximum cumulative stdout size, in bytes. */
export const MAX_TOTAL_BYTES = 256 * 1024;
/** Maximum number of quota buckets retained. */
export const MAX_WINDOWS = 8;

/** Why the Codex quota read did not produce fresh data. */
export type CodexQuotaReason =
  | "disabled"
  | "executable-unavailable"
  | "not-chatgpt"
  | "no-quota-data"
  | "failed";

/**
 * Role of a window inside a bucket. The published payload reports a
 * `primary` window and (for ChatGPT plans) a `secondary` one on the SAME
 * bucket — e.g. the 5-hour window plus the weekly window
 * (app-server docs, "6) Rate limits (ChatGPT)").
 */
export type CodexWindowRole = "primary" | "secondary";

/** One normalized quota window. Only display-safe fields. */
export interface CodexQuotaWindow {
  /** Sanitized, bounded, ASCII-stable bucket identifier. */
  readonly limitId: string;
  /** Which window of the bucket this is; with `limitId` it is the stable
   * per-window identity (a bucket yields at most one window per role). */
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
 * A fresh, in-memory snapshot of the locally signed-in Codex account.
 * `label` is the explicit scope: this is the local Codex CLI account, which
 * may differ from the OpenCode connection.
 */
export interface CodexQuotaSnapshot {
  readonly label: "Local Codex account";
  readonly windows: readonly CodexQuotaWindow[];
  /** Epoch ms when the fresh read completed. */
  readonly retrievedAt: number;
}

export type CodexQuotaResult =
  | { readonly ok: true; readonly data: CodexQuotaSnapshot }
  | { readonly ok: false; readonly reason: CodexQuotaReason };

/**
 * Default fallback panel URLs, by auth style. These are links shown to the
 * user; the plugin never fetches them.
 */
export const FALLBACK_DASHBOARD_URLS = Object.freeze({
  /** Modern "Sign in with ChatGPT". */
  modern: "https://chatgpt.com/settings/usage",
  /** Codex CLI / Codex plans. */
  codex: "https://chatgpt.com/codex/settings/usage",
  /** API usage and billing (separate from rate limits). */
  api: "https://platform.openai.com/usage",
});

/** Minimal child surface the adapter drives; `node:child_process` conforms. */
export interface CodexChildLike {
  readonly stdin: {
    write(chunk: string): boolean;
    on(event: "error", cb: (...args: unknown[]) => void): unknown;
    destroy(): void;
  };
  readonly stdout: {
    on(event: "data", cb: (chunk: Buffer | string) => void): unknown;
    on(event: "end" | "error", cb: (...args: unknown[]) => void): unknown;
    destroy(): void;
  };
  readonly stderr: {
    on(event: "data" | "error", cb: (...args: unknown[]) => void): unknown;
    destroy(): void;
  };
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "error" | "exit", cb: (...args: unknown[]) => void): unknown;
}

export interface CodexSpawnOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly stdio: ["pipe", "pipe", "pipe"];
}

/** Injectable spawn seam (tests substitute a scripted fake child). */
export type CodexSpawnFn = (
  command: string,
  args: readonly string[],
  options: CodexSpawnOptions,
) => CodexChildLike;

/**
 * Build the minimal environment allowlist for the Codex child.
 * Only OS/runtime fields needed to run the executable and reach the
 * Codex auth it already stores (PATH/Path, HOME, Windows profile vars,
 * XDG dirs, CODEX_HOME, locale). Never credential or arbitrary backend
 * URL variables.
 */
const POSIX_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",
] as const;
const WINDOWS_ENV_ALLOWLIST = [
  "Path",
  "PATH",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "SystemRoot",
  "SYSTEMROOT",
] as const;
const LOCALE_ENV_ALLOWLIST = ["LC_ALL", "LC_MESSAGES", "LANG"] as const;

export function buildCodexEnv(
  source: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  const names = [...(platform === "win32" ? WINDOWS_ENV_ALLOWLIST : POSIX_ENV_ALLOWLIST), ...LOCALE_ENV_ALLOWLIST, "CODEX_HOME"];
  for (const name of names) {
    const value = source[name];
    if (typeof value === "string" && value.length > 0) out[name] = value;
  }
  return out;
}

/** Default spawn: fixed command/args, no shell, user home as cwd. */
const defaultSpawn: CodexSpawnFn = (command, args, options) => {
  const child: ChildProcess = spawn(command, [...args], {
    cwd: options.cwd,
    env: options.env,
    stdio: options.stdio,
    shell: false,
  });
  return child as unknown as CodexChildLike;
};

export interface CodexQuotaReadOptions {
  /** Must be exactly `true` (plugin option `codexQuota: true`); otherwise the read is disabled. */
  readonly enabled?: boolean;
  /** Injectable spawn seam for tests. */
  readonly spawn?: CodexSpawnFn;
  /** Injectable executable name (tests); defaults to `codex` / `codex.exe`. */
  readonly command?: string;
  /** Injectable environment snapshot; defaults to `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
  /** Injectable platform (tests); defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
  /** Injectable cwd (tests); defaults to the user home (never the project). */
  readonly cwd?: string;
  /** Injectable clock; defaults to `Date.now`. */
  readonly now?: () => number;
  /** Injectable deadline in ms; defaults to {@link DEFAULT_DEADLINE_MS}. */
  readonly deadlineMs?: number;
  /** Abort the in-flight read. */
  readonly signal?: AbortSignal;
}

/**
 * Read fresh ChatGPT rate-limit data from the local Codex CLI app-server.
 *
 * Sequence (newline JSONL over stdio): `initialize` with
 * `clientInfo {name:"openai_use",title:"OpenAI Use",version:"0.1.0"}` ->
 * `initialized` -> `account/read` with `{refreshToken:false}` -> only when
 * `account.type === "chatgpt"`, `account/rateLimits/read`. No other methods
 * are ever sent: no login, no tools, no threads/turns, no reset redemption.
 * Unsolicited notifications are ignored; server-initiated requests fail
 * closed. The child is always killed, its streams destroyed, and the timer
 * cleared before resolving.
 */
export async function readCodexQuota(options: CodexQuotaReadOptions = {}): Promise<CodexQuotaResult> {
  if (options.enabled !== true) return { ok: false, reason: "disabled" };
  if (options.signal?.aborted) return { ok: false, reason: "failed" };

  const platform = options.platform ?? process.platform;
  const spawnFn = options.spawn ?? defaultSpawn;
  const command = options.command ?? (platform === "win32" ? "codex.exe" : "codex");
  const args = ["app-server", "--listen", "stdio://"];
  const env = buildCodexEnv(options.env ?? process.env, platform);
  const cwd = options.cwd ?? homedir();
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const now = options.now ?? Date.now;

  let child: CodexChildLike;
  try {
    child = spawnFn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  } catch {
    return { ok: false, reason: "executable-unavailable" };
  }

  const signal = options.signal;
  return await new Promise<CodexQuotaResult>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let totalBytes = 0;
    let buffer = "";
    let phase: "init" | "account" | "limits" = "init";
    let expectedId = 1;

    const finish = (result: CodexQuotaResult): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      try {
        child.stdin.destroy();
      } catch {
        // stream already closed
      }
      try {
        child.stdout.destroy();
      } catch {
        // stream already closed
      }
      try {
        child.stderr.destroy();
      } catch {
        // stream already closed
      }
      try {
        child.kill("SIGKILL");
      } catch {
        // child already gone
      }
      resolve(result);
    };

    const onAbort = (): void => finish({ ok: false, reason: "failed" });
    if (signal) signal.addEventListener("abort", onAbort, { once: true });

    const send = (message: Record<string, unknown>): void => {
      if (settled) return;
      try {
        child.stdin.write(JSON.stringify(message) + "\n");
      } catch {
        finish({ ok: false, reason: "failed" });
      }
    };

    const accountReadResult = (result: unknown): void => {
      const account = (result && typeof result === "object" ? (result as { account?: unknown }).account : undefined);
      const type = account && typeof account === "object" ? (account as { type?: unknown }).type : undefined;
      if (type !== "chatgpt") {
        // Not signed in with ChatGPT (null account, API key, Bedrock, ...).
        finish({ ok: false, reason: "not-chatgpt" });
        return;
      }
      phase = "limits";
      expectedId = 3;
      // No-param method: the docs example omits `params` entirely.
      send({ method: "account/rateLimits/read", id: 3 });
    };

    const limitsReadResult = (result: unknown): void => {
      const windows = parseRateLimitsPayload(result);
      if (windows.length === 0) {
        finish({ ok: false, reason: "no-quota-data" });
        return;
      }
      finish({ ok: true, data: { label: "Local Codex account", windows, retrievedAt: now() } });
    };

    const handleLine = (line: string): void => {
      if (settled) return;
      const trimmed = line.trim();
      if (trimmed === "") return;
      let message: unknown;
      try {
        message = JSON.parse(trimmed);
      } catch {
        // Unparseable line (log noise, partial write): ignore safely.
        return;
      }
      if (!message || typeof message !== "object") return;
      const msg = message as { id?: unknown; method?: unknown; result?: unknown; error?: unknown };
      const hasId = typeof msg.id === "number" || typeof msg.id === "string";
      const hasMethod = typeof msg.method === "string";
      if (hasMethod && hasId) {
        // Server-initiated request: fail closed; we never answer them.
        finish({ ok: false, reason: "failed" });
        return;
      }
      if (hasMethod && !hasId) return; // unsolicited notification: ignore
      if (!hasId) return;
      if (msg.error !== undefined) {
        finish({ ok: false, reason: "failed" });
        return;
      }
      if (String(msg.id) !== String(expectedId)) return; // stale or foreign response
      if (phase === "init") {
        phase = "account";
        expectedId = 2;
        send({ method: "initialized", params: {} });
        send({ method: "account/read", id: 2, params: { refreshToken: false } });
      } else if (phase === "account") {
        accountReadResult(msg.result);
      } else {
        limitsReadResult(msg.result);
      }
    };

    child.stdout.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      totalBytes += Buffer.byteLength(text, "utf8");
      if (totalBytes > MAX_TOTAL_BYTES) {
        finish({ ok: false, reason: "failed" });
        return;
      }
      buffer += text;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) {
          finish({ ok: false, reason: "failed" });
          return;
        }
        handleLine(line);
        if (settled) return;
      }
      if (Buffer.byteLength(buffer, "utf8") > MAX_LINE_BYTES) {
        finish({ ok: false, reason: "failed" });
      }
    });
    child.stdout.on("end", () => {
      // Server closed stdout early; the exit path or deadline fails it.
    });
    child.stdout.on("error", () => finish({ ok: false, reason: "failed" }));
    // Discard stderr entirely: never surface protocol or raw errors, and
    // never let them carry user/account names into our output.
    child.stderr.on("data", () => {});
    child.stderr.on("error", () => {});
    child.stdin.on("error", () => finish({ ok: false, reason: "failed" }));

    child.on("error", (err: unknown) => {
      const code = err && typeof err === "object" && "code" in err ? (err as { code?: unknown }).code : undefined;
      if (code === "ENOENT" || code === "EACCES") {
        finish({ ok: false, reason: "executable-unavailable" });
      } else {
        finish({ ok: false, reason: "failed" });
      }
    });
    child.on("exit", () => {
      if (!settled) finish({ ok: false, reason: "failed" });
    });

    timer = setTimeout(() => finish({ ok: false, reason: "failed" }), deadlineMs);
    send({ method: "initialize", id: 1, params: { clientInfo: { ...CODEX_CLIENT_INFO } } });
  });
}

/**
 * Sanitize a value into a bounded, display-safe string.
 *
 * Strips, in order: OSC sequences (ESC `]` … BEL/ESC `\`), CSI sequences
 * (ESC `[` … final byte), any other escape sequences, C0 controls, C1
 * controls (0x80–0x9F), and Unicode bidi overrides / zero-width / format
 * characters that could reorder, hide, or spoof text. The OSC/CSI strips
 * must run before the bare control strip or their parameter text ("[31m")
 * would survive. The result is never used for control flow; it is display
 * text only, and never carries credentials, raw payloads, or errors.
 */
function sanitizeDisplay(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value
    .replace(/\u001b\][\s\S]*?(\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-9;?]*[ -/]*[A-Za-z]/g, "")
    .replace(/\u001b[@-Z\\-_]/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff]/g, "")
    .trim();
  if (cleaned === "") return undefined;
  return cleaned.slice(0, max);
}

/** Bounded ASCII-stable identifier for a bucket. */
function safeLimitId(value: unknown, index: number): string {
  if (typeof value === "string") {
    const cleaned = value.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
    if (cleaned.length > 0) return cleaned;
  }
  return `limit-${index + 1}`;
}

const WINDOW_ROLES: readonly CodexWindowRole[] = ["primary", "secondary"];

/** Normalize one raw window (a bucket's `primary` or `secondary`). */
function normalizeWindowFields(raw: unknown): {
  usedPercent: number | null;
  windowDurationMins?: number;
  resetsAt?: number;
} | null {
  if (!raw || typeof raw !== "object") return null;
  const w = raw as { usedPercent?: unknown; windowDurationMins?: unknown; resetsAt?: unknown };
  const usedPercent =
    typeof w.usedPercent === "number" && Number.isFinite(w.usedPercent) && w.usedPercent >= 0 && w.usedPercent <= 100
      ? w.usedPercent
      : null;
  const windowDurationMins =
    typeof w.windowDurationMins === "number" && Number.isFinite(w.windowDurationMins) && w.windowDurationMins > 0
      ? w.windowDurationMins
      : undefined;
  const resetsAt =
    typeof w.resetsAt === "number" && Number.isFinite(w.resetsAt) && w.resetsAt > 0 ? w.resetsAt : undefined;
  if (usedPercent === null && windowDurationMins === undefined && resetsAt === undefined) return null;
  const out: { usedPercent: number | null; windowDurationMins?: number; resetsAt?: number } = { usedPercent };
  if (windowDurationMins !== undefined) out.windowDurationMins = windowDurationMins;
  if (resetsAt !== undefined) out.resetsAt = resetsAt;
  return out;
}

/**
 * Normalize one raw bucket to its usable windows (0–2). The published shape
 * carries a `primary` and a `secondary` window on the SAME bucket, so both
 * are normalized when present (a secondary-only bucket is kept). Bucket
 * identity (limitId/limitName) is retained on every window of the bucket;
 * the role makes each window's identity stable.
 */
function normalizeBucket(raw: unknown, index: number): CodexQuotaWindow[] {
  if (!raw || typeof raw !== "object") return [];
  const b = raw as {
    limitId?: unknown;
    limitName?: unknown;
    primary?: unknown;
    secondary?: unknown;
  };
  const limitName = sanitizeDisplay(b.limitName, 48);
  const out: CodexQuotaWindow[] = [];
  for (const role of WINDOW_ROLES) {
    const fields = normalizeWindowFields(b[role]);
    if (!fields) continue;
    out.push({
      limitId: safeLimitId(b.limitId ?? `limit-${index + 1}`, index),
      role,
      ...(limitName !== undefined ? { limitName } : {}),
      ...fields,
    });
  }
  return out;
}

/**
 * Normalize an `account/rateLimits/read` result.
 *
 * Prefers `rateLimitsByLimitId` (multi-bucket view) when it yields usable
 * windows; otherwise falls back to the backward-compatible single-bucket
 * `rateLimits` view — never both, so no bucket is duplicated. Each bucket
 * contributes its `primary` and `secondary` windows (see
 * {@link normalizeBucket}). Retains only normalized fields: no plan type,
 * no reset credits, no emails or user details. Window durations are
 * expressed in minutes; a 30-day window is shown as days, never as a
 * calendar month.
 */
export function parseRateLimitsPayload(result: unknown): CodexQuotaWindow[] {
  if (!result || typeof result !== "object") return [];
  const payload = result as { rateLimitsByLimitId?: unknown; rateLimits?: unknown };

  const fromMap = (): CodexQuotaWindow[] => {
    const byId = payload.rateLimitsByLimitId;
    if (!byId || typeof byId !== "object" || Array.isArray(byId)) return [];
    const windows: CodexQuotaWindow[] = [];
    const seen = new Set<string>();
    let index = 0;
    for (const raw of Object.values(byId as Record<string, unknown>)) {
      if (windows.length >= MAX_WINDOWS) break;
      for (const window of normalizeBucket(raw, index)) {
        if (windows.length >= MAX_WINDOWS) break;
        let id = window.limitId;
        if (seen.has(`${id}:${window.role}`)) {
          // Another map entry sanitized to the same bucket id + role: keep
          // both with a stable numeric suffix.
          let n = windows.length + 1;
          while (seen.has(`${id}-${n}:${window.role}`)) n += 1;
          id = `${id}-${n}`;
        }
        seen.add(`${id}:${window.role}`);
        windows.push(id === window.limitId ? window : { ...window, limitId: id });
      }
      index += 1;
    }
    return windows;
  };

  const fromSingle = (): CodexQuotaWindow[] => {
    const single = payload.rateLimits as { limitId?: unknown } | undefined;
    if (!single || typeof single !== "object") return [];
    return normalizeBucket(single, 0).slice(0, MAX_WINDOWS);
  };

  const multi = fromMap();
  return multi.length > 0 ? multi : fromSingle();
}

