# OpenAI Use for OpenCode

A TUI plugin for OpenCode 2.x that shows your OpenAI usage where you work:

- **Sidebar** (`sidebar.content`): a concise "ChatGPT quota" panel: each
  quota window of your ChatGPT account (when enabled) is one row — the
  reported period (e.g. `5h`, `7d`), the remaining percentage, a segmented
  bar, and a single metadata line with the used percentage and the reset
  countdown. The quota is read live from the main rate-limit bucket of the
  ChatGPT login stored in OpenCode (the "Codex" sign-in methods). Quota
  only: when no usable quota exists (disabled, read failed, no data, or all
  windows unknown) it shows a clear localized **"quota unavailable"** state
  — local OpenCode-recorded stats are never substituted for the remaining
  quota.
- **Compact line** (`session.composer.top`): a one-line summary above the
  composer whenever the sidebar is not visible for the session: the most
  restrictive usable quota window, or the localized "quota unavailable"
  state with the `/openai-use` hint.
- **`/openai-use` command**: palette and slash command that opens a native
  details dialog with the quota windows first, then the 30-day local
  OpenCode-recorded stats (explicitly labeled separate from the quota), and
  links to the official dashboards.

The package is not published. You run it from a local checkout, pointed to by
an absolute path in your CLI settings.

## Audience

OpenCode users who have a ChatGPT account signed in through OpenCode (the
"Codex" sign-in methods, `chatgpt-browser` or `chatgpt-headless`) and want
its quota windows at a glance, and who want the 30-day local
OpenCode-recorded OpenAI usage (recorded tokens and an estimated cost) in
the details dialog — clearly separated from the quota.

## What it shows — and what it is not

- **Local usage** is the 30-day total of OpenAI model rows recorded by the
  **connected OpenCode server** (input/output/reasoning/cache tokens and a
  USD estimate) — that server may be remote, in which case the number covers
  what _that_ server recorded, not necessarily this machine. It is an
  estimate of recorded activity, **not an official bill and not a balance**.
  If several credentials are used against that server, the number covers all
  of them together. It is shown **only in the `/openai-use` details dialog**,
  labeled as separate from the quota, and is **never substituted for the
  remaining quota**: the sidebar and the compact line show quota only, and
  when the quota is unavailable they say so instead of showing local numbers.
- **ChatGPT quota windows** (optional) are read live from the ChatGPT login
  stored in OpenCode, using the same backend usage endpoint the official
  Codex CLI polls (`GET chatgpt.com/backend-api/wham/usage`). Windows are
  **discovered from the response, never assumed**: the `primary` and
  `secondary` windows of the main bucket are shown (for example the 5h and
  the weekly window of a ChatGPT plan), each labeled by its reported
  duration — which period a window is comes from its reported
  `limit_window_seconds`, not from its position — with their reported
  percentages and reset times; nothing is invented. Percentages are shown
  as reported, with at most two decimals: a value that would round to an
  exact edge is displayed as a strict inequality (`<0.01%`, `>99.99%`)
  instead of a false 0 or 100, and a **real zero is shown as a real zero**
  (a reported 0% used reads `0% used`, distinct from an unreported value,
  which reads "unknown") — the plugin never smooths, rounds up, or
  otherwise alters the number it was given, and makes no claims about the
  backend beyond what the response carries. That endpoint is
  **undocumented** and may change without notice; when it does, the panel
  degrades to the localized "quota unavailable" state instead of guessing.
- **Login requirements.** The quota read needs a ChatGPT login whose stored
  credential carries an account id — that is, one of the "Codex" sign-in
  methods (`chatgpt-browser` or `chatgpt-headless`). The modern "Sign in
  with ChatGPT" method stores no account id and its token is rejected by the
  usage endpoint, so on its own it cannot power the quota panel. The plugin
  never reads credential files, never handles keys, and never logs in: it
  only asks OpenCode's own client for the stored connection. There is no
  SQLite access, no file scraping, no telemetry, and no credentials are
  stored or displayed by the plugin.

## Requirements

- OpenCode **2.4.2** with the TUI (local or remote server; the plugin talks
  to the connected server's session stats).
- Nothing to build: OpenCode loads the TypeScript/TSX source directly and
  transpiles it at runtime. No `dist/`, no bundler.
- Node **>= 26.4.0** and npm — only for development (typecheck and tests).
  Loading the plugin does not require `node_modules`.
- Optional, only if you enable `codexQuota: true`: a ChatGPT login stored in
  OpenCode through one of the "Codex" sign-in methods (`chatgpt-browser` or
  `chatgpt-headless`), done with the same ChatGPT account whose quota you
  want to see. No Codex CLI, no other tool, no extra dependency.

## Install (local package)

1. Get a checkout at a stable path — clone the repository or copy the folder
   to a location you will keep, for example `~/src/opencode-openai-use`.

   (The package is not published, so there is no npm install step.)

2. Add it to your CLI settings. OpenCode keeps CLI settings in
   `~/.config/opencode/cli.json`, or in `$XDG_CONFIG_HOME/opencode/cli.json`
   when that variable is set. Keep your existing settings and add the
   `plugins` entry (merge, don't replace):

   ```json
   {
     "$schema": "https://opencode.ai/v2/cli.json",
     "plugins": [
       {
         "package": "/home/you/src/opencode-openai-use",
         "options": {
           "locale": "es",
           "codexQuota": true
         }
       }
     ]
   }
   ```

   - `package` must be the **absolute path** to the checkout.
   - Both options are optional; omit `options` entirely for defaults.
   - Valid edits reload while the TUI is running; if your panel does not
     appear, run `/reload` and start a session.

3. Authenticate OpenAI in OpenCode itself (the plugin never handles keys):
   use `/connect` in the TUI (or `opencode auth login openai` in a terminal).
   API-key entry is OpenCode's native prompt, or an already-configured
   environment variable on the server process. Username and password, if a
   method asks for them, are only ever entered on the official OpenAI login
   page. **Never put an API key in this plugin's options** — there is no
   option that accepts one. See
   [Providers](https://opencode.ai/docs/cli/providers#storage).

4. If you enabled `codexQuota: true`, make sure OpenCode has a ChatGPT login
   through a "Codex" sign-in method — one time only:

   ```sh
   opencode auth login openai --method chatgpt-browser
   ```

   (or `--method chatgpt-headless` for the copy-a-code flow). Use the same
   ChatGPT account whose quota you want to see. This is OpenCode's own
   OAuth flow: it opens the official OpenAI login page, OpenCode stores the
   resulting connection, and nothing else is installed. If you already have
   such a login (for example from using Codex models in OpenCode), skip this
   step. Without a compatible login the panel shows the localized "quota
   unavailable" state, and the `/openai-use` details dialog explains why
   and points at `/connect`. Your existing "Sign in with ChatGPT"
   connection keeps working as is; the two connections coexist and you can
   switch the active one with `opencode auth switch` at any time.

## Use

- **Sidebar**: with enough width (or `session.sidebar: "auto"`), the session
  sidebar shows the "ChatGPT quota" panel (when enabled): one row per
  reported window — the period label (e.g. `5h`, `7d`) and the remaining
  percentage in the row header, a segmented bar, and one metadata line with
  the used percentage and the reset countdown (a past reset or a missing
  reset time is said explicitly, without an absolute date; that stays in the
  details dialog). Severity is shown by the bar and percentage color
  (ok/warning/low), not by an extra warning line. When the quota is
  disabled, the read fails, no windows are reported, or every window is
  unknown, the panel shows a localized "quota unavailable" state — never
  local stats in place of quota; the failure reason is shown in the
  `/openai-use` details dialog.
- **Compact line**: when the sidebar is hidden or too narrow, a one-line
  summary (most restrictive usable quota window with its concise reset, or
  the localized "quota unavailable" state) appears above the composer, with
  `/openai-use` appended whenever the combined line is short enough — the
  reset clause is dropped before the hint. It is suppressed exactly when the
  sidebar for that session is visible, so you never see the same data twice.
- **`/openai-use`** (or search "OpenAI usage" in the command palette): opens
  the native details dialog immediately — quota windows with resets first,
  then the local stats (explicitly labeled separate from the quota), and the
  official dashboard links; Escape closes it. The reads run asynchronously
  while the dialog is open: the local stats load in the background, and the
  quota is refreshed only when it is older than 15 seconds (or missing) —
  the dialog never waits for a read to finish.
- **Refresh**: the quota read runs an initial load plus a periodic refresh
  about every 90 seconds while the TUI is active, but only when you opted in
  with `codexQuota: true`; the local stats read happens only when the details
  dialog opens. Overlapping reads are deduplicated and never block each other.

### Showing the sidebar automatically

The sidebar follows the `session.sidebar` setting (`auto` or `hide`) in
`cli.json`. To always show it when space permits:

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "session": { "sidebar": "auto" }
}
```

You can also toggle it at runtime with the `session.sidebar.toggle` keybind
(default: `<leader>b`, where `leader` defaults to `ctrl+x`). See
[CLI settings](https://opencode.ai/docs/cli/config) and
[keybinds](https://opencode.ai/docs/cli/keybinds).

### Locale selection

Text is localized from built-in catalogs. Current locales: **English (`en`),
Spanish (`es`), French (`fr`)** — including regional variants such as
`es-mx` or `fr-fr`, which map to the base catalog.

Selection order:

1. The plugin option `locale`: a BCP-47 tag or base code (e.g.
   `"locale": "es"`), or `"auto"` (the default when the option is omitted).
   An explicit but **unsupported** locale (e.g. `"de"`) does not dead-end at
   English: it falls through to the same detection as `auto`.
2. POSIX environment: the first **set** of `LC_ALL`, `LC_MESSAGES`, `LANG`
   (`C`/`POSIX` count as unset).
3. The runtime's own locale (for example the terminal's `Intl` default).
4. English, always, as the final fallback — an unsupported effective host
   language falls back to English immediately; it never cascades to
   lower-precedence variables.

Note: in OpenCode 2.4.2 the SDK gives TUI plugins no dedicated locale
channel, so the plugin reads the option and the process environment itself.

To add a translation: copy the `en` catalog object in `src/i18n.ts`, add the
locale to `SUPPORTED_LOCALES` and to `CATALOGS`, and keep every key — the
type system enforces parity with English.

## Uninstall

1. Remove the plugin entry from `cli.json` (delete the object from the
   `plugins` array; keep everything else). `/reload` if the TUI is running.
2. Optionally delete the checkout (`rm -rf ~/src/opencode-openai-use`).
   Removing the checkout does **not** disconnect any provider: OpenAI
   credentials live in OpenCode's own storage, managed by `/connect` or
   `opencode auth` — see
   [Providers — Storage](https://opencode.ai/docs/cli/providers#storage).

## Develop

```sh
cd opencode-openai-use   # your local checkout
npm ci           # dev dependencies only; not needed for loading
npm run typecheck  # tsc --noEmit
npm test           # vitest run (view model, adapters, i18n, TUI, package)
```

Use `npm ci` (the repo ships a lockfile) so installs match CI exactly. CI
runs the same gate — `npm run check` on every push and pull request — via
`.github/workflows/check.yml`. Development needs Node **>= 26.4.0** (OpenTUI's
Node runtime uses `node:ffi`); the test scripts pass the required
`--experimental-ffi` flag themselves, so no shell setup is needed.

Layout: `src/tui.tsx` (plugin entry, slots, keymap, dialog), `src/view.ts`
(pure presentation model), `src/usage.ts` (session-stats adapter),
`src/codex.ts` (ChatGPT quota adapter: reads the stored login and calls the
usage endpoint), `src/i18n.ts` (catalogs and localizer), `src/ids.ts`
(stable identifiers). Tests live in `tests/`.

The suite includes TSX integration tests that load the real plugin
(`src/tui.tsx`) and render its Solid components through OpenTUI's test
renderer. Only the host boundaries are stubbed there — the keymap-layer
callback, slot registration/disposers, dialog callbacks, a minimal theme,
and the SDK client (credential listing and session stats) — so the
plugin's own state, view model, and JSX run as production code with no real
network, account, or credentials. That verifies behavior against the
documented host interfaces; it is not a substitute for running the plugin
inside a live OpenCode TUI. `npm run test:coverage` measures `src/`,
including `src/tui.tsx`.

## Scripts

All development tooling runs from the checkout root with npm. There is no
build step: OpenCode loads the TypeScript source directly.

| Script                  | What it does                                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`     | Type-checks `src/`, `tests/`, and the Vitest config with `tsc --noEmit`.                                                |
| `npm run lint`          | Lints the project with ESLint and the TypeScript rules. Fails on errors; warnings are reported but do not fail the run. |
| `npm run lint:fix`      | Like `lint`, but first applies ESLint's auto-fixable rules; issues without an autofix still fail the run as before.     |
| `npm run format`        | Formats all sources, tests, and docs in place with Prettier.                                                            |
| `npm run format:check`  | Checks formatting without changing files; fails if anything is unformatted.                                             |
| `npm test`              | Runs the test suite (Vitest, unit + TSX integration) once and exits.                                                    |
| `npm run test:watch`    | Runs Vitest in watch mode while you edit.                                                                               |
| `npm run test:coverage` | Runs the suite once and prints a V8 coverage report for `src/`.                                                         |
| `npm run check`         | The full gate in one command: typecheck + lint + format check + tests.                                                  |

After any change, run `npm run check` before committing.

## Privacy

The plugin only:

- calls the **connected** OpenCode server's session-stats endpoint (the same
  data the TUI itself records), only when the `/openai-use` details dialog is
  opened. That server may be **remote**: the stats travel over your existing
  OpenCode connection, so a remote server means a remote read of that
  server's recorded usage.
- when enabled, reads the OpenCode-stored ChatGPT login through the official
  SDK client (`client.credential.list()`) and makes a single GET to the
  ChatGPT usage endpoint with the stored access token. The token is held in
  memory for that one request only: it is never written back, never returned
  in results, and never logged. The plugin **never refreshes tokens itself**
  — OpenAI rotates refresh tokens and OpenCode persists the rotated pair on
  its own refreshes, so a second refresher would invalidate the stored login.

It sends **no prompts and no requests to any model** of its own, does not
read databases or files, does not store or display secrets, and has no
telemetry. The dashboard links in the dialog are plain text URLs you can open
yourself; the plugin never fetches them.

## Support and limitations

- Official references: [CLI plugins](https://opencode.ai/docs/cli/plugins),
  [Building TUI plugins](https://opencode.ai/docs/build/plugins/cli),
  [Providers](https://opencode.ai/docs/cli/providers#storage),
  [Codex app-server](https://developers.openai.com/codex/app-server),
  [ChatGPT usage](https://chatgpt.com/settings/usage),
  [Codex usage](https://chatgpt.com/codex/settings/usage),
  [API usage and billing](https://platform.openai.com/usage).
- **Login coverage**: the quota read works with the "Codex" sign-in methods
  (`chatgpt-browser` / `chatgpt-headless`), whose stored credential carries
  the ChatGPT account id. The modern "Sign in with ChatGPT" method stores no
  account id and its token is rejected by the usage endpoint, so on its own
  it cannot power the quota panel. The adapter is opt-in (`codexQuota: true`)
  and the panel is clearly tagged "ChatGPT account". When the quota is
  unavailable the plugin says so explicitly; it never logs in, never installs
  anything, and never presents OpenCode-recorded local usage as a remaining
  quota.
- **Undocumented endpoint**: `chatgpt.com/backend-api/wham/usage` is not a
  public API; OpenAI may change or close it without notice. The adapter is
  defensive (redirects refused, JSON content type required, 256 KB cap,
  duration-based window classification, percentages clamped) and degrades to
  a localized "quota unavailable" state instead of inventing data. Unit
  tests cover the payload shapes and every failure path with a fake fetch.
- **Token lifetime**: the stored access token expires (roughly an hour).
  OpenCode renews it on the next OpenAI model call; until then the panel may
  briefly show "quota unavailable", and the `/openai-use` details dialog
  carries the auth-failed reason, which explains how it recovers. The plugin
  never refreshes the token itself (see Privacy) so it can never invalidate
  the stored login.
- Other OpenCode clients (web, desktop) and other auth flows are not covered;
  this is a TUI plugin.
