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
 *   exists (disabled, not read yet, failure, no data, or all windows
 *   unknown) they render a clear localized "quota unavailable" state plus
 *   the command hint. Local OpenCode-recorded stats are NEVER substituted
 *   for the remaining quota, in any widget.
 * - Local OpenCode-recorded usage appears only in the details dialog,
 *   labeled as separate from the quota: recorded input/output plus a USD
 *   estimate, never as an official bill, a balance, or the remaining quota.
 * - Durations never use calendar months; a 30-day window is "30d".
 * - Window periods are labeled from the reported duration (300 minutes ->
 *   "5h", 10080 minutes -> "7d"), never from an assumed plan name.
 * - Reset lines are factual: a future reset shows the countdown, a past
 *   one says so explicitly (no fabricated countdown or new quota), and a
 *   missing timestamp says the reset time is unavailable. The sidebar and
 *   compact line use the concise form (no absolute time); only the details
 *   dialog shows the full form with the absolute reset time.
 * - The sidebar row header carries the remaining percentage only; one
 *   muted metadata line carries the used percentage plus the concise
 *   reset. Severity is conveyed by color and percentage, never by a
 *   duplicated warning line; failure reasons live in the dialog.
 * - State (level), thresholds, the most-restrictive pick, and the
 *   complement all use the UNROUNDED source values; only the bar cells
 *   and the displayed text are rounded. Displayed percentages are
 *   locale-aware with at most two decimals, insignificant trailing zeros
 *   suppressed, and a value that would round to an exact edge is shown as
 *   a strict inequality ("<0.01" / ">99.99") instead of a false 0/100.
 * - All text comes from catalogs (or safe normalized values); no raw ANSI.
 */
import type { LocalUsageResult } from "./usage.ts";
import type { CodexQuotaReason, CodexQuotaResult, CodexQuotaWindow } from "./codex.ts";
import type { Localizer } from "./i18n.ts";

/** Bar width in terminal cells (demo layout: 20). */
export const DEFAULT_BAR_WIDTH = 20;

/** Severity of a quota window, driving color and text emphasis. */
export type WindowLevel = "ok" | "warn" | "low" | "unknown";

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
  /** Concise factual reset clause for the sidebar metadata line and the
   * compact summary: countdown (future), concise "reported reset passed"
   * (past), or "reset time unavailable" (missing). No absolute time. */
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

/** Dialog section: a heading and plain-text lines. */
export interface DialogSection {
  readonly heading: string;
  readonly lines: string[];
}

/** Everything the sidebar widget renders (quota only): a single localized
 * "ChatGPT quota" title, one row per reported window, the unavailable
 * state when no usable quota exists, and the command footer. */
export interface SidebarView {
  readonly title: string;
  readonly windows: WindowView[];
  /** Localized "quota unavailable" state line. Present whenever no usable
   * quota window exists (disabled, not read yet, failure, no data, or all
   * windows unknown). Local stats are never substituted for it. The reason
   * for a failed or disabled read is carried by the details dialog, not
   * the sidebar. */
  readonly unavailable?: string;
  readonly footer: string;
}

/** The compact one-line summary (composer slot). */
export interface CompactView {
  readonly text: string;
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
  readonly codex: CodexQuotaResult | undefined;
  /** Whether the optional Codex adapter is enabled (codexQuota === true). */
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

/** Localized reason line for a quota read that did not succeed. */
export function codexReasonText(reason: CodexQuotaReason, localizer: Localizer): string {
  switch (reason) {
    case "disabled":
      return localizer.t("reasonDisabled");
    case "no-compatible-credential":
      return localizer.t("reasonNoCompatibleCredential");
    case "auth-failed":
      return localizer.t("reasonAuthFailed");
    case "access-denied":
      return localizer.t("reasonAccessDenied");
    case "rate-limited":
      return localizer.t("reasonRateLimited");
    case "http-error":
      return localizer.t("reasonHttpError");
    case "timeout":
      return localizer.t("reasonTimeout");
    case "network-error":
      return localizer.t("reasonNetworkError");
    case "invalid-response":
      return localizer.t("reasonInvalidResponse");
  }
}

/**
 * Build the sidebar view (quota only): a single localized "ChatGPT quota"
 * title, one row per reported window (only while at least one window is
 * usable — a mixed result still shows its unknown rows, without gauges),
 * the unavailable state when no usable quota exists (unavailable only, no
 * rows), and the command footer. Local OpenCode-recorded stats are never
 * shown here and never stand in for the remaining quota. Failure and
 * disabling reasons are carried by the details dialog, not the sidebar.
 */
export function buildSidebarView(input: ViewInput): SidebarView {
  const { codex, codexEnabled, now, localizer } = input;
  const barWidth = Math.min(24, Math.max(8, Math.round(input.barWidth ?? DEFAULT_BAR_WIDTH)));

  const windows: WindowView[] = [];
  let unavailable: string | undefined;

  if (codexEnabled && codex?.ok) {
    const all = codex.data.windows.map((w) => buildWindowView(w, localizer, now, barWidth));
    if (all.some((w) => w.remainingPct !== null)) {
      // At least one usable window: show every reported row; unknown ones
      // render without gauges or metadata.
      windows.push(...all);
    } else {
      // No usable window (none reported, or all unknown): show the
      // unavailable state only — no unknown rows beside it — instead of
      // substituting local stats or inventing a gauge.
      unavailable = localizer.t("quotaUnavailable");
    }
  } else {
    // Disabled, not read yet, or a failed read: the unavailable state is
    // rendered with the title and footer; the reason stays in the dialog.
    unavailable = localizer.t("quotaUnavailable");
  }

  return {
    title: localizer.t("sidebarTitle"),
    windows,
    ...(unavailable !== undefined ? { unavailable } : {}),
    footer: localizer.t("command"),
  };
}

/** Maximum length (characters) of the compact line including the command
 * hint; the hint is appended only while the combined line fits. */
export const COMPACT_MAX_LEN = 64;

/** Append the command hint when the combined line still fits. */
function withCommand(text: string, localizer: Localizer): string {
  const candidate = `${text} · ${localizer.t("command")}`;
  return candidate.length <= COMPACT_MAX_LEN ? candidate : text;
}

/**
 * Build the compact one-line summary: the most restrictive usable quota
 * window (localized "left" wording, same formatted percentage as the
 * sidebar, the concise reset when reported), else a concise localized
 * "quota unavailable" prompt. Local OpenCode-recorded stats are never
 * substituted for the remaining quota. The command hint is kept whenever
 * possible: when the combined line no longer fits within
 * {@link COMPACT_MAX_LEN}, the reset clause is dropped before the hint.
 */
export function buildCompactView(input: ViewInput): CompactView {
  const { codex, codexEnabled, now, localizer } = input;
  const barWidth = Math.min(24, Math.max(8, Math.round(input.barWidth ?? DEFAULT_BAR_WIDTH)));

  if (codexEnabled && codex?.ok) {
    const windows = codex.data.windows.map((w) => buildWindowView(w, localizer, now, barWidth));
    const worst = mostRestrictive(windows);
    if (worst && worst.remainingPct !== null) {
      const pct = formatPctValue(worst.remainingPct, localizer);
      const hint = localizer.t("command");
      const noReset = localizer.tf("compactQuotaNoReset", { label: worst.label, pct });
      // Candidates in priority order: reset + hint, hint only, reset only,
      // bare line. The first that fits wins, so the reset clause is always
      // dropped before the command hint.
      const candidates = [noReset];
      if (worst.resetShort !== localizer.t("resetUnavailableShort")) {
        candidates.unshift(
          localizer.tf("compactQuota", { label: worst.label, pct, reset: worst.resetShort }),
        );
      }
      // With the hint first for each base, then without: [withReset+hint,
      // noReset+hint, withReset, noReset] (or the last two when the window
      // has no reset info).
      const ordered = [...candidates.map((base) => `${base} · ${hint}`), ...candidates];
      let text = candidates[candidates.length - 1];
      for (const candidate of ordered) {
        if (candidate.length <= COMPACT_MAX_LEN) {
          text = candidate;
          break;
        }
      }
      return { text, level: worst.level };
    }
  }

  return { text: withCommand(localizer.t("quotaUnavailable"), localizer), level: "unknown" };
}

/** Build the details dialog content (plain strings; no raw ANSI). */
export function buildDialogView(input: ViewInput & { retrievedAt?: number }): DialogView {
  const { local, codex, codexEnabled, now, localizer } = input;
  const barWidth = Math.min(24, Math.max(8, Math.round(input.barWidth ?? DEFAULT_BAR_WIDTH)));
  const sections: DialogSection[] = [];

  // 1) Quota first: the ChatGPT account linked through the OpenCode login.
  const codexSection: DialogSection = { heading: localizer.t("codexHeading"), lines: [] };
  codexSection.lines.push(localizer.t("codexNote"));
  if (codexEnabled) {
    if (codex?.ok) {
      for (const w of codex.data.windows) {
        const view = buildWindowView(w, localizer, now, barWidth);
        // Reuse the same formatted used text as the sidebar (no
        // reformatting); an unknown window shows it only once.
        const used = view.usedPct === null ? "" : ` · ${view.usedText}`;
        codexSection.lines.push(`${view.label}: ${view.pctText}${used} · ${view.resetText}`);
      }
      if (codex.data.windows.length === 0) {
        codexSection.lines.push(localizer.t("quotaUnavailable"));
        codexSection.lines.push(localizer.t("noQuotaData"));
      } else if (!codex.data.windows.some((w) => w.usedPercent !== null)) {
        codexSection.lines.push(localizer.t("quotaUnavailable"));
      }
    } else {
      codexSection.lines.push(localizer.t("quotaUnavailable"));
      if (codex !== undefined) codexSection.lines.push(codexReasonText(codex.reason, localizer));
    }
  } else {
    codexSection.lines.push(localizer.t("quotaUnavailable"));
    codexSection.lines.push(localizer.t("reasonDisabled"));
  }
  sections.push(codexSection);

  // 2) Local OpenCode-recorded usage (30 days): explicitly separate from,
  // and never a substitute for, the quota above.
  const localSection: DialogSection = { heading: localizer.t("localHeading"), lines: [] };
  if (local?.ok && local.data.hasData) {
    for (const line of buildLocalLines(local, localizer).lines) {
      localSection.lines.push(`${line.label}: ${line.value}`);
    }
  } else if (local?.ok) {
    localSection.lines.push(localizer.t("noLocalData"));
  } else if (local === undefined) {
    // Not fetched yet (the read starts when the dialog opens): loading is
    // distinct from a failed read and from "no recorded usage".
    localSection.lines.push(localizer.t("localLoading"));
  } else {
    localSection.lines.push(localizer.t("errorStats"));
  }
  localSection.lines.push(localizer.t("localScopeNote"));
  sections.push(localSection);

  // 3) Official dashboards (links only; the plugin never fetches them).
  sections.push({
    heading: localizer.t("dashboardsHeading"),
    lines: [
      localizer.t("dashboardModern"),
      localizer.t("dashboardCodex"),
      localizer.t("dashboardApi"),
    ],
  });

  return {
    title: localizer.t("detailsTitle"),
    ...(input.retrievedAt !== undefined
      ? {
          updatedAt: localizer.tf("updatedAt", {
            time: localizer.formatDateTime(Math.floor(input.retrievedAt / 1000)),
          }),
        }
      : {}),
    sections,
  };
}

/** Convenience: build the full view bundle used by the TUI. */
export interface FullView {
  readonly sidebar: SidebarView;
  readonly compact: CompactView;
}

export function buildView(input: ViewInput): FullView {
  return { sidebar: buildSidebarView(input), compact: buildCompactView(input) };
}
