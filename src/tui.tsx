/**
 * OpenAI Use — native OpenCode TUI plugin (proposal A).
 *
 * - Sidebar (sidebar.content): a concise "ChatGPT quota" panel for the
 *   optional ChatGPT account (the OpenCode-stored ChatGPT login): one row
 *   per reported window (period label, remaining percentage, segmented
 *   bar, one muted metadata line with the used percentage and the reset
 *   countdown) plus the command in the footer. Quota only: when no usable
 *   quota window exists (disabled, not read yet, failure, no data, all
 *   unknown) a clear localized "quota unavailable" state is shown; the
 *   failure reason lives in the details dialog. Local OpenCode-recorded
 *   stats are never substituted for the remaining quota.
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
 * bound); the quota success timestamp is set only by a successful quota
 * read and cleared on failure — the stats read never touches it and never
 * delays quota visibility. No prompts or model calls are ever sent. All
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
import {
  fetchLocalOpenAIUsage,
  type LocalUsageResult,
} from "./usage.ts";
import {
  readCodexQuota,
  type CodexQuotaResult,
} from "./codex.ts";
import { createLocalizer, resolveLocale, type Localizer } from "./i18n.ts";
import {
  buildCompactView,
  buildDialogView,
  buildSidebarView,
  type WindowLevel,
} from "./view.ts";
import { COMMAND_NAME, PLUGIN_ID } from "./ids.ts";

/** Periodic refresh interval while the plugin is active (60-120s window). */
const REFRESH_INTERVAL_MS = 90_000;
/** /openai-use forces a refresh when data is older than this. */
const STALE_MS = 15_000;
/** Fixed deadline for a quota read. */
const CODEX_DEADLINE_MS = 6_000;
/** Fixed deadline for the stats call (bounded independently of the shared
 * AbortController so a hung server cannot hold a refresh open). */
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
    // Freshness of the QUOTA read: set only by a successful Codex read and
    // cleared on a failed one. The local stats read never touches it.
    const [retrievedAt, setRetrievedAt] = createSignal<number | undefined>(undefined);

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
      if (!force && Date.now() - (retrievedAt() ?? 0) < REFRESH_INTERVAL_MS * 0.8) return; // dedupe
      quotaInFlight = true;
      const controller = new AbortController();
      quotaActive = controller;
      try {
        const result = await readCodexQuota({
          enabled: true,
          deadlineMs: CODEX_DEADLINE_MS,
          signal: controller.signal,
          listCredentials: () => context.client.credential.list(),
        });
        if (quotaActive !== controller) return; // superseded by disposal
        // Raw errors never enter the view state: the view layer derives
        // localized text from the failure reason alone.
        setCodex(result);
        // A fresh timestamp only on success; on a failure the stale
        // "Updated …" timestamp is cleared so an old snapshot is never
        // presented as current.
        if (result.ok) setRetrievedAt(Date.now());
        else setRetrievedAt(undefined);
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
    let localLastSuccess = 0;

    async function refreshLocal(force: boolean): Promise<void> {
      if (localInFlight) return; // no overlapping calls
      if (!force && Date.now() - localLastSuccess < REFRESH_INTERVAL_MS * 0.8) return; // dedupe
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
    const dialogView = () =>
      buildDialogView(
        retrievedAt() !== undefined ? { ...currentInput(), retrievedAt: retrievedAt() } : currentInput(),
      );

    function openDetails(): void {
      // The dialog is the only place local numbers are shown, so it is also
      // the only trigger for the stats read; each read is stale-gated and
      // deduped independently.
      if (codexEnabled && Date.now() - (retrievedAt() ?? 0) > STALE_MS) void refreshQuota(true);
      if (Date.now() - localLastSuccess > STALE_MS) void refreshLocal(true);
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
                <text fg={theme.text.muted}>{section.heading}</text>
                <For each={section.lines}>
                  {(line) => <text fg={theme.text.base}>{line}</text>}
                </For>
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

    // ---- sidebar widget (quota only; local stats are never substituted)
    const SidebarWidget = (): JSX.Element => {
      const view = createMemo(() => buildSidebarView(currentInput()));
      return (
        <box flexDirection="column" gap={1}>
          <text fg={theme.text.base}>
            <strong>{view().title}</strong>
          </text>
          <For each={view().windows}>
            {(w) => (
              <box flexDirection="column" gap={0}>
                {/* space-between header: period label + remaining percentage
                    (colored by severity); no surrounding explanatory prose. */}
                <box flexDirection="row" justifyContent="space-between">
                  <text fg={theme.text.base}>{w.label}</text>
                  <text fg={levelColor(w.level)}>{w.pctText}</text>
                </box>
                {/* Segmented bar: filled cells in the severity color, the
                    rest faint. Unknown windows render no bar at all. */}
                <Show when={w.hasBar}>
                  <box flexDirection="row">
                    <text fg={levelColor(w.level)}>{"▰".repeat(w.filledCells)}</text>
                    <text fg={theme.text.faint}>{"▱".repeat(w.barCells - w.filledCells)}</text>
                  </box>
                </Show>
                {/* One muted metadata line: used percentage + concise reset
                    (no absolute time; that stays in the details dialog). */}
                <Show when={w.metaLine !== ""}>
                  <text fg={theme.text.muted}>{w.metaLine}</text>
                </Show>
              </box>
            )}
          </For>
          {/* The unavailable state is rendered whenever no usable quota
              window exists (disabled, not read yet, failure, no data, or
              all unknown); the reason stays in the details dialog. */}
          <Show when={view().unavailable !== undefined}>
            <text fg={theme.text.faint}>{view().unavailable as string}</text>
          </Show>
          <text fg={theme.text.faint}>{view().footer}</text>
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
            <text fg={levelColor(view().level)}>{view().text}</text>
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
