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
 * credential seam and the stats call are fakes, and the quota read is driven
 * to fail closed (no compatible credential) so it never reaches a fetch.
 * Where a fetch would occur (the periodic/teardown test) the global fetch is
 * stubbed for the duration of that test and restored afterwards.
 */
import { it, expect, vi, afterEach, type Mock } from "vitest";
import type { JSX } from "solid-js";
import type { CredentialEntry, SessionStatsInfo } from "@opencode/client";
import { RGBA } from "@opentui/core";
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

/** Minimal theme: only the tokens the plugin reads, as OpenTUI RGBA values. */
function makeTheme() {
  const c = (r: number, g: number, b: number) => RGBA.fromValues(r, g, b);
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

  const LINE = "Quota unavailable · /openai-use";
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

it("runs the opt-in initial + periodic reads and tears down cleanly (timer, cancellation, no late work)", async () => {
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

    // Initial opt-in read fired and completed (stubbed fetch, valid payload).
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
// 5) Sidebar disclosure: the quota block starts expanded ("▼ ChatGPT quota"
//    plus the full body). A click on the triangle or on the title collapses
//    the block to the "▶ ChatGPT quota" heading only (window rows, bars,
//    metadata, the unavailable line and the footer vanish); the next click
//    restores it. Collapsing never reveals the mounted session's compact
//    summary, and unmounting the sidebar still restores it.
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
    // summary is visible.
    expect(rowA(composers.captureCharFrame())).toContain("Quota unavailable");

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
      () => !rowA(composers.captureCharFrame()).includes("Quota unavailable"),
    );
    expect(rowA(composers.captureCharFrame())).not.toContain("Quota unavailable");

    // The quota read lands: the block renders expanded with its full body.
    fetchDeferred.resolve(
      new Response(JSON.stringify(quotaPayload(Math.floor(Date.now() / 1000) + 7200)), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    let frame = await sidebar.waitForFrame((f) => f.includes("57.5% remaining"));
    let headerRow = frame.split("\n").find((row) => row.includes("ChatGPT quota")) ?? "";
    expect(headerRow).toContain("▼");
    // Full body: window label, segmented bar, used metadata, command footer.
    expect(frame).toContain("5h");
    expect(frame).toContain("▰");
    expect(frame).toContain("42.5% used");
    expect(frame).toContain("/openai-use");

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
    // Every body element vanished with the collapse.
    expect(frame).not.toContain("57.5% remaining");
    expect(frame).not.toContain("▰");
    expect(frame).not.toContain("42.5% used");
    expect(frame).not.toContain("/openai-use");
    // Collapsing does not reveal the mounted session's compact summary.
    expect(rowA(composers.captureCharFrame())).not.toContain("57.5% left");

    // Click on the title (the same hit target): the block expands again.
    await sidebar.mockMouse.click(titleX, frame.split("\n").indexOf(headerRow));
    frame = await sidebar.waitForFrame(
      (f) => f.includes("▼ ChatGPT quota") && f.includes("57.5% remaining"),
    );
    expect(frame).toContain("▰");
    expect(frame).toContain("42.5% used");
    expect(frame).toContain("/openai-use");

    // Unmounting the sidebar still restores A's compact summary (the quota
    // line, now that the read has landed).
    await sidebar.dispose();
    renderRoots.splice(renderRoots.indexOf(sidebar), 1);
    await composers.waitFor(() => rowA(composers.captureCharFrame()).includes("57.5% left"));
    expect(rowA(composers.captureCharFrame())).toContain("57.5% left");
  } finally {
    teardownOnce?.();
  }
});

it("collapses the unavailable quota block to its heading and restores it", async () => {
  // Quota disabled: no reads, no fetch — the block shows the localized
  // unavailable state plus the command footer.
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
    // Unavailable state and footer render below the heading.
    expect(frame).toContain("Quota unavailable");
    expect(frame).toContain("/openai-use");

    const headerY = frame.split("\n").indexOf(headerRow);
    const triX = headerRow.indexOf("▼");
    const titleX = headerRow.indexOf("ChatGPT");
    expect(triX).toBeGreaterThanOrEqual(0);
    expect(titleX).toBeGreaterThan(triX);

    // Triangle click: the unavailable line and the footer vanish with the
    // body; only the heading remains.
    await sidebar.mockMouse.click(triX, headerY);
    frame = await sidebar.waitForFrame((f) => f.includes("▶ ChatGPT quota"));
    expect(frame).not.toContain("Quota unavailable");
    expect(frame).not.toContain("/openai-use");

    // Title click: both reappear under the heading.
    await sidebar.mockMouse.click(titleX, frame.split("\n").indexOf(headerRow));
    frame = await sidebar.waitForFrame(
      (f) => f.includes("▼ ChatGPT quota") && f.includes("Quota unavailable"),
    );
    expect(frame).toContain("/openai-use");
  } finally {
    teardownOnce?.();
  }
});
