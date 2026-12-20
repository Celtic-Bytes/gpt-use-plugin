/**
 * Pure presentation/view-model for the OpenAI Use TUI. No I/O, no Solid:
 * takes typed results from usage.ts / codex.ts plus a localizer and produces
 * display-ready rows, bars, compact lines, and dialog sections.
 *
 * Display rules (binding):
 * - A quota window with a usable percentage renders a bar; unknown or
 *   API-only data renders NO bar (a bar against an unknown total would be a
 *   false gauge). A real 0% remaining is shown distinctly from unknown.
 * - The sidebar and the compact line show QUOTA ONLY. When no usable quota
 *   exists they render a SPECIFIC localized state — initial loading,
 *   disabled, a short failure reason, or the "no usable data" line, with
 *   the /connect → OpenAI → Codex guidance for the login-related states —
 *   instead of one generic "quota unavailable". Retained stale data is
 *   always marked with its age and never presented as fresh. Local
 *   OpenCode-recorded stats are NEVER substituted for the remaining quota,
 *   in any widget.
 * - Local OpenCode-recorded usage appears only in the details dialog,
 *   labeled as separate from the quota: recorded input/output plus a USD
 *   estimate, never as an official bill, a balance, or the remaining quota.
 * - Durations never use calendar months; a 30-day window is "30d".
 * - Window periods are labeled from the reported duration (300 minutes ->
 *   "5h", 10080 minutes -> "7d"), never from an assumed plan name.
 * - Reset lines are factual: a future reset shows the countdown, a past
 *   one says so explicitly (no fabricated countdown or new quota), and a
 *   missing timestamp says the reset time is unavailable. The sidebar and
 *   the compact line stay concise (no absolute time): the compact line
 *   carries the countdown or the past indicator in parentheses and omits
 *   them entirely when no reset is reported; only the details dialog shows
 *   the full form with the absolute reset time.
 * - Each usable sidebar window stacks two rows: the period label with the
 *   muted metadata line (used percentage plus the concise reset) above the
 *   fixed bar and its right-aligned remaining percentage. Severity is
 *   conveyed by color and percentage, never by a duplicated warning line;
 *   failure reasons live in the dialog.
 * - State (level), thresholds, the most-restrictive pick, and the
 *   complement all use the UNROUNDED source values; only the bar cells
 *   and the displayed text are rounded. Displayed percentages are
 *   locale-aware with at most two decimals, insignificant trailing zeros
 *   suppressed, and a value that would round to an exact edge is shown as
 *   a strict inequality ("<0.01" / ">99.99") instead of a false 0/100.
 * - All text comes from catalogs (or safe normalized values); no raw ANSI.
 */
import type { LocalUsageResult } from "./usage.ts";
import type { CodexQuotaReason, CodexQuotaWindow } from "./codex.ts";
import type { QuotaDisplay } from "./quota-state.ts";
import type { Localizer } from "./i18n.ts";

/** Bar width in terminal cells (demo layout: 20). */
export const DEFAULT_BAR_WIDTH = 20;

/** Severity of a quota window, driving color and text emphasis. */
export type WindowLevel = "ok" | "warn" | "low" | "unknown";

/**
 * Semantic tone of a styled text fragment. The view model assigns tones,
 * never colors; the renderer (tui.tsx) resolves them to theme tokens.
 * - "label": the neutral base style (period labels, parameter names).
 * - "muted": secondary text (separators, reset clauses, notes, URLs, local
 *   values, the compact command hint and unavailable line).
 * - a {@link WindowLevel}: the window's severity color (unknown stays faint
 *   so it never looks like a known level).
 */
export type TextTone = "label" | "muted" | WindowLevel;

/** One styled fragment of a rendered line: text plus its semantic tone. */
export interface TextPart {
  readonly text: string;
  readonly tone: TextTone;
}

/** Remaining percentage thresholds: < low is low, < warn is warn, else ok. */
export const LOW_THRESHOLD = 20;
export const WARN_THRESHOLD = 50;

/** One quota window row for the sidebar. */
export interface WindowView {
  /** Stable per-window identity: `${limitId}:${role}` (a bucket can hold
   * both a primary and a secondary window with the same limitId). */
  readonly key: string;
  /** Period label derived from the reported duration when present
   * ("5h", "7d"), else the bucket label/id. Never an assumed plan name. */
  readonly label: string;
  /** 100 - usedPercent (UNROUNDED); null when the source did not report a
   * usable value. Drives level, thresholds, and the most-restrictive pick. */
  readonly remainingPct: number | null;
  /** The reported usedPercent, unrounded; null when unreported. */
  readonly usedPct: number | null;
  /** Whether a bar should be rendered (false for unknown / API-only). */
  readonly hasBar: boolean;
  /** Filled cells for the bar; only meaningful when hasBar. */
  readonly filledCells: number;
  /** Total cells for the bar. */
  readonly barCells: number;
  readonly level: WindowLevel;
  /** Remaining percent text for the row header, e.g. "99.6% remaining"
   * (localized); "unknown" when the source did not report a usable value. */
  readonly pctText: string;
  /** Used percent text, e.g. "0.4% used" (localized); "unknown" when the
   * source did not report a usable value. Reused verbatim by the dialog. */
  readonly usedText: string;
  /** Sidebar metadata line: "0.4% used · resets in 1h 42min". Empty for an
   * unknown window (its header already says "unknown"). No absolute time. */
  readonly metaLine: string;
  /** Concise factual reset clause for the sidebar metadata line: countdown
   * (future), concise "reported reset passed" (past), or "reset time
   * unavailable" (missing). No absolute time. The compact line renders its
   * own parenthesized clause from the source timestamp instead. */
  readonly resetShort: string;
  /** Full factual reset line for the details dialog: countdown + absolute
   * time (future), "Reported reset passed (time)" (past), or "Reset time
   * unavailable" (missing). */
  readonly resetText: string;
}

/** One label/value line (local stats). */
export interface StatLine {
  readonly label: string;
  readonly value: string;
}

/** Dialog section: a heading and styled text lines (parts per line). */
export interface DialogSection {
  readonly heading: string;
  readonly lines: TextPart[][];
}

/** Everything the sidebar widget renders (quota only): a single localized
 * "ChatGPT quota" title with its heading command hint, one row per reported
 * window, and the unavailable state when no usable quota exists. */
export interface SidebarView {
  readonly title: string;
  readonly windows: WindowView[];
  /** Localized state line, present whenever no usable quota window exists
   * (disabled, initial loading, a failed read with its specific short
   * reason, or no usable data). The full failure reason lives in the
   * details dialog; login-related states carry the /connect guidance.
   * Local stats are never substituted for it. */
  readonly unavailable?: string;
  /** Localized stale marking with age ("Stale · last read 5min ago"),
   * present whenever retained (stale) data is shown: the rows above are
   * never presented as fresh. Mutually exclusive with the usable-window
   * rendering of a failed read. */
  readonly staleNote?: string;
  /** Command hint for the heading row, with literal punctuation:
   * " (/openai-use)". Rendered as a faint inline span right after the bold
   * title; the sidebar has no footer. */
  readonly commandHint: string;
}

/** The compact one-line summary (composer slot): styled parts of the line
 * (their joined text is the pre-styling line) plus the picked severity. */
export interface CompactView {
  readonly parts: TextPart[];
  readonly level: WindowLevel;
}

/** The full details dialog content. */
export interface DialogView {
  readonly title: string;
  readonly updatedAt?: string;
  readonly sections: DialogSection[];
}

export interface ViewInput {
  readonly local: LocalUsageResult | undefined;
  /** The quota display state projected from the plugin's quota-state
   * tracker: fresh data, stale retained data (with the failure warning),
   * or the failure reason alone. `undefined` means no read has settled
   * yet (the initial loading state); disabled is carried by
   * {@link ViewInput.codexEnabled}. */
  readonly quota: QuotaDisplay | undefined;
  /** Whether the optional Codex adapter is enabled (option omitted or
   * `true`; an explicit `false` or an invalid value disables it). */
  readonly codexEnabled: boolean;
  /** Epoch ms "now" for countdowns. */
  readonly now: number;
  readonly localizer: Localizer;
  /** Bar width in cells (default {@link DEFAULT_BAR_WIDTH}, clamped 8-24). */
  readonly barWidth?: number;
}

/** Classify a remaining percentage into a severity level. */
export function levelFor(remainingPct: number | null): WindowLevel {
  if (remainingPct === null) return "unknown";
  if (remainingPct < LOW_THRESHOLD) return "low";
  if (remainingPct < WARN_THRESHOLD) return "warn";
  return "ok";
}

/**
 * Format a percentage for display: locale-aware, at most two decimal
 * digits, insignificant trailing zeros suppressed (99.6 -> "99.6",
 * 28 -> "28"). A positive value that would round to 0 is shown as "<0.01"
 * and a not-full value that would round to 100 as ">99.99" (with the
 * localized decimal separator), so a near-empty or nearly-full window
 * never displays as an exact edge. True 0 and true 100 stay exact.
 */
function formatPctValue(value: number, localizer: Localizer): string {
  const fmt = new Intl.NumberFormat(localizer.tag, { maximumFractionDigits: 2 });
  const text = fmt.format(value);
  if (value > 0 && text === fmt.format(0)) return `<${fmt.format(0.01)}`;
  if (value < 100 && text === fmt.format(100)) return `>${fmt.format(99.99)}`;
  return text;
}

/**
 * Build one window view. The source numbers stay UNROUNDED: state (level),
 * thresholds, the most-restrictive pick, and the complement all use exact
 * values; only the bar cells and the displayed text are rounded. 100% used
 * is shown as 0% remaining (not unknown); an unreported percentage stays
 * unknown and renders no bar.
 */
export function buildWindowView(
  window: CodexQuotaWindow,
  localizer: Localizer,
  now: number,
  barWidth: number,
  label?: string,
): WindowView {
  const usedPct = window.usedPercent;
  const remainingPct = usedPct === null ? null : 100 - usedPct;
  const level = levelFor(remainingPct);
  const hasBar = remainingPct !== null;
  const filledCells = hasBar ? Math.round(((remainingPct as number) / 100) * barWidth) : 0;

  let resetShort: string;
  let resetText: string;
  if (window.resetsAt !== undefined) {
    if (window.resetsAt * 1000 - now <= 0) {
      // The reported reset is already in the past: say so explicitly. The
      // concise form (sidebar/compact) carries no absolute time; the full
      // form (dialog) does. Never fabricate a countdown or a new quota.
      resetShort = localizer.t("resetPassedShort");
      resetText = `${localizer.t("resetPassed")} (${localizer.formatDateTime(window.resetsAt)})`;
    } else {
      // "resets in 1h 42min" — the concise countdown phrase; the full form
      // appends the absolute reset time for the details dialog.
      const countdown = localizer.formatCountdown(window.resetsAt, now);
      resetShort = countdown;
      resetText = `${countdown} (${localizer.formatDateTime(window.resetsAt)})`;
    }
  } else {
    // No reset timestamp reported: say the reset time is unavailable
    // (never invent one, and never read a missing timestamp as "unknown"
    // or as a duration-based reset).
    resetShort = localizer.t("resetUnavailableShort");
    resetText = localizer.t("resetUnavailable");
  }

  const pctText =
    remainingPct === null
      ? localizer.t("unknown")
      : localizer.tf("remaining", { pct: formatPctValue(remainingPct, localizer) });
  const usedText =
    usedPct === null
      ? localizer.t("unknown")
      : localizer.tf("used", { pct: formatPctValue(usedPct, localizer) });
  // Sidebar metadata line: used + concise reset. An unknown window has
  // nothing to add next to its "unknown" header, so it carries none.
  const metaLine = usedPct === null ? "" : `${usedText} · ${resetShort}`;

  return {
    key: `${window.limitId}:${window.role}`,
    // Period label from the reported duration ("5h", "7d") when present —
    // the two windows of one bucket share limitId/limitName, so the
    // duration is what distinguishes them. Never an assumed plan name.
    label:
      label ??
      (window.windowDurationMins !== undefined
        ? localizer.formatDuration(window.windowDurationMins * 60_000)
        : (window.limitName ?? window.limitId)),
    remainingPct,
    usedPct,
    hasBar,
    filledCells,
    barCells: barWidth,
    level,
    pctText,
    usedText,
    metaLine,
    resetShort,
    resetText,
  };
}

/** Pick the most restrictive known window (smallest remaining), if any. */
export function mostRestrictive(windows: readonly WindowView[]): WindowView | undefined {
  let best: WindowView | undefined;
  for (const w of windows) {
    if (w.remainingPct === null) continue;
    if (best === undefined || w.remainingPct < (best.remainingPct as number)) best = w;
  }
  return best;
}

/** Format the local stats section lines (recorded values + estimate). */
function buildLocalLines(
  local: LocalUsageResult,
  localizer: Localizer,
): { lines: StatLine[]; hasData: boolean } {
  if (!local.ok) return { lines: [], hasData: false };
  const d = local.data;
  if (!d.hasData) return { lines: [], hasData: false };
  return {
    lines: [
      { label: localizer.t("tokenInput"), value: localizer.formatTokens(d.tokens.input) },
      { label: localizer.t("tokenOutput"), value: localizer.formatTokens(d.tokens.output) },
      { label: localizer.t("tokenReasoning"), value: localizer.formatTokens(d.tokens.reasoning) },
      { label: localizer.t("tokenCacheRead"), value: localizer.formatTokens(d.tokens.cacheRead) },
      { label: localizer.t("tokenCacheWrite"), value: localizer.formatTokens(d.tokens.cacheWrite) },
      { label: localizer.t("costEstimate"), value: localizer.formatUSD(d.costUSD) },
    ],
    hasData: true,
  };
}

/** Localized full reason line for a quota read that did not succeed
 * (details dialog). Every reason maps to its own factual catalog text —
 * never a raw error, never an invented cause. */
export function codexReasonText(reason: CodexQuotaReason, localizer: Localizer): string {
  switch (reason) {
    case "disabled":
      return localizer.t("reasonDisabled");
    case "no-compatible-credential":
      return localizer.t("reasonNoCompatibleCredential");
    case "no-openai-login":
      return localizer.t("reasonNoOpenaiLogin");
    case "api-key-only":
      return localizer.t("reasonApiKeyOnly");
    case "incompatible-oauth":
      return localizer.t("reasonIncompatibleOauth");
    case "credential-lookup-failed":
      return localizer.t("reasonCredentialLookupFailed");
    case "auth-failed":
      return localizer.t("reasonAuthFailed");
    case "access-denied":
      return localizer.t("reasonAccessDenied");
    case "rate-limited":
      return localizer.t("reasonRateLimited");
    case "server-error":
      return localizer.t("reasonServerError");
    case "http-error":
      return localizer.t("reasonHttpError");
    case "timeout":
      return localizer.t("reasonTimeout");
    case "network-error":
      return localizer.t("reasonNetworkError");
    case "invalid-response":
      return localizer.t("reasonInvalidResponse");
    case "malformed-payload":
      return localizer.t("reasonMalformedPayload");
    case "no-quota-data":
      return localizer.t("noQuotaData");
  }
}

/**
 * Concise, localized diagnosis for a failed or data-less quota state, shown
 * in place of the generic "quota unavailable" line (sidebar state line and
 * compact fallback). The credential states carry DISTINCT plain labels,
 * each with the /connect → OpenAI → Codex guidance; every other failure
 * gets its own specific short reason. Visible labels avoid jargon (no
 * "endpoint"). Never raw errors, never a cause the adapter did not report.
 */
export function codexShortReason(reason: CodexQuotaReason, localizer: Localizer): string {
  switch (reason) {
    case "disabled":
      return localizer.t("stateDisabledShort");
    case "no-openai-login":
      return localizer.t("reasonNoOpenaiLoginShort");
    case "api-key-only":
      return localizer.t("reasonApiKeyOnlyShort");
    case "incompatible-oauth":
      return localizer.t("reasonIncompatibleOauthShort");
    case "no-compatible-credential":
      // Fail-closed fallback for exotic stored forms: sign-in guidance.
      return localizer.t("reasonSignInShort");
    case "auth-failed":
      return localizer.t("reasonAuthFailedShort");
    case "access-denied":
      return localizer.t("reasonAccessDeniedShort");
    case "rate-limited":
      return localizer.t("reasonRateLimitedShort");
    case "server-error":
      return localizer.t("reasonServerErrorShort");
    case "http-error":
      return localizer.t("reasonHttpErrorShort");
    case "timeout":
      return localizer.t("reasonTimeoutShort");
    case "network-error":
      return localizer.t("reasonNetworkErrorShort");
    case "credential-lookup-failed":
      return localizer.t("reasonCredentialLookupFailedShort");
    case "invalid-response":
    case "malformed-payload":
      return localizer.t("reasonInvalidResponseShort");
    case "no-quota-data":
      return localizer.t("reasonNoQuotaDataShort");
  }
}

/**
 * Build the sidebar view (quota only): a single localized "ChatGPT quota"
 * title with its heading command hint, one row per reported window (only
 * while at least one window is usable — a mixed result still shows its
 * unknown rows, without gauges), and a specific localized state line when
 * no usable quota exists: initial loading, disabled, the short failure
 * reason (with the /connect → OpenAI → Codex guidance for the login-related
 * states), or "no usable data". Retained stale data keeps its rows and is
 * marked with its age below them — never presented as fresh. Local
 * OpenCode-recorded stats are never shown here and never stand in for the
 * remaining quota. The full failure reason lives in the details dialog.
 */
export function buildSidebarView(input: ViewInput): SidebarView {
  const { quota, codexEnabled, now, localizer } = input;
  const barWidth = Math.min(24, Math.max(8, Math.round(input.barWidth ?? DEFAULT_BAR_WIDTH)));

  const windows: WindowView[] = [];
  let unavailable: string | undefined;
  let staleNote: string | undefined;

  if (!codexEnabled) {
    // Disabled: the specific localized state replaces the generic one.
    unavailable = localizer.t("stateDisabledShort");
  } else if (quota === undefined) {
    // Enabled, no read settled yet: the localized initial loading state
    // (distinct from a failure and from "no data").
    unavailable = localizer.t("stateLoading");
  } else if (quota.kind === "unavailable") {
    // Failed read or no usable data: the specific short diagnosis, with the
    // /connect guidance for the login-related states. The full reason stays
    // in the details dialog.
    unavailable = codexShortReason(quota.reason, localizer);
  } else {
    // Fresh or stale: render the windows. Stale data (retained across
    // transient failures, already reset-filtered by the tracker display)
    // carries the age marking and is never presented as fresh.
    const all = quota.snapshot.windows.map((w) => buildWindowView(w, localizer, now, barWidth));
    if (all.some((w) => w.remainingPct !== null)) {
      // At least one usable window: show every reported row; unknown ones
      // render without gauges or metadata.
      windows.push(...all);
      if (quota.kind === "stale") {
        staleNote = localizer.tf("staleNote", {
          age: localizer.formatDuration(now - quota.snapshot.retrievedAt),
        });
      }
    } else {
      // No usable window (none reported, or all unknown): show the specific
      // "no usable data" state only — no unknown rows beside it — instead
      // of substituting local stats or inventing a gauge.
      unavailable = localizer.t("reasonNoQuotaDataShort");
    }
  }

  return {
    title: localizer.t("sidebarTitle"),
    windows,
    ...(unavailable !== undefined ? { unavailable } : {}),
    ...(staleNote !== undefined ? { staleNote } : {}),
    // Literal punctuation around the catalog command: the heading renders
    // it as a faint inline span after the bold title.
    commandHint: ` (${localizer.t("command")})`,
  };
}

/** Maximum length (characters) of the compact unavailable fallback line
 * including its command hint; the hint is appended only while the combined
 * line fits. The successful quota line carries no hint and no length cap. */
export const COMPACT_MAX_LEN = 64;

/** Append the command hint when the combined line still fits. */
function withCommand(text: string, localizer: Localizer): string {
  const candidate = `${text} · ${localizer.t("command")}`;
  return candidate.length <= COMPACT_MAX_LEN ? candidate : text;
}

/**
 * Build the compact one-line summary as styled parts: one segment per
 * reported window with a usable percentage, in adapter order (primary then
 * secondary), with dynamically reported labels and durations — the
 * localized label prefix in the base style, the bare remaining percentage
 * alone in the window's severity color, and the reset in parentheses (a
 * direct future countdown, or the localized past-reset indicator for a past
 * or equal timestamp; no parentheses at all when no reset is reported) in
 * the muted style. Windows are separated by a single space; a successful
 * line carries no command hint. Retained stale data appends the localized
 * stale marking with its age — never presented as fresh. Unknown windows
 * are omitted, a real 0% stays distinct from unknown, and local
 * OpenCode-recorded stats are never substituted for the remaining quota.
 * When no window is usable the line falls back to the specific localized
 * state (initial loading, disabled, short failure reason, or "no usable
 * data"; concise, with its command hint appended while the combined line
 * still fits {@link COMPACT_MAX_LEN}).
 */
export function buildCompactView(input: ViewInput): CompactView {
  const { quota, codexEnabled, now, localizer } = input;
  const barWidth = Math.min(24, Math.max(8, Math.round(input.barWidth ?? DEFAULT_BAR_WIDTH)));

  if (codexEnabled && quota !== undefined && quota.kind !== "unavailable") {
    const views = quota.snapshot.windows.map((w) => buildWindowView(w, localizer, now, barWidth));
    const worst = mostRestrictive(views);
    if (worst) {
      const parts: TextPart[] = [];
      quota.snapshot.windows.forEach((source, index) => {
        const view = views[index];
        // Unknown windows are omitted entirely: never a "0%", never a
        // placeholder beside the known ones.
        if (view.remainingPct === null) return;
        if (parts.length > 0) parts.push({ text: " ", tone: "muted" });
        parts.push({
          text: localizer.tf("compactLabelPrefix", { label: view.label }),
          tone: "label",
        });
        parts.push({
          text: localizer.tf("compactPct", { pct: formatPctValue(view.remainingPct, localizer) }),
          tone: view.level,
        });
        if (source.resetsAt !== undefined) {
          // Factual reset in parentheses, computed from the source
          // timestamp (never parsed from a localized string): a direct
          // future countdown, or the localized past indicator for a past or
          // equal timestamp — never a fabricated countdown.
          const diffMs = source.resetsAt * 1000 - now;
          const clause =
            diffMs <= 0 ? localizer.t("resetPassedShort") : localizer.formatDuration(diffMs);
          parts.push({ text: ` (${clause})`, tone: "muted" });
        }
      });
      if (quota.kind === "stale") {
        // Stale data is visibly marked with its age: the countdown alone
        // could suggest freshness, so the marking always follows.
        parts.push({
          text: ` · ${localizer.tf("staleNote", {
            age: localizer.formatDuration(now - quota.snapshot.retrievedAt),
          })}`,
          tone: "muted",
        });
      }
      // The aggregate level keeps the most-restrictive pick.
      return { parts, level: worst.level };
    }
  }

  // Fallback state line: the specific localized diagnosis (not the generic
  // "quota unavailable"), with its command hint appended while it fits.
  let stateText: string;
  if (!codexEnabled) stateText = localizer.t("stateDisabledShort");
  else if (quota === undefined) stateText = localizer.t("stateLoading");
  else if (quota.kind === "unavailable") stateText = codexShortReason(quota.reason, localizer);
  else stateText = localizer.t("reasonNoQuotaDataShort"); // no usable window in the data
  return {
    parts: [{ text: withCommand(stateText, localizer), tone: "muted" }],
    level: "unknown",
  };
}

/** Build the details dialog content (styled parts; no raw ANSI). */
export function buildDialogView(input: ViewInput): DialogView {
  const { local, quota, codexEnabled, now, localizer } = input;
  const barWidth = Math.min(24, Math.max(8, Math.round(input.barWidth ?? DEFAULT_BAR_WIDTH)));
  const sections: DialogSection[] = [];
  // Notes, status, and secondary lines are a single muted part.
  const muted = (text: string): TextPart[] => [{ text, tone: "muted" }];

  // 1) Quota first: the ChatGPT account linked through the OpenCode login.
  const codexSection: DialogSection = { heading: localizer.t("codexHeading"), lines: [] };
  codexSection.lines.push(muted(localizer.t("codexNote")));
  if (!codexEnabled) {
    codexSection.lines.push(muted(localizer.t("quotaUnavailable")));
    codexSection.lines.push(muted(localizer.t("reasonDisabled")));
  } else if (quota === undefined) {
    // Enabled, first read still in flight: the localized loading state
    // (distinct from a failure and from "no data").
    codexSection.lines.push(muted(localizer.t("stateLoading")));
  } else if (quota.kind === "unavailable") {
    codexSection.lines.push(muted(localizer.t("quotaUnavailable")));
    codexSection.lines.push(muted(codexReasonText(quota.reason, localizer)));
  } else {
    // Fresh or stale data. Retained stale data is marked with its age
    // first and carries the failure that triggered the retention after
    // the window rows — never presented as fresh.
    if (quota.kind === "stale") {
      codexSection.lines.push(
        muted(
          localizer.tf("staleNote", {
            age: localizer.formatDuration(now - quota.snapshot.retrievedAt),
          }),
        ),
      );
    }
    for (const w of quota.snapshot.windows) {
      const view = buildWindowView(w, localizer, now, barWidth);
      // Period label base; remaining and used values in the window's
      // severity color (an unknown window never looks like a known
      // level); separators and the reset clause muted. The joined text
      // matches the pre-styling line; an unknown window shows its used
      // text only once (skips the separate used part).
      const parts: TextPart[] = [
        { text: `${view.label}: `, tone: "label" },
        { text: view.pctText, tone: view.level },
      ];
      if (view.usedPct !== null) {
        parts.push({ text: " · ", tone: "muted" }, { text: view.usedText, tone: view.level });
      }
      parts.push({ text: ` · ${view.resetText}`, tone: "muted" });
      codexSection.lines.push(parts);
    }
    if (quota.snapshot.windows.length === 0) {
      codexSection.lines.push(muted(localizer.t("quotaUnavailable")));
      codexSection.lines.push(muted(localizer.t("noQuotaData")));
    } else if (!quota.snapshot.windows.some((w) => w.usedPercent !== null)) {
      codexSection.lines.push(muted(localizer.t("quotaUnavailable")));
    }
    if (quota.kind === "stale") {
      // The failure that triggered the retention is part of the details.
      codexSection.lines.push(muted(codexReasonText(quota.reason, localizer)));
    }
  }
  sections.push(codexSection);

  // 2) Local OpenCode-recorded usage (30 days): explicitly separate from,
  // and never a substitute for, the quota above. Parameter names are base;
  // the recorded values are muted (local metrics carry no quota severity).
  const localSection: DialogSection = { heading: localizer.t("localHeading"), lines: [] };
  if (local?.ok && local.data.hasData) {
    for (const line of buildLocalLines(local, localizer).lines) {
      localSection.lines.push([
        { text: `${line.label}: `, tone: "label" },
        { text: line.value, tone: "muted" },
      ]);
    }
  } else if (local?.ok) {
    localSection.lines.push(muted(localizer.t("noLocalData")));
  } else if (local === undefined) {
    // Not fetched yet (the read starts when the dialog opens): loading is
    // distinct from a failed read and from "no recorded usage".
    localSection.lines.push(muted(localizer.t("localLoading")));
  } else {
    localSection.lines.push(muted(localizer.t("errorStats")));
  }
  localSection.lines.push(muted(localizer.t("localScopeNote")));
  sections.push(localSection);

  // 3) Official dashboards (links only; the plugin never fetches them).
  // Names are base; URLs are muted. The joined text matches the catalog's
  // pre-split strings.
  sections.push({
    heading: localizer.t("dashboardsHeading"),
    lines: [
      [
        { text: localizer.t("dashboardModern"), tone: "label" },
        { text: localizer.t("dashboardModernUrl"), tone: "muted" },
      ],
      [
        { text: localizer.t("dashboardCodex"), tone: "label" },
        { text: localizer.t("dashboardCodexUrl"), tone: "muted" },
      ],
      [
        { text: localizer.t("dashboardApi"), tone: "label" },
        { text: localizer.t("dashboardApiUrl"), tone: "muted" },
      ],
    ],
  });

  // "Updated …" comes from a FRESH successful quota snapshot itself: a
  // loading, failed, disabled, or retained-stale state carries none — the
  // successful timestamp stays distinct from failed attempts, and stale
  // data is marked with its age instead.
  const updatedAt =
    input.codexEnabled && quota !== undefined && quota.kind === "fresh"
      ? localizer.tf("updatedAt", {
          time: localizer.formatDateTime(Math.floor(quota.snapshot.retrievedAt / 1000)),
        })
      : undefined;

  return {
    title: localizer.t("detailsTitle"),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    sections,
  };
}
