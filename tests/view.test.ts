import assert from "node:assert/strict";
import { test } from "node:test";
import { createLocalizer, type Localizer } from "../src/i18n.ts";
import type { CodexQuotaResult, CodexQuotaWindow } from "../src/codex.ts";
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
  type ViewInput,
} from "../src/view.ts";

/** Fixed clock: 2024-11-07T15:20:00Z. */
const NOW = 1_730_947_200_000;
/** One hour after NOW, in unix seconds. */
const HOUR_LATER_SEC = Math.floor(NOW / 1000) + 3600;

const en: Localizer = createLocalizer("en");

function window(overrides: Partial<CodexQuotaWindow> = {}): CodexQuotaWindow {
  return { limitId: "primary", role: "primary", usedPercent: 28, ...overrides };
}

function codexOk(windows: CodexQuotaWindow[]): CodexQuotaResult {
  return { ok: true, data: { label: "Local Codex account", windows, retrievedAt: NOW } };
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
});

test("buildWindowView: unreported percentage stays unknown and renders no bar", () => {
  const view = buildWindowView(window({ usedPercent: null }), en, NOW, DEFAULT_BAR_WIDTH);
  assert.equal(view.remainingPct, null);
  assert.equal(view.usedPct, null);
  assert.equal(view.hasBar, false);
  assert.equal(view.filledCells, 0);
  assert.equal(view.level, "unknown");
  assert.equal(view.pctText, "unknown");
});

test("buildWindowView: bar fill math rounds remaining to cells", () => {
  // 25% remaining of a 16-cell bar -> 4 filled cells.
  const q = buildWindowView(window({ usedPercent: 75 }), en, NOW, DEFAULT_BAR_WIDTH);
  assert.equal(q.remainingPct, 25);
  assert.equal(q.filledCells, 4);
  // 72% remaining -> round(11.52) = 12.
  const s = buildWindowView(window({ usedPercent: 28 }), en, NOW, DEFAULT_BAR_WIDTH);
  assert.equal(s.filledCells, 12);
  assert.equal(s.barCells, 16);
  // 100% remaining fills the whole bar.
  const full = buildWindowView(window({ usedPercent: 0 }), en, NOW, 20);
  assert.equal(full.filledCells, 20);
  assert.equal(full.barCells, 20);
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

test("buildWindowView: reset text uses countdown + absolute time", () => {
  const view = buildWindowView(window({ resetsAt: HOUR_LATER_SEC }), en, NOW, 16);
  assert.match(view.resetText, /^resets in 1h \(.+\)$/);
});

test("buildWindowView: missing reset timestamp says the reset time is unavailable", () => {
  const durationOnly = buildWindowView(window({ windowDurationMins: 300 }), en, NOW, 16);
  assert.equal(durationOnly.resetText, "Reset time unavailable");
  const nothing = buildWindowView(window(), en, NOW, 16);
  assert.equal(nothing.resetText, "Reset time unavailable");
});

test("buildWindowView: past reset is reported explicitly, never a new countdown", () => {
  const view = buildWindowView(window({ resetsAt: Math.floor(NOW / 1000) - 60 }), en, NOW, 16);
  assert.match(view.resetText, /^Reported reset passed \(.+\)$/);
  assert.ok(!view.resetText.includes("resets in"), "no fabricated countdown");
});

test("buildWindowView: pctLine shows remaining first, then used; unknown when unreported", () => {
  const view = buildWindowView(window({ usedPercent: 72 }), en, NOW, 16);
  assert.equal(view.pctText, "28% remaining");
  assert.equal(view.usedText, "72% used");
  assert.equal(view.pctLine, "28% remaining · 72% used");
  const unknown = buildWindowView(window({ usedPercent: null }), en, NOW, 16);
  assert.equal(unknown.pctText, "unknown");
  assert.equal(unknown.usedText, "unknown");
  assert.equal(unknown.pctLine, "unknown");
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

// ---------------------------------------------------------------- sidebar

test("buildSidebarView: codex section appears only when enabled", () => {
  const disabled = buildSidebarView(input({ codex: codexOk([window()]) }));
  assert.equal(disabled.codexHeading, undefined);
  assert.equal(disabled.codexStatus, undefined);
  assert.equal(disabled.windows.length, 0);

  const enabled = buildSidebarView(input({ codexEnabled: true, codex: codexOk([window()]) }));
  assert.equal(enabled.codexHeading, "Local Codex account");
  assert.ok(enabled.codexNote);
  assert.equal(enabled.windows.length, 1);
});

test("buildSidebarView: failure reasons are surfaced, never fabricated windows", () => {
  const failed = buildSidebarView(input({ codexEnabled: true, codex: { ok: false, reason: "failed" } }));
  assert.equal(failed.codexStatus, "The Codex quota read failed; any previous snapshot was cleared.");
  assert.equal(failed.windows.length, 0);

  const notChatgpt = buildSidebarView(input({ codexEnabled: true, codex: { ok: false, reason: "not-chatgpt" } }));
  assert.equal(notChatgpt.codexStatus, "The local Codex CLI is not signed in with a ChatGPT account.");

  const empty = buildSidebarView(input({ codexEnabled: true, codex: codexOk([]) }));
  assert.equal(empty.codexStatus, "No quota data reported by the Codex account.");
});

test("buildSidebarView: local section shows recorded lines only with real data", () => {
  const withData = buildSidebarView(input({ local: localOk() }));
  assert.equal(withData.localHeading, "Local OpenAI usage · last 30 days");
  assert.equal(withData.localLines.length, 6);
  assert.deepEqual(
    withData.localLines.map((l) => l.label),
    ["Input", "Output", "Reasoning", "Cache read", "Cache write", "Estimated cost"],
  );
  assert.ok(withData.localNote);

  const emptyData = buildSidebarView(input({ local: localOk({ hasData: false, modelCount: 0, costUSD: 0 }) }));
  assert.equal(emptyData.localHeading, undefined);
  assert.equal(emptyData.localLines.length, 0);
  assert.ok(emptyData.noLocalData);

  const error = buildSidebarView(input({ local: { ok: false, reason: "error", error: new Error("boom") } }));
  assert.equal(error.localHeading, undefined);
  assert.equal(error.localLines.length, 0);
  assert.equal(error.noLocalData, undefined);

  const absent = buildSidebarView(input({}));
  assert.equal(absent.localHeading, undefined);
  assert.equal(absent.noLocalData, undefined);
});

test("buildSidebarView: stats failure shows the localized error, distinct from empty data", () => {
  const failed = buildSidebarView(input({ local: { ok: false, reason: "error", error: undefined } }));
  assert.equal(failed.localError, "Couldn't read local usage from OpenCode.");
  assert.equal(failed.noLocalData, undefined);
  assert.equal(failed.localHeading, undefined);

  const empty = buildSidebarView(input({ local: localOk({ hasData: false, modelCount: 0, costUSD: 0 }) }));
  assert.equal(empty.localError, undefined);
  assert.ok(empty.noLocalData);
});

test("buildSidebarView: bar width is clamped to 8-24 cells", () => {
  const narrow = buildSidebarView(input({ codexEnabled: true, codex: codexOk([window()]), barWidth: 3 }));
  assert.equal(narrow.windows[0].barCells, 8);
  const wide = buildSidebarView(input({ codexEnabled: true, codex: codexOk([window()]), barWidth: 999 }));
  assert.equal(wide.windows[0].barCells, 24);
});

test("buildSidebarView: low warning only for the most restrictive low window", () => {
  const low = buildSidebarView(input({ codexEnabled: true, codex: codexOk([window({ usedPercent: 95 })]) }));
  assert.equal(low.warning, "Low remaining: primary has 5% left.");

  const warn = buildSidebarView(input({ codexEnabled: true, codex: codexOk([window({ usedPercent: 70 })]) }));
  assert.equal(warn.warning, undefined);
});

test("buildSidebarView: footer always carries the command", () => {
  assert.equal(buildSidebarView(input({})).footer, "/openai-use");
});

// ---------------------------------------------------------------- compact

test("buildCompactView: most restrictive codex window first", () => {
  const view = buildCompactView(
    input({
      codexEnabled: true,
      codex: codexOk([
        window({ limitId: "a", usedPercent: 10 }),
        window({ limitId: "b", usedPercent: 72, resetsAt: HOUR_LATER_SEC }),
      ]),
    }),
  );
  assert.ok(view.text.startsWith("b: 28% left · resets in 1h ("));
  // The command hint is appended while the combined line fits.
  assert.ok(view.text.endsWith(" · /openai-use"));
  assert.equal(view.level, "warn");
});

test("buildCompactView: window without reset info drops the reset clause but keeps the hint", () => {
  const view = buildCompactView(input({ codexEnabled: true, codex: codexOk([window({ usedPercent: 28 })]) }));
  assert.equal(view.text, "primary: 72% left · /openai-use");
});

test("buildCompactView: all-unknown windows fall back to local stats", () => {
  const view = buildCompactView(
    input({ codexEnabled: true, codex: codexOk([window({ usedPercent: null })]), local: localOk() }),
  );
  assert.equal(view.text, "$1.23 est. · 1.5K in / 800 out · /openai-use");
  assert.equal(view.level, "ok");
});

test("buildCompactView: no data at all reads the concise unavailable prompt", () => {
  const view = buildCompactView(input({}));
  assert.equal(view.text, "No OpenAI usage data · /openai-use");
  assert.equal(view.level, "unknown");
});

test("buildCompactView: the command hint is dropped when the line no longer fits", () => {
  // "primary: 28% left · Reported reset passed (<date>)" is 64 chars; adding
  // " · /openai-use" would exceed COMPACT_MAX_LEN.
  const view = buildCompactView(
    input({ codexEnabled: true, codex: codexOk([window({ usedPercent: 72, resetsAt: Math.floor(NOW / 1000) - 60 })]) }),
  );
  assert.match(view.text, /^primary: 28% left · Reported reset passed \(.+\)$/);
  assert.ok(!view.text.includes("/openai-use"));
});

// ---------------------------------------------------------------- dialog

test("buildDialogView: section set depends on codexQuota option", () => {
  const disabled = buildDialogView(input({ local: localOk() }));
  assert.equal(disabled.sections.length, 2);
  assert.deepEqual(
    disabled.sections.map((s) => s.heading),
    ["Local OpenAI usage · last 30 days", "Official dashboards"],
  );

  const enabled = buildDialogView(input({ codexEnabled: true, codex: codexOk([window()]) }));
  assert.equal(enabled.sections.length, 3);
  assert.deepEqual(
    enabled.sections.map((s) => s.heading),
    ["Local OpenAI usage · last 30 days", "Local Codex account", "Official dashboards"],
  );
});

test("buildDialogView: local section distinguishes data, empty, and error", () => {
  const withData = buildDialogView(input({ local: localOk() })).sections[0];
  assert.equal(withData.lines.length, 7); // 6 stat lines + scope note
  assert.ok(withData.lines[0].startsWith("Input: "));
  assert.equal(withData.lines[5], `Estimated cost: $1.23`);

  const empty = buildDialogView(input({ local: localOk({ hasData: false, modelCount: 0, costUSD: 0 }) })).sections[0];
  assert.ok(empty.lines.includes("No recorded OpenAI usage in the last 30 days."));

  const error = buildDialogView(input({ local: { ok: false, reason: "error", error: new Error("boom") } })).sections[0];
  assert.ok(error.lines.includes("Couldn't read local usage from OpenCode."));
});

test("buildDialogView: codex lines carry pct, used, and reset; failures are named", () => {
  const ok = buildDialogView(
    input({ codexEnabled: true, codex: codexOk([window({ usedPercent: 28, resetsAt: HOUR_LATER_SEC })]) }),
  ).sections[1];
  assert.equal(ok.lines.length, 2); // note + window line
  assert.match(ok.lines[1], /^primary: 72% remaining · 28% used · resets in 1h \(.+\)$/);

  const failed = buildDialogView(input({ codexEnabled: true, codex: { ok: false, reason: "executable-unavailable" } })).sections[1];
  assert.ok(failed.lines.includes("The Codex CLI was not found on PATH."));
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
