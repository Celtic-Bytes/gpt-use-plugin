import assert from "node:assert/strict";
import { test } from "node:test";
import { createLocalizer, type Localizer } from "../src/i18n.ts";
import { parseUsagePayload, type CodexQuotaResult, type CodexQuotaWindow } from "../src/codex.ts";
import type { LocalUsageResult } from "../src/usage.ts";
import {
  DEFAULT_BAR_WIDTH,
  LOW_THRESHOLD,
  WARN_THRESHOLD,
  buildCompactView,
  buildDialogView,
  buildSidebarView,
  buildView,
  buildWindowView,
  levelFor,
  mostRestrictive,
  type SidebarView,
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

function codexOk(windows: CodexQuotaWindow[]): CodexQuotaResult {
  return { ok: true, data: { label: "ChatGPT account", windows, retrievedAt: NOW } };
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

function localOk(overrides: Partial<Extract<LocalUsageResult, { ok: true }>["data"]> = {}): LocalUsageResult {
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

function input(overrides: Partial<ViewInput> & { retrievedAt?: number } = {}): ViewInput & { retrievedAt?: number } {
  const base: ViewInput = {
    local: undefined,
    codex: undefined,
    codexEnabled: false,
    now: NOW,
    localizer: en,
  };
  return { ...base, ...overrides };
}

// ---------------------------------------------------------------- levels

test("levelFor: thresholds and unknown", () => {
  assert.equal(LOW_THRESHOLD, 20);
  assert.equal(WARN_THRESHOLD, 50);
  assert.equal(levelFor(null), "unknown");
  assert.equal(levelFor(0), "low");
  assert.equal(levelFor(19.9), "low");
  assert.equal(levelFor(20), "warn");
  assert.equal(levelFor(49.9), "warn");
  assert.equal(levelFor(50), "ok");
  assert.equal(levelFor(100), "ok");
});

// ---------------------------------------------------------------- windows

test("buildWindowView: 100% used is a real 0% remaining, not unknown", () => {
  const view = buildWindowView(window({ usedPercent: 100 }), en, NOW, DEFAULT_BAR_WIDTH);
  assert.equal(view.remainingPct, 0);
  assert.equal(view.usedPct, 100);
  assert.equal(view.hasBar, true);
  assert.equal(view.filledCells, 0);
  assert.equal(view.barCells, DEFAULT_BAR_WIDTH);
  assert.equal(view.level, "low");
  assert.equal(view.pctText, "0% remaining");
  assert.equal(view.usedText, "100% used");
});

test("buildWindowView: unreported percentage stays unknown and renders no bar", () => {
  const view = buildWindowView(window({ usedPercent: null }), en, NOW, DEFAULT_BAR_WIDTH);
  assert.equal(view.remainingPct, null);
  assert.equal(view.usedPct, null);
  assert.equal(view.hasBar, false);
  assert.equal(view.filledCells, 0);
  assert.equal(view.level, "unknown");
  assert.equal(view.pctText, "unknown");
  assert.equal(view.usedText, "unknown");
  assert.equal(view.metaLine, "");
});

test("buildWindowView: bar fill math rounds remaining to cells", () => {
  // 25% remaining of the default 20-cell bar -> 5 filled cells.
  const q = buildWindowView(window({ usedPercent: 75 }), en, NOW, DEFAULT_BAR_WIDTH);
  assert.equal(DEFAULT_BAR_WIDTH, 20);
  assert.equal(q.remainingPct, 25);
  assert.equal(q.filledCells, 5);
  // 72% remaining -> round(14.4) = 14.
  const s = buildWindowView(window({ usedPercent: 28 }), en, NOW, DEFAULT_BAR_WIDTH);
  assert.equal(s.filledCells, 14);
  assert.equal(s.barCells, 20);
  // 100% remaining fills the whole bar.
  const full = buildWindowView(window({ usedPercent: 0 }), en, NOW, 20);
  assert.equal(full.filledCells, 20);
  assert.equal(full.barCells, 20);
  // Unrounded values only affect the cells, never the state: 25.4%
  // remaining is still 5 cells of 20.
  const frac = buildWindowView(window({ usedPercent: 74.6 }), en, NOW, 20);
  assert.ok(frac.remainingPct !== null && Math.abs(frac.remainingPct - 25.4) < 1e-9);
  assert.equal(frac.filledCells, 5);
});

test("buildWindowView: label precedence (explicit > duration > limitName > limitId)", () => {
  assert.equal(buildWindowView(window({ limitName: "Codex" }), en, NOW, 16).label, "Codex");
  assert.equal(buildWindowView(window({ limitName: undefined }), en, NOW, 16).label, "primary");
  assert.equal(buildWindowView(window({ limitName: "Codex" }), en, NOW, 16, "Override").label, "Override");
});

test("buildWindowView: label is the period from the reported duration, never an assumed plan", () => {
  assert.equal(buildWindowView(window({ windowDurationMins: 300 }), en, NOW, 16).label, "5h");
  assert.equal(buildWindowView(window({ windowDurationMins: 10080 }), en, NOW, 16).label, "7d");
  // A bucket's limitName is shared by both of its windows, so the duration
  // (which distinguishes them) wins when reported.
  assert.equal(buildWindowView(window({ limitName: "Codex", windowDurationMins: 300 }), en, NOW, 16).label, "5h");
});

test("buildWindowView: key is stable per bucket+role", () => {
  assert.equal(buildWindowView(window({ limitId: "codex", role: "primary" }), en, NOW, 16).key, "codex:primary");
  assert.equal(buildWindowView(window({ limitId: "codex", role: "secondary" }), en, NOW, 16).key, "codex:secondary");
});

test("buildWindowView: reset has a concise form (no absolute time) and a full form (dialog)", () => {
  const view = buildWindowView(window({ resetsAt: HOUR_LATER_SEC }), en, NOW, 16);
  assert.equal(view.resetShort, "resets in 1h");
  assert.match(view.resetText, /^resets in 1h \(.+\)$/);
  assert.ok(view.resetText.includes(view.resetShort));
});

test("buildWindowView: missing reset timestamp says the reset time is unavailable in both forms", () => {
  const durationOnly = buildWindowView(window({ windowDurationMins: 300 }), en, NOW, 16);
  assert.equal(durationOnly.resetShort, "reset time unavailable");
  assert.equal(durationOnly.resetText, "Reset time unavailable");
  const nothing = buildWindowView(window(), en, NOW, 16);
  assert.equal(nothing.resetShort, "reset time unavailable");
  assert.equal(nothing.resetText, "Reset time unavailable");
});

test("buildWindowView: past reset is reported explicitly, never a new countdown", () => {
  const view = buildWindowView(window({ resetsAt: Math.floor(NOW / 1000) - 60 }), en, NOW, 16);
  assert.equal(view.resetShort, "reported reset passed");
  assert.match(view.resetText, /^Reported reset passed \(.+\)$/);
  assert.ok(!view.resetText.includes("resets in"), "no fabricated countdown");
});

test("buildWindowView: header carries remaining only; metaLine shows used + concise reset", () => {
  const view = buildWindowView(window({ usedPercent: 72, resetsAt: HOUR_LATER_SEC }), en, NOW, 16);
  assert.equal(view.pctText, "28% remaining");
  assert.equal(view.usedText, "72% used");
  assert.equal(view.metaLine, "72% used · resets in 1h");
  const noReset = buildWindowView(window({ usedPercent: 72 }), en, NOW, 16);
  assert.equal(noReset.metaLine, "72% used · reset time unavailable");
  const unknown = buildWindowView(window({ usedPercent: null }), en, NOW, 16);
  assert.equal(unknown.pctText, "unknown");
  assert.equal(unknown.usedText, "unknown");
  assert.equal(unknown.metaLine, "");
});

test("mostRestrictive: smallest known remaining wins; unknowns are skipped", () => {
  const views = [
    buildWindowView(window({ usedPercent: null }), en, NOW, 16),
    buildWindowView(window({ usedPercent: 70 }), en, NOW, 16),
    buildWindowView(window({ usedPercent: 90 }), en, NOW, 16),
    buildWindowView(window({ usedPercent: 50 }), en, NOW, 16),
  ];
  assert.equal(mostRestrictive(views)?.remainingPct, 10);
  assert.equal(mostRestrictive(views.slice(0, 1)), undefined);
  assert.equal(mostRestrictive([]), undefined);
});

// ------------------------------------------- parser -> view (real flow)

test("parser -> view: real main quota 0.4% (5h) and 29.5% (7d) keep unrounded values end to end", () => {
  const windows = parsePayload(
    { used_percent: 0.4, limit_window_seconds: 18_000, reset_at: RESET_5H_SEC },
    { used_percent: 29.5, limit_window_seconds: 604_800, reset_at: RESET_7D_SEC },
  );
  const codex = codexOk(windows);
  const view = buildSidebarView(input({ codexEnabled: true, codex }));
  assert.equal(view.windows.length, 2);
  const fiveH = view.windows[0];
  assert.equal(fiveH.label, "5h");
  assert.equal(fiveH.usedPct, 0.4);
  assert.equal(fiveH.remainingPct, 99.6);
  assert.equal(fiveH.level, "ok");
  assert.equal(fiveH.hasBar, true);
  assert.equal(fiveH.barCells, 20);
  assert.equal(fiveH.filledCells, 20); // round(99.6/100*20) = round(19.92)
  assert.equal(fiveH.pctText, "99.6% remaining");
  assert.equal(fiveH.usedText, "0.4% used");
  assert.equal(fiveH.metaLine, "0.4% used · resets in 1h 42min");
  assert.equal(fiveH.resetShort, "resets in 1h 42min");
  assert.match(fiveH.resetText, /^resets in 1h 42min \(.+\)$/); // full keeps the absolute time
  const sevenD = view.windows[1];
  assert.equal(sevenD.label, "7d");
  assert.equal(sevenD.usedPct, 29.5);
  assert.equal(sevenD.remainingPct, 70.5);
  assert.equal(sevenD.level, "ok");
  assert.equal(sevenD.filledCells, 14); // round(70.5/100*20) = round(14.1)
  assert.equal(sevenD.pctText, "70.5% remaining");
  assert.equal(sevenD.usedText, "29.5% used");
  assert.equal(sevenD.metaLine, "29.5% used · resets in 6d 23h");

  // Compact: the most restrictive usable window (smallest remaining: 7d).
  const compact = buildCompactView(input({ codexEnabled: true, codex }));
  assert.equal(compact.text, "7d: 70.5% left · resets in 6d 23h · /openai-use");
  assert.equal(compact.level, "ok");

  // Dialog: the same formatted numbers, with the full reset line.
  const quota = buildDialogView(input({ codexEnabled: true, codex })).sections[0].lines;
  assert.equal(quota[1], `5h: 99.6% remaining · 0.4% used · resets in 1h 42min (${en.formatDateTime(RESET_5H_SEC)})`);
  assert.equal(quota[2], `7d: 70.5% remaining · 29.5% used · resets in 6d 23h (${en.formatDateTime(RESET_7D_SEC)})`);
});

test("parser -> view: 99.6% used (5h) renders 0.4% remaining, not an exact edge", () => {
  const windows = parsePayload({ used_percent: 99.6, limit_window_seconds: 18_000, reset_at: RESET_5H_SEC });
  const codex = codexOk(windows);
  const view = buildSidebarView(input({ codexEnabled: true, codex }));
  const fiveH = view.windows[0];
  assert.equal(fiveH.label, "5h");
  assert.equal(fiveH.pctText, "0.4% remaining");
  assert.equal(fiveH.usedText, "99.6% used");
  assert.equal(fiveH.level, "low");
  assert.equal(fiveH.hasBar, true);
  assert.equal(fiveH.filledCells, 0); // round(0.4/100*20) = round(0.08)
  assert.equal(fiveH.metaLine, "99.6% used · resets in 1h 42min");
  const compact = buildCompactView(input({ codexEnabled: true, codex }));
  assert.equal(compact.text, "5h: 0.4% left · resets in 1h 42min · /openai-use");
  assert.equal(compact.level, "low");
});

test("display: near-edge values never show as an exact 0 or 100", () => {
  // A tiny positive usage must not display as "0% used" / "100% remaining".
  const tiny = buildWindowView(window({ usedPercent: 0.004 }), en, NOW, DEFAULT_BAR_WIDTH);
  assert.equal(tiny.pctText, ">99.99% remaining");
  assert.equal(tiny.usedText, "<0.01% used");
  // A nearly-full window must not display as "100% used" / "0% remaining".
  const nearFull = buildWindowView(window({ usedPercent: 99.996 }), en, NOW, DEFAULT_BAR_WIDTH);
  assert.equal(nearFull.pctText, "<0.01% remaining");
  assert.equal(nearFull.usedText, ">99.99% used");
  // True 0 and true 100 stay exact (and distinct from the inequalities).
  const empty = buildWindowView(window({ usedPercent: 0 }), en, NOW, DEFAULT_BAR_WIDTH);
  assert.equal(empty.pctText, "100% remaining");
  assert.equal(empty.usedText, "0% used");
  const exhausted = buildWindowView(window({ usedPercent: 100 }), en, NOW, DEFAULT_BAR_WIDTH);
  assert.equal(exhausted.pctText, "0% remaining");
  assert.equal(exhausted.usedText, "100% used");
});

test("display: near-edge inequalities use the localized decimal separator", () => {
  const es = createLocalizer("es");
  const fr = createLocalizer("fr");
  assert.equal(buildWindowView(window({ usedPercent: 0.004 }), es, NOW, DEFAULT_BAR_WIDTH).usedText, "<0,01% usado");
  assert.equal(buildWindowView(window({ usedPercent: 99.996 }), fr, NOW, DEFAULT_BAR_WIDTH).pctText, "<0,01% restant");
});

test("display: the complement stays exact and close values do not merge", () => {
  // 72.5 + 27.5 = 100 exactly; rounding each side separately gave 73 + 28 = 101.
  const view = buildWindowView(window({ usedPercent: 72.5 }), en, NOW, DEFAULT_BAR_WIDTH);
  assert.equal(view.pctText, "27.5% remaining");
  assert.equal(view.usedText, "72.5% used");
  // 19.99 remaining is "low" and 20.01 is "warn": rounding both to 20 would
  // merge the levels and mis-rank the windows.
  const low = buildWindowView(window({ usedPercent: 80.01 }), en, NOW, DEFAULT_BAR_WIDTH);
  const warn = buildWindowView(window({ usedPercent: 79.99 }), en, NOW, DEFAULT_BAR_WIDTH);
  assert.equal(low.level, "low");
  assert.equal(warn.level, "warn");
  assert.equal(low.pctText, "19.99% remaining");
  assert.equal(warn.pctText, "20.01% remaining");
  assert.equal(mostRestrictive([warn, low])?.key, low.key);
});

// ---------------------------------------------------------------- sidebar

/** Every user-visible string in a sidebar view (quota text only). */
function sidebarTexts(v: SidebarView): string[] {
  const texts: string[] = [v.title, v.footer];
  if (v.unavailable !== undefined) texts.push(v.unavailable);
  for (const w of v.windows) texts.push(w.label, w.pctText, w.usedText, w.metaLine, w.resetShort, w.resetText);
  return texts;
}

/** Regression guard: local OpenCode stats are never shown in the sidebar. */
function assertNoLocalNumbers(v: SidebarView): void {
  const all = sidebarTexts(v).join("\n");
  assert.ok(!all.includes("$1.23"), `sidebar must not expose the local cost estimate: ${all}`);
  assert.ok(!all.includes("1.5K"), `sidebar must not expose the local token counts: ${all}`);
}

test("buildSidebarView: single title, rows only when enabled, unavailable state when no usable quota", () => {
  const disabled = buildSidebarView(input({ codex: codexOk([window()]) }));
  assert.equal(disabled.title, "ChatGPT quota");
  assert.equal(disabled.windows.length, 0);
  // Disabled: the unavailable state is rendered with the title and footer;
  // the reason stays in the details dialog.
  assert.equal(disabled.unavailable, "Quota unavailable");
  assert.equal(disabled.footer, "/openai-use");

  const enabled = buildSidebarView(input({ codexEnabled: true, codex: codexOk([window()]) }));
  assert.equal(enabled.title, "ChatGPT quota");
  assert.equal(enabled.windows.length, 1);
  assert.equal(enabled.unavailable, undefined);
});

test("buildSidebarView: quota absent/disabled/failed/all-unknown never exposes local numbers", () => {
  const cases: Array<[string, Partial<ViewInput>]> = [
    ["quota absent (enabled, not read yet)", { codexEnabled: true, codex: undefined, local: localOk() }],
    ["quota disabled", { codexEnabled: false, codex: undefined, local: localOk() }],
    ["quota read failed", { codexEnabled: true, codex: { ok: false, reason: "auth-failed" }, local: localOk() }],
    [
      "all windows unknown",
      {
        codexEnabled: true,
        codex: codexOk([window({ usedPercent: null }), window({ limitId: "b", role: "secondary", usedPercent: null })]),
        local: localOk(),
      },
    ],
  ];
  for (const [name, overrides] of cases) {
    const view = buildSidebarView(input(overrides));
    assertNoLocalNumbers(view);
    // Unavailable means "unavailable only": no window rows at all (an
    // all-unknown set must not render unknown rows beside the state).
    assert.equal(view.windows.length, 0, name);
    assert.equal(view.unavailable, "Quota unavailable", name);
    assert.equal(view.footer, "/openai-use", name);
  }
});

test("buildSidebarView: mixed unknown shows the unknown row without a gauge, no unavailable state", () => {
  const view = buildSidebarView(
    input({
      codexEnabled: true,
      codex: codexOk([
        window({ limitId: "a", role: "primary", usedPercent: 28 }),
        window({ limitId: "a", role: "secondary", usedPercent: null }),
      ]),
    }),
  );
  assert.equal(view.windows.length, 2);
  assert.equal(view.unavailable, undefined);
  assert.equal(view.windows[0].hasBar, true);
  const unknown = view.windows[1];
  assert.equal(unknown.hasBar, false);
  assert.equal(unknown.pctText, "unknown");
  assert.equal(unknown.metaLine, "");
});

test("buildSidebarView: usable same-bucket 5h and 7d windows render bars and used/reset metadata, even with local stats", () => {
  const view = buildSidebarView(
    input({
      codexEnabled: true,
      codex: codexOk([
        window({ limitId: "codex", role: "primary", usedPercent: 72, windowDurationMins: 300, resetsAt: HOUR_LATER_SEC }),
        window({ limitId: "codex", role: "secondary", usedPercent: 29, windowDurationMins: 10080, resetsAt: HOUR_LATER_SEC }),
      ]),
      local: localOk(),
    }),
  );
  assert.equal(view.windows.length, 2);
  assertNoLocalNumbers(view);
  assert.equal(view.unavailable, undefined);
  const fiveH = view.windows[0];
  assert.equal(fiveH.label, "5h");
  assert.equal(fiveH.pctText, "28% remaining");
  assert.equal(fiveH.metaLine, "72% used · resets in 1h");
  assert.equal(fiveH.hasBar, true);
  assert.equal(fiveH.filledCells, 6); // round(28/100*20) = round(5.6)
  assert.equal(fiveH.barCells, 20);
  const sevenD = view.windows[1];
  assert.equal(sevenD.label, "7d");
  assert.equal(sevenD.pctText, "71% remaining");
  assert.equal(sevenD.metaLine, "29% used · resets in 1h");
  assert.equal(sevenD.hasBar, true);
  assert.equal(sevenD.filledCells, 14); // round(71/100*20) = round(14.2)
});

test("buildSidebarView: window labels come only from reported durations; a 30-day window is days, never a month", () => {
  const view = buildSidebarView(input({ codexEnabled: true, codex: codexOk([window({ limitId: "m", windowDurationMins: 43200 })]) }));
  assert.equal(view.windows[0].label, "30d");
  assert.ok(!view.windows[0].label.includes("M"), `no calendar-month label: ${view.windows[0].label}`);
});

test("sidebar and compact: the unavailable state is localized (en/es/fr) and carries the command hint", () => {
  const es = createLocalizer("es");
  const fr = createLocalizer("fr");
  assert.equal(es.t("quotaUnavailable"), "Cuota no disponible");
  assert.equal(fr.t("quotaUnavailable"), "Quota indisponible");
  for (const l of [en, es, fr]) {
    const compact = buildCompactView(
      input({ codexEnabled: true, codex: { ok: false, reason: "auth-failed" }, local: localOk(), localizer: l }),
    );
    assert.ok(compact.text.startsWith(l.t("quotaUnavailable")), `${l.locale}: ${compact.text}`);
    assert.ok(compact.text.endsWith(" · /openai-use"), `${l.locale}: ${compact.text}`);
    assert.equal(compact.level, "unknown", l.locale);
    const sidebar = buildSidebarView(
      input({ codexEnabled: true, codex: { ok: false, reason: "auth-failed" }, local: localOk(), localizer: l }),
    );
    assert.equal(sidebar.unavailable, l.t("quotaUnavailable"), l.locale);
  }
});

test("buildSidebarView: failures show the unavailable state; the reason is carried by the dialog", () => {
  const authFailed = buildSidebarView(input({ codexEnabled: true, codex: { ok: false, reason: "auth-failed" } }));
  assert.equal(authFailed.unavailable, "Quota unavailable");
  assert.equal(authFailed.windows.length, 0);
  const dialog = buildDialogView(input({ codexEnabled: true, codex: { ok: false, reason: "auth-failed" } }));
  assert.ok(
    dialog.sections[0].lines.includes(
      "The ChatGPT login token was rejected or has expired. Send a message with an OpenAI model so OpenCode can renew it, or reconnect in /connect.",
    ),
  );

  const noCred = buildSidebarView(input({ codexEnabled: true, codex: { ok: false, reason: "no-compatible-credential" } }));
  assert.equal(noCred.unavailable, "Quota unavailable");
  const dialog2 = buildDialogView(input({ codexEnabled: true, codex: { ok: false, reason: "no-compatible-credential" } }));
  assert.ok(
    dialog2.sections[0].lines.includes(
      "No compatible ChatGPT login found. In /connect, sign in to OpenAI with a Codex method (browser or headless) using the ChatGPT account you want to track.",
    ),
  );

  const empty = buildSidebarView(input({ codexEnabled: true, codex: codexOk([]) }));
  assert.equal(empty.unavailable, "Quota unavailable");
  const dialog3 = buildDialogView(input({ codexEnabled: true, codex: codexOk([]) }));
  assert.ok(dialog3.sections[0].lines.includes("The ChatGPT account reported no quota windows."));
});

test("buildSidebarView: bar width is clamped to 8-24 cells", () => {
  const narrow = buildSidebarView(input({ codexEnabled: true, codex: codexOk([window()]), barWidth: 3 }));
  assert.equal(narrow.windows[0].barCells, 8);
  const wide = buildSidebarView(input({ codexEnabled: true, codex: codexOk([window()]), barWidth: 999 }));
  assert.equal(wide.windows[0].barCells, 24);
});

test("buildSidebarView: severity comes from the unrounded remaining percentage", () => {
  const low = buildSidebarView(input({ codexEnabled: true, codex: codexOk([window({ usedPercent: 95 })]) }));
  assert.equal(low.windows[0].level, "low");
  const warn = buildSidebarView(input({ codexEnabled: true, codex: codexOk([window({ usedPercent: 70 })]) }));
  assert.equal(warn.windows[0].level, "warn");
  const ok = buildSidebarView(input({ codexEnabled: true, codex: codexOk([window({ usedPercent: 10 })]) }));
  assert.equal(ok.windows[0].level, "ok");
});

test("buildSidebarView: footer always carries the command", () => {
  assert.equal(buildSidebarView(input({})).footer, "/openai-use");
});

// ---------------------------------------------------------------- compact

test("buildCompactView: most restrictive codex window first, with the concise reset", () => {
  const view = buildCompactView(
    input({
      codexEnabled: true,
      codex: codexOk([
        window({ limitId: "a", usedPercent: 10 }),
        window({ limitId: "b", usedPercent: 72, resetsAt: HOUR_LATER_SEC }),
      ]),
    }),
  );
  assert.equal(view.text, "b: 28% left · resets in 1h · /openai-use");
  assert.equal(view.level, "warn");
});

test("buildCompactView: window without reset info drops the reset clause but keeps the hint", () => {
  const view = buildCompactView(input({ codexEnabled: true, codex: codexOk([window({ usedPercent: 28 })]) }));
  assert.equal(view.text, "primary: 72% left · /openai-use");
});

test("buildCompactView: all-unknown windows never fall back to local stats", () => {
  const view = buildCompactView(
    input({ codexEnabled: true, codex: codexOk([window({ usedPercent: null })]), local: localOk() }),
  );
  assert.equal(view.text, "Quota unavailable · /openai-use");
  assert.equal(view.level, "unknown");
});

test("buildCompactView: no quota at all reads the concise localized unavailable prompt", () => {
  const view = buildCompactView(input({ local: localOk() }));
  assert.equal(view.text, "Quota unavailable · /openai-use");
  assert.equal(view.level, "unknown");
});

test("buildCompactView: a real 0% remaining differs from unknown (and from local substitution)", () => {
  const zero = buildCompactView(
    input({ codexEnabled: true, codex: codexOk([window({ usedPercent: 100 })]), local: localOk() }),
  );
  assert.equal(zero.text, "primary: 0% left · /openai-use");
  assert.equal(zero.level, "low");

  const unknown = buildCompactView(
    input({ codexEnabled: true, codex: codexOk([window({ usedPercent: null })]), local: localOk() }),
  );
  assert.equal(unknown.text, "Quota unavailable · /openai-use");
  assert.equal(unknown.level, "unknown");
});

test("buildCompactView: the command hint is kept by dropping the reset first, then the line", () => {
  // 40-char label: with the reset clause the line no longer fits the hint,
  // so the reset is dropped while the hint is kept (the line is 64 chars).
  const longLabel = "a".repeat(40);
  const view = buildCompactView(
    input({
      codexEnabled: true,
      codex: codexOk([window({ limitName: longLabel, usedPercent: 72, resetsAt: HOUR_LATER_SEC })]),
    }),
  );
  assert.equal(view.text, `${longLabel}: 28% left · /openai-use`);
  assert.equal(view.text.length, 64);
  assert.ok(!view.text.includes("resets in"), "reset dropped before the hint");

  // A label too long for the hint drops the hint last.
  const longer = "b".repeat(48);
  const view2 = buildCompactView(
    input({ codexEnabled: true, codex: codexOk([window({ limitName: longer, usedPercent: 72 })]) }),
  );
  assert.equal(view2.text, `${longer}: 28% left`);
  assert.ok(!view2.text.includes("/openai-use"));
});

// ---------------------------------------------------------------- dialog

test("buildDialogView: quota section comes first; local stats are second and labeled separate from quota", () => {
  const disabled = buildDialogView(input({ local: localOk() }));
  assert.equal(disabled.sections.length, 3);
  assert.deepEqual(
    disabled.sections.map((s) => s.heading),
    ["ChatGPT account", "Local OpenAI usage · last 30 days", "Official dashboards"],
  );
  const quotaSection = disabled.sections[0];
  assert.ok(quotaSection.lines.includes("Quota unavailable"));
  assert.ok(quotaSection.lines.includes("ChatGPT quota is disabled. Enable it with the plugin option codexQuota: true."));
  // The local section explicitly states it is not the remaining quota.
  const localNote = disabled.sections[1].lines.find((line) => line.includes("not a remaining quota"));
  assert.ok(localNote, `local scope note must state it is not the quota: ${JSON.stringify(disabled.sections[1].lines)}`);

  const enabled = buildDialogView(input({ codexEnabled: true, codex: codexOk([window()]) }));
  assert.deepEqual(
    enabled.sections.map((s) => s.heading),
    ["ChatGPT account", "Local OpenAI usage · last 30 days", "Official dashboards"],
  );
});

test("buildDialogView: local section distinguishes loading, data, empty, and error", () => {
  const loading = buildDialogView(input({})).sections[1];
  assert.ok(loading.lines.includes("Reading local usage from OpenCode…"));

  const withData = buildDialogView(input({ local: localOk() })).sections[1];
  assert.equal(withData.lines.length, 7); // 6 stat lines + scope note
  assert.ok(withData.lines[0].startsWith("Input: "));
  assert.equal(withData.lines[5], `Estimated cost: $1.23`);

  const empty = buildDialogView(input({ local: localOk({ hasData: false, modelCount: 0, costUSD: 0 }) })).sections[1];
  assert.ok(empty.lines.includes("No recorded OpenAI usage in the last 30 days."));

  const error = buildDialogView(input({ local: { ok: false, reason: "error", error: new Error("boom") } })).sections[1];
  assert.ok(error.lines.includes("Couldn't read local usage from OpenCode."));
});

test("buildDialogView: codex lines carry pct, used, and the full reset; failures are named", () => {
  const ok = buildDialogView(
    input({ codexEnabled: true, codex: codexOk([window({ usedPercent: 28, resetsAt: HOUR_LATER_SEC })]) }),
  ).sections[0];
  assert.equal(ok.lines.length, 2); // note + window line
  assert.match(ok.lines[1], /^primary: 72% remaining · 28% used · resets in 1h \(.+\)$/);

  const failed = buildDialogView(input({ codexEnabled: true, codex: { ok: false, reason: "http-error" } })).sections[0];
  assert.ok(failed.lines.includes("Quota unavailable"));
  assert.ok(failed.lines.includes("The quota endpoint returned an unexpected HTTP error."));
});

test("buildDialogView: dialog reuses the formatted used text (no reformatting)", () => {
  const ok = buildDialogView(
    input({ codexEnabled: true, codex: codexOk([window({ usedPercent: 0.4, resetsAt: HOUR_LATER_SEC })]) }),
  ).sections[0];
  assert.equal(ok.lines[1], `primary: 99.6% remaining · 0.4% used · resets in 1h (${en.formatDateTime(HOUR_LATER_SEC)})`);
});

test("buildDialogView: updatedAt only when a fresh read exists", () => {
  const without = buildDialogView(input({ local: localOk() }));
  assert.equal(without.updatedAt, undefined);

  const withRead = buildDialogView(input({ local: localOk(), retrievedAt: NOW }));
  assert.match(withRead.updatedAt as string, /^Updated .+$/);
});

test("buildView: returns the sidebar and compact bundle together", () => {
  const full = buildView(input({ codexEnabled: true, codex: codexOk([window()]), local: localOk() }));
  assert.ok(full.sidebar.windows.length === 1);
  assert.ok(full.compact.text.length > 0);
});
