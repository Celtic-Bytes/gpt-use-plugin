# Node requirements for plugin installation

Research for OpenCode 2.4.3 and plugin release `v0.2.0`; other OpenCode
versions and platforms were not tested.

**Conclusion:** using or installing this plugin does not require a
system-wide Node.js or npm installation. The standalone OpenCode 2.4.3
binary embeds its own JavaScript runtime (Bun in the default flavor) and
npm's installer libraries, and loads plugins in-process. Node >= 26.4.0 and
npm are needed only for developing this project (typecheck and tests).

## How OpenCode 2.4.3 runs plugins

- The binary is a single-file executable that embeds the runtime:
  [packages/cli/script/build.ts](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/cli/script/build.ts)
  (a second Node-SEA flavor also embeds Node 26.4 rather than using the
  system one: [build-node.ts](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/cli/script/build-node.ts)).
- Plugins are loaded in-process with a dynamic `import()`, so TypeScript/TSX
  source is transpiled on the fly by the embedded runtime:
  [packages/plugin/src/host.ts](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/plugin/src/host.ts).
- The host supplies the modules a plugin imports (`@opencode/plugin/tui`,
  `@opentui/core`, `@opentui/solid`, `solid-js`), which is why a local
  folder plugin needs no `node_modules`:
  [packages/plugin/src/runtime.ts](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/plugin/src/runtime.ts).
  This plugin's only runtime imports are host-provided; its two
  `@opencode/client` imports are type-only and erased at transpile time.

## How `opencode plugin add` installs packages

- The handler uses the first-party `Npm` service, which installs with npm's
  `@npmcli/arborist` library and resolves with `pacote` — embedded
  libraries, not an `npm` executable:
  [packages/util/src/npm.ts](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/util/src/npm.ts).
- The only external process for `github:`/git specifiers is the system
  `git`, which `pacote` spawns to fetch the repository.
- Installations land in OpenCode's cache
  (`~/.cache/opencode/npm/<key>/<generation>/`).

This is the uniform design of OpenCode 2.x plugins, not a special case: the
official [Building TUI plugins](https://opencode.ai/docs/build/plugins/cli)
documentation shows the same import pattern and package layout as this
plugin. A plugin could still launch `node` or other external programs on its
own; that would be a per-plugin choice.

## Verified on this machine (Linux, standalone binary)

With isolated HOME and XDG directories and a `PATH` containing neither
`node` nor `npm` (Node and npm are not installed system-wide here; only
nvm-managed copies exist):

- `opencode plugin add 'github:Celtic-Bytes/gpt-use-plugin#v0.2.0'`
  succeeded, and a TUI run logged successful plugin load and setup.
- A GitHub release source archive extracted to a directory without
  `node_modules` and configured as a local plugin also completed setup.
- The archive was downloaded and extracted with `curl` and `tar`; the git
  option used the system `git` as expected.

## Per-install-method requirements

| Method                                         | Node            | npm | Other external requirement     |
| ---------------------------------------------- | --------------- | --- | ------------------------------ |
| Git package (`opencode plugin add 'github:…'`) | No              | No  | `git` on the system, network   |
| GitHub Release archive + local folder          | No              | No  | None (`curl`/`tar` optional)   |
| Local clone                                    | No              | No  | `git` to clone (optional copy) |
| Developing this project                        | Yes (>= 26.4.0) | Yes | —                              |

## Limitations

- Verified only on Linux with OpenCode 2.4.3 and the standalone binary;
  other flavors, versions, and platforms were not tested.
- The official documentation does not state "no Node required" literally;
  that conclusion follows from the v2.4.3 source cited above.
