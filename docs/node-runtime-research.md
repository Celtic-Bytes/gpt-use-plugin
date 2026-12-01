# Node requirements for plugin installation

Research for OpenCode 2.4.3 and plugin release `v0.2.0`; other OpenCode
versions and platforms were not tested.

OpenCode loads local TUI plugins and resolves their SDK imports at runtime;
see the official [TUI plugin documentation](https://opencode.ai/docs/build/plugins/cli).
For package installs, OpenCode 2.4.3's
[installer source](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/util/src/npm.ts)
uses npm's `@npmcli/arborist` library to install into its cache. This is not
the same as invoking a separately installed `npm` command.

On Linux, using the standalone OpenCode 2.4.3 binary, isolated HOME and XDG
directories and a `PATH` containing neither `node` nor `npm`:

- `opencode plugin add 'github:Celtic-Bytes/gpt-use-plugin#v0.2.0'`
  succeeded, and a TUI run logged successful plugin load and setup.
- A GitHub release source archive extracted to a directory without
  `node_modules` and configured as a local plugin also completed setup.

The Git installation was tested with Git available; the archive was downloaded
and extracted with `curl` and `tar`. These observations do not establish that
every plugin can run without Node: a plugin may have its own external runtime
or executable requirements. Developing this project still requires the Node
and npm versions in its `package.json`.
