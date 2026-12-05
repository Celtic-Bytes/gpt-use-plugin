/**
 * OpenAI Use — native OpenCode TUI plugin (proposal A).
 *
 * - Sidebar (sidebar.content): a concise "ChatGPT quota" panel for the
 *   optional ChatGPT account (the OpenCode-stored ChatGPT login): each
 *   reported window stacks two rows — the period label with a muted
 *   metadata line (used percentage and reset countdown) above the fixed
 *   segmented bar and its right-aligned remaining percentage — and the
 *   heading carries the command hint as a faint inline span after the
 *   bold title. Quota only: when no usable quota window exists (disabled,
 *   not read yet, failure, no data, all unknown) a clear localized "quota
 *   unavailable" state is shown; the failure reason lives in the details
 *   dialog. Local OpenCode-recorded stats are never substituted for the
 *   remaining quota. The block starts expanded behind a "▼" heading row;
 *   clicking the triangle or the title collapses it to the heading only
 *   (component-local state — distinct from the host's own sidebar toggle,
 *   which hides the whole sidebar and swaps this panel for the compact
 *   line).
 * - Composer (session.composer.top): compact one-line summary, suppressed
 *   when and only when the host actually mounts the sidebar (Solid
 *   effect sentinel scoped by the slot's sessionID).
 * - /openai-use: palette + slash command opening a native details dialog
 *   (quota first, then the local stats, explicitly labeled separate from
 *   the quota, then the official dashboard links).
 *
 * Data: one shared reactive state per plugin setup. The quota read runs
 * only when the caller opted in (codexQuota: true), with an initial load
 * plus a ~90s periodic refresh; local stats are fetched only when the
 * details dialog opens. Both reads are deduplicated, isolated, and
 * AbortController-bounded (the stats call also gets its own timeout
 * bound); the quota's freshness timestamp is the successful snapshot's own
 * timestamp (a failed or not-yet-read state carries none) — the stats read
 * never touches it and never delays quota visibility. No prompts or model
 * calls are ever sent. All
 * displayed text comes from catalogs; no raw ANSI and no raw error text in
 * the view state.
 *
 * Scope note: both reads are served by the connected OpenCode server (which
 * may be remote) — the stats call directly, the quota read through the
 * ChatGPT backend using the OpenCode-stored ChatGPT login credentials;
 * neither source is location-scoped, so a location change never invalidates
 * the data. The plugin never refreshes tokens itself (see codex.ts).
 *
 * JSX note: the host transpiles plugin TSX with the Solid compiler, which
 * makes child expressions reactive; children are written as plain
 * expressions (the type-checked form), never as explicit accessor functions.
 */
import { Plugin } from "@opencode/plugin/tui";
import type { RGBA } from "@opentui/core";
import { createMemo, createSignal, For, Show, onCleanup, onMount, type JSX } from "solid-js";
import { fetchLocalOpenAIUsage, type LocalUsageResult } from "./usage.ts";
import { readCodexQuota, type CodexQuotaResult } from "./codex.ts";
import { createLocalizer, resolveLocale, type Localizer } from "./i18n.ts";
import {
  buildCompactView,
  buildDialogView,
  buildSidebarView,
  type TextPart,
  type TextTone,
  type WindowLevel,
} from "./view.ts";
import { COMMAND_NAME, PLUGIN_ID } from "./ids.ts";

/** Periodic refresh interval while the plugin is active (60-120s window). */
const REFRESH_INTERVAL_MS = 90_000;
/** /openai-use forces a refresh when data is older than this. */
const STALE_MS = 15_000;
/** Fixed deadline for the stats call (bounded independently of the shared
 * AbortController so a hung server cannot hold a refresh open). The quota
 * read uses the adapter's own DEFAULT_DEADLINE_MS (the same 6000 ms). */
const STATS_DEADLINE_MS = 10_000;

export default Plugin.define({
  id: PLUGIN_ID,
  setup(context) {
    // ---- locale + localizer (options.locale; auto-detect; English fallback)
    const localizer: Localizer = createLocalizer(resolveLocale(context.options?.locale));
    const codexEnabled = context.options?.codexQuota === true;
    const theme = context.theme;

    // ---- shared reactive view state (one per setup; widgets never fetch)
    const [local, setLocal] = createSignal<LocalUsageResult | undefined>(undefined);
    const [codex, setCodex] = createSignal<CodexQuotaResult | undefined>(undefined);
    // Freshness of the QUOTA read is the successful snapshot's own
    // timestamp: an initial or failed read carries none, so a stale
    // "Updated …" line can never survive a failure. The local stats read
    // never touches it.
    const quotaRetrievedAt = (): number | undefined => {
      const c = codex();
      return c !== undefined && c.ok ? c.data.retrievedAt : undefined;
    };

    // ---- sidebar-mount sentinels (scoped by sessionID from official slots)
    const [sidebarSessions, setSidebarSessions] = createSignal<Set<string>>(new Set());
    const addSidebarSession = (sessionID: string): void => {
      const next = new Set(sidebarSessions());
      next.add(sessionID);
      setSidebarSessions(next);
    };
    const removeSidebarSession = (sessionID: string): void => {
      const next = new Set(sidebarSessions());
      next.delete(sessionID);
      setSidebarSessions(next);
    };

    const currentInput = () => ({
      local: local(),
      codex: codex(),
      codexEnabled,
      now: Date.now(),
      localizer,
    });

    // ---- quota data loading (opted-in only): deduplicated, bounded,
    // isolated. Never reads local stats and never delays on them. The
    // credential seam is the official SDK client: the stored ChatGPT
    // connection, never a file or an environment variable.
    let quotaInFlight = false;
    let quotaActive: AbortController | null = null;

    async function refreshQuota(force: boolean): Promise<void> {
      if (!codexEnabled) return; // quota reads happen only for opt-in
      if (quotaInFlight) return; // no overlapping calls
      const fresh = quotaRetrievedAt();
      if (!force && fresh !== undefined && Date.now() - fresh < REFRESH_INTERVAL_MS * 0.8) return; // dedupe
      quotaInFlight = true;
      const controller = new AbortController();
      quotaActive = controller;
      try {
        // The adapter applies its own whole-read deadline
        // (DEFAULT_DEADLINE_MS); the controller's signal cancels the
        // credential lookup and the request together.
        const result = await readCodexQuota({
          enabled: true,
          signal: controller.signal,
          listCredentials: (signal) => context.client.credential.list({ signal }),
        });
        if (quotaActive !== controller) return; // superseded by disposal
        // Raw errors never enter the view state: the view layer derives
        // localized text from the failure reason alone. The freshness
        // timestamp travels inside the successful snapshot; a failure
        // result simply carries none.
        setCodex(result);
      } finally {
        if (quotaActive === controller) quotaActive = null;
        quotaInFlight = false;
      }
    }

    // ---- local stats: fetched only when the details dialog opens (the
    // sidebar and compact line never show local numbers). Independent of
    // the quota read: its own in-flight flag, controller, and deadline; it
    // never sets the quota timestamp and never delays quota visibility.
    let localInFlight = false;
    let localActive: AbortController | null = null;
    // Epoch ms of the last successful local read; undefined until then, so
    // the first dialog open is never treated as "fresh" (no epoch sentinel).
    let localLastSuccess: number | undefined;

    async function refreshLocal(): Promise<void> {
      // No overlapping calls; the caller applies the 15s stale gate before
      // invoking this.
      if (localInFlight) return;
      localInFlight = true;
      const controller = new AbortController();
      localActive = controller;
      try {
        const result = await fetchLocalOpenAIUsage(
          {
            stats: (input, options) => context.client.experimental.session.stats(input, options),
          },
          // Bound the stats call independently: its own controller
          // (cancellation) plus a fixed timeout via AbortSignal.any.
          { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(STATS_DEADLINE_MS)]) },
        );
        if (localActive !== controller) return; // superseded by disposal
        setLocal(result);
        if (result.ok) localLastSuccess = Date.now();
      } finally {
        if (localActive === controller) localActive = null;
        localInFlight = false;
      }
    }

    // ---- details dialog (native JSX; Escape closes via the host dialog)
    const dialogView = () => buildDialogView(currentInput());

    function openDetails(): void {
      // The dialog opens immediately; the reads it triggers run in the
      // background and never block it. The dialog is also the only place
      // local numbers are shown, so it is the only trigger for the stats
      // read; each read is stale-gated and deduped independently.
      const fresh = quotaRetrievedAt();
      if (codexEnabled && (fresh === undefined || Date.now() - fresh > STALE_MS))
        void refreshQuota(true);
      const localFresh = localLastSuccess;
      if (localFresh === undefined || Date.now() - localFresh > STALE_MS) void refreshLocal();
      // show() resets presentation to medium/uncentered; set the readable
      // size for the details layout right after showing.
      context.ui.dialog.show((): JSX.Element => (
        <box flexDirection="column" gap={2} padding={1}>
          <text fg={theme.text.base}>{dialogView().title}</text>
          <Show when={dialogView().updatedAt !== undefined}>
            <text fg={theme.text.faint}>{dialogView().updatedAt as string}</text>
          </Show>
          <For each={dialogView().sections}>
            {(section) => (
              <box flexDirection="column" gap={0}>
                {/* Section headings label sections, not body: base style. */}
                <text fg={theme.text.base}>{section.heading}</text>
                <For each={section.lines}>{(line) => <StyledLine parts={line} />}</For>
              </box>
            )}
          </For>
          <text fg={theme.text.faint}>{localizer.t("command")}</text>
        </box>
      ));
      context.ui.dialog.set({ size: "large", centered: true });
    }

    // ---- keymap: palette + slash command, always /openai-use.
    // mode "global": the layer must stay active in every input mode so the
    // composer's slash completion and the command palette can reach it
    // (the default "base" mode is not the composer's input mode).
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: COMMAND_NAME,
          title: localizer.t("title"),
          description: localizer.t("commandDescription"),
          palette: true,
          slash: { name: COMMAND_NAME },
          run: () => {
            openDetails();
          },
        },
      ],
    }));

    // ---- color helpers (theme tokens only): severity is conveyed by the
    // bar and percentage color, never by a duplicated warning line.
    const levelColor = (level: WindowLevel): RGBA =>
      level === "low"
        ? theme.text.feedback.error.base
        : level === "warn"
          ? theme.text.feedback.warning.base
          : level === "ok"
            ? theme.text.feedback.success.base
            : theme.text.faint;

    /** Resolve a view text tone to a theme color. "label" is the neutral
     * base style, "muted" the secondary style, and a window level its
     * severity color (unknown stays faint — never a known level's color). */
    const toneColor = (tone: TextTone): RGBA =>
      tone === "label" ? theme.text.base : tone === "muted" ? theme.text.muted : levelColor(tone);

    /** One line of semantically styled parts: a single text node (so the
     * line wraps as a whole) whose inline spans paint each part with its
     * tone's theme color. Tones are resolved here — the only place theme
     * colors are applied to view text. */
    const StyledLine = (props: { parts: readonly TextPart[] }): JSX.Element => (
      <text fg={theme.text.base}>
        <For each={props.parts}>
          {(part) => <span style={{ fg: toneColor(part.tone) }}>{part.text}</span>}
        </For>
      </text>
    );

    // ---- sidebar widget (quota only; local stats are never substituted)
    const SidebarWidget = (): JSX.Element => {
      const view = createMemo(() => buildSidebarView(currentInput()));
      // Disclosure of this block only: starts expanded, toggled by a click
      // anywhere on the heading row (triangle or title share the hit target).
      // Component-local by design — no host storage, no option, no
      // persistence across mounts — and it never triggers quota reads.
      const [expanded, setExpanded] = createSignal(true);
      const toggleExpanded = (): void => {
        setExpanded((prev) => !prev);
      };
      return (
        <box flexDirection="column" gap={1}>
          {/* Heading row: direction triangle + the localized bold title +
              the command hint as a faint inline span. The whole row is the
              collapse hit target. */}
          <box flexDirection="row" gap={1} onMouseDown={toggleExpanded}>
            <text fg={theme.text.base}>{expanded() ? "▼" : "▶"}</text>
            <text fg={theme.text.base}>
              <strong>{view().title}</strong>
              <span style={{ fg: theme.text.faint }}>{view().commandHint}</span>
            </text>
          </box>
          {/* Collapsed: only the heading above remains; the mount sentinel,
              quota reads, composer and dialog are untouched. */}
          <Show when={expanded()}>
            <box flexDirection="column" gap={1}>
              <For each={view().windows}>
                {(w) =>
                  w.hasBar ? (
                    // Known window: period label (base) with the muted
                    // metadata line (used + concise reset) beside it, above
                    // the fixed bar row.
                    <box flexDirection="column" gap={0}>
                      <box flexDirection="row" gap={1}>
                        <text fg={theme.text.base}>{w.label}</text>
                        <text fg={theme.text.muted}>{w.metaLine}</text>
                      </box>
                      {/* The fixed bar (filled cells in the severity color,
                          the rest faint) never shrinks or wraps: the inner
                          box is flexShrink 0, so the 20-cell run always
                          stays on one row. The remaining percentage is the
                          only child that may shrink (flexShrink 1): when the
                          full phrase cannot fit beside the bar it wraps
                          word-wise and stays right aligned. No mandatory gap
                          is added — at the default 37-column width the bar
                          row keeps its exact one-row shape. */}
                      <box flexDirection="row" justifyContent="space-between">
                        <box flexDirection="row" flexShrink={0}>
                          <text fg={levelColor(w.level)}>{"▰".repeat(w.filledCells)}</text>
                          <text fg={theme.text.faint}>
                            {"▱".repeat(w.barCells - w.filledCells)}
                          </text>
                        </box>
                        <text fg={levelColor(w.level)} textAlign="right" flexShrink={1}>
                          {w.pctText}
                        </text>
                      </box>
                    </box>
                  ) : (
                    // Mixed unknown row: label + faint "unknown" right on
                    // one row; no gauge and no metadata (a bar against an
                    // unknown total would be a false gauge).
                    <box flexDirection="row" justifyContent="space-between">
                      <text fg={theme.text.base}>{w.label}</text>
                      <text fg={levelColor(w.level)}>{w.pctText}</text>
                    </box>
                  )
                }
              </For>
              {/* The unavailable state is rendered whenever no usable quota
                  window exists (disabled, not read yet, failure, no data, or
                  all unknown); the reason stays in the details dialog. */}
              <Show when={view().unavailable !== undefined}>
                <text fg={theme.text.faint}>{view().unavailable as string}</text>
              </Show>
            </box>
          </Show>
        </box>
      );
    };

    // Mount sentinel: reports (and unreports) that the host mounted the
    // sidebar for a session. Scoped by the official slot's sessionID.
    const MountSentinel = (props: { sessionID: string }): JSX.Element => {
      onMount(() => addSidebarSession(props.sessionID));
      onCleanup(() => removeSidebarSession(props.sessionID));
      return <box></box>;
    };

    const disposeSidebar = context.ui.slot({
      append: "sidebar.content",
      render: (input): JSX.Element => (
        <box flexDirection="column" gap={0}>
          <SidebarWidget />
          <MountSentinel sessionID={input.sessionID} />
        </box>
      ),
    });

    // ---- compact composer summary (suppressed iff the sidebar is mounted)
    const CompactWidget = (props: { sessionID: string }): JSX.Element => {
      const view = createMemo(() => buildCompactView(currentInput()));
      const visible = (): boolean => !sidebarSessions().has(props.sessionID);
      return (
        <Show when={visible()}>
          <box>
            <StyledLine parts={view().parts} />
          </box>
        </Show>
      );
    };

    const disposeComposer = context.ui.slot({
      append: "session.composer.top",
      render: (input): JSX.Element => <CompactWidget sessionID={input.sessionID} />,
    });

    // ---- lifecycle: initial load + periodic refresh for the opted-in
    // quota only; local stats are fetched on demand by the details dialog.
    let timer: ReturnType<typeof setInterval> | undefined;
    if (codexEnabled) {
      void refreshQuota(false);
      timer = setInterval(() => {
        void refreshQuota(false);
      }, REFRESH_INTERVAL_MS);
    }

    return () => {
      if (timer !== undefined) clearInterval(timer);
      // Invalidate before aborting so the in-flight reads (which check
      // their controller after settling) cannot write state into a
      // disposed plugin.
      if (quotaActive) {
        const toAbort = quotaActive;
        quotaActive = null;
        toAbort.abort();
      }
      if (localActive) {
        const toAbort = localActive;
        localActive = null;
        toAbort.abort();
      }
      disposeSidebar();
      disposeComposer();
    };
  },
});
