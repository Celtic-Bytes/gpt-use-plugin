# Agent Guidelines

Documentation index: [docs/INDEX.md](docs/INDEX.md) is the single entry point to project
documentation — consult it when looking for project documentation, and before creating, moving, or
updating docs.

## Project

An OpenCode 2.x TUI plugin (TypeScript/TSX, no build step): a "ChatGPT quota" sidebar and compact
composer line, plus the `/openai-use` details dialog with quota windows and the connected
server's 30-day local usage.

## Sources of truth

- `package.json` is authoritative for scripts, dependencies, and engine/SDK versions. Check it
  before implementation decisions; reference the official docs for those versions.
- [README.md](README.md) is authoritative for what the plugin shows, runtime install,
  configuration, compatibility, privacy, and limitations. Link to it instead of restating setup
  steps or version numbers.

## Layout

- `src/tui.tsx` — plugin entry: OpenTUI slots, the `/openai-use` command, and lifecycle (refresh
  loop, server-requested retry deadlines, dialog).
- `src/view.ts` — pure presentation model (sidebar, compact line, dialog views).
- `src/usage.ts` — session-stats adapter: 30-day usage recorded by the connected server.
- `src/codex.ts` — ChatGPT quota adapter (enabled by default: option omitted or `true`, an explicit
  `false` disables): stored-login credential and usage endpoint.
- `src/i18n.ts` — locale catalogs and localizer. **When changing UI text, update every catalog**
  (parity with English is type-enforced).
- `src/ids.ts` — stable identifiers.
- `tests/` — unit, TSX integration, and package tests.

## Core contracts

- The sidebar and compact line show **only the actual quota** or a specific localized state — initial
  loading, disabled, a short failure reason (with /connect guidance for the login-related states), or
  "no usable data". Failures immediately replace previous readings. Never substitute local usage
  for the remaining quota. The full failure reason lives in the `/openai-use` dialog.
- Check quota at startup and every 90 seconds, including after failures. Manual checks require
  15 seconds since the last completed attempt. Respect `Retry-After` and avoid overlapping reads.
- Local usage is what the connected server recorded: an estimate of recorded activity, not quota
  or billing — shown only in the `/openai-use` details dialog, labeled separate from the quota.
- Access the stored ChatGPT login only through the OpenCode SDK client: no credential files, no
  token logging or persistence.
- The plugin never refreshes tokens itself: OpenAI rotates refresh tokens and OpenCode persists
  the rotated pair, so a second refresher would invalidate the stored login.
- Tests are offline: host boundaries and network are stubbed or faked; no real accounts or live
  endpoints.

## Workflow

- Write and maintain all project documentation in English, including the README and `docs/`.
- Write code identifiers and comments in English. Keep user-facing text localized through the
  locale catalogs.
- Install development dependencies with `npm ci` only if `node_modules` is missing; verify any
  change from the repository root with `npm run check`.
- Prefer focused tests for the change; add a regression test where practical and run it before
  and after the fix.
- Format only the files you touched; avoid repository-wide formatting churn.
- Preserve unrelated changes; do not widen a task into cleanup.
- Report what you verified: commands, results, failures, and unavailable checks.
- **When requirements are ambiguous or conflicting**, ask concise clarifying questions before
  guessing critical behavior (contracts, privacy, user-visible outcomes); when blocked, propose
  short options and let the user choose.

## Git

Agents never run `git commit` or `git push`; leave changes in the working tree for the maintainer.
At the end of a task, suggest a commit message the maintainer can copy and use.

- The local `origin` remote is a Forgejo **push mirror**: everything pushed to it is
  automatically synced to the public GitHub repository
  [Celtic-Bytes/gpt-use-plugin](https://github.com/Celtic-Bytes/gpt-use-plugin). Push to
  `origin` and let the mirror update GitHub; never document internal hostnames, addresses, or
  account details in project docs.

- Commit messages follow [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/):
  `type(scope): subject` with an optional `scope`, a type of `feat`, `fix`, `docs`, `style`,
  `refactor`, `perf`, `test`, `build`, `ci`, `chore`, or `revert`, an imperative subject with
  no trailing period, and a `BREAKING CHANGE` footer (or `!` after the type or scope) when the
  change breaks compatibility. Suggested commit messages use this format.

- When preparing, tagging, or verifying a release, follow the maintainer
  workflow in [docs/releases.md](docs/releases.md). After a verified public
  release, ask the maintainer whether to review or update the project landing
  page; the opt-in procedure is documented there.
