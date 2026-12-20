# OpenAI Use for OpenCode

This is an OpenCode plugin that shows ChatGPT subscription usage and reset times in the session sidebar or above the composer.
Quota requires a compatible ChatGPT login and is read automatically once installed — see [ChatGPT quota](#chatgpt-quota) and [Privacy](#privacy) below.
This is a totally free, open source and privacy first plugin.

That's how the plugin looks in the sidepanel:
<div align="center">
  <img src="docs/resources/sidepanel.png" alt="Sidebar with ChatGPT quota bars and reset times" width="440">
</div>

Above the composer, the compact line shows each quota window with a
reported percentage: the remaining percentage in a severity color, and the
reset in parentheses when one is available:

```text
5h: 58% (3h 40min) 7d: 40% (3d 16h)
```

<div align="center">
  <img src="docs/resources/condensed.png" alt="Compact line above the composer with ChatGPT quota windows and reset countdowns" width="840">
</div>

Run `/openai-use` for quota details and a separate 30-day summary of the
OpenAI tokens and estimated costs recorded by the connected OpenCode server.
The server's usage estimates are separate from ChatGPT quota and billing.
This is how it looks:
<div align="center">
  <img src="docs/resources/usage-window.png" alt="/openai-use dialog with quota and separate local usage" width="840">
</div>

> **Compatibility:** OpenCode **2.2.3 or later** (the 2.x line; tested on
> 2.4.3). OpenCode 1.x is not supported — the plugin API changed between
> 1.x and 2.x — and 2.0–2.2.2 ship an OpenTUI release older than the one
> this plugin requires.

**Supported languages:** English, Spanish, and French.

## Requirements

To use this plugin as a user:

- OpenCode **2.2.3 or later** with the TUI (local or remote server; the
  plugin talks to the connected server's session stats).
- Nothing to build: OpenCode runs plugins inside its own runtime and loads
  the TypeScript/TSX source directly, transpiling it at runtime. No Node.js,
  no npm, no `node_modules`, no `dist/`, no bundler.

To work in this project as a developer:

- Node **>= 26.4.0** and npm — for development (typecheck and tests).

## Install

> **Before you install — what the plugin does with your login:** quota reads
> run automatically (see [Configure](#configure)): the plugin uses the
> ChatGPT login OpenCode already stores for you — it lists the stored
> credentials through the official SDK client and makes one GET request to the
> ChatGPT usage endpoint with the stored access token. The token is held in
> memory for that request only — it is never written to disk, never logged,
> never returned in results, and never sent anywhere else. The plugin never
> refreshes tokens itself, reads no credential or database files, sends no
> prompts or model calls, and has no telemetry. Full details:
> [Privacy](#privacy).

The plugin is **not published to npm** and has no build step: OpenCode loads
the TypeScript source directly. Pick one of the options below; each ends with
a single `plugins` entry in your CLI settings, so keep one entry per install
(remove the previous entry before switching options). After installing, start
OpenCode — or run `/reload` if the TUI is already running — and verify with
`/openai-use`. To choose a display language or learn how the quota reads
work, see [Configure](#configure).

### Step 1. Select install method

Select one of the following:

#### Git package (recommended)

```sh
opencode plugin add 'github:Celtic-Bytes/gpt-use-plugin#v0.4.0'
```

OpenCode fetches the tagged release with its built-in installer (which needs
`git` on your system), stores it in its own cache, and adds the `github:...`
specifier to your CLI settings — no clone and no folder for you to manage.
Tested with OpenCode 2.4.3; if your OpenCode does not accept the `github:`
specifier, use one of the manual options below.

<a id="install-local-package"></a>

#### GitHub Release

1. Open the [releases](https://github.com/Celtic-Bytes/gpt-use-plugin/releases)
   page and download the **Source code (zip or tar.gz)** archive of the
   release you want; GitHub generates it automatically from the tagged
   commit.
2. Extract the archive to a permanent folder. The extracted folder is the
   package root: it contains `package.json` and `src/`.
3. [Add it to your CLI settings](#add-to-cli-settings).

#### Cloning this repository

1. Clone the [GitHub repository](https://github.com/Celtic-Bytes/gpt-use-plugin)
   or copy the package to a permanent folder.
2. [Add it to your CLI settings](#add-to-cli-settings).

### Step 2. Add to CLI settings

> **Note:**
> If you installed the plugin using the _Git package_ method, you don't need to do this step.

For the manual options above (GitHub Release and Local): OpenCode keeps CLI
settings in `~/.config/opencode/cli.json`, or in
`$XDG_CONFIG_HOME/opencode/cli.json` when that variable is set. Keep your
existing settings and add the `plugins` entry (merge, don't replace), with
the absolute path of the folder from the steps above:

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": ["/absolute/path/to/opencode-openai-use"]
}
```

The git package option writes its own entry, so skip this step when using it.

## Configure

The plugin has one optional setting: `locale`. ChatGPT quota reads happen
automatically once installed — there is no quota option to configure (see
[Privacy](#privacy) for what the plugin reads). To set `locale`, replace the
existing string entry in `cli.json` with an object containing the same package
path or specifier and an `options` object. Keep the rest of the file as is.

| Plugin option | Values                                                                 | Default  | Effect                              |
| ------------- | ---------------------------------------------------------------------- | -------- | ----------------------------------- |
| `locale`      | `"auto"`, `"en"`, `"es"`, `"fr"` (or a regional tag such as `"es-MX"`) | `"auto"` | Sets the plugin's display language. |

This example sets the plugin to Spanish and configures the OpenCode sidebar:

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-openai-use",
      "options": {
        "locale": "es"
      }
    }
  ],
  "session": { "sidebar": "auto" }
}
```

### Language detection

Regional tags use their base language (`"es-MX"` uses Spanish). `"auto"` and
unsupported values use the first applicable environment variable in this order:
`LC_ALL`, `LC_MESSAGES`, `LANG` (`C` and `POSIX` are skipped). If none is set,
the plugin uses the runtime locale. An unsupported detected language falls
back to English.

### ChatGPT quota

Quota reads are automatic: once installed, the plugin reads the ChatGPT
quota without any option. The read needs a compatible ChatGPT login — if
OpenCode already has one, no further sign-in is needed. Otherwise, run:

```sh
opencode auth login openai --method chatgpt-browser
```

Use `--method chatgpt-headless` for the copy-a-code flow. Without a compatible
login, `/openai-use` still shows the recorded usage summary and explains the
missing login with the sign-in steps; the sidebar shows the same guidance in
place of a quota figure.

During the transition the former `codexQuota` option is no longer part of the
normal setup but is still honored when present: an explicit `codexQuota: false`
keeps the reads off, and `codexQuota: true` enables them. See the upgrade note
in [Support and limitations](#support-and-limitations).

### Sidebar (OpenCode setting)

The optional `session.sidebar` setting belongs at the top level of `cli.json`,
under `session`. Use `"auto"` to show the sidebar when space permits or
`"hide"` to hide it. When the sidebar is hidden, the plugin shows a compact
quota line above the composer. To toggle the sidebar in a session, use
`session.sidebar.toggle` (default: `<leader>b`). See
[OpenCode CLI settings](https://opencode.ai/docs/cli/config#sessions).

The plugin's quota block in the sidebar starts expanded behind a `▼` heading.
Clicking the triangle or the title collapses the block to its heading and
expands it again; this toggles only the plugin's block, not OpenCode's
sidebar itself (the setting and toggle above control the whole sidebar).

## Uninstall

1. Remove the plugin entry from your CLI settings. If you installed the git
   package, run:

   ```sh
   opencode plugin remove 'github:Celtic-Bytes/gpt-use-plugin#v0.4.0'
   ```

   For the GitHub Release or Local option, delete the entry from the
   `plugins` array in `cli.json` (the path string, or the object with
   `options`; keep everything else). Run `/reload` if the TUI is running.

2. Optionally delete the folder you extracted or cloned
   (`rm -rf ~/src/opencode-openai-use`); the git package copy lives in
   OpenCode's cache and is managed by OpenCode. Removing the plugin does
   **not** disconnect any provider: OpenAI credentials live in OpenCode's own
   storage, managed by `/connect` or `opencode auth` — see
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
`.github/workflows/check.yml`; pushing a stable `vX.Y.Z` tag to the public
GitHub repository additionally runs the `Release` workflow
(`.github/workflows/release.yml`), which validates the tag and publishes a
GitHub release. The maintainer steps are documented in
[docs/releases.md](docs/releases.md). Development needs Node **>= 26.4.0**
(OpenTUI's Node runtime uses `node:ffi`); the test scripts pass the required
`--experimental-ffi` flag themselves, so no shell setup is needed.

Layout: `src/tui.tsx` (plugin entry, slots, keymap, dialog), `src/view.ts`
(pure presentation model), `src/quota-state.ts` (pure quota-state transitions:
fresh/stale/failure display policy), `src/usage.ts` (session-stats adapter),
`src/codex.ts` (ChatGPT quota adapter: reads the stored login and calls the
usage endpoint), `src/i18n.ts` (catalogs and localizer), `src/ids.ts`
(stable identifiers). Tests live in `tests/`.

To add a translation, copy the `en` catalog in `src/i18n.ts` and register the
new locale in `SUPPORTED_LOCALES` and `CATALOGS`. Keep every catalog key.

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
- when quota reads are active (automatic by default), reads the OpenCode-
  stored ChatGPT login through the official SDK client
  (`client.credential.list()`) and makes a single GET to the ChatGPT usage
  endpoint with the stored access token. The token is held in memory for that
  one request only: it is never written back, never returned in results, and
  never logged. The plugin **never refreshes tokens itself** — OpenAI rotates
  refresh tokens and OpenCode persists the rotated pair on its own refreshes,
  so a second refresher would invalidate the stored login.

It sends **no prompts and no requests to any model** of its own, does not
read databases or files, does not store or display secrets, and has no
telemetry. The dashboard links in the dialog are plain text URLs you can open
yourself; the plugin never fetches them.

## License

Licensed under the [GNU General Public License v3.0](LICENSE) (GPL-3.0).
Copyright (C) 2026 Celtic-Bytes.

The plugin is free to use, copy, modify, and redistribute — including in other
open-source projects. Copyleft applies: if you distribute a derivative work,
you must distribute it under the same license. Commercial use is permitted
under those terms.

## Support and limitations

- Official references: [CLI plugins](https://opencode.ai/docs/cli/plugins),
  [Building TUI plugins](https://opencode.ai/docs/build/plugins/cli),
  [Providers](https://opencode.ai/docs/cli/providers#storage),
  [Codex app-server](https://developers.openai.com/codex/app-server),
  [ChatGPT usage](https://chatgpt.com/settings/usage),
  [Codex usage](https://chatgpt.com/codex/settings/usage),
  [API usage and billing](https://platform.openai.com/usage).
- **Quota option change (upgrade)**: quota reads used to be strictly opt-in
  (`codexQuota: true`); they now run automatically. Upgrading therefore
  switches quota on for configurations that omit the option: if a compatible
  ChatGPT login exists, the plugin starts reading its quota without any
  settings change. During the transition an explicit `codexQuota: false` is
  still respected (the reads stay off) and `codexQuota: true` remains
  accepted; the option is no longer documented for normal setup.
- **Login coverage**: the quota read works with the "Codex" sign-in methods
  (`chatgpt-browser` / `chatgpt-headless`), whose stored credential carries
  the ChatGPT account id. The modern "Sign in with ChatGPT" method stores no
  account id and its token is rejected by the usage endpoint, so on its own
  it cannot power the quota panel. Quota reads are automatic (a legacy
  explicit `codexQuota: false` is still respected) and the panel is clearly
  tagged "ChatGPT account". When the quota is unavailable the plugin shows a
  specific localized diagnosis — sign-in guidance for the login-related
  states, the failure reason, or a visibly stale retained reading — instead
  of guessing; it never logs in, never installs anything, and never presents
  OpenCode-recorded local usage as a remaining quota.
- **Undocumented endpoint**: `chatgpt.com/backend-api/wham/usage` is not a
  public API; OpenAI may change or close it without notice. The adapter is
  defensive (redirects refused, JSON content type required, 256 KB cap,
  duration-based window classification, percentages clamped) and degrades to
  a specific localized diagnosis instead of inventing data: each failure maps
  to its own factual reason (never a raw error), the first two consecutive
  transient failures keep the last successful reading visible as a marked
  stale reading, and the third shows the reason immediately. Retries after
  repeated transient failures are spaced out with a bounded backoff. Unit
  tests cover the payload shapes and every failure path with a fake fetch.
- **Token lifetime**: the stored access token expires (roughly an hour).
  OpenCode renews it on the next OpenAI model call; until then the panel may
  show the expired-login diagnosis ("ChatGPT login rejected or expired"), and
  the `/openai-use` details dialog carries the full auth-failed reason, which
  explains how it recovers. The plugin never refreshes the token itself (see
  Privacy) so it can never invalidate the stored login.
- Other OpenCode clients (web, desktop) and other auth flows are not covered;
  this is a TUI plugin.
