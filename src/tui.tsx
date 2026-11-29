/**
 * OpenAI Use — native OpenCode TUI plugin (proposal A).
 *
 * - Sidebar (sidebar.content): quota bars for the optional local Codex
 *   account, 30-day local OpenCode-recorded OpenAI usage, and the command.
 * - Composer (session.composer.top): compact one-line summary, suppressed
 *   when and only when the host actually mounts the sidebar (Solid
 *   effect sentinel scoped by the slot's sessionID).
 * - /openai-use: palette + slash command opening a native details dialog.
 *
 * Data: one shared reactive state per plugin setup; initial load plus a
 * ~90s periodic refresh; no overlapping calls; AbortController-bounded
 * cancellation (the stats call also gets its own timeout bound); stats and
 * Codex failures isolated; a success timestamp is recorded only when at
 * least one source actually succeeded, and cleared on a total failure.
 * No prompts or model calls are ever sent. All displayed text comes from
 * catalogs; no raw ANSI and no raw error text in the view state.
 *
 * Scope note: the stats call is served by the connected OpenCode server
 * (which may be remote) and the optional Codex read runs the local Codex
 * CLI; neither source is location-scoped, so a location change never
 * invalidates the data.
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
/** Fixed deadline for a Codex quota read. */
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
    const [retrievedAt, setRetrievedAt] = createSignal<number | undefined>(undefined);
    const [lastSuccess, setLastSuccess] = createSignal(0);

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

    // ---- data loading: deduplicated, bounded, isolated
    let inFlight = false;
    let active: AbortController | null = null;

    const currentInput = () => ({
      local: local(),
      codex: codex(),
      codexEnabled,
      now: Date.now(),
      localizer,
    });

    async function refresh(force: boolean): Promise<void> {
      if (inFlight) return; // no overlapping calls
      if (!force && Date.now() - lastSuccess() < REFRESH_INTERVAL_MS * 0.8) return; // dedupe
      inFlight = true;
      const controller = new AbortController();
      active = controller;
      try {
        const [localRes, codexRes] = await Promise.allSettled([
          fetchLocalOpenAIUsage(
            {
              stats: (input, options) => context.client.experimental.session.stats(input, options),
            },
            // Bound the stats call independently: the shared controller
            // (cancellation) plus a fixed timeout via AbortSignal.any.
            { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(STATS_DEADLINE_MS)]) },
          ),
          codexEnabled
            ? readCodexQuota({ enabled: true, deadlineMs: CODEX_DEADLINE_MS, signal: controller.signal })
            : Promise.resolve<CodexQuotaResult>({ ok: false, reason: "disabled" }),
        ]);
        if (active !== controller) return; // superseded by disposal (or a newer refresh)
        const localOk = localRes.status === "fulfilled" && localRes.value.ok;
        const codexOk = codexRes.status === "fulfilled" && codexRes.value.ok;
        // Raw errors never enter the view state: the view layer derives
        // localized text from the failure reason alone.
        setLocal(localRes.status === "fulfilled" ? localRes.value : { ok: false, reason: "error", error: undefined });
        setCodex(codexRes.status === "fulfilled" ? codexRes.value : { ok: false, reason: "failed" });
        // A success timestamp only when a source result is actually ok; on
        // a total failure the stale "Updated …" timestamp is cleared so an
        // old snapshot is never presented as current.
        if (localOk || codexOk) {
          setRetrievedAt(Date.now());
          setLastSuccess(Date.now());
        } else {
          setRetrievedAt(undefined);
        }
      } finally {
        if (active === controller) active = null;
        inFlight = false;
      }
    }

    // ---- details dialog (native JSX; Escape closes via the host dialog)
    const dialogView = () =>
      buildDialogView(
        retrievedAt() !== undefined ? { ...currentInput(), retrievedAt: retrievedAt() } : currentInput(),
      );

    function openDetails(): void {
      if (Date.now() - lastSuccess() > STALE_MS) void refresh(true); // stale -> refresh, deduped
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

    // ---- color helpers (theme tokens only)
    const levelColor = (level: WindowLevel): RGBA =>
      level === "low"
        ? theme.text.feedback.error.base
        : level === "warn"
          ? theme.text.feedback.warning.base
          : level === "ok"
            ? theme.text.base
            : theme.text.faint;

    // ---- sidebar widget (proposal A)
    const SidebarWidget = (): JSX.Element => {
      const view = createMemo(() => buildSidebarView(currentInput()));
      return (
        <box flexDirection="column" gap={1}>
          <text fg={theme.text.base}>{view().title}</text>
          <Show when={view().codexHeading !== undefined}>
            <box flexDirection="column" gap={1}>
              <text fg={theme.text.muted}>{view().codexHeading as string}</text>
              <Show when={view().codexNote !== undefined}>
                <text fg={theme.text.faint}>{view().codexNote as string}</text>
              </Show>
              <For each={view().windows}>
                {(w) => (
                  <box flexDirection="column" gap={0}>
                    <box flexDirection="row" justifyContent="space-between">
                      <text fg={theme.text.base}>{w.label}</text>
                      {/* remaining first, then used — both explicit */}
                      <text fg={levelColor(w.level)}>{w.pctLine}</text>
                    </box>
                    <Show when={w.hasBar}>
                      <box flexDirection="row">
                        <text fg={levelColor(w.level)}>{"█".repeat(w.filledCells)}</text>
                        <text fg={theme.text.faint}>{"░".repeat(w.barCells - w.filledCells)}</text>
                      </box>
                    </Show>
                    <text fg={theme.text.faint}>{w.resetText}</text>
                  </box>
                )}
              </For>
              <Show when={view().codexStatus !== undefined}>
                <text fg={theme.text.faint}>{view().codexStatus as string}</text>
              </Show>
              <Show when={view().warning !== undefined}>
                <text fg={theme.text.feedback.error.base}>{view().warning as string}</text>
              </Show>
            </box>
          </Show>
          <Show when={view().localHeading !== undefined || view().noLocalData !== undefined || view().localError !== undefined}>
            <box flexDirection="column" gap={0}>
              <Show when={view().localHeading !== undefined}>
                <text fg={theme.text.muted}>{view().localHeading as string}</text>
              </Show>
              <For each={view().localLines}>
                {(line) => (
                  <box flexDirection="row" justifyContent="space-between">
                    <text fg={theme.text.base}>{line.label}</text>
                    <text fg={theme.text.muted}>{line.value}</text>
                  </box>
                )}
              </For>
              <Show when={view().noLocalData !== undefined}>
                <text fg={theme.text.faint}>{view().noLocalData as string}</text>
              </Show>
              <Show when={view().localError !== undefined}>
                <text fg={theme.text.faint}>{view().localError as string}</text>
              </Show>
              <Show when={view().localNote !== undefined}>
                <text fg={theme.text.faint}>{view().localNote as string}</text>
              </Show>
            </box>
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

    // ---- lifecycle: initial load, periodic refresh, bounded cleanup
    void refresh(false);
    const timer = setInterval(() => {
      void refresh(false);
    }, REFRESH_INTERVAL_MS);

    return () => {
      clearInterval(timer);
      // Invalidate before aborting so the in-flight refresh (which checks
      // `active !== controller` after settling) cannot write state into a
      // disposed plugin.
      if (active) {
        const toAbort = active;
        active = null;
        toAbort.abort();
      }
      disposeSidebar();
      disposeComposer();
    };
  },
});
