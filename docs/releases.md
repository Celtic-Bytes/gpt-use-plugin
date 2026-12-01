# Publishing a release

How maintainers publish a GitHub release for `opencode-openai-use`. The
release is the install path documented in the [README](../README.md#install):
users download the automatic **Source code** archive from the release page
and point OpenCode at the extracted folder.

## How it works

- The public GitHub repository
  [Celtic-Bytes/gpt-use-plugin](https://github.com/Celtic-Bytes/gpt-use-plugin)
  is a push mirror of the primary repository: everything pushed to the
  primary (branches and tags) is synchronized to GitHub.
- The `Release` workflow (`.github/workflows/release.yml`) runs on the public
  repository when a tag matching `vX.Y.Z` is pushed to it. It:
  1. validates the tag: exact `vX.Y.Z` shape, no leading zeros, a version
     equal to `package.json`, and a tagged commit that is an ancestor of
     `origin/main` (the full-history checkout provides `origin/main`);
  2. runs the same gate as CI (`npm ci` + `npm run check`);
  3. creates a normal (non-draft, non-prerelease) GitHub release with
     `gh release create --verify-tag --generate-notes`, prepending an
     install pointer that links to the tag-pinned README.
- GitHub automatically attaches **Source code (zip and tar.gz)** archives of
  the repository at the tag to every release. The workflow adds no binaries
  and publishes nothing to npm.
- The workflow is guarded to the public repository only (`github.server_url`
  and `github.repository` checks) and to pushes that created the tag
  (`github.event.created`); a release that already exists is left unchanged,
  so rerunning a failed publish step is safe.
- The publish job needs no custom Actions secret or personal access token
  and never publishes to npm: it authenticates with the built-in
  `GITHUB_TOKEN` (`contents: write`). The validation job does need npm
  registry access for `npm ci`; everything else runs with `contents: read`.
- The mirror's own authentication to GitHub is separate from these workflow
  permissions. If the mirror authenticates with a fine-grained GitHub
  personal access token, the official [Forgejo push mirror
  documentation](https://forgejo.org/docs/latest/user/repo-mirror/) requires
  **Contents** and **Workflows** permissions on the repository (write for
  pushing) because it contains Actions workflows.

## Maintainer workflow

1. **Bump the version** in the working tree, updating `package.json` and
   `package-lock.json` together (the package test asserts they stay
   coherent):

   ```sh
   npm version 1.2.3 --no-git-tag-version
   ```

   `--no-git-tag-version` is required: the tag is created later, locally on
   the release commit, and pushed to `origin` — the mirror then carries it
   to GitHub.

2. **Check and land on `main`** through the normal review process. Run the
   gate, commit the version change — the `package.json` and
   `package-lock.json` updates, e.g. `chore(release): 1.2.3` — and land it
   on `main` as you normally do (branch and pull request or direct push):

   ```sh
   npm run check
   git add package.json package-lock.json
   git commit -m "chore(release): 1.2.3"
   ```

3. **Wait for the mirror**, then tag the commit on public `main` that
   contains the workflow and the matching version. First confirm the
   intended commit has arrived on the public `main` with a read-only query:

   ```sh
   git ls-remote https://github.com/Celtic-Bytes/gpt-use-plugin.git refs/heads/main
   ```

   The output is the mirrored `main` tip. If it is the intended commit, tag
   that SHA. If the mirror has moved past it, the intended commit still
   qualifies as long as it is an ancestor of the mirrored tip (check locally
   with `git merge-base --is-ancestor <intended-commit> <mirrored-tip>`
   after fetching). Then verify the tag is new with a read-only query (empty
   output means it does not exist yet):

   ```sh
   git ls-remote https://github.com/Celtic-Bytes/gpt-use-plugin.git refs/tags/v1.2.3
   ```

4. **Create the annotated tag and push it, one tag at a time**:

   ```sh
   git tag -a v1.2.3 -m "v1.2.3" <commit-on-main>
   git push origin v1.2.3
   ```

   Pushing more than three tags at once suppresses the tag `push` events, so
   the workflow would not run; push tags one by one.

5. **Verify on GitHub**: the `Release` workflow (validate + publish) is
   green in GitHub Actions, and the release page shows the release with the
   **Source code (zip / tar.gz)** archives. Install from the archive using
   the [README → Install](../README.md#install) steps.

## If something goes wrong

- A failed job can be rerun from GitHub Actions. The publish step is
  idempotent — an existing release is left unchanged — so reruns never
  duplicate or overwrite a release.
- **Never move a published public tag.** If a tag was invalid (wrong shape,
  version mismatch, commit not on `main`), publish a corrected **new**
  version instead.
- Historical tags are not backfilled: a tag whose commit does not contain
  `.github/workflows/release.yml` creates no release, and tags pushed before
  the mirror or the workflow existed are not processed retroactively.
- The mirror and GitHub Actions must be enabled on the public repository;
  if the tag never arrives on GitHub, nothing is published. Check with the
  read-only `git ls-remote` query from step 3.

## Sources

Primary sources consulted when designing this workflow:

- [Workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)
  — `on.push.tags` filters match tag names, not branch membership.
- [Push events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#push)
  — tag events are suppressed when more than three tags are pushed at once.
- [`gh release create`](https://cli.github.com/manual/gh_release_create) —
  `--verify-tag` refuses to create a release for a missing tag,
  `--generate-notes` builds notes from the associated pull requests, and
  `--notes` is prepended to the generated notes.
- [Secure use of GitHub Actions](https://docs.github.com/en/actions/reference/security/secure-use)
  — least-privilege permissions and pinning actions to full commit SHAs.
- [Authenticating with the `GITHUB_TOKEN`](https://docs.github.com/en/actions/tutorials/authenticate-with-github_token).
- [About releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)
  — GitHub automatically creates the Source code zip and tarball archives of
  the repository at the tag.
- [Automatically generated release notes](https://docs.github.com/en/repositories/releasing-projects-on-github/automatically-generated-release-notes).
- [Forgejo push mirrors](https://forgejo.org/docs/latest/user/repo-mirror/).
- [OpenCode CLI plugins](https://opencode.ai/docs/cli/plugins) — the plugin
  is installed from a local folder, so no build artifact is needed.
