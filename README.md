# OpenAI Use for OpenCode

A TUI plugin for OpenCode 2.x that shows your OpenAI usage where you work:

- **Sidebar** (`sidebar.content`): a compact "Usage" panel with a 30-day
  summary of OpenAI usage recorded by the connected OpenCode server (which
  may be remote), and — when enabled — the quota windows of your locally
  signed-in Codex CLI account.
- **Compact line** (`session.composer.top`): a one-line summary above the
  composer whenever the sidebar is not visible for the session.
- **`/openai-use` command**: palette and slash command that opens a native
  details dialog with the full breakdown, reset times, and links to the
  official dashboards.

The package is not published. You run it from a local checkout, pointed to by
an absolute path in your CLI settings.

## Audience

OpenCode users who want at-a-glance OpenAI usage (recorded tokens and an
estimated cost) without leaving the terminal, and who optionally also use the
Codex CLI with a ChatGPT account and want its quota windows in the same place.

## What it shows — and what it is not

- **Local usage** is the 30-day total of OpenAI model rows recorded by the
  **connected OpenCode server** (input/output/reasoning/cache tokens and a
  USD estimate) — that server may be remote, in which case the number covers
  what *that* server recorded, not necessarily this machine. It is an
  estimate of recorded activity, **not an official bill and not a balance**.
  If several credentials are used against that server, the number covers all
  of them together.
- **Codex quota windows** (optional) are read from the locally signed-in
  Codex CLI account. Windows are **discovered from the account, never
  assumed**: whatever buckets the account reports are shown — including the
  `primary` and `secondary` windows of the same bucket (for example the 5h
  and the weekly window of a ChatGPT plan), each labeled by its reported
  duration — with their reported percentages and reset times; nothing is
  invented. The Codex CLI runs **on your machine** and may itself contact
  OpenAI as part of its own operation; the plugin only reads the documented
  account/rate-limit surface and sends no prompts. The Codex CLI account may
  be a different account than the one this OpenCode connection uses.
- **No universal account coverage.** OpenCode's modern ("Sign in with
  ChatGPT") login does not expose a stable quota API, so this plugin does not
  call private endpoints and does not try to read other apps' storage. There
  is no SQLite access, no file scraping, no telemetry, and no credentials are
  read, stored, or displayed by the plugin.

## Requirements

- OpenCode **2.4.2** with the TUI (local or remote server; the plugin talks
  to the connected server's session stats).
- Nothing to build: OpenCode loads the TypeScript/TSX source directly and
  transpiles it at runtime. No `dist/`, no bundler.
- Node **>= 22.18** and npm — only for development (typecheck and tests).
  Loading the plugin does not require `node_modules`.
- Optional: the `codex` CLI on `PATH`, signed in with a ChatGPT account, only
  if you enable `codexQuota: true`.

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

4. If you enabled `codexQuota: true`, sign in the Codex CLI deliberately and
   separately (`codex login` or the Codex CLI's own flow) with the ChatGPT
   account whose quota you want to see. Without that local sign-in the panel
   shows a short "not signed in with a ChatGPT account" note instead of
   windows. See
   [Codex app-server documentation](https://developers.openai.com/codex/app-server).

## Use

- **Sidebar**: with enough width (or `session.sidebar: "auto"`), the session
  sidebar shows the Usage panel: Codex quota bars (when enabled), each
  labeled by its reported period (e.g. `5h`, `7d`) and showing the remaining
  percentage first and the used percentage second, plus the reset line
  (countdown and time for a future reset, an explicit "reported reset passed"
  for a past one, "reset time unavailable" when none was reported); the 30-day
  local input/output/reasoning/cache tokens and estimated cost; and the
  command name. A low remaining window is flagged with color and text.
- **Compact line**: when the sidebar is hidden or too narrow, a one-line
  summary (most restrictive quota window, or local stats) appears above the
  composer, with `/openai-use` appended whenever the combined line is short
  enough. It is suppressed exactly when the sidebar for that session is
  visible, so you never see the same data twice.
- **`/openai-use`** (or search "OpenAI usage" in the command palette): opens
  the native details dialog — local stats, Codex windows with resets, and the
  official dashboard links. Escape closes it. Data older than 15 seconds is
  refreshed before the dialog opens.
- **Refresh**: initial load plus a periodic refresh about every 90 seconds
  while the TUI is active; overlapping reads are deduplicated.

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
   Likewise, a Codex CLI sign-in is independent of this plugin.

## Develop

```sh
cd opencode-openai-use   # your local checkout
npm install        # dev dependencies only; not needed for loading
npm run typecheck  # tsc --noEmit
npm test           # node --test (view model, adapters, i18n, package)
```

Layout: `src/tui.tsx` (plugin entry, slots, keymap, dialog), `src/view.ts`
(pure presentation model), `src/usage.ts` (session-stats adapter),
`src/codex.ts` (Codex app-server stdio reader), `src/i18n.ts` (catalogs and
localizer), `src/ids.ts` (stable identifiers). Tests live in `tests/`.

## Privacy

The plugin only:

- calls the **connected** OpenCode server's session-stats endpoint (the same
  data the TUI itself records). That server may be **remote**: the stats
  travel over your existing OpenCode connection, so a remote server means a
  remote read of that server's recorded usage.
- when enabled, spawns the local `codex` CLI over stdio to read that
  account's rate limits. The Codex CLI runs **on your machine** and may
  itself contact OpenAI as part of its own operation (it owns its sign-in);
  the plugin only sends the documented handshake and account reads and never
  sends prompts.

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
- The Codex adapter is validated against the documented app-server protocol
  with a fake executable in tests; it has not been exercised against every
  real Codex CLI version, account shape, or platform (Linux/macOS/Windows).
  Treat the Codex section as best-effort: if the read fails, the panel shows
  a short localized reason and the local section keeps working.
- Other OpenCode clients (web, desktop) and other auth flows are not covered;
  this is a TUI plugin.
