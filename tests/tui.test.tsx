/**
 * Integration tests for the real TUI plugin (src/tui.tsx): the actual
 * `Plugin.define` setup, the real adapters (codex.ts, usage.ts), and real
 * Solid components rendered through OpenTUI's test renderer.
 *
 * Only the HOST boundaries are stubbed: the keymap layer callback, the slot
 * registrations/disposers, the dialog callbacks, a minimal RGBA theme, and a
 * fake SDK client (credential.list + session.stats). Everything inside the
 * plugin — signal state, view model, JSX, reactivity — is the production code.
 *
 * No real network, no OpenCode runtime account, no personal data: the
 * credential seam and the stats call are fakes, and the quota read either
 * fails closed (no compatible credential) or is driven by a stubbed global
 * fetch (the periodic/teardown test and the styled-layout tests below); the
 * afterEach hook restores the stub after every test.
 */
import { it, expect, vi, afterEach, type Mock } from "vitest";
import type { JSX } from "solid-js";
import type { CredentialEntry, SessionStatsInfo } from "@opencode/client";
import { RGBA, TextAttributes, type CapturedFrame, type CapturedSpan } from "@opentui/core";
import type { TestRendererSetup } from "@opentui/core/testing";
import { testRender } from "@opentui/solid";
import { Plugin } from "@opencode/plugin/tui";
import plugin from "../src/tui.tsx";

// ---------------------------------------------------------------------------
// Host-boundary fakes
// ---------------------------------------------------------------------------

/** A command as the plugin registers it (the shape the test asserts on). */
interface CommandLike {
  id: string;
  title: string;
  description: string;
  palette: boolean;
  slash: { name: string };
  run: () => void;
}
interface LayerLike {
  mode: string;
  commands: CommandLike[];
}

interface SlotClaimLike {
  append: string;
  render: (input: { sessionID: string }) => JSX.Element;
}

interface Captured {
  keymapLayers: LayerLike[];
  slotClaims: SlotClaimLike[];
  /** Spies returned by the fake slot registration: teardown must call each. */
  disposers: Array<Mock<() => void>>;
  dialogRender: { current: (() => JSX.Element) | undefined };
  dialogSet: unknown[];
}

/** Minimal theme: only the tokens the plugin reads, as OpenTUI RGBA values.
 * fromInts takes 0-255 components; fromValues clamps its inputs to 0-1, so
 * the 230s below would all become white and the distinct tokens the
 * styled-layout tests assert on would disappear. */
function makeTheme() {
  const c = (r: number, g: number, b: number) => RGBA.fromInts(r, g, b);
  return {
    text: {
      base: c(230, 230, 230),
      faint: c(120, 120, 120),
      muted: c(160, 160, 160),
      feedback: {
        error: { base: c(220, 80, 80) },
        warning: { base: c(220, 180, 80) },
        success: { base: c(80, 200, 120) },
      },
    },
  };
}

/** A resolvable promise handle. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A stored-credential entry compatible with the quota read (test-only). */
function compatEntry(): CredentialEntry {
  return {
    id: "cred_test" as never,
    integrationID: "openai" as never,
    label: "OpenAI",
    active: true,
    value: {
      type: "oauth",
      methodID: "chatgpt-browser" as never,
      refresh: "refresh-secret",
      access: "access-secret",
      expires: Date.now() + 3_600_000,
      metadata: { accountID: "acct_123" },
    },
  };
}

/** A valid `wham/usage`-shaped payload (test-only; never sent anywhere). */
function quotaPayload(now: number) {
  return {
    plan_type: "plus",
    rate_limit: {
      allowed: true,
      primary_window: { used_percent: 42.5, limit_window_seconds: 18000, reset_at: now + 7200 },
      secondary_window: null,
    },
  };
}

/** A two-window payload (test-only): 5h at 42.5% used (ok) resetting in 2h,
 * 7d at 72% used (warn) resetting in 6d 23h. */
function twoWindowPayload(nowSec: number) {
  return {
    plan_type: "plus",
    rate_limit: {
      allowed: true,
      primary_window: { used_percent: 42.5, limit_window_seconds: 18000, reset_at: nowSec + 7200 },
      secondary_window: {
        used_percent: 72,
        limit_window_seconds: 604800,
        reset_at: nowSec + 6 * 86400 + 23 * 3600,
      },
    },
  };
}

/** A one-window payload with an explicit used percentage (null stays
 * unreported/unknown) resetting at the given unix seconds. Test-only. */
function singleWindowPayload(usedPercent: number | null, resetAtSec: number) {
  return {
    plan_type: "plus",
    rate_limit: {
      allowed: true,
      primary_window: {
        used_percent: usedPercent,
        limit_window_seconds: 18000,
        reset_at: resetAtSec,
      },
      secondary_window: null,
    },
  };
}

/** A stubbed 200 JSON response for the quota endpoint (test-only). */
function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** The exact 20-cell bar runs of the two-window fixture: 57.5% remaining
 * fills round(11.5) = 12 cells (ok); 28% remaining fills round(5.6) = 6
 * cells (warn). */
const BAR_5H = "▰".repeat(12) + "▱".repeat(8);
const BAR_7D = "▰".repeat(6) + "▱".repeat(14);

/** Seconds added to fixture reset timestamps. The countdown is formatted
 * against the live clock when the frame renders, and formatDuration floors:
 * without a margin, a sub-second delay between the fetch stub and the render
 * could drop the displayed unit by one minute ("1h 59min" instead of "1h").
 * The margin keeps the truncated string identical ("2h", "1h", "6d 23h")
 * while the fixture clock advances; it stays under the 60s bucket width of
 * the shortest asserted countdown. */
const RESET_MARGIN_SEC = 30;

// ---------------------------------------------------------------------------
// Capture helpers: rendered rows and per-cell span colors (captureSpans)
// ---------------------------------------------------------------------------

/** All captured spans, in row order. Adjacent cells with the same color and
 * attributes merge into one span in the capture. */
function allSpans(frame: CapturedFrame): CapturedSpan[] {
  return frame.lines.flatMap((line) => line.spans);
}

/** The first span whose text is exactly `text`. */
function spanExact(frame: CapturedFrame, text: string): CapturedSpan | undefined {
  return allSpans(frame).find((span) => span.text === text);
}

/** The first span whose text contains `needle` (robust against merged spans). */
function spanContaining(frame: CapturedFrame, needle: string): CapturedSpan | undefined {
  return allSpans(frame).find((span) => span.text.includes(needle));
}

/** Whether a span was painted with the expected theme color. */
function fgIs(span: CapturedSpan | undefined, expected: RGBA): boolean {
  return span !== undefined && span.fg.equals(expected);
}

/** Occurrences of `needle` in `text`. */
function countOf(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/**
 * Controllable clock: offsets Date.now (the only time source the plugin's
 * staleness gates, ages, and snapshots read) while every real timer stays
 * real — the renderer keeps working, unlike under fake timers where the
 * render loop never turns. `advance` moves the clock; `restore` undoes it.
 * The base is injectable (default: the current real time): pass a
 * whole-second aligned base when a test compares against second-truncated
 * fixture timestamps, so sub-second remainders are deterministic.
 */
function shiftClock(base: number = Date.now()): {
  advance: (ms: number) => void;
  restore: () => void;
} {
  let offset = 0;
  const spy = vi.spyOn(Date, "now").mockImplementation(() => base + offset);
  return {
    advance: (ms: number) => {
      offset += ms;
    },
    restore: () => spy.mockRestore(),
  };
}

/**
 * Poll the rendered frame until the predicate matches, bounded in REAL time.
 * Frame-waiting gives up when the renderer goes idle between passes, which
 * an async settle (a deferred read landing after the clock was shifted) can
 * outlive; this keeps sampling until it lands.
 */
async function pollFrame(
  renderer: { captureCharFrame: () => string },
  predicate: (frame: string) => boolean,
  description: string,
  timeoutMs: number = 3_000,
): Promise<string> {
  const start = performance.now();
  for (;;) {
    const frame = renderer.captureCharFrame();
    if (predicate(frame)) return frame;
    if (performance.now() - start > timeoutMs) {
      throw new Error(`frame never matched ${description}:\n${frame}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

interface FakeClientOptions {
  /** Credential entries to resolve with; "manual" defers each call. */
  credentials: readonly CredentialEntry[] | "manual";
}

interface FakeClient {
  /** The fake SDK client surface the plugin talks to (credential + stats). */
  client: {
    credential: {
      list: (requestOptions?: { signal?: AbortSignal }) => Promise<readonly CredentialEntry[]>;
    };
    experimental: {
      session: {
        stats: (
          input: { from: number; to: number; tools: "none" },
          options?: { signal?: AbortSignal },
        ) => Promise<SessionStatsInfo>;
      };
    };
  };
  credentialCalls: { current: number };
  lastCredentialSignal: { current: AbortSignal | undefined };
  credentialDeferreds: Array<Deferred<readonly CredentialEntry[]>>;
  statsCalls: { current: number };
  /** The AbortSignal handed to the last stats call (the dialog's read). */
  lastStatsSignal: { current: AbortSignal | undefined };
  statsDeferred: Deferred<SessionStatsInfo>;
}

function makeFakeClient(opts: FakeClientOptions): FakeClient {
  const credentialDeferreds: Array<Deferred<readonly CredentialEntry[]>> = [];
  const statsDeferred = deferred<SessionStatsInfo>();
  // Counters are plain closure variables (not object properties) so the fake
  // methods can increment them.
  const credentialCalls = { current: 0 };
  const lastCredentialSignal: { current: AbortSignal | undefined } = {
    current: undefined,
  };
  const statsCalls = { current: 0 };
  const lastStatsSignal: { current: AbortSignal | undefined } = { current: undefined };
  const client = {
    credential: {
      list: (requestOptions?: { signal?: AbortSignal }) => {
        credentialCalls.current += 1;
        lastCredentialSignal.current = requestOptions?.signal;
        if (opts.credentials === "manual") {
          const d = deferred<readonly CredentialEntry[]>();
          credentialDeferreds.push(d);
          return d.promise;
        }
        return Promise.resolve(opts.credentials);
      },
    },
    experimental: {
      session: {
        stats: (
          _input: { from: number; to: number; tools: "none" },
          options?: { signal?: AbortSignal },
        ) => {
          statsCalls.current += 1;
          lastStatsSignal.current = options?.signal;
          return statsDeferred.promise;
        },
      },
    },
  };
  return {
    client,
    credentialCalls,
    lastCredentialSignal,
    credentialDeferreds,
    statsCalls,
    lastStatsSignal,
    statsDeferred,
  };
}

interface Harness {
  captured: Captured;
  fake: FakeClient;
  teardown: () => void;
  sidebar: SlotClaimLike;
  composer: SlotClaimLike;
  command: CommandLike;
}

/** Run the real plugin setup against a stubbed host context. */
async function makeHarness(options: Record<string, unknown>, fake: FakeClient): Promise<Harness> {
  const captured: Captured = {
    keymapLayers: [],
    slotClaims: [],
    disposers: [],
    dialogRender: { current: undefined },
    dialogSet: [],
  };
  const context = {
    options,
    client: fake.client,
    theme: makeTheme(),
    keymap: {
      layer: (factory: () => LayerLike) => {
        captured.keymapLayers.push(factory());
      },
    },
    ui: {
      slot: (claim: SlotClaimLike) => {
        captured.slotClaims.push(claim);
        // A spy: the test asserts teardown actually disposed each slot.
        const dispose = vi.fn<() => void>();
        captured.disposers.push(dispose);
        return dispose;
      },
      dialog: {
        show: (render: () => JSX.Element) => {
          captured.dialogRender.current = render;
        },
        set: (opts: unknown) => {
          captured.dialogSet.push(opts);
        },
      },
    },
  } as unknown as Plugin.Context;

  const teardown = (await plugin.setup(context)) as () => void;

  const sidebar = captured.slotClaims.find((c) => c.append === "sidebar.content");
  const composer = captured.slotClaims.find((c) => c.append === "session.composer.top");
  const command = captured.keymapLayers[0]?.commands.find((c) => c.id === "openai-use");
  if (sidebar === undefined || composer === undefined || command === undefined) {
    throw new Error("plugin did not register the expected host boundaries");
  }
  return { captured, fake, teardown, sidebar, composer, command };
}

const renderRoots: TestRendererSetup[] = [];
function track<T extends TestRendererSetup>(setup: T): T {
  renderRoots.push(setup);
  return setup;
}
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  while (renderRoots.length > 0) {
    await renderRoots.pop()!.dispose();
  }
});

// ---------------------------------------------------------------------------
// 1) Command registration (slash + palette)
// ---------------------------------------------------------------------------

it("registers the /openai-use command with slash and palette entry points", async () => {
  const fake = makeFakeClient({ credentials: [] });
  const harness = await makeHarness({ locale: "en", codexQuota: false }, fake);

  expect(harness.captured.keymapLayers.length).toBe(1);
  const layer = harness.captured.keymapLayers[0];
  expect(layer.mode).toBe("global");
  expect(layer.commands.length).toBe(1);

  const cmd = layer.commands[0];
  expect(cmd.id).toBe("openai-use");
  expect(cmd.palette).toBe(true);
  expect(cmd.slash).toEqual({ name: "openai-use" });
  expect(typeof cmd.run).toBe("function");
  // The description is localized English copy (locale pinned to "en").
  expect(cmd.description).toBe("Show OpenAI usage: local stats and optional ChatGPT quota");

  harness.teardown();
});

// ---------------------------------------------------------------------------
// 2) Non-blocking details dialog: quota unavailable + local loading, then the
//    local stats render with the quota section visually separate.
// ---------------------------------------------------------------------------

it("opens a non-blocking dialog (quota unavailable, local loading) and then renders local stats", async () => {
  // Quota fails closed (no compatible credential) so no fetch is ever made.
  const fake = makeFakeClient({ credentials: [] });
  const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);

  // Opening the dialog is synchronous and non-blocking: it kicks off the
  // reads in the background and shows the dialog immediately.
  harness.command.run();
  const dialogRender = harness.captured.dialogRender.current;
  expect(dialogRender).toBeDefined();
  expect(harness.captured.dialogSet).toEqual([{ size: "large", centered: true }]);

  // Width 140 (content 138 with the dialog's padding) keeps the longest
  // asserted line — the 136-char scope note — on a single frame row so the
  // substring checks cannot be split by word wrapping.
  const dialog = track(
    await testRender(() => (dialogRender as () => JSX.Element)(), {
      width: 140,
      height: 40,
    }),
  );
  await dialog.renderOnce();
  let frame = dialog.captureCharFrame();

  // Quota section present and unavailable (no credential), local still loading.
  expect(frame).toContain("ChatGPT account");
  expect(frame).toContain("Quota unavailable");
  expect(frame).toContain("Reading local usage from OpenCode…");
  // The read is in flight, not yet resolved.
  expect(frame).not.toContain("Estimated cost");

  // Resolve the fake stats; the dialog updates reactively with the data.
  const now = Date.now();
  fake.statsDeferred.resolve({
    range: { from: now - 30 * 86400_000, to: now },
    sessions: 1,
    subagents: 0,
    prompts: 1,
    steps: 1,
    tokens: { input: 100, output: 50, reasoning: 10, cache: { read: 20, write: 30 } },
    cost: 0.5,
    tools: { mode: "none" },
    activeDays: 1,
    streak: 1,
    activity: [],
    models: [
      {
        model: { id: "gpt-test", providerID: "openai" as never },
        steps: 1,
        tokens: { input: 100, output: 50, reasoning: 10, cache: { read: 20, write: 30 } },
        cost: 0.5,
      },
    ],
  });

  await dialog.waitFor(() => dialog.captureCharFrame().includes("Estimated cost"));
  frame = dialog.captureCharFrame();

  // Local stats rendered, and the two sections are visually separate.
  expect(frame).toContain("Local OpenAI usage");
  expect(frame).toContain("Input");
  expect(frame).toContain("Estimated cost");
  expect(frame).toContain("ChatGPT account");
  // The quota section still reports unavailable (it never faked a success).
  expect(frame).toContain("Quota unavailable");
  // The scope note keeps the local numbers explicitly separate from billing.
  expect(frame).toContain("Estimates, not official billing");

  harness.teardown();
});

// ---------------------------------------------------------------------------
// 3) Composer visibility: visible for two sessions; mounting the sidebar for
//    one (via real JSX/reactive show) hides only that session's composer;
//    unmounting brings it back.
// ---------------------------------------------------------------------------

it("hides only the mounted session's composer when the sidebar mounts, and restores it on unmount", async () => {
  // Quota disabled: no reads, no interval — pure slot/reactivity behavior.
  const fake = makeFakeClient({ credentials: [] });
  const harness = await makeHarness({ locale: "en", codexQuota: false }, fake);

  const LINE = "ChatGPT quota disabled · /openai-use";
  // The frame row carrying a label ("" when no row has it): labeling each
  // row makes the assertions discriminate WHICH session is visible, not just
  // how many composer lines exist.
  const rowOf = (frame: string, label: string): string =>
    frame.split("\n").find((row) => row.includes(label)) ?? "";

  // The host renders the composer slot for two sessions, one per labeled row.
  const composers = track(
    await testRender(
      () => (
        <box flexDirection="column">
          <box flexDirection="row">
            <text>{"[A] "}</text>
            {harness.composer.render({ sessionID: "A" })}
          </box>
          <box flexDirection="row">
            <text>{"[B] "}</text>
            {harness.composer.render({ sessionID: "B" })}
          </box>
        </box>
      ),
      { width: 60, height: 8 },
    ),
  );
  await composers.renderOnce();
  expect(rowOf(composers.captureCharFrame(), "[A]")).toContain(LINE);
  expect(rowOf(composers.captureCharFrame(), "[B]")).toContain(LINE);

  // Mount the sidebar for session A only (real JSX; MountSentinel fires).
  const sidebar = track(
    await testRender(() => harness.sidebar.render({ sessionID: "A" }), {
      width: 40,
      height: 16,
    }),
  );
  await sidebar.renderOnce();

  // Only A's composer disappears; B's stays on its own row.
  await composers.waitFor(() => !rowOf(composers.captureCharFrame(), "[A]").includes(LINE));
  const afterMount = composers.captureCharFrame();
  expect(rowOf(afterMount, "[A]")).not.toContain(LINE);
  expect(rowOf(afterMount, "[B]")).toContain(LINE);

  // Unmount A's sidebar; its composer reappears on its row.
  await sidebar.dispose();
  renderRoots.splice(renderRoots.indexOf(sidebar), 1);
  await composers.waitFor(() => rowOf(composers.captureCharFrame(), "[A]").includes(LINE));
  const afterUnmount = composers.captureCharFrame();
  expect(rowOf(afterUnmount, "[A]")).toContain(LINE);
  expect(rowOf(afterUnmount, "[B]")).toContain(LINE);

  harness.teardown();
});

// ---------------------------------------------------------------------------
// 4) Opt-in initial + periodic reads, and teardown: the timer stops, the
//    pending credential AND local-stats reads are cancelled, no late
//    request/result is applied, and each slot disposer is actually called.
// ---------------------------------------------------------------------------

it("runs the automatic initial + periodic reads and tears down cleanly (timer, cancellation, no late work)", async () => {
  vi.useFakeTimers();
  const baseNow = Date.now();

  // A compatible credential so the read proceeds to (the stubbed) fetch.
  const fake = makeFakeClient({ credentials: [compatEntry()] });
  let fetchCalls = 0;
  const fetchStub = (async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify(quotaPayload(baseNow + 90_000)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  vi.stubGlobal("fetch", fetchStub);

  // Idempotent teardown in a finally: the owning plugin instance is cleaned
  // up even when an assertion below fails (renderer disposal is centralized
  // in the afterEach above).
  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };

    // The initial automatic read fired and completed (stubbed fetch, valid
    // payload).
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.credentialCalls.current).toBe(1);
    expect(fetchCalls).toBe(1);

    // The periodic refresh fires after the interval.
    await vi.advanceTimersByTimeAsync(90_000);
    expect(fake.credentialCalls.current).toBe(2);
    expect(fetchCalls).toBe(2);

    // Swap the credential seam for a manual (never auto-resolving) one so the
    // next read hangs, to prove teardown cancels an in-flight lookup.
    const manualClient = makeFakeClient({ credentials: "manual" });
    harness.fake.client.credential = manualClient.client.credential;

    await vi.advanceTimersByTimeAsync(90_000);
    expect(manualClient.credentialCalls.current).toBe(1); // periodic fired, now pending
    const pendingSignal = manualClient.lastCredentialSignal.current;
    expect(pendingSignal?.aborted).toBe(false);

    // Open the details dialog while the local stats read starts and stays
    // pending (the fake stats never resolve). The quota refresh it would
    // trigger is deduped: the periodic read above is still in flight.
    harness.command.run();
    expect(fake.statsCalls.current).toBe(1);
    const statsSignal = fake.lastStatsSignal.current;
    expect(statsSignal).toBeDefined();
    expect(statsSignal?.aborted).toBe(false);
    expect(manualClient.credentialCalls.current).toBe(1); // deduped, no second lookup

    // Teardown: cancels the in-flight credential AND local-stats reads, stops
    // the timer, and disposes both host slots (the spies record the calls —
    // they are never invoked manually here).
    teardownOnce();
    expect(pendingSignal?.aborted).toBe(true);
    expect(statsSignal?.aborted).toBe(true);
    expect(harness.captured.disposers).toHaveLength(2);
    for (const dispose of harness.captured.disposers) {
      expect(dispose).toHaveBeenCalledTimes(1);
    }

    // The timer is stopped: another interval elapses with no new read.
    await vi.advanceTimersByTimeAsync(90_000);
    expect(manualClient.credentialCalls.current).toBe(1);

    // A late credential result must not trigger a request or apply a result.
    manualClient.credentialDeferreds[0]?.resolve([compatEntry()]);
    await vi.advanceTimersByTimeAsync(0);
    // The cancelled read made no request: fetch was only called for the two
    // completed reads above (initial + first periodic).
    expect(fetchCalls).toBe(2);
  } finally {
    teardownOnce?.();
    vi.useRealTimers();
  }
});

// ---------------------------------------------------------------------------
// 5) Sidebar disclosure: the quota block starts expanded ("▼ ChatGPT quota
//    (/openai-use)" plus the full body). A click on the triangle or on the
//    title collapses the block to the heading only (window rows, bars,
//    metadata and the unavailable line vanish; the command hint lives in the
//    heading and stays); the next click restores it. Collapsing never
//    reveals the mounted session's compact summary, and unmounting the
//    sidebar still restores it.
// ---------------------------------------------------------------------------

it("collapses the populated quota block on triangle or title click and restores it", async () => {
  // A compatible credential so the read proceeds to the (deferred) fetch.
  const fake = makeFakeClient({ credentials: [compatEntry()] });
  // The fetch is deferred so the test controls when the data lands: the
  // first frames are the not-yet-read state, the resolved payload makes the
  // populated block appear.
  const fetchDeferred = deferred<Response>();
  const fetchStub: typeof fetch = () => fetchDeferred.promise;
  vi.stubGlobal("fetch", fetchStub);

  // Idempotent teardown in a finally (same idiom as the periodic test): the
  // plugin is cleaned up even when an assertion below fails (renderer
  // disposal is centralized in the afterEach above).
  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };

    // The composer slot for session A — the session the sidebar mounts for
    // — in its own labeled renderer, so collapse/unmount can be checked
    // against it.
    const rowA = (frame: string): string =>
      frame.split("\n").find((row) => row.includes("[A]")) ?? "";
    const composers = track(
      await testRender(
        () => (
          <box flexDirection="column">
            <box flexDirection="row">
              <text>{"[A] "}</text>
              {harness.composer.render({ sessionID: "A" })}
            </box>
          </box>
        ),
        { width: 60, height: 4 },
      ),
    );
    await composers.renderOnce();
    // Before the sidebar mounts (and before the read lands), A's compact
    // summary shows the localized initial loading state (the first read is
    // still in flight — distinct from a failure).
    expect(rowA(composers.captureCharFrame())).toContain("Reading ChatGPT quota…");

    // The real sidebar slot for session A (MountSentinel fires on mount).
    const sidebar = track(
      await testRender(() => harness.sidebar.render({ sessionID: "A" }), {
        width: 40,
        height: 16,
      }),
    );
    await sidebar.renderOnce();

    // Mounting the sidebar hides A's compact summary.
    await composers.waitFor(
      () => !rowA(composers.captureCharFrame()).includes("Reading ChatGPT quota…"),
    );
    expect(rowA(composers.captureCharFrame())).not.toContain("Reading ChatGPT quota…");

    // The quota read lands: the block renders expanded with its full body.
    // The margin keeps the reset countdown stable ("2h") for the compact
    // line assertions after unmount (see RESET_MARGIN_SEC).
    fetchDeferred.resolve(
      new Response(JSON.stringify(quotaPayload(Math.floor(Date.now() / 1000) + RESET_MARGIN_SEC)), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    let frame = await sidebar.waitForFrame((f) => f.includes("57.5% remaining"));
    let headerRow = frame.split("\n").find((row) => row.includes("ChatGPT quota")) ?? "";
    expect(headerRow).toContain("▼");
    // Full body: window label, segmented bar, used metadata; the command
    // hint sits in the heading itself, exactly once.
    expect(frame).toContain("5h");
    expect(frame).toContain("▰");
    expect(frame).toContain("42.5% used");
    expect(headerRow).toContain("(/openai-use)");
    expect(countOf(frame, "/openai-use")).toBe(1);

    // 0-based char-frame coordinates read from the actual header row: the
    // triangle is the first cell, the title starts after the gap.
    const headerY = frame.split("\n").indexOf(headerRow);
    const triX = headerRow.indexOf("▼");
    const titleX = headerRow.indexOf("ChatGPT");
    expect(triX).toBeGreaterThanOrEqual(0);
    expect(titleX).toBeGreaterThan(triX);

    // Click on the triangle: the block collapses to the heading only.
    await sidebar.mockMouse.click(triX, headerY);
    frame = await sidebar.waitForFrame((f) => f.includes("▶ ChatGPT quota"));
    headerRow = frame.split("\n").find((row) => row.includes("ChatGPT quota")) ?? "";
    expect(headerRow).toContain("▶");
    // Every body element vanished with the collapse; the command hint lives
    // in the heading, so it stays — exactly once.
    expect(frame).not.toContain("57.5% remaining");
    expect(frame).not.toContain("▰");
    expect(frame).not.toContain("42.5% used");
    expect(headerRow).toContain("(/openai-use)");
    expect(countOf(frame, "/openai-use")).toBe(1);
    // Collapsing does not reveal the mounted session's compact summary.
    expect(rowA(composers.captureCharFrame())).not.toContain("57.5%");

    // Click on the title (the same hit target): the block expands again.
    await sidebar.mockMouse.click(titleX, frame.split("\n").indexOf(headerRow));
    frame = await sidebar.waitForFrame(
      (f) => f.includes("▼ ChatGPT quota") && f.includes("57.5% remaining"),
    );
    expect(frame).toContain("▰");
    expect(frame).toContain("42.5% used");
    expect(countOf(frame, "/openai-use")).toBe(1);

    // Unmounting the sidebar still restores A's compact summary (the quota
    // line, now that the read has landed).
    await sidebar.dispose();
    renderRoots.splice(renderRoots.indexOf(sidebar), 1);
    await composers.waitFor(() => rowA(composers.captureCharFrame()).includes("5h: 57.5% (2h)"));
    expect(rowA(composers.captureCharFrame())).toContain("5h: 57.5% (2h)");
  } finally {
    teardownOnce?.();
  }
});

it("collapses the unavailable quota block to its heading and restores it", async () => {
  // Quota disabled: no reads, no fetch — the block shows the localized
  // disabled state below the heading (the command hint sits in the heading
  // itself).
  const fake = makeFakeClient({ credentials: [] });
  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: false }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };

    const sidebar = track(
      await testRender(() => harness.sidebar.render({ sessionID: "A" }), {
        width: 40,
        height: 16,
      }),
    );
    await sidebar.renderOnce();
    let frame = await sidebar.waitForFrame((f) => f.includes("ChatGPT quota"));
    const headerRow = frame.split("\n").find((row) => row.includes("ChatGPT quota")) ?? "";
    expect(headerRow).toContain("▼");
    // The disabled state renders below the heading; the command hint sits
    // in the heading itself, exactly once.
    expect(frame).toContain("ChatGPT quota disabled");
    expect(headerRow).toContain("(/openai-use)");
    expect(countOf(frame, "/openai-use")).toBe(1);

    const headerY = frame.split("\n").indexOf(headerRow);
    const triX = headerRow.indexOf("▼");
    const titleX = headerRow.indexOf("ChatGPT");
    expect(triX).toBeGreaterThanOrEqual(0);
    expect(titleX).toBeGreaterThan(triX);

    // Triangle click: the state line vanishes with the body; the heading —
    // with its command hint — remains.
    await sidebar.mockMouse.click(triX, headerY);
    frame = await sidebar.waitForFrame((f) => f.includes("▶ ChatGPT quota"));
    const collapsedHeader = frame.split("\n").find((row) => row.includes("ChatGPT quota")) ?? "";
    expect(frame).not.toContain("ChatGPT quota disabled");
    expect(collapsedHeader).toContain("(/openai-use)");
    expect(countOf(frame, "/openai-use")).toBe(1);

    // Title click (the same hit target): the state line reappears.
    await sidebar.mockMouse.click(titleX, frame.split("\n").indexOf(collapsedHeader));
    frame = await sidebar.waitForFrame(
      (f) => f.includes("▼ ChatGPT quota") && f.includes("ChatGPT quota disabled"),
    );
    expect(countOf(frame, "/openai-use")).toBe(1);
  } finally {
    teardownOnce?.();
  }
});

// ---------------------------------------------------------------------------
// 6) Styled sidebar at the real 37-column width: the command hint lives in
//    the heading (faint, exactly once), each usable window stacks its label
//    and muted metadata directly above the bar, and the bar row keeps the
//    exact 20-cell glyph run while right-aligning the severity-colored
//    remaining percentage at the frame edge.
// ---------------------------------------------------------------------------

it("sidebar: heading carries the faint command hint; windows stack label+meta above severity bars", async () => {
  const theme = makeTheme();
  const fake = makeFakeClient({ credentials: [compatEntry()] });
  vi.stubGlobal("fetch", (async () =>
    jsonResponse(
      twoWindowPayload(Math.floor(Date.now() / 1000) + RESET_MARGIN_SEC),
    )) as typeof fetch);

  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };

    // The official OpenCode sidebar content width: 42 cells less the host's
    // 2+2+1 padding (v2.4.2/v2.4.5 sidebar layout).
    const sidebar = track(
      await testRender(() => harness.sidebar.render({ sessionID: "A" }), {
        width: 37,
        height: 20,
      }),
    );
    await sidebar.renderOnce();
    const frame = await sidebar.waitForFrame((f) => f.includes("57.5% remaining"));
    const rows = frame.split("\n");
    const captured = sidebar.captureSpans();

    // Heading: triangle, bold title, and the faint command hint on the same
    // row — the hint appears exactly once in the whole sidebar.
    const headerRow = rows.find((row) => row.includes("ChatGPT quota")) ?? "";
    expect(headerRow).toContain("▼");
    expect(headerRow).toContain("(/openai-use)");
    expect(countOf(frame, "/openai-use")).toBe(1);
    const hintSpan = spanExact(captured, " (/openai-use)");
    expect(fgIs(hintSpan, theme.text.faint)).toBe(true);
    const titleSpan = spanExact(captured, "ChatGPT quota");
    expect(fgIs(titleSpan, theme.text.base)).toBe(true);
    expect((titleSpan?.attributes ?? 0) & TextAttributes.BOLD).not.toBe(0);

    // Window 1 (5h, 42.5% used -> 57.5% remaining, ok): the label and the
    // muted metadata sit on one row, directly above the bar row.
    const metaRow5 = rows.findIndex((row) => row.includes("42.5% used · resets in 2h"));
    const barRow5 = rows.findIndex((row) => row.startsWith("▰") && row.includes("57.5% remaining"));
    expect(metaRow5).toBeGreaterThanOrEqual(0);
    expect(barRow5).toBe(metaRow5 + 1);
    const row5 = rows[barRow5];
    // The exact 20-cell glyph run, unchanged, then the right-aligned
    // remaining percentage ending at the frame edge (column 37).
    expect(row5.startsWith(BAR_5H)).toBe(true);
    expect(row5.endsWith("57.5% remaining")).toBe(true);
    expect(row5.trimEnd().length).toBe(37);

    // Window 2 (7d, 72% used -> 28% remaining, warn): same two-row shape.
    const metaRow7 = rows.findIndex((row) => row.includes("72% used · resets in 6d 23h"));
    const barRow7 = rows.findIndex((row) => row.startsWith("▰") && row.includes("28% remaining"));
    expect(metaRow7).toBe(metaRow5 + 3); // +1 gap row between the blocks
    expect(barRow7).toBe(metaRow7 + 1);
    const row7 = rows[barRow7];
    expect(row7.startsWith(BAR_7D)).toBe(true);
    expect(row7.endsWith("28% remaining")).toBe(true);
    expect(row7.trimEnd().length).toBe(37);

    // Colors: labels base, metadata muted, filled cells in the severity
    // color, empty cells faint, remaining percentage severity-colored.
    expect(fgIs(spanExact(captured, "5h"), theme.text.base)).toBe(true);
    expect(fgIs(spanExact(captured, "42.5% used · resets in 2h"), theme.text.muted)).toBe(true);
    expect(fgIs(spanExact(captured, "7d"), theme.text.base)).toBe(true);
    expect(fgIs(spanExact(captured, "72% used · resets in 6d 23h"), theme.text.muted)).toBe(true);
    expect(fgIs(spanExact(captured, "▰".repeat(12)), theme.text.feedback.success.base)).toBe(true);
    expect(fgIs(spanExact(captured, "▱".repeat(8)), theme.text.faint)).toBe(true);
    expect(fgIs(spanExact(captured, "57.5% remaining"), theme.text.feedback.success.base)).toBe(
      true,
    );
    expect(fgIs(spanExact(captured, "▰".repeat(6)), theme.text.feedback.warning.base)).toBe(true);
    expect(fgIs(spanExact(captured, "▱".repeat(14)), theme.text.faint)).toBe(true);
    expect(fgIs(spanExact(captured, "28% remaining"), theme.text.feedback.warning.base)).toBe(true);

    // Narrow resize (final-review correction): at 32 content columns the
    // fixed 20-cell run must never split — the bar box does not shrink, and
    // only the percentage wraps (word-wise), staying right aligned at the
    // frame edge. No mandatory gap is added: at the default 37 columns the
    // bar row keeps its exact one-row shape above.
    sidebar.resize(32, 20);
    await sidebar.renderOnce();
    const narrow = sidebar.captureCharFrame();
    const narrowRows = narrow.split("\n");
    const barRows = narrowRows.filter((row) => row.includes("▰") || row.includes("▱"));
    // Both complete 20-cell runs survive on single rows; no wrapped glyph
    // fragments remain on any other row.
    expect(barRows).toHaveLength(2);
    expect(barRows.some((row) => row.startsWith(BAR_5H))).toBe(true);
    expect(barRows.some((row) => row.startsWith(BAR_7D))).toBe(true);
    // The percentages still render, wrapped word-wise; every wrapped line of
    // a percentage ends right aligned at the frame edge (column 32).
    expect(narrow).toContain("57.5%");
    expect(narrow).toContain("28%");
    const remainingRows = narrowRows.filter((row) => row.includes("remaining"));
    expect(remainingRows.length).toBeGreaterThan(0);
    for (const row of remainingRows) expect(row.endsWith("remaining")).toBe(true);
  } finally {
    teardownOnce?.();
  }
});

// ---------------------------------------------------------------------------
// 7) Compact line colors: each window's label prefix stays base, its bare
//    remaining percentage alone carries the severity color, and the
//    parenthesized reset is muted; two windows with different severities
//    share one line, separated by a single space. The success line carries
//    no command hint; the unavailable line is fully muted (with its hint).
// ---------------------------------------------------------------------------

it("compact: label base, each percentage by its severity, reset muted, no hint", async () => {
  const theme = makeTheme();
  const severityColor = (name: "error" | "warning" | "success"): RGBA =>
    name === "error"
      ? theme.text.feedback.error.base
      : name === "warning"
        ? theme.text.feedback.warning.base
        : theme.text.feedback.success.base;
  // used percent -> bare remaining percent text and expected severity color.
  const cases = [
    { used: 95, pct: "5%", color: "error" },
    { used: 72, pct: "28%", color: "warning" },
    { used: 10, pct: "90%", color: "success" },
    // A real 0% remaining (100% used) renders distinctly — never omitted,
    // never a placeholder.
    { used: 100, pct: "0%", color: "error" },
  ] as const;

  for (const testCase of cases) {
    const fake = makeFakeClient({ credentials: [compatEntry()] });
    vi.stubGlobal("fetch", (async () =>
      jsonResponse(
        singleWindowPayload(testCase.used, Math.floor(Date.now() / 1000) + 3600 + RESET_MARGIN_SEC),
      )) as typeof fetch);
    let teardownOnce: (() => void) | undefined;
    try {
      const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);
      let teardownDone = false;
      teardownOnce = () => {
        if (teardownDone) return;
        teardownDone = true;
        harness.teardown();
      };
      const composer = track(
        await testRender(
          () => <box flexDirection="column">{harness.composer.render({ sessionID: "A" })}</box>,
          { width: 60, height: 4 },
        ),
      );
      await composer.renderOnce();
      const frame = await composer.waitForFrame((f) => f.includes("5h:"));
      const captured = composer.captureSpans();
      // The rendered text stays equivalent to the pre-styling line: label
      // prefix, bare percentage, parenthesized countdown — and no command
      // hint on a successful quota.
      expect(frame).toContain(`5h: ${testCase.pct} (1h)`);
      expect(frame).not.toContain("/openai-use");
      expect(fgIs(spanExact(captured, "5h: "), theme.text.base)).toBe(true);
      expect(fgIs(spanExact(captured, testCase.pct), severityColor(testCase.color))).toBe(true);
      expect(fgIs(spanContaining(captured, "(1h)"), theme.text.muted)).toBe(true);
      await composer.dispose();
      renderRoots.splice(renderRoots.indexOf(composer), 1);
    } finally {
      teardownOnce?.();
    }
  }

  // The failed-read line (no ChatGPT login stored here; the all-unknown
  // mapping is covered at the view level) carries the specific localized
  // diagnosis — the short /connect guidance for login-related states — as
  // a single muted part: no severity color.
  const fake = makeFakeClient({ credentials: [] });
  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };
    const composer = track(
      await testRender(
        () => <box flexDirection="column">{harness.composer.render({ sessionID: "A" })}</box>,
        // Wide enough for the full guidance line (44 chars) plus its
        // command hint (58 total) on a single row.
        { width: 80, height: 4 },
      ),
    );
    await composer.renderOnce();
    const frame = await composer.waitForFrame((f) => f.includes("No ChatGPT login"));
    const captured = composer.captureSpans();
    expect(frame).toContain("No ChatGPT login: /connect → OpenAI → Codex · /openai-use");
    expect(fgIs(spanContaining(captured, "No ChatGPT login"), theme.text.muted)).toBe(true);
    expect(fgIs(spanContaining(captured, "/openai-use"), theme.text.muted)).toBe(true);
  } finally {
    teardownOnce?.();
  }
});

it("compact: two windows with different severities share one line, each percent in its own color", async () => {
  const theme = makeTheme();
  const fake = makeFakeClient({ credentials: [compatEntry()] });
  // Two reported windows: 5h at 42.5% used (57.5% remaining, ok) resetting
  // in 2h, and 7d at 72% used (28% remaining, warn) resetting in 6d 23h.
  vi.stubGlobal("fetch", (async () =>
    jsonResponse(
      twoWindowPayload(Math.floor(Date.now() / 1000) + RESET_MARGIN_SEC),
    )) as typeof fetch);

  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };
    const composer = track(
      await testRender(
        () => <box flexDirection="column">{harness.composer.render({ sessionID: "A" })}</box>,
        { width: 60, height: 4 },
      ),
    );
    await composer.renderOnce();
    const frame = await composer.waitForFrame((f) => f.includes("57.5%"));
    const captured = composer.captureSpans();
    // One line, adapter order (primary then secondary), one space between
    // the windows, no command hint.
    expect(frame).toContain("5h: 57.5% (2h) 7d: 28% (6d 23h)");
    expect(frame).not.toContain("/openai-use");
    // Each label prefix base; each remaining percent alone in its own
    // severity color (5h ok -> success, 7d warn -> warning); the
    // parenthesized countdowns and the separator muted.
    expect(fgIs(spanExact(captured, "5h: "), theme.text.base)).toBe(true);
    expect(fgIs(spanExact(captured, "57.5%"), theme.text.feedback.success.base)).toBe(true);
    expect(fgIs(spanContaining(captured, "(2h)"), theme.text.muted)).toBe(true);
    expect(fgIs(spanExact(captured, "7d: "), theme.text.base)).toBe(true);
    expect(fgIs(spanExact(captured, "28%"), theme.text.feedback.warning.base)).toBe(true);
    expect(fgIs(spanContaining(captured, "(6d 23h)"), theme.text.muted)).toBe(true);
  } finally {
    teardownOnce?.();
  }
});

// ---------------------------------------------------------------------------
// 8) Dialog styling (wording, order, wrapping and size unchanged): section
//    headings and parameter names base; quota remaining/used values in the
//    window's severity color; separators, reset clauses, notes, local values
//    and URLs muted; timestamp and command faint.
// ---------------------------------------------------------------------------

it("dialog: headings and names base, quota values by severity, notes and URLs muted", async () => {
  const theme = makeTheme();
  const fake = makeFakeClient({ credentials: [compatEntry()] });
  vi.stubGlobal("fetch", (async () =>
    jsonResponse(
      twoWindowPayload(Math.floor(Date.now() / 1000) + RESET_MARGIN_SEC),
    )) as typeof fetch);

  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };

    // Opening the dialog triggers the quota refresh and the local stats read.
    harness.command.run();
    const dialogRender = harness.captured.dialogRender.current;
    expect(dialogRender).toBeDefined();
    // Resolve the local stats read: 1500 input tokens ("1.5K"), $0.50 cost.
    const now = Date.now();
    fake.statsDeferred.resolve({
      range: { from: now - 30 * 86400_000, to: now },
      sessions: 1,
      subagents: 0,
      prompts: 1,
      steps: 1,
      tokens: { input: 1500, output: 50, reasoning: 10, cache: { read: 20, write: 30 } },
      cost: 0.5,
      tools: { mode: "none" },
      activeDays: 1,
      streak: 1,
      activity: [],
      models: [
        {
          model: { id: "gpt-test", providerID: "openai" as never },
          steps: 1,
          tokens: { input: 1500, output: 50, reasoning: 10, cache: { read: 20, write: 30 } },
          cost: 0.5,
        },
      ],
    });

    // Width 140 keeps the longest line (the 136-char scope note) on a single
    // frame row, as in the non-styling dialog test above.
    const dialog = track(
      await testRender(() => (dialogRender as () => JSX.Element)(), {
        width: 140,
        height: 60,
      }),
    );
    await dialog.renderOnce();
    const frame = await dialog.waitForFrame(
      (f) => f.includes("Estimated cost") && f.includes("57.5% remaining"),
    );
    const captured = dialog.captureSpans();

    // Section headings use the base color (they label sections, not body).
    for (const heading of [
      "ChatGPT account",
      "Local OpenAI usage · last 30 days",
      "Official dashboards",
    ]) {
      expect(fgIs(spanExact(captured, heading), theme.text.base)).toBe(true);
    }

    // Quota window rows: period label base, remaining and used values in the
    // window's severity color (5h ok -> success, 7d warn -> warning), reset
    // clause muted. The joined wording is unchanged.
    expect(frame).toContain("5h: 57.5% remaining · 42.5% used · resets in 2h");
    expect(frame).toContain("7d: 28% remaining · 72% used · resets in 6d 23h");
    expect(fgIs(spanExact(captured, "5h: "), theme.text.base)).toBe(true);
    expect(fgIs(spanExact(captured, "57.5% remaining"), theme.text.feedback.success.base)).toBe(
      true,
    );
    expect(fgIs(spanExact(captured, "42.5% used"), theme.text.feedback.success.base)).toBe(true);
    expect(fgIs(spanContaining(captured, "resets in 2h"), theme.text.muted)).toBe(true);
    expect(fgIs(spanExact(captured, "7d: "), theme.text.base)).toBe(true);
    expect(fgIs(spanExact(captured, "28% remaining"), theme.text.feedback.warning.base)).toBe(true);
    expect(fgIs(spanExact(captured, "72% used"), theme.text.feedback.warning.base)).toBe(true);
    expect(fgIs(spanContaining(captured, "resets in 6d 23h"), theme.text.muted)).toBe(true);
    // The quota note is muted body text.
    expect(
      fgIs(spanContaining(captured, "Live quota of the ChatGPT login"), theme.text.muted),
    ).toBe(true);

    // Local stats: parameter names base, recorded values muted; the scope
    // note stays muted.
    expect(fgIs(spanExact(captured, "Input: "), theme.text.base)).toBe(true);
    expect(fgIs(spanExact(captured, "1.5K"), theme.text.muted)).toBe(true);
    expect(fgIs(spanExact(captured, "Estimated cost: "), theme.text.base)).toBe(true);
    expect(fgIs(spanExact(captured, "$0.50"), theme.text.muted)).toBe(true);
    expect(
      fgIs(spanContaining(captured, "Estimates, not official billing"), theme.text.muted),
    ).toBe(true);

    // Dashboards: names base, URLs muted; the joined strings are unchanged.
    expect(frame).toContain("ChatGPT usage (modern sign-in): https://chatgpt.com/settings/usage");
    expect(frame).toContain("Codex usage: https://chatgpt.com/codex/settings/usage");
    expect(frame).toContain("API usage and billing: https://platform.openai.com/usage");
    expect(fgIs(spanContaining(captured, "ChatGPT usage (modern sign-in):"), theme.text.base)).toBe(
      true,
    );
    expect(
      fgIs(spanContaining(captured, "https://chatgpt.com/settings/usage"), theme.text.muted),
    ).toBe(true);
    expect(fgIs(spanContaining(captured, "Codex usage:"), theme.text.base)).toBe(true);
    expect(
      fgIs(spanContaining(captured, "https://chatgpt.com/codex/settings/usage"), theme.text.muted),
    ).toBe(true);
    expect(fgIs(spanContaining(captured, "API usage and billing:"), theme.text.base)).toBe(true);
    expect(
      fgIs(spanContaining(captured, "https://platform.openai.com/usage"), theme.text.muted),
    ).toBe(true);

    // Timestamp and command keep their existing faint styling.
    expect(fgIs(spanContaining(captured, "Updated "), theme.text.faint)).toBe(true);
    expect(fgIs(spanExact(captured, "/openai-use"), theme.text.faint)).toBe(true);
  } finally {
    teardownOnce?.();
  }
});

// ---------------------------------------------------------------------------
// 9) Quota state diagnosis: the localized initial loading state, the
//    specific sign-in diagnostic (sidebar + dialog), the retained stale
//    data with its age marking (and the failure in the details), the
//    reactive reset-boundary expiry of stale data, and the real 0%
//    remaining at the rendered level.
// ---------------------------------------------------------------------------

it("shows the localized initial loading state until the first read settles", async () => {
  const fake = makeFakeClient({ credentials: [compatEntry()] });
  // The fetch is deferred: the first frames are the loading state.
  const fetchDeferred = deferred<Response>();
  vi.stubGlobal("fetch", (() => fetchDeferred.promise) as typeof fetch);

  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };

    const sidebar = track(
      await testRender(() => harness.sidebar.render({ sessionID: "A" }), {
        width: 40,
        height: 16,
      }),
    );
    await sidebar.renderOnce();
    // Loading is specific and distinct from a failure or "no data".
    let frame = sidebar.captureCharFrame();
    expect(frame).toContain("Reading ChatGPT quota…");
    expect(frame).not.toContain("Quota unavailable");
    expect(frame).not.toContain("No ChatGPT login");

    // The read lands: the loading state is replaced by the data.
    fetchDeferred.resolve(
      jsonResponse(singleWindowPayload(42.5, Math.floor(Date.now() / 1000) + 3600)),
    );
    frame = await sidebar.waitForFrame((f) => f.includes("57.5% remaining"));
    expect(frame).not.toContain("Reading ChatGPT quota…");
  } finally {
    teardownOnce?.();
  }
});

it("guides to sign in when no ChatGPT login is stored, makes no request, and recovers once one appears", async () => {
  const fake = makeFakeClient({ credentials: [] });
  let fetchCalls = 0;
  // A valid payload: no request is ever made while no compatible login
  // exists (the credential scan fails closed first).
  vi.stubGlobal("fetch", (async () => {
    fetchCalls += 1;
    return jsonResponse(
      singleWindowPayload(42.5, Math.floor(Date.now() / 1000) + 3600 + RESET_MARGIN_SEC),
    );
  }) as typeof fetch);

  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };

    // Sidebar: the specific sign-in guidance replaces the generic line,
    // and the failed credential scan never reaches the endpoint.
    const sidebar = track(
      await testRender(() => harness.sidebar.render({ sessionID: "A" }), {
        // Wide enough for the full guidance line (44 chars) on one row.
        width: 64,
        height: 16,
      }),
    );
    const frame = await sidebar.waitForFrame((f) => f.includes("No ChatGPT login"));
    expect(frame).toContain("/connect → OpenAI → Codex");
    expect(frame).not.toContain("Quota unavailable");
    expect(fetchCalls).toBe(0);
    expect(fake.credentialCalls.current).toBe(1);

    // Dialog: the generic line plus the full, actionable reason (the wider
    // frame keeps the 168-char reason on a single row for the exact check).
    harness.command.run();
    const dialogRender = harness.captured.dialogRender.current;
    expect(dialogRender).toBeDefined();
    const dialog = track(
      await testRender(() => (dialogRender as () => JSX.Element)(), {
        width: 200,
        height: 40,
      }),
    );
    const dframe = await dialog.waitForFrame((f) =>
      f.includes("No ChatGPT login is stored in OpenCode."),
    );
    expect(dframe).toContain("Quota unavailable");
    expect(dframe).toContain(
      "No ChatGPT login is stored in OpenCode. In /connect, sign in to OpenAI with a Codex method (browser or device code) using the ChatGPT account you want to track.",
    );

    // Recovery: once a compatible ChatGPT login exists, the next forced
    // refresh succeeds and replaces the guidance with the actual quota.
    fake.client.credential = { list: () => Promise.resolve([compatEntry()]) };
    harness.command.run();
    const recovered = await pollFrame(
      sidebar,
      (f) => f.includes("57.5% remaining"),
      "recovered quota",
    );
    expect(recovered).not.toContain("No ChatGPT login");
    expect(fetchCalls).toBe(1);
  } finally {
    teardownOnce?.();
  }
});

it("retains stale data across a transient failure, marked with its age, with the failure in the details", async () => {
  // A shifted clock (real timers): the renderer keeps working while the
  // plugin's staleness gates and ages move deterministically.
  const clock = shiftClock();
  const fake = makeFakeClient({ credentials: [compatEntry()] });
  // The first read succeeds; every later read fails transiently.
  let fetchCalls = 0;
  vi.stubGlobal("fetch", (async () => {
    fetchCalls += 1;
    if (fetchCalls === 1) {
      return jsonResponse(
        singleWindowPayload(42.5, Math.floor(Date.now() / 1000) + 3600 + RESET_MARGIN_SEC),
      );
    }
    throw new TypeError("fetch failed");
  }) as typeof fetch);

  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };

    // The initial read succeeds: fresh data, no stale marking.
    const sidebar = track(
      await testRender(() => harness.sidebar.render({ sessionID: "A" }), {
        width: 40,
        height: 16,
      }),
    );
    let frame = await pollFrame(sidebar, (f) => f.includes("57.5% remaining"), "fresh data");
    expect(frame).not.toContain("Stale");

    // 20s later (clock shifted) the dialog forces a refresh (older than the
    // 15s stale gate): it fails transiently (same confirmed account) — the
    // retained data stays visible, marked with its age.
    clock.advance(20_000);
    harness.command.run();
    frame = await pollFrame(
      sidebar,
      (f) => f.includes("Stale · last read 20s ago"),
      "stale marking",
    );
    expect(frame).toContain("57.5% remaining");
    expect(frame).not.toContain("Quota unavailable");

    // The details dialog carries the failure alongside the stale data.
    const dialogRender = harness.captured.dialogRender.current;
    expect(dialogRender).toBeDefined();
    const dialog = track(
      await testRender(() => (dialogRender as () => JSX.Element)(), {
        width: 140,
        height: 40,
      }),
    );
    await dialog.renderOnce();
    const dframe = dialog.captureCharFrame();
    expect(dframe).toContain("Stale · last read 20s ago");
    expect(dframe).toContain("57.5% remaining");
    expect(dframe).toContain("Network error while reading the quota.");
  } finally {
    teardownOnce?.();
    clock.restore();
  }
});

it("drops stale windows reactively at their reset boundary and shows the reason", async () => {
  // Whole-second aligned base: the fixture's reset is floor-to-seconds
  // (+16s), so an unaligned base leaves 900 - base%1000 ms until expiry at
  // the +15.1s failure shift — sometimes zero or negative (the window then
  // expires before the stale state can render). Aligned, exactly 900ms are
  // left at the failure and the +1000ms shift crosses the boundary.
  const alignedBase = Math.floor(Date.now() / 1000) * 1000;
  const clock = shiftClock(alignedBase);
  const fake = makeFakeClient({ credentials: [compatEntry()] });
  // The first read succeeds with a reset 16s ahead; every later read fails.
  let fetchCalls = 0;
  vi.stubGlobal("fetch", (async () => {
    fetchCalls += 1;
    if (fetchCalls === 1) {
      return jsonResponse(singleWindowPayload(42.5, Math.floor(Date.now() / 1000) + 16));
    }
    throw new TypeError("fetch failed");
  }) as typeof fetch);

  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };

    // Success at t0: the window resets 16s later.
    const sidebar = track(
      await testRender(() => harness.sidebar.render({ sessionID: "A" }), {
        width: 40,
        height: 16,
      }),
    );
    await pollFrame(sidebar, (f) => f.includes("57.5% remaining"), "fresh data");

    // t0+15.1s: the dialog forces a refresh (older than the 15s stale
    // gate): it fails transiently — the retained window is still unexpired
    // (0.9s left), so it renders stale with the warning. The stale expiry
    // is scheduled at the reset boundary (real timer, ~0.9s out).
    clock.advance(15_100);
    harness.command.run();
    let frame = await pollFrame(
      sidebar,
      (f) => f.includes("Stale · last read 15s ago"),
      "stale marking",
    );
    expect(frame).toContain("57.5% remaining");

    // The clock passes the reset boundary: the scheduled reactive update
    // drops the expired window and the failure reason takes over (no new
    // read, no lingering stale data). The expiry timer is real-time
    // (~0.9s out), so the poll gets a generous budget on top of the
    // test-level timeout slack for loaded machines.
    clock.advance(1_000);
    frame = await pollFrame(
      sidebar,
      (f) => f.includes("Network error reading the quota"),
      "post-boundary reason",
      5_000,
    );
    expect(frame).not.toContain("57.5% remaining");
    expect(frame).not.toContain("Stale · last read");
  } finally {
    teardownOnce?.();
    clock.restore();
  }
}, 20_000);

it("bounds the stale-expiry timer for far-future resets (no overflow spin)", async () => {
  // Fake timers: the render loop is not needed here — the observable is the
  // timer the plugin REGISTERS for the stale reset boundary.
  vi.useFakeTimers();
  const fake = makeFakeClient({ credentials: [compatEntry()] });
  // The successful read reports a reset ~40 days ahead: its delta exceeds
  // the signed 32-bit millisecond range (2^31-1 ms ≈ 24.8 days) that a raw
  // setTimeout delay must stay within.
  let fetchCalls = 0;
  vi.stubGlobal("fetch", (async () => {
    fetchCalls += 1;
    if (fetchCalls === 1) {
      return jsonResponse(singleWindowPayload(42.5, Math.floor(Date.now() / 1000) + 40 * 86400));
    }
    throw new TypeError("fetch failed");
  }) as typeof fetch);

  // Record every timer registration (fake timers installed first; the spy
  // wraps the fake implementation and passes through).
  const timerSpy = vi.spyOn(globalThis, "setTimeout");

  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };

    // Initial read succeeds: fresh data, no stale timer yet.
    await vi.advanceTimersByTimeAsync(0);
    const registrationsAfterSuccess = timerSpy.mock.calls.length;

    // t0+20s: the forced refresh fails transiently — the stale display's
    // earliest (only) reset boundary is ~40 days away.
    await vi.advanceTimersByTimeAsync(20_000);
    harness.command.run();
    await vi.advanceTimersByTimeAsync(0);

    // The stale-expiry timer exists and EVERY registered timer delay is
    // bounded by the refresh cadence — a raw reset delta would overflow
    // (2^31-1 ms) and fire at ~1ms instead.
    const delays = timerSpy.mock.calls
      .map((call) => call[1])
      .filter((delay): delay is number => typeof delay === "number");
    expect(delays.length).toBeGreaterThan(registrationsAfterSuccess);
    for (const delay of delays) {
      expect(delay).toBeLessThanOrEqual(90_000);
    }

    // No spin: advancing virtual time adds no flood of re-registrations (an
    // overflowed timer would re-arm thousands of times per virtual second).
    const before = timerSpy.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(timerSpy.mock.calls.length - before).toBeLessThanOrEqual(2);
  } finally {
    teardownOnce?.();
    timerSpy.mockRestore();
  }
});

// ---------------------------------------------------------------------------
// 10) Option semantics at the plugin level (omitted enables, explicit false
//     never reads), the full stale sequence (two visible warnings, then the
//     error on the third transient failure), the retry spacing gating the
//     dialog's forced refresh, the success reset, and no leakage of one
//     account's retained data across an account switch.
// ---------------------------------------------------------------------------

it("starts quota reads when the codexQuota option is omitted", async () => {
  const fake = makeFakeClient({ credentials: [compatEntry()] });
  let fetchCalls = 0;
  vi.stubGlobal("fetch", (async () => {
    fetchCalls += 1;
    return jsonResponse(
      singleWindowPayload(42.5, Math.floor(Date.now() / 1000) + 3600 + RESET_MARGIN_SEC),
    );
  }) as typeof fetch);

  let teardownOnce: (() => void) | undefined;
  try {
    // No codexQuota option at all: the read runs (automatic by default).
    const harness = await makeHarness({ locale: "en" }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };

    const sidebar = track(
      await testRender(() => harness.sidebar.render({ sessionID: "A" }), {
        width: 40,
        height: 16,
      }),
    );
    const frame = await pollFrame(sidebar, (f) => f.includes("57.5% remaining"), "quota data");
    expect(frame).not.toContain("Reading ChatGPT quota…");
    expect(fetchCalls).toBe(1);
    expect(fake.credentialCalls.current).toBe(1);
  } finally {
    teardownOnce?.();
  }
});

it("never reads when codexQuota is explicitly false", async () => {
  const fake = makeFakeClient({ credentials: [compatEntry()] });
  let fetchCalls = 0;
  vi.stubGlobal("fetch", (async () => {
    fetchCalls += 1;
    return jsonResponse({});
  }) as typeof fetch);

  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: false }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };

    // Give any (erroneous) deferred work a chance to surface.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fake.credentialCalls.current).toBe(0);
    expect(fetchCalls).toBe(0);

    // The rendered state is the specific disabled line — no loading, no
    // read, no request of any kind.
    const sidebar = track(
      await testRender(() => harness.sidebar.render({ sessionID: "A" }), {
        width: 40,
        height: 16,
      }),
    );
    await sidebar.renderOnce();
    const frame = sidebar.captureCharFrame();
    expect(frame).toContain("ChatGPT quota disabled");
    expect(frame).not.toContain("Reading ChatGPT quota…");
  } finally {
    teardownOnce?.();
  }
});

it("keeps two visible stale warnings across transient failures, shows the error on the third, gates the retry, and resets on success", async () => {
  const clock = shiftClock();
  const fake = makeFakeClient({ credentials: [compatEntry()] });
  // Read 1 and 5 succeed; reads 2-4 fail transiently.
  let fetchCalls = 0;
  vi.stubGlobal("fetch", (async () => {
    fetchCalls += 1;
    if (fetchCalls === 1 || fetchCalls === 5) {
      return jsonResponse(
        singleWindowPayload(42.5, Math.floor(Date.now() / 1000) + 3600 + RESET_MARGIN_SEC),
      );
    }
    throw new TypeError("fetch failed");
  }) as typeof fetch);

  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };

    // Success at t0: fresh data, no marking.
    const sidebar = track(
      await testRender(() => harness.sidebar.render({ sessionID: "A" }), {
        width: 40,
        height: 16,
      }),
    );
    let frame = await pollFrame(sidebar, (f) => f.includes("57.5% remaining"), "fresh data");
    expect(frame).not.toContain("Stale");

    // t0+20s: forced refresh fails (first transient failure of the same
    // account) — stale warning #1, data retained.
    clock.advance(20_000);
    harness.command.run();
    frame = await pollFrame(
      sidebar,
      (f) => f.includes("Stale · last read 20s ago"),
      "stale warning 1",
    );
    expect(frame).toContain("57.5% remaining");

    // t0+40s: second transient failure — retention still active, warning #2.
    clock.advance(20_000);
    harness.command.run();
    frame = await pollFrame(
      sidebar,
      (f) => f.includes("Stale · last read 40s ago"),
      "stale warning 2",
    );
    expect(frame).toContain("57.5% remaining");
    expect(fetchCalls).toBe(3);

    // t0+60s: third transient failure — the reason renders immediately;
    // the retention chain is cleared (no stale data, no marking).
    clock.advance(20_000);
    harness.command.run();
    frame = await pollFrame(
      sidebar,
      (f) => f.includes("Network error reading the quota"),
      "third-failure reason",
    );
    expect(frame).not.toContain("57.5% remaining");
    expect(frame).not.toContain("Stale");

    // The retry spacing (180s after the third failure) gates EVERY attempt:
    // the dialog's forced refresh makes no request while it is active (the
    // count stays at the four reads so far — one success, three failures).
    harness.command.run();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchCalls).toBe(4);

    // Past the spacing, the forced read succeeds: fresh data renders and
    // the failure count resets (no marking, no reason).
    clock.advance(181_000);
    harness.command.run();
    frame = await pollFrame(sidebar, (f) => f.includes("57.5% remaining"), "success reset");
    expect(frame).not.toContain("Stale");
    expect(frame).not.toContain("Network error");
  } finally {
    teardownOnce?.();
    clock.restore();
  }
});

it("never shows the previous account's retained data after an account switch", async () => {
  const clock = shiftClock();
  const fake = makeFakeClient({ credentials: [compatEntry()] });
  let fetchCalls = 0;
  vi.stubGlobal("fetch", (async () => {
    fetchCalls += 1;
    if (fetchCalls === 1) {
      return jsonResponse(
        singleWindowPayload(42.5, Math.floor(Date.now() / 1000) + 3600 + RESET_MARGIN_SEC),
      );
    }
    throw new TypeError("fetch failed");
  }) as typeof fetch);

  let teardownOnce: (() => void) | undefined;
  try {
    const harness = await makeHarness({ locale: "en", codexQuota: true }, fake);
    let teardownDone = false;
    teardownOnce = () => {
      if (teardownDone) return;
      teardownDone = true;
      harness.teardown();
    };

    // Success on the first account (acct_123).
    const sidebar = track(
      await testRender(() => harness.sidebar.render({ sessionID: "A" }), {
        width: 40,
        height: 16,
      }),
    );
    await pollFrame(sidebar, (f) => f.includes("57.5% remaining"), "first account data");

    // The selected account switches (acct_456) and the next read fails
    // transiently: the retained snapshot belongs to a DIFFERENT account, so
    // it must never render — the reason takes over immediately.
    const otherAccount: CredentialEntry = {
      ...compatEntry(),
      value: { ...compatEntry().value, metadata: { accountID: "acct_456" } },
    };
    fake.client.credential = { list: () => Promise.resolve([otherAccount]) };
    clock.advance(20_000);
    harness.command.run();
    const frame = await pollFrame(
      sidebar,
      (f) => f.includes("Network error reading the quota"),
      "switched-account reason",
    );
    expect(frame).not.toContain("57.5% remaining");
    expect(frame).not.toContain("Stale");
  } finally {
    teardownOnce?.();
    clock.restore();
  }
});
