import { it, expect } from "vitest";
import { createLocalizer, type Localizer } from "../src/i18n.ts";
import { parseUsagePayload, type CodexQuotaReason, type CodexQuotaWindow } from "../src/codex.ts";
import type { LocalUsageResult } from "../src/usage.ts";
import type { QuotaDisplay } from "../src/quota-state.ts";
import {
  DEFAULT_BAR_WIDTH,
  LOW_THRESHOLD,
  WARN_THRESHOLD,
  buildCompactView,
  buildDialogView,
  buildSidebarView,
  buildWindowView,
  codexReasonText,
  codexShortReason,
  levelFor,
  mostRestrictive,
  type SidebarView,
  type TextPart,
  type ViewInput,
} from "../src/view.ts";

/** Fixed clock: 2024-11-07T15:20:00Z. */
const NOW = 1_730_947_200_000;
/** One hour after NOW, in unix seconds. */
const HOUR_LATER_SEC = Math.floor(NOW / 1000) + 3600;
/** 1h 42min after NOW, in unix seconds (formats as "1h 42min"). */
const RESET_5H_SEC = Math.floor(NOW / 1000) + 102 * 60;
/** 6d 23h after NOW, in unix seconds (formats as "6d 23h"). */
const RESET_7D_SEC = Math.floor(NOW / 1000) + 6 * 86_400 + 23 * 3_600;

const en: Localizer = createLocalizer("en");

function window(overrides: Partial<CodexQuotaWindow> = {}): CodexQuotaWindow {
  return { limitId: "primary", role: "primary", usedPercent: 28, ...overrides };
}

/** A fresh successful quota display (what the plugin's tracker projects). */
function fresh(windows: CodexQuotaWindow[], retrievedAt: number = NOW): QuotaDisplay {
  return { kind: "fresh", snapshot: { label: "ChatGPT account", windows, retrievedAt } };
}

/** A retained (stale) quota display: the last usable snapshot (original
 * retrievedAt) plus the transient failure warning. */
function stale(
  windows: CodexQuotaWindow[],
  reason: CodexQuotaReason,
  retrievedAt: number = NOW,
): QuotaDisplay {
  return { kind: "stale", snapshot: { label: "ChatGPT account", windows, retrievedAt }, reason };
}

/** A failed-read display (the reason renders immediately). */
function unavailable(reason: CodexQuotaReason): QuotaDisplay {
  return { kind: "unavailable", reason };
}

/** Run the real adapter parser (wham/usage payload -> main windows). */
function parsePayload(
  primary: Record<string, unknown>,
  secondary: Record<string, unknown> | null = null,
): CodexQuotaWindow[] {
  return parseUsagePayload({
    plan_type: "plus",
    rate_limit: { allowed: true, primary_window: primary, secondary_window: secondary },
  });
}

function localOk(
  overrides: Partial<Extract<LocalUsageResult, { ok: true }>["data"]> = {},
): LocalUsageResult {
  return {
    ok: true,
    data: {
      providerID: "openai",
      modelCount: 1,
      costUSD: 1.23,
      tokens: { input: 1500, output: 800, reasoning: 0, cacheRead: 100, cacheWrite: 0 },
      hasData: true,
      range: { from: NOW - 30 * 86_400_000, to: NOW },
      ...overrides,
    },
  };
}

function input(overrides: Partial<ViewInput> = {}): ViewInput {
  const base: ViewInput = {
    local: undefined,
    quota: undefined,
    codexEnabled: false,
    now: NOW,
    localizer: en,
  };
  return { ...base, ...overrides };
}

/** Join a styled line's parts into its rendered (pre-styling) text. */
function joinParts(parts: readonly TextPart[]): string {
  return parts.map((p) => p.text).join("");
}

/** The part tones of a styled line, in order. */
function partTones(parts: readonly TextPart[]): string[] {
  return parts.map((p) => p.tone);
}

/** Whether any styled line of a section contains the given text. */
function lineIncludes(lines: readonly TextPart[][], needle: string): boolean {
  return lines.some((line) => joinParts(line).includes(needle));
}

// ---------------------------------------------------------------- levels

it("levelFor: thresholds and unknown", () => {
  expect(LOW_THRESHOLD).toBe(20);
  expect(WARN_THRESHOLD).toBe(50);
  expect(levelFor(null)).toBe("unknown");
  expect(levelFor(0)).toBe("low");
  expect(levelFor(19.9)).toBe("low");
  expect(levelFor(20)).toBe("warn");
  expect(levelFor(49.9)).toBe("warn");
  expect(levelFor(50)).toBe("ok");
  expect(levelFor(100)).toBe("ok");
});

// ---------------------------------------------------------------- windows

it("buildWindowView: 100% used is a real 0% remaining, not unknown", () => {
  const view = buildWindowView(window({ usedPercent: 100 }), en, NOW, DEFAULT_BAR_WIDTH);
  expect(view.remainingPct).toBe(0);
  expect(view.usedPct).toBe(100);
  expect(view.hasBar).toBe(true);
  expect(view.filledCells).toBe(0);
  expect(view.barCells).toBe(DEFAULT_BAR_WIDTH);
  expect(view.level).toBe("low");
  expect(view.pctText).toBe("0% remaining");
  expect(view.usedText).toBe("100% used");
});

it("buildWindowView: unreported percentage stays unknown and renders no bar", () => {
  const view = buildWindowView(window({ usedPercent: null }), en, NOW, DEFAULT_BAR_WIDTH);
  expect(view.remainingPct).toBe(null);
  expect(view.usedPct).toBe(null);
  expect(view.hasBar).toBe(false);
  expect(view.filledCells).toBe(0);
  expect(view.level).toBe("unknown");
  expect(view.pctText).toBe("unknown");
  expect(view.usedText).toBe("unknown");
  expect(view.metaLine).toBe("");
});

it("buildWindowView: bar fill math rounds remaining to cells", () => {
  // 25% remaining of the default 20-cell bar -> 5 filled cells.
  const q = buildWindowView(window({ usedPercent: 75 }), en, NOW, DEFAULT_BAR_WIDTH);
  expect(DEFAULT_BAR_WIDTH).toBe(20);
  expect(q.remainingPct).toBe(25);
  expect(q.filledCells).toBe(5);
  // 72% remaining -> round(14.4) = 14.
  const s = buildWindowView(window({ usedPercent: 28 }), en, NOW, DEFAULT_BAR_WIDTH);
  expect(s.filledCells).toBe(14);
  expect(s.barCells).toBe(20);
  // 100% remaining fills the whole bar.
  const full = buildWindowView(window({ usedPercent: 0 }), en, NOW, 20);
  expect(full.filledCells).toBe(20);
  expect(full.barCells).toBe(20);
  // Unrounded values only affect the cells, never the state: 25.4%
  // remaining is still 5 cells of 20.
  const frac = buildWindowView(window({ usedPercent: 74.6 }), en, NOW, 20);
  expect(frac.remainingPct !== null && Math.abs(frac.remainingPct - 25.4) < 1e-9).toBeTruthy();
  expect(frac.filledCells).toBe(5);
});

it("buildWindowView: label precedence (explicit > duration > limitName > limitId)", () => {
  expect(buildWindowView(window({ limitName: "Codex" }), en, NOW, 16).label).toBe("Codex");
  expect(buildWindowView(window({ limitName: undefined }), en, NOW, 16).label).toBe("primary");
  expect(buildWindowView(window({ limitName: "Codex" }), en, NOW, 16, "Override").label).toBe(
    "Override",
  );
});

it("buildWindowView: label is the period from the reported duration, never an assumed plan", () => {
  expect(buildWindowView(window({ windowDurationMins: 300 }), en, NOW, 16).label).toBe("5h");
  expect(buildWindowView(window({ windowDurationMins: 10080 }), en, NOW, 16).label).toBe("7d");
  // A bucket's limitName is shared by both of its windows, so the duration
  // (which distinguishes them) wins when reported.
  expect(
    buildWindowView(window({ limitName: "Codex", windowDurationMins: 300 }), en, NOW, 16).label,
  ).toBe("5h");
});

it("buildWindowView: key is stable per bucket+role", () => {
  expect(buildWindowView(window({ limitId: "codex", role: "primary" }), en, NOW, 16).key).toBe(
    "codex:primary",
  );
  expect(buildWindowView(window({ limitId: "codex", role: "secondary" }), en, NOW, 16).key).toBe(
    "codex:secondary",
  );
});

it("buildWindowView: reset has a concise form (no absolute time) and a full form (dialog)", () => {
  const view = buildWindowView(window({ resetsAt: HOUR_LATER_SEC }), en, NOW, 16);
  expect(view.resetShort).toBe("resets in 1h");
  expect(view.resetText).toMatch(/^resets in 1h \(.+\)$/);
  expect(view.resetText.includes(view.resetShort)).toBeTruthy();
});

it("buildWindowView: missing reset timestamp says the reset time is unavailable in both forms", () => {
  const durationOnly = buildWindowView(window({ windowDurationMins: 300 }), en, NOW, 16);
  expect(durationOnly.resetShort).toBe("reset time unavailable");
  expect(durationOnly.resetText).toBe("Reset time unavailable");
  const nothing = buildWindowView(window(), en, NOW, 16);
  expect(nothing.resetShort).toBe("reset time unavailable");
  expect(nothing.resetText).toBe("Reset time unavailable");
});

it("buildWindowView: past reset is reported explicitly, never a new countdown", () => {
  const view = buildWindowView(window({ resetsAt: Math.floor(NOW / 1000) - 60 }), en, NOW, 16);
  expect(view.resetShort).toBe("reported reset passed");
  expect(view.resetText).toMatch(/^Reported reset passed \(.+\)$/);
  expect(!view.resetText.includes("resets in")).toBeTruthy();
});

it("buildWindowView: header carries remaining only; metaLine shows used + concise reset", () => {
  const view = buildWindowView(window({ usedPercent: 72, resetsAt: HOUR_LATER_SEC }), en, NOW, 16);
  expect(view.pctText).toBe("28% remaining");
  expect(view.usedText).toBe("72% used");
  expect(view.metaLine).toBe("72% used · resets in 1h");
  const noReset = buildWindowView(window({ usedPercent: 72 }), en, NOW, 16);
  expect(noReset.metaLine).toBe("72% used · reset time unavailable");
  const unknown = buildWindowView(window({ usedPercent: null }), en, NOW, 16);
  expect(unknown.pctText).toBe("unknown");
  expect(unknown.usedText).toBe("unknown");
  expect(unknown.metaLine).toBe("");
});

it("mostRestrictive: smallest known remaining wins; unknowns are skipped", () => {
  const views = [
    buildWindowView(window({ usedPercent: null }), en, NOW, 16),
    buildWindowView(window({ usedPercent: 70 }), en, NOW, 16),
    buildWindowView(window({ usedPercent: 90 }), en, NOW, 16),
    buildWindowView(window({ usedPercent: 50 }), en, NOW, 16),
  ];
  expect(mostRestrictive(views)?.remainingPct).toBe(10);
  expect(mostRestrictive(views.slice(0, 1))).toBe(undefined);
  expect(mostRestrictive([])).toBe(undefined);
});

// ------------------------------------------- parser -> view (real flow)

it("parser -> view: real main quota 0.4% (5h) and 29.5% (7d) keep unrounded values end to end", () => {
  const windows = parsePayload(
    { used_percent: 0.4, limit_window_seconds: 18_000, reset_at: RESET_5H_SEC },
    { used_percent: 29.5, limit_window_seconds: 604_800, reset_at: RESET_7D_SEC },
  );
  const snap = fresh(windows);
  const view = buildSidebarView(input({ codexEnabled: true, quota: snap }));
  expect(view.windows.length).toBe(2);
  const fiveH = view.windows[0];
  expect(fiveH.label).toBe("5h");
  expect(fiveH.usedPct).toBe(0.4);
  expect(fiveH.remainingPct).toBe(99.6);
  expect(fiveH.level).toBe("ok");
  expect(fiveH.hasBar).toBe(true);
  expect(fiveH.barCells).toBe(20);
  expect(fiveH.filledCells).toBe(20); // round(99.6/100*20) = round(19.92)
  expect(fiveH.pctText).toBe("99.6% remaining");
  expect(fiveH.usedText).toBe("0.4% used");
  expect(fiveH.metaLine).toBe("0.4% used · resets in 1h 42min");
  expect(fiveH.resetShort).toBe("resets in 1h 42min");
  expect(fiveH.resetText).toMatch(/^resets in 1h 42min \(.+\)$/); // full keeps the absolute time
  const sevenD = view.windows[1];
  expect(sevenD.label).toBe("7d");
  expect(sevenD.usedPct).toBe(29.5);
  expect(sevenD.remainingPct).toBe(70.5);
  expect(sevenD.level).toBe("ok");
  expect(sevenD.filledCells).toBe(14); // round(70.5/100*20) = round(14.1)
  expect(sevenD.pctText).toBe("70.5% remaining");
  expect(sevenD.usedText).toBe("29.5% used");
  expect(sevenD.metaLine).toBe("29.5% used · resets in 6d 23h");

  // Compact: every known window in reported order (5h then 7d), each with
  // its own severity color and a parenthesized countdown, one space between
  // the windows, and no command hint on a successful quota.
  const compact = buildCompactView(input({ codexEnabled: true, quota: snap }));
  expect(joinParts(compact.parts)).toBe("5h: 99.6% (1h 42min) 7d: 70.5% (6d 23h)");
  expect(partTones(compact.parts)).toEqual([
    "label",
    "ok",
    "muted",
    "muted",
    "label",
    "ok",
    "muted",
  ]);
  expect(compact.level).toBe("ok");

  // Dialog: the same formatted numbers, with the full reset line. The label
  // is base; the remaining and used values carry the window's severity;
  // separators and the reset clause are muted.
  const quota = buildDialogView(input({ codexEnabled: true, quota: snap })).sections[0].lines;
  expect(joinParts(quota[1])).toBe(
    `5h: 99.6% remaining · 0.4% used · resets in 1h 42min (${en.formatDateTime(RESET_5H_SEC)})`,
  );
  expect(partTones(quota[1])).toEqual(["label", "ok", "muted", "ok", "muted"]);
  expect(joinParts(quota[2])).toBe(
    `7d: 70.5% remaining · 29.5% used · resets in 6d 23h (${en.formatDateTime(RESET_7D_SEC)})`,
  );
  expect(partTones(quota[2])).toEqual(["label", "ok", "muted", "ok", "muted"]);
});

it("parser -> view: 99.6% used (5h) renders 0.4% remaining, not an exact edge", () => {
  const windows = parsePayload({
    used_percent: 99.6,
    limit_window_seconds: 18_000,
    reset_at: RESET_5H_SEC,
  });
  const snap = fresh(windows);
  const view = buildSidebarView(input({ codexEnabled: true, quota: snap }));
  const fiveH = view.windows[0];
  expect(fiveH.label).toBe("5h");
  expect(fiveH.pctText).toBe("0.4% remaining");
  expect(fiveH.usedText).toBe("99.6% used");
  expect(fiveH.level).toBe("low");
  expect(fiveH.hasBar).toBe(true);
  expect(fiveH.filledCells).toBe(0); // round(0.4/100*20) = round(0.08)
  expect(fiveH.metaLine).toBe("99.6% used · resets in 1h 42min");
  const compact = buildCompactView(input({ codexEnabled: true, quota: snap }));
  expect(joinParts(compact.parts)).toBe("5h: 0.4% (1h 42min)");
  expect(partTones(compact.parts)).toEqual(["label", "low", "muted"]);
  expect(compact.level).toBe("low");
});

it("display: near-edge values never show as an exact 0 or 100", () => {
  // A tiny positive usage must not display as "0% used" / "100% remaining".
  const tiny = buildWindowView(window({ usedPercent: 0.004 }), en, NOW, DEFAULT_BAR_WIDTH);
  expect(tiny.pctText).toBe(">99.99% remaining");
  expect(tiny.usedText).toBe("<0.01% used");
  // A nearly-full window must not display as "100% used" / "0% remaining".
  const nearFull = buildWindowView(window({ usedPercent: 99.996 }), en, NOW, DEFAULT_BAR_WIDTH);
  expect(nearFull.pctText).toBe("<0.01% remaining");
  expect(nearFull.usedText).toBe(">99.99% used");
  // True 0 and true 100 stay exact (and distinct from the inequalities).
  const empty = buildWindowView(window({ usedPercent: 0 }), en, NOW, DEFAULT_BAR_WIDTH);
  expect(empty.pctText).toBe("100% remaining");
  expect(empty.usedText).toBe("0% used");
  const exhausted = buildWindowView(window({ usedPercent: 100 }), en, NOW, DEFAULT_BAR_WIDTH);
  expect(exhausted.pctText).toBe("0% remaining");
  expect(exhausted.usedText).toBe("100% used");
});

it("display: near-edge inequalities use the localized decimal separator", () => {
  const es = createLocalizer("es");
  const fr = createLocalizer("fr");
  expect(buildWindowView(window({ usedPercent: 0.004 }), es, NOW, DEFAULT_BAR_WIDTH).usedText).toBe(
    "<0,01% usado",
  );
  expect(buildWindowView(window({ usedPercent: 99.996 }), fr, NOW, DEFAULT_BAR_WIDTH).pctText).toBe(
    "<0,01% restant",
  );
});

it("display: the complement stays exact and close values do not merge", () => {
  // 72.5 + 27.5 = 100 exactly; rounding each side separately gave 73 + 28 = 101.
  const view = buildWindowView(window({ usedPercent: 72.5 }), en, NOW, DEFAULT_BAR_WIDTH);
  expect(view.pctText).toBe("27.5% remaining");
  expect(view.usedText).toBe("72.5% used");
  // 19.99 remaining is "low" and 20.01 is "warn": rounding both to 20 would
  // merge the levels and mis-rank the windows.
  const low = buildWindowView(window({ usedPercent: 80.01 }), en, NOW, DEFAULT_BAR_WIDTH);
  const warn = buildWindowView(window({ usedPercent: 79.99 }), en, NOW, DEFAULT_BAR_WIDTH);
  expect(low.level).toBe("low");
  expect(warn.level).toBe("warn");
  expect(low.pctText).toBe("19.99% remaining");
  expect(warn.pctText).toBe("20.01% remaining");
  expect(mostRestrictive([warn, low])?.key).toBe(low.key);
});

// ---------------------------------------------------------------- sidebar

/** Every user-visible string in a sidebar view (quota text only). */
function sidebarTexts(v: SidebarView): string[] {
  const texts: string[] = [v.title, v.commandHint];
  if (v.unavailable !== undefined) texts.push(v.unavailable);
  if (v.staleNote !== undefined) texts.push(v.staleNote);
  for (const w of v.windows)
    texts.push(w.label, w.pctText, w.usedText, w.metaLine, w.resetShort, w.resetText);
  return texts;
}

/** Regression guard: local OpenCode stats are never shown in the sidebar. */
function assertNoLocalNumbers(v: SidebarView): void {
  const all = sidebarTexts(v).join("\n");
  expect(!all.includes("$1.23")).toBeTruthy();
  expect(!all.includes("1.5K")).toBeTruthy();
}

it("buildSidebarView: single title, rows only when enabled, specific state when no usable quota", () => {
  const disabled = buildSidebarView(input({ quota: fresh([window()]) }));
  expect(disabled.title).toBe("ChatGPT quota");
  expect(disabled.windows.length).toBe(0);
  // Disabled: the specific localized state is rendered with the title and
  // its heading command hint (no reads happen; the dialog carries the full
  // enabling instructions).
  expect(disabled.unavailable).toBe("ChatGPT quota disabled");
  expect(disabled.commandHint).toBe(" (/openai-use)");

  const enabled = buildSidebarView(input({ codexEnabled: true, quota: fresh([window()]) }));
  expect(enabled.title).toBe("ChatGPT quota");
  expect(enabled.windows.length).toBe(1);
  expect(enabled.unavailable).toBe(undefined);
});

it("buildSidebarView: quota absent/disabled/failed/all-unknown never exposes local numbers", () => {
  const cases: Array<[string, Partial<ViewInput>, string]> = [
    [
      "quota absent (enabled, not read yet)",
      { codexEnabled: true, quota: undefined, local: localOk() },
      "Reading ChatGPT quota…",
    ],
    [
      "quota disabled",
      { codexEnabled: false, quota: undefined, local: localOk() },
      "ChatGPT quota disabled",
    ],
    [
      "quota read failed",
      { codexEnabled: true, quota: unavailable("auth-failed"), local: localOk() },
      "ChatGPT login rejected or expired",
    ],
    [
      "all windows unknown",
      {
        codexEnabled: true,
        quota: fresh([
          window({ usedPercent: null }),
          window({ limitId: "b", role: "secondary", usedPercent: null }),
        ]),
        local: localOk(),
      },
      "No usable quota data",
    ],
  ];
  for (const [_name, overrides, expectedState] of cases) {
    const view = buildSidebarView(input(overrides));
    assertNoLocalNumbers(view);
    // The specific state means "state only": no window rows at all (an
    // all-unknown set must not render unknown rows beside it).
    expect(view.windows.length).toBe(0);
    expect(view.unavailable).toBe(expectedState);
    expect(view.commandHint).toBe(" (/openai-use)");
  }
});

it("buildSidebarView: mixed unknown shows the unknown row without a gauge, no unavailable state", () => {
  const view = buildSidebarView(
    input({
      codexEnabled: true,
      quota: fresh([
        window({ limitId: "a", role: "primary", usedPercent: 28 }),
        window({ limitId: "a", role: "secondary", usedPercent: null }),
      ]),
    }),
  );
  expect(view.windows.length).toBe(2);
  expect(view.unavailable).toBe(undefined);
  expect(view.windows[0].hasBar).toBe(true);
  const unknown = view.windows[1];
  expect(unknown.hasBar).toBe(false);
  expect(unknown.pctText).toBe("unknown");
  expect(unknown.metaLine).toBe("");
});

it("buildSidebarView: usable same-bucket 5h and 7d windows render bars and used/reset metadata, even with local stats", () => {
  const view = buildSidebarView(
    input({
      codexEnabled: true,
      quota: fresh([
        window({
          limitId: "codex",
          role: "primary",
          usedPercent: 72,
          windowDurationMins: 300,
          resetsAt: HOUR_LATER_SEC,
        }),
        window({
          limitId: "codex",
          role: "secondary",
          usedPercent: 29,
          windowDurationMins: 10080,
          resetsAt: HOUR_LATER_SEC,
        }),
      ]),
      local: localOk(),
    }),
  );
  expect(view.windows.length).toBe(2);
  assertNoLocalNumbers(view);
  expect(view.unavailable).toBe(undefined);
  const fiveH = view.windows[0];
  expect(fiveH.label).toBe("5h");
  expect(fiveH.pctText).toBe("28% remaining");
  expect(fiveH.metaLine).toBe("72% used · resets in 1h");
  expect(fiveH.hasBar).toBe(true);
  expect(fiveH.filledCells).toBe(6); // round(28/100*20) = round(5.6)
  expect(fiveH.barCells).toBe(20);
  const sevenD = view.windows[1];
  expect(sevenD.label).toBe("7d");
  expect(sevenD.pctText).toBe("71% remaining");
  expect(sevenD.metaLine).toBe("29% used · resets in 1h");
  expect(sevenD.hasBar).toBe(true);
  expect(sevenD.filledCells).toBe(14); // round(71/100*20) = round(14.2)
});

it("buildSidebarView: window labels come only from reported durations; a 30-day window is days, never a month", () => {
  const view = buildSidebarView(
    input({
      codexEnabled: true,
      quota: fresh([window({ limitId: "m", windowDurationMins: 43200 })]),
    }),
  );
  expect(view.windows[0].label).toBe("30d");
  expect(!view.windows[0].label.includes("M")).toBeTruthy();
});

it("sidebar and compact: the specific states are localized (en/es/fr) and carry the command hint", () => {
  const es = createLocalizer("es");
  const fr = createLocalizer("fr");
  // The generic line is gone from the surfaces: the localized catalog now
  // carries the specific states (loading, disabled) and the short reasons.
  expect(en.t("stateLoading")).toBe("Reading ChatGPT quota…");
  expect(es.t("stateLoading")).toBe("Leyendo la cuota de ChatGPT…");
  expect(fr.t("stateLoading")).toBe("Lecture du quota ChatGPT…");
  expect(en.t("stateDisabledShort")).toBe("ChatGPT quota disabled");
  expect(es.t("stateDisabledShort")).toBe("Cuota de ChatGPT desactivada");
  expect(fr.t("stateDisabledShort")).toBe("Quota ChatGPT désactivé");
  for (const l of [en, es, fr]) {
    // A failed read: the compact line carries the specific short reason
    // (with its hint while it fits) as a single muted part.
    const compact = buildCompactView(
      input({
        codexEnabled: true,
        quota: unavailable("auth-failed"),
        local: localOk(),
        localizer: l,
      }),
    );
    expect(joinParts(compact.parts).startsWith(l.t("reasonAuthFailedShort"))).toBeTruthy();
    expect(joinParts(compact.parts).endsWith(" · /openai-use")).toBeTruthy();
    expect(compact.parts).toHaveLength(1);
    expect(compact.parts[0].tone).toBe("muted");
    expect(compact.level).toBe("unknown");
    const sidebar = buildSidebarView(
      input({
        codexEnabled: true,
        quota: unavailable("auth-failed"),
        local: localOk(),
        localizer: l,
      }),
    );
    expect(sidebar.unavailable).toBe(l.t("reasonAuthFailedShort"));
    // The initial loading state (no read settled yet).
    expect(
      buildSidebarView(input({ codexEnabled: true, quota: undefined, localizer: l })).unavailable,
    ).toBe(l.t("stateLoading"));
    // The disabled state.
    expect(
      buildSidebarView(input({ codexEnabled: false, quota: undefined, localizer: l })).unavailable,
    ).toBe(l.t("stateDisabledShort"));
  }
});

it("buildCompactView: the styled line joins identically in every locale", () => {
  const es = createLocalizer("es");
  const fr = createLocalizer("fr");
  const nowSec = Math.floor(NOW / 1000);
  // Two reported windows: 5h at 0.4% used (fractional percentage) resetting
  // in 1h 42min, and 7d at 29.5% used resetting in an hour — exercising the
  // locale decimal separators, the localized duration units, and the fr
  // label prefix's punctuation. The joined parts reproduce the pre-styling
  // line in each locale: label prefix base, each percentage alone in its
  // severity color, the parenthesized countdowns and the single-space
  // separator muted.
  const snap = fresh([
    window({ usedPercent: 0.4, windowDurationMins: 300, resetsAt: nowSec + 102 * 60 }),
    window({
      limitId: "w2",
      role: "secondary",
      usedPercent: 29.5,
      windowDurationMins: 10_080,
      resetsAt: HOUR_LATER_SEC,
    }),
  ]);
  const expected = [
    [en, "5h: 99.6% (1h 42min) 7d: 70.5% (1h)"],
    [es, "5h: 99,6% (1h 42min) 7d: 70,5% (1h)"],
    [fr, "5h : 99,6% (1h 42min) 7j : 70,5% (1h)"],
  ] as const;
  for (const [localizer, line] of expected) {
    const compact = buildCompactView(input({ codexEnabled: true, quota: snap, localizer }));
    expect(joinParts(compact.parts)).toBe(line);
    expect(partTones(compact.parts)).toEqual([
      "label",
      "ok",
      "muted",
      "muted",
      "label",
      "ok",
      "muted",
    ]);
    expect(compact.level).toBe("ok");
  }
});

it("buildSidebarView: failures show their specific short diagnosis; the full reason is carried by the dialog", () => {
  const authFailed = buildSidebarView(
    input({ codexEnabled: true, quota: unavailable("auth-failed") }),
  );
  expect(authFailed.unavailable).toBe("ChatGPT login rejected or expired");
  expect(authFailed.windows.length).toBe(0);
  const dialog = buildDialogView(input({ codexEnabled: true, quota: unavailable("auth-failed") }));
  expect(
    lineIncludes(
      dialog.sections[0].lines,
      "The ChatGPT login token was rejected or has expired. Send a message with an OpenAI model so OpenCode can renew it, or reconnect in /connect.",
    ),
  ).toBeTruthy();

  // The credential states carry distinct short labels, each with the
  // /connect guidance; the sidebar shows the specific one.
  const noLogin = buildSidebarView(
    input({ codexEnabled: true, quota: unavailable("no-openai-login") }),
  );
  expect(noLogin.unavailable).toBe("No ChatGPT login: /connect → OpenAI → Codex");
  const dialog2 = buildDialogView(
    input({ codexEnabled: true, quota: unavailable("no-openai-login") }),
  );
  expect(
    lineIncludes(
      dialog2.sections[0].lines,
      "No ChatGPT login is stored in OpenCode. In /connect, sign in to OpenAI with a Codex method (browser or device code) using the ChatGPT account you want to track.",
    ),
  ).toBeTruthy();

  // The fail-closed credential fallback keeps the same guidance.
  const noCred = buildSidebarView(
    input({ codexEnabled: true, quota: unavailable("no-compatible-credential") }),
  );
  expect(noCred.unavailable).toBe("Sign in with ChatGPT: /connect → OpenAI → Codex");

  const empty = buildSidebarView(input({ codexEnabled: true, quota: fresh([]) }));
  expect(empty.unavailable).toBe("No usable quota data");
  const dialog3 = buildDialogView(input({ codexEnabled: true, quota: fresh([]) }));
  expect(
    lineIncludes(dialog3.sections[0].lines, "The ChatGPT account reported no quota windows."),
  ).toBeTruthy();
});

// ---------------------------------------------------------------- stale data

it("buildSidebarView: stale data keeps its rows and carries the age marking", () => {
  const view = buildSidebarView(
    input({
      codexEnabled: true,
      // Retrieved 5 minutes ago; the reset is still ahead.
      quota: stale(
        [window({ usedPercent: 72, resetsAt: HOUR_LATER_SEC })],
        "network-error",
        NOW - 300_000,
      ),
    }),
  );
  expect(view.windows.length).toBe(1);
  expect(view.unavailable).toBe(undefined);
  expect(view.staleNote).toBe("Stale · last read 5min ago");
  // The rows themselves are the retained data (never substituted stats).
  expect(view.windows[0].pctText).toBe("28% remaining");
  assertNoLocalNumbers(view);
});

it("buildSidebarView: stale with no usable window shows the no-usable-data state only", () => {
  const view = buildSidebarView(
    input({ codexEnabled: true, quota: stale([window({ usedPercent: null })], "timeout") }),
  );
  expect(view.windows.length).toBe(0);
  expect(view.unavailable).toBe("No usable quota data");
  expect(view.staleNote).toBe(undefined);
});

it("buildCompactView: stale data is marked with its age and never presented as fresh", () => {
  const view = buildCompactView(
    input({
      codexEnabled: true,
      quota: stale(
        [window({ usedPercent: 72, resetsAt: HOUR_LATER_SEC })],
        "rate-limited",
        NOW - 120_000,
      ),
    }),
  );
  expect(joinParts(view.parts)).toBe("primary: 28% (1h) · Stale · last read 2min ago");
  // The marking is a muted part after the windows.
  expect(partTones(view.parts)).toEqual(["label", "warn", "muted", "muted"]);
});

it("buildDialogView: retained stale data is marked with age, keeps its rows, and carries the failure", () => {
  const dialog = buildDialogView(
    input({
      codexEnabled: true,
      quota: stale(
        [window({ usedPercent: 72, resetsAt: HOUR_LATER_SEC })],
        "server-error",
        NOW - 300_000,
      ),
    }),
  );
  const lines = dialog.sections[0].lines;
  // note, stale marking, window row, failure reason.
  expect(lines.length).toBe(4);
  expect(lineIncludes(lines, "Stale · last read 5min ago")).toBeTruthy();
  expect(lineIncludes(lines, "primary: 28% remaining · 72% used · resets in 1h")).toBeTruthy();
  expect(
    lineIncludes(lines, "The quota endpoint reported a server error (HTTP 5xx)."),
  ).toBeTruthy();
  // Stale data is never presented as fresh: no "Updated" timestamp.
  expect(dialog.updatedAt).toBe(undefined);
});

it("buildDialogView: the initial loading state is distinct from a failure", () => {
  const dialog = buildDialogView(input({ codexEnabled: true }));
  expect(lineIncludes(dialog.sections[0].lines, "Reading ChatGPT quota…")).toBeTruthy();
  expect(dialog.updatedAt).toBe(undefined);
  // Loading is neither the generic unavailable line nor a reason.
  expect(lineIncludes(dialog.sections[0].lines, "Quota unavailable")).toBeFalsy();
});

it("buildDialogView: a real 0% remaining renders as 0% remaining (zero preserved)", () => {
  const ok = buildDialogView(
    input({
      codexEnabled: true,
      quota: fresh([window({ usedPercent: 100, resetsAt: HOUR_LATER_SEC })]),
    }),
  );
  expect(joinParts(ok.sections[0].lines[1])).toMatch(
    /^primary: 0% remaining · 100% used · resets in 1h \(.+\)$/,
  );
});

// ------------------------------------------------- reason coverage (exhaustive)

it("codexReasonText and codexShortReason: every failure reason maps to a specific localized line", () => {
  const reasons: CodexQuotaReason[] = [
    "disabled",
    "no-compatible-credential",
    "no-openai-login",
    "api-key-only",
    "incompatible-oauth",
    "credential-lookup-failed",
    "auth-failed",
    "access-denied",
    "rate-limited",
    "server-error",
    "http-error",
    "timeout",
    "network-error",
    "invalid-response",
    "malformed-payload",
    "no-quota-data",
  ];
  for (const reason of reasons) {
    // Full dialog text and short surface text, in every locale, are all
    // specific non-empty catalog strings (never raw errors).
    for (const localizer of [en, createLocalizer("es"), createLocalizer("fr")]) {
      expect(codexReasonText(reason, localizer).trim().length > 0).toBe(true);
      expect(codexShortReason(reason, localizer).trim().length > 0).toBe(true);
    }
  }
  // The credential states carry DISTINCT short labels, each with the
  // /connect → OpenAI → Codex guidance — never one identical label.
  expect(codexShortReason("no-openai-login", en)).toBe(
    "No ChatGPT login: /connect → OpenAI → Codex",
  );
  expect(codexShortReason("api-key-only", en)).toBe(
    "API key only stored: /connect → OpenAI → Codex",
  );
  expect(codexShortReason("incompatible-oauth", en)).toBe(
    "ChatGPT login unusable: /connect → OpenAI → Codex",
  );
  // The fail-closed exotic-forms fallback keeps the sign-in guidance.
  expect(codexShortReason("no-compatible-credential", en)).toBe(en.t("reasonSignInShort"));
  // The visible short labels avoid jargon in every locale: no "endpoint".
  for (const reason of reasons) {
    for (const localizer of [en, createLocalizer("es"), createLocalizer("fr")]) {
      expect(codexShortReason(reason, localizer).toLowerCase()).not.toContain("endpoint");
    }
  }
  // Spot-check the localized short texts (catalog parity is type-enforced).
  expect(codexShortReason("server-error", createLocalizer("es"))).toBe(
    "Error de servidor de la cuota",
  );
  expect(codexShortReason("no-quota-data", createLocalizer("fr"))).toBe(
    "Aucune donnée de quota exploitable",
  );
});

it("buildSidebarView: bar width is clamped to 8-24 cells", () => {
  const narrow = buildSidebarView(
    input({ codexEnabled: true, quota: fresh([window()]), barWidth: 3 }),
  );
  expect(narrow.windows[0].barCells).toBe(8);
  const wide = buildSidebarView(
    input({ codexEnabled: true, quota: fresh([window()]), barWidth: 999 }),
  );
  expect(wide.windows[0].barCells).toBe(24);
});

it("buildSidebarView: severity comes from the unrounded remaining percentage", () => {
  const low = buildSidebarView(
    input({ codexEnabled: true, quota: fresh([window({ usedPercent: 95 })]) }),
  );
  expect(low.windows[0].level).toBe("low");
  const warn = buildSidebarView(
    input({ codexEnabled: true, quota: fresh([window({ usedPercent: 70 })]) }),
  );
  expect(warn.windows[0].level).toBe("warn");
  const ok = buildSidebarView(
    input({ codexEnabled: true, quota: fresh([window({ usedPercent: 10 })]) }),
  );
  expect(ok.windows[0].level).toBe("ok");
});

it("buildSidebarView: the heading hint always carries the command", () => {
  expect(buildSidebarView(input({})).commandHint).toBe(" (/openai-use)");
});

// ---------------------------------------------------------------- compact

it("buildCompactView: the reported two-window sample renders label, percent, (countdown) per window", () => {
  // The user-reported quotas through the real adapter parser: a 5h window
  // at 42% used (58% remaining) resetting in 3h 40min, and a 7d window at
  // 60% used (40% remaining) resetting in 3d 16h. Adapter order (primary
  // then secondary), dynamically reported labels and durations.
  const nowSec = Math.floor(NOW / 1000);
  const windows = parsePayload(
    {
      used_percent: 42,
      limit_window_seconds: 18_000,
      reset_at: nowSec + 3 * 3600 + 40 * 60,
    },
    {
      used_percent: 60,
      limit_window_seconds: 604_800,
      reset_at: nowSec + 3 * 86_400 + 16 * 3600,
    },
  );
  const view = buildCompactView(input({ codexEnabled: true, quota: fresh(windows) }));
  expect(joinParts(view.parts)).toBe("5h: 58% (3h 40min) 7d: 40% (3d 16h)");
  // Each remaining percent alone in its own severity color (58% ok, 40%
  // warn); the label prefixes base; the parenthesized countdowns and the
  // single-space separator muted.
  expect(partTones(view.parts)).toEqual([
    "label",
    "ok",
    "muted",
    "muted",
    "label",
    "warn",
    "muted",
  ]);
  // The aggregate level keeps the most-restrictive pick (40% remaining).
  expect(view.level).toBe("warn");
});

it("buildCompactView: every known window renders in reported order with its own severity", () => {
  const view = buildCompactView(
    input({
      codexEnabled: true,
      quota: fresh([
        window({ limitId: "a", usedPercent: 10 }),
        window({ limitId: "b", usedPercent: 72, resetsAt: HOUR_LATER_SEC }),
      ]),
    }),
  );
  // Window "a" has no reset timestamp: no parentheses. One space between
  // the windows, no command hint, and the aggregate level is still the most
  // restrictive window ("b", 28% remaining).
  expect(joinParts(view.parts)).toBe("a: 90% b: 28% (1h)");
  expect(partTones(view.parts)).toEqual(["label", "ok", "muted", "label", "warn", "muted"]);
  expect(view.level).toBe("warn");
});

it("buildCompactView: a window without a reset timestamp omits the parentheses", () => {
  const view = buildCompactView(
    input({ codexEnabled: true, quota: fresh([window({ usedPercent: 28 })]) }),
  );
  expect(joinParts(view.parts)).toBe("primary: 72%");
  expect(partTones(view.parts)).toEqual(["label", "ok"]);
});

it("buildCompactView: a past or equal reset shows the localized past indicator, not a countdown", () => {
  const nowSec = Math.floor(NOW / 1000);
  const past = buildCompactView(
    input({
      codexEnabled: true,
      quota: fresh([window({ usedPercent: 28, resetsAt: nowSec - 60 })]),
    }),
  );
  expect(joinParts(past.parts)).toBe("primary: 72% (reported reset passed)");
  expect(partTones(past.parts)).toEqual(["label", "ok", "muted"]);
  expect(!joinParts(past.parts).includes("resets in")).toBeTruthy();

  // An equal timestamp is not a countdown either: the same past indicator.
  const equal = buildCompactView(
    input({
      codexEnabled: true,
      quota: fresh([window({ usedPercent: 28, resetsAt: nowSec })]),
    }),
  );
  expect(joinParts(equal.parts)).toBe("primary: 72% (reported reset passed)");
});

it("buildCompactView: unknown windows are omitted without disturbing the known ones", () => {
  // Known window first: the unknown one adds nothing (no trailing space).
  const knownFirst = buildCompactView(
    input({
      codexEnabled: true,
      quota: fresh([
        window({ role: "primary", usedPercent: 72, resetsAt: HOUR_LATER_SEC }),
        window({ role: "secondary", usedPercent: null }),
      ]),
    }),
  );
  expect(joinParts(knownFirst.parts)).toBe("primary: 28% (1h)");
  expect(knownFirst.level).toBe("warn");

  // Unknown window first: the known one starts the line (no leading space).
  const unknownFirst = buildCompactView(
    input({
      codexEnabled: true,
      quota: fresh([
        window({ role: "primary", usedPercent: null }),
        window({ limitId: "w2", role: "secondary", usedPercent: 72, windowDurationMins: 10_080 }),
      ]),
    }),
  );
  expect(joinParts(unknownFirst.parts)).toBe("7d: 28%");
});

it("buildCompactView: all-unknown windows never fall back to local stats", () => {
  const view = buildCompactView(
    input({
      codexEnabled: true,
      quota: fresh([window({ usedPercent: null })]),
      local: localOk(),
    }),
  );
  expect(joinParts(view.parts)).toBe("No usable quota data · /openai-use");
  expect(view.parts).toHaveLength(1);
  expect(view.parts[0].tone).toBe("muted");
  expect(view.level).toBe("unknown");
});

it("buildCompactView: no quota at all reads the concise localized disabled state", () => {
  // Quota disabled: the specific localized state replaces the generic
  // "quota unavailable" line (with its hint while it fits).
  const view = buildCompactView(input({ local: localOk() }));
  expect(joinParts(view.parts)).toBe("ChatGPT quota disabled · /openai-use");
  expect(view.parts).toHaveLength(1);
  expect(view.parts[0].tone).toBe("muted");
  expect(view.level).toBe("unknown");
});

it("buildCompactView: a real 0% remaining differs from unknown (and from local substitution)", () => {
  const zero = buildCompactView(
    input({ codexEnabled: true, quota: fresh([window({ usedPercent: 100 })]), local: localOk() }),
  );
  expect(joinParts(zero.parts)).toBe("primary: 0%");
  expect(partTones(zero.parts)).toEqual(["label", "low"]);
  expect(zero.level).toBe("low");

  const unknown = buildCompactView(
    input({
      codexEnabled: true,
      quota: fresh([window({ usedPercent: null })]),
      local: localOk(),
    }),
  );
  expect(joinParts(unknown.parts)).toBe("No usable quota data · /openai-use");
  expect(unknown.parts).toHaveLength(1);
  expect(unknown.parts[0].tone).toBe("muted");
  expect(unknown.level).toBe("unknown");
});

it("buildCompactView: the success line carries no command hint and is never truncated", () => {
  // The success line has no 64-char budget and no command hint: even a label
  // too long for the old fallback cap renders in full (the old budget logic
  // would have dropped the reset clause and then the hint).
  const longLabel = "a".repeat(56);
  const view = buildCompactView(
    input({
      codexEnabled: true,
      quota: fresh([window({ limitName: longLabel, usedPercent: 72, resetsAt: HOUR_LATER_SEC })]),
    }),
  );
  const line = joinParts(view.parts);
  expect(line).toBe(`${longLabel}: 28% (1h)`);
  expect(line.length).toBeGreaterThan(64);
  expect(!line.includes("/openai-use")).toBeTruthy();
  expect(!line.includes("resets in")).toBeTruthy();
});

// ---------------------------------------------------------------- dialog

it("buildDialogView: quota section comes first; local stats are second and labeled separate from quota", () => {
  const disabled = buildDialogView(input({ local: localOk() }));
  expect(disabled.sections.length).toBe(3);
  expect(disabled.sections.map((s) => s.heading)).toEqual([
    "ChatGPT account",
    "Local OpenAI usage · last 30 days",
    "Official dashboards",
  ]);
  const quotaSection = disabled.sections[0];
  expect(lineIncludes(quotaSection.lines, "Quota unavailable")).toBeTruthy();
  expect(
    lineIncludes(
      quotaSection.lines,
      "ChatGPT quota reads are disabled. Remove the codexQuota option from your plugin settings to enable them again.",
    ),
  ).toBeTruthy();
  // The local section explicitly states it is not the remaining quota.
  const localNote = disabled.sections[1].lines.find((line) =>
    joinParts(line).includes("not a remaining quota"),
  );
  expect(localNote).toBeTruthy();

  // The split dashboard keys join back to the pre-split strings: label
  // prefix in the base style, URL muted.
  const dashboards = disabled.sections[2];
  expect(joinParts(dashboards.lines[0])).toBe(
    "ChatGPT usage (modern sign-in): https://chatgpt.com/settings/usage",
  );
  expect(joinParts(dashboards.lines[1])).toBe(
    "Codex usage: https://chatgpt.com/codex/settings/usage",
  );
  expect(joinParts(dashboards.lines[2])).toBe(
    "API usage and billing: https://platform.openai.com/usage",
  );
  for (const line of dashboards.lines) expect(partTones(line)).toEqual(["label", "muted"]);

  const enabled = buildDialogView(input({ codexEnabled: true, quota: fresh([window()]) }));
  expect(enabled.sections.map((s) => s.heading)).toEqual([
    "ChatGPT account",
    "Local OpenAI usage · last 30 days",
    "Official dashboards",
  ]);
});

it("buildDialogView: local section distinguishes loading, data, empty, and error", () => {
  const loading = buildDialogView(input({})).sections[1];
  expect(lineIncludes(loading.lines, "Reading local usage from OpenCode…")).toBeTruthy();

  const withData = buildDialogView(input({ local: localOk() })).sections[1];
  expect(withData.lines.length).toBe(7); // 6 stat lines + scope note
  expect(joinParts(withData.lines[0]).startsWith("Input: ")).toBeTruthy();
  expect(joinParts(withData.lines[5])).toBe(`Estimated cost: $1.23`);
  // Parameter names are base; the recorded values are muted.
  expect(partTones(withData.lines[0])).toEqual(["label", "muted"]);
  expect(partTones(withData.lines[5])).toEqual(["label", "muted"]);

  const empty = buildDialogView(
    input({ local: localOk({ hasData: false, modelCount: 0, costUSD: 0 }) }),
  ).sections[1];
  expect(lineIncludes(empty.lines, "No recorded OpenAI usage in the last 30 days.")).toBeTruthy();

  const error = buildDialogView(
    input({ local: { ok: false, reason: "error", error: new Error("boom") } }),
  ).sections[1];
  expect(lineIncludes(error.lines, "Couldn't read local usage from OpenCode.")).toBeTruthy();
});

it("buildDialogView: codex lines carry pct, used, and the full reset; failures are named", () => {
  const ok = buildDialogView(
    input({
      codexEnabled: true,
      quota: fresh([window({ usedPercent: 28, resetsAt: HOUR_LATER_SEC })]),
    }),
  ).sections[0];
  expect(ok.lines.length).toBe(2); // note + window line
  expect(joinParts(ok.lines[1])).toMatch(
    /^primary: 72% remaining · 28% used · resets in 1h \(.+\)$/,
  );
  // Label base; remaining and used values in the severity color; separators
  // and the reset clause muted.
  expect(partTones(ok.lines[1])).toEqual(["label", "ok", "muted", "ok", "muted"]);

  const failed = buildDialogView(
    input({ codexEnabled: true, quota: { kind: "unavailable", reason: "http-error" } }),
  ).sections[0];
  expect(lineIncludes(failed.lines, "Quota unavailable")).toBeTruthy();
  expect(
    lineIncludes(failed.lines, "The quota endpoint returned an unexpected HTTP error."),
  ).toBeTruthy();
});

it("buildDialogView: dialog reuses the formatted used text (no reformatting)", () => {
  const ok = buildDialogView(
    input({
      codexEnabled: true,
      quota: fresh([window({ usedPercent: 0.4, resetsAt: HOUR_LATER_SEC })]),
    }),
  ).sections[0];
  expect(joinParts(ok.lines[1])).toBe(
    `primary: 99.6% remaining · 0.4% used · resets in 1h (${en.formatDateTime(HOUR_LATER_SEC)})`,
  );
  expect(partTones(ok.lines[1])).toEqual(["label", "ok", "muted", "ok", "muted"]);
});

it("buildDialogView: updatedAt only for a successful quota snapshot", () => {
  // A successful snapshot carries its own timestamp.
  const ok = buildDialogView(input({ codexEnabled: true, quota: fresh([window()]) }));
  expect(ok.updatedAt as string).toMatch(/^Updated .+$/);

  // Still loading (no read yet): no timestamp.
  const loading = buildDialogView(input({ codexEnabled: true }));
  expect(loading.updatedAt).toBe(undefined);

  // A failed read: no timestamp (a stale one must not survive a failure).
  const failed = buildDialogView(
    input({ codexEnabled: true, quota: { kind: "unavailable", reason: "http-error" } }),
  );
  expect(failed.updatedAt).toBe(undefined);

  // Retained stale data: no "Updated" line either — the successful
  // timestamp stays distinct from failed attempts, and the stale note
  // carries the age instead.
  const staleView = buildDialogView(
    input({ codexEnabled: true, quota: stale([window()], "network-error") }),
  );
  expect(staleView.updatedAt).toBe(undefined);

  // Quota disabled: never a timestamp.
  const disabled = buildDialogView(input({ codexEnabled: false }));
  expect(disabled.updatedAt).toBe(undefined);
});
