/**
 * Pure presentation/view-model for the OpenAI Use TUI. No I/O, no Solid:
 * takes typed results from usage.ts / codex.ts plus a localizer and produces
 * display-ready rows, bars, compact lines, and dialog sections.
 *
 * Display rules (binding):
 * - A quota window with a usable percentage renders a bar; unknown or
 *   API-only data renders NO bar (a bar against an unknown total would be a
 *   false gauge). A real 0% remaining is shown distinctly from unknown.
 * - Local OpenCode-recorded usage is shown as recorded input/output plus a
 *   USD estimate, never as an official bill or a balance.
 * - Durations never use calendar months; a 30-day window is "30d".
 * - Window periods are labeled from the reported duration (300 minutes ->
 *   "5h", 10080 minutes -> "7d"), never from an assumed plan name.
 * - Reset lines are factual: a future reset shows the countdown plus the
 *   absolute time, a past one says so explicitly (no fabricated countdown
 *   or new quota), and a missing timestamp says the reset time is
 *   unavailable.
 * - The sidebar shows remaining AND used explicitly, remaining first.
 * - All text comes from catalogs (or safe normalized values); no raw ANSI.
 */
import type { LocalUsageResult } from "./usage.ts";
import type { CodexQuotaResult, CodexQuotaWindow } from "./codex.ts";
import type { Localizer } from "./i18n.ts";

/** Bar width in terminal cells (plan example: 16-20). */
export const DEFAULT_BAR_WIDTH = 16;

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
  /** 100 - usedPercent; null when the source did not report a usable value. */
  readonly remainingPct: number | null;
  readonly usedPct: number | null;
  /** Whether a bar should be rendered (false for unknown / API-only). */
  readonly hasBar: boolean;
  /** Filled cells for the bar; only meaningful when hasBar. */
  readonly filledCells: number;
  /** Total cells for the bar. */
  readonly barCells: number;
  readonly level: WindowLevel;
  /** Remaining percent text, e.g. "28% remaining" (localized). */
  readonly pctText: string;
  /** Used percent text, e.g. "72% used" (localized); "unknown" when the
   * source did not report a usable value. */
  readonly usedText: string;
  /** Sidebar percent line: remaining first, then used ("28% remaining ·
   * 72% used"); "unknown" when the percentage is unreported. */
  readonly pctLine: string;
  /** Factual reset line: countdown + absolute time (future), an explicit
   * "reported reset passed" (past), or "reset time unavailable" (missing). */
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

/** Everything the sidebar widget renders. */
export interface SidebarView {
  readonly title: string;
  readonly windows: WindowView[];
  /** Present only when the Codex adapter is enabled. */
  readonly codexHeading?: string;
  readonly codexNote?: string;
  /** Codex failure reason text (localized) when enabled but unavailable. */
  readonly codexStatus?: string;
  readonly localHeading?: string;
  readonly localLines: StatLine[];
  readonly localNote?: string;
  /** Shown when there is no recorded local usage. */
  readonly noLocalData?: string;
  /** Localized stats-error line when the stats read failed (distinct from
   * "no recorded usage"). No raw error text is ever carried here. */
  readonly localError?: string;
  /** Localized warning for the most restrictive window when it is low. */
  readonly warning?: string;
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
 * Build one window view. 100% used is shown as 0% remaining (not unknown);
 * an unreported percentage stays unknown and renders no bar.
 */
export function buildWindowView(
  window: CodexQuotaWindow,
  localizer: Localizer,
  now: number,
  barWidth: number,
  label?: string,
): WindowView {
  const remainingPct = window.usedPercent === null ? null : Math.round(100 - window.usedPercent);
  const usedPct = window.usedPercent === null ? null : Math.round(window.usedPercent);
  const level = levelFor(remainingPct);
  const hasBar = remainingPct !== null;
  const filledCells = hasBar ? Math.round((remainingPct as number) / 100 * barWidth) : 0;

  let resetText: string;
  if (window.resetsAt !== undefined) {
    if (window.resetsAt * 1000 - now <= 0) {
      // The reported reset is already in the past: say so explicitly with
      // the absolute time. Never fabricate a countdown or a new quota.
      resetText = `${localizer.t("resetPassed")} (${localizer.formatDateTime(window.resetsAt)})`;
    } else {
      // "resets in 1h (Nov 7, 2024, 4:20 PM)" — countdown phrase plus the
      // absolute reset time.
      resetText = `${localizer.formatCountdown(window.resetsAt, now)} (${localizer.formatDateTime(window.resetsAt)})`;
    }
  } else {
    // No reset timestamp reported: say the reset time is unavailable
    // (never invent one, and never read a missing timestamp as "unknown"
    // or as a duration-based reset).
    resetText = localizer.t("resetUnavailable");
  }

  const pctText = remainingPct === null ? localizer.t("unknown") : localizer.tf("remaining", { pct: remainingPct });
  const usedText = usedPct === null ? localizer.t("unknown") : localizer.tf("used", { pct: usedPct });
  const pctLine = remainingPct === null ? localizer.t("unknown") : `${pctText} · ${usedText}`;

  return {
    key: `${window.limitId}:${window.role}`,
    // Period label from the reported duration ("5h", "7d") when present —
    // the two windows of one bucket share limitId/limitName, so the
    // duration is what distinguishes them. Never an assumed plan name.
    label: label ?? (window.windowDurationMins !== undefined ? localizer.formatDuration(window.windowDurationMins * 60_000) : window.limitName ?? window.limitId),
    remainingPct,
    usedPct,
    hasBar,
    filledCells,
    barCells: barWidth,
    level,
    pctText,
    usedText,
    pctLine,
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
function buildLocalLines(local: LocalUsageResult, localizer: Localizer): { lines: StatLine[]; hasData: boolean } {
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

/** Build the sidebar view (proposal A layout as data). */
export function buildSidebarView(input: ViewInput): SidebarView {
  const { local, codex, codexEnabled, now, localizer } = input;
  const barWidth = Math.min(24, Math.max(8, Math.round(input.barWidth ?? DEFAULT_BAR_WIDTH)));

  const windows: WindowView[] = [];
  let codexHeading: string | undefined;
  let codexNote: string | undefined;
  let codexStatus: string | undefined;

  if (codexEnabled) {
    codexHeading = localizer.t("codexHeading");
    codexNote = localizer.t("codexNote");
    if (codex?.ok) {
      for (const w of codex.data.windows) {
        windows.push(buildWindowView(w, localizer, now, barWidth));
      }
      if (windows.length === 0) codexStatus = localizer.t("noQuotaData");
    } else if (codex) {
      switch (codex.reason) {
        case "disabled":
          codexStatus = localizer.t("reasonDisabled");
          break;
        case "executable-unavailable":
          codexStatus = localizer.t("reasonExecutableUnavailable");
          break;
        case "not-chatgpt":
          codexStatus = localizer.t("reasonNotChatgpt");
          break;
        case "no-quota-data":
          codexStatus = localizer.t("noQuotaData");
          break;
        case "failed":
          codexStatus = localizer.t("reasonFailed");
          break;
      }
    }
  }

  const localResult = local?.ok ? local : undefined;
  const localFailed = local !== undefined && !local.ok;
  const { lines: localLines, hasData } = buildLocalLines(local ?? { ok: false, reason: "error", error: undefined }, localizer);

  const worst = mostRestrictive(windows);
  const warning =
    worst !== undefined && worst.level === "low" && worst.remainingPct !== null
      ? localizer.tf("warningLow", { label: worst.label, pct: worst.remainingPct })
      : undefined;

  return {
    title: localizer.t("sidebarTitle"),
    windows,
    ...(codexHeading !== undefined ? { codexHeading } : {}),
    ...(codexNote !== undefined ? { codexNote } : {}),
    ...(codexStatus !== undefined ? { codexStatus } : {}),
    ...(localResult !== undefined && hasData ? { localHeading: localizer.t("localHeading") } : {}),
    localLines,
    ...(localResult !== undefined && hasData ? { localNote: localizer.t("localScopeNote") } : {}),
    ...(localResult !== undefined && !hasData ? { noLocalData: localizer.t("noLocalData") } : {}),
    ...(localFailed ? { localError: localizer.t("errorStats") } : {}),
    ...(warning !== undefined ? { warning } : {}),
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
 * Build the compact one-line summary: the most restrictive reported window
 * first, else local stats, else a concise quota-unavailable prompt. The
 * command hint is appended whenever the combined line fits within
 * {@link COMPACT_MAX_LEN} (kept short by design).
 */
export function buildCompactView(input: ViewInput): CompactView {
  const { local, codex, codexEnabled, now, localizer } = input;
  const barWidth = Math.min(24, Math.max(8, Math.round(input.barWidth ?? DEFAULT_BAR_WIDTH)));

  if (codexEnabled && codex?.ok) {
    const windows = codex.data.windows.map((w) => buildWindowView(w, localizer, now, barWidth));
    const worst = mostRestrictive(windows);
    if (worst && worst.remainingPct !== null) {
      const hasReset = worst.resetText !== localizer.t("resetUnavailable");
      return {
        text: withCommand(
          hasReset
            ? localizer.tf("compactQuota", { label: worst.label, pct: worst.remainingPct, reset: worst.resetText })
            : localizer.tf("compactQuotaNoReset", { label: worst.label, pct: worst.remainingPct }),
          localizer,
        ),
        level: worst.level,
      };
    }
  }

  if (local?.ok && local.data.hasData) {
    const d = local.data;
    return {
      text: withCommand(
        localizer.tf("compactLocal", {
          cost: localizer.formatUSD(d.costUSD),
          input: localizer.formatTokens(d.tokens.input),
          output: localizer.formatTokens(d.tokens.output),
        }),
        localizer,
      ),
      level: "ok",
    };
  }

  return { text: withCommand(localizer.t("compactNone"), localizer), level: "unknown" };
}

/** Build the details dialog content (plain strings; no raw ANSI). */
export function buildDialogView(input: ViewInput & { retrievedAt?: number }): DialogView {
  const { local, codex, codexEnabled, now, localizer } = input;
  const barWidth = Math.min(24, Math.max(8, Math.round(input.barWidth ?? DEFAULT_BAR_WIDTH)));
  const sections: DialogSection[] = [];

  // 1) Local OpenCode-recorded usage (30 days).
  const localSection: DialogSection = { heading: localizer.t("localHeading"), lines: [] };
  if (local?.ok && local.data.hasData) {
    for (const line of buildLocalLines(local, localizer).lines) {
      localSection.lines.push(`${line.label}: ${line.value}`);
    }
  } else if (local?.ok) {
    localSection.lines.push(localizer.t("noLocalData"));
  } else {
    localSection.lines.push(localizer.t("errorStats"));
  }
  localSection.lines.push(localizer.t("localScopeNote"));
  sections.push(localSection);

  // 2) Optional Codex account (separately labeled).
  if (codexEnabled) {
    const codexSection: DialogSection = { heading: localizer.t("codexHeading"), lines: [] };
    codexSection.lines.push(localizer.t("codexNote"));
    if (codex?.ok) {
      for (const w of codex.data.windows) {
        const view = buildWindowView(w, localizer, now, barWidth);
        const used = view.usedPct === null ? "" : ` · ${localizer.tf("used", { pct: view.usedPct })}`;
        codexSection.lines.push(`${view.label}: ${view.pctText}${used} · ${view.resetText}`);
      }
      if (codex.data.windows.length === 0) codexSection.lines.push(localizer.t("noQuotaData"));
    } else if (codex) {
      const reasons = {
        disabled: localizer.t("reasonDisabled"),
        "executable-unavailable": localizer.t("reasonExecutableUnavailable"),
        "not-chatgpt": localizer.t("reasonNotChatgpt"),
        "no-quota-data": localizer.t("noQuotaData"),
        failed: localizer.t("reasonFailed"),
      } as const;
      codexSection.lines.push(reasons[codex.reason]);
    }
    sections.push(codexSection);
  }

  // 3) Official dashboards (links only; the plugin never fetches them).
  sections.push({
    heading: localizer.t("dashboardsHeading"),
    lines: [localizer.t("dashboardModern"), localizer.t("dashboardCodex"), localizer.t("dashboardApi")],
  });

  return {
    title: localizer.t("detailsTitle"),
    ...(input.retrievedAt !== undefined
      ? { updatedAt: localizer.tf("updatedAt", { time: localizer.formatDateTime(Math.floor(input.retrievedAt / 1000)) }) }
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
