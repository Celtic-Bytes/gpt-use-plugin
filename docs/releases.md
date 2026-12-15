# Publishing a release

How maintainers publish a GitHub release for `opencode-openai-use`. The
release is what users install from, through the options documented in the
[README](../README.md#install): the recommended tag-pinned Git package, and
the manual **Source code** archive or clone alternatives.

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

   When preparing the release, also check that the version-pinned install
   and uninstall examples in the [README](../README.md) match the new
   version.

2. **Check and land on `main`** through the normal review process. Run the
   gate, commit the version change — the `package.json` and
   `package-lock.json` updates together with the version-pinned
   [README](../README.md) examples checked in step 1, e.g.
   `chore(release): 1.2.3` — and land it on `main` as you normally do
   (branch and pull request or direct push):

   ```sh
   npm run check
   git add package.json package-lock.json README.md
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

6. **Offer the landing page review (opt-in)** — grounded on step 5: only
   after the `Release` workflow run succeeded and the exact public GitHub
   release with both **Source code** archives is verified:

   - Ask the maintainer whether the project landing page should be reviewed
     and updated for this release.
   - If the answer is no or unknown, skip the review or report it as
     **pending**, and do not open any site checkout.
   - If the answer is yes, ask for the location of the landing page
     repository checkout for this release — and the target page or route if
     it is not clear — unless one has already been provided for the current
     release. Never guess, search for, or reuse a location from a prior
     release: it is requested fresh for each release, and this repository
     stores nothing about that other repository — no identity, URLs, paths,
     remotes, or other identifying details, and no integration or
     automation. If it cannot be provided for this release, stop and report
     the review as **pending**.
   - Work **only in the provided site checkout**:
     1. Follow that repository's own instructions for making changes.
     2. Review the page for material that no longer matches the release:
        compare the new tag with the previous public release (when one is
        available) and check the tagged README, the release notes, and the
        published downloads against the page's wording and versions, its
        described behavior and data, install/configuration/compatibility
        notes, screenshots and other assets, version and download links,
        and other pertinent references.
     3. Replace assets only with accurate ones that match the release, and
        report any missing asset instead of inventing one.
     4. Change only the stale material on that page and its necessary
        assets; update version-pinned links to the exact verified published
        archives — the actual **Source code** files of the release page,
        not assumed binaries or invented names.
     5. Verify all affected links resolve and run the relevant site checks
        of that repository.
     6. Report the outcome: what changed, any remaining or unverified
        issues, and explicitly say when nothing needs changing.
   - Do not commit, push, or deploy the site checkout as part of this
     procedure; leave its changes in its working tree for its own
     maintainer.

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
