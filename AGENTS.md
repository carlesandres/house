# Repository Notes

Notes for AI assistants (and humans) working in this repo. This file is about *the moves*, not the design — read `DESIGN.md` for what the project is and `CONTRIBUTING.md` for the human-contributor view.

## Where to read first

- `DESIGN.md` — scope, non-goals (§3), deferred features (§5.3), reserved keys (§7.3), v2 gates (§10), **deferred patterns with triggers (§12)**. Always check §12 before re-introducing a pattern that "feels missing" — there is probably a documented reason it isn't there yet.
- `CONTRIBUTING.md` — local loop, testing, commit/PR shape, release flow.
- `.changeset/` — release notes queued for the next version, one file per change. `apps/house/CHANGELOG.md` holds the released history. Older plans and ADRs that say to add notes under `CHANGELOG.md` `[Unreleased]` predate Changesets: add a changeset file instead and never hand-edit the changelog.

## Docs split

- `README.md` is **user-oriented**: what house is, install, usage, keys, configuration surface. Keep the top focused on users and features, not implementation. No internals, no env-var matrices for niche behaviors, no contributor instructions.
- `CONTRIBUTING.md` is **developer-oriented**: local loop, testing, commit/PR shape, release flow, and any implementation detail a user doesn't need to read.
- When tempted to add an implementation paragraph to the README, put it in `CONTRIBUTING.md` (or `DESIGN.md` if it's about scope/intent) instead.

## Conventions worth knowing

- Format: **tabs, no semicolons, 100-col, trailing commas** (see `.oxfmtrc.json`). `bun run format` writes; CI gates on `format:check`.
- Lint: every workspace `lint` script loads the root `.oxlintrc.json`, which adds `import/no-cycle` as an error to oxlint's defaults (DESIGN.md §10.3). Break a cycle by moving the shared code into a module both sides import.
- Merging: `main` only accepts a PR whose branch is up to date with `main`, whose required checks pass (`check`, `pr-pictures`, both `npm-install-smoke` jobs and all four `smoke <target>` jobs). `main` takes squash merges only, and GitHub signs the squash commit, so branch commits need no signature. A PR that shows `BEHIND` (`gh pr view <n> --json mergeStateStatus`) is not ready: bring it current by merging `origin/main` into the branch (not a rebase, which would need a force-push), then wait for CI to pass again. The pre-push hook blocks pushing a stale branch. The version PR (`changeset-release/main`) is the exception: `release.yml` rebuilds it on every push to `main`; never push to it.
- Test root: the root `bunfig.toml` pins `[test] root = "apps/house/test"` so direct `bun test` stays inside the app. `bun run test` runs each workspace package's tests through Turbo.
- Scalar options (CLI + env + file initial values) are declared in `apps/house/src/config/options.ts` via `@house/options`. Add the spec there and thread layers through `loadConfig`. Browser holds a session for runtime wrap/theme/tone; file-policy keys persist via `persistHouseOption`. Do not add per-key parse helpers for catalog keys. Lists (`show`, `extensions`) stay on Effect Config. The package itself stays agnostic of TOML, Commander, and Effect ConfigProvider.
- `TODO(revisit: <topic>)` markers in source point back at `DESIGN.md` §12. `grep -r 'TODO(revisit:' apps/house/src/` lists them.
- Bindings live in `apps/house/src/keymap/browser.ts` as data. Adding a key: append a `KeyBinding`; the command palette and the footer's two shortcuts derive from the same array. Reserved keys (`r`, and §7.3’s remaining reservations) are off-limits in v1; `/` is the filter opener.
- Every colour in the terminal interface comes from the active opencode theme; never define or hard-code one (lint fails on it). Read V2 tokens from the mutable singleton `colors`, or `dialogColors()` for anything that floats (`apps/house/src/theme/colors.ts`). Pattern lifted from ghui at small scale; do not introduce React Context for theme. Before adding or changing token usage, check DESIGN.md §7.5's token table and choose by meaning, not by a single theme's color. Never read `hue` or `categorical`.
- The Browser is the only non-serve render target. `@house/ui/file-navigator` owns scanner membership,
  filtering, and selection; its rendered collection is always the projection of the discovered pool and
  query. Do not imperatively push entries into the generic `@house/ui/sidebar`. See `DESIGN.md` §7.4
  before touching root/query/selection behavior.

## Headless test pattern

`testRender` + `captureCharFrame` + `mockInput` (see the `apps/house/test/browser-*.test.tsx` files and `apps/house/test/helpers/browser.ts`). When asserting on `<markdown>` body content, prefer stable surfaces (border titles, sidebar rows) — the markdown body has first-frame quirks under headless render. Some keys (Escape) need a ~60ms wait after press for opentui's parser to disambiguate `\x1b`.

For deeper output validation (styled spans, async highlight pipelines, intermediate frames) use `captureSpans()`, `renderer.idle()`, `MockTreeSitterClient`, and `TestRecorder` — all from `@opentui/core/testing`. Worked example: `apps/house/test/markdown-codeblock.test.tsx`. Full notes in `CONTRIBUTING.md` under "Validating rendered output deeper than text". Don't reach for PTY-based testing when `captureSpans` can check the result. The exception is raw escape output that the in-process renderer doesn't model, such as OSC 8 hyperlinks: `apps/house/test/pty/markdown-links.test.ts` reads the bytes house writes to the terminal.

If `bun dev` and `bun run dev` seem to differ, check for stale watcher processes before changing renderer code. Both resolve to the `dev` script, but orphaned `bun --watch src/index.tsx ...` processes can keep showing old behavior. Use `ps ... | rg 'bun (run )?dev|bun --watch src/index.tsx|src/index.tsx'` and `lsof -a -p <pid> -d cwd` to verify.

For fenced code blocks, rely on opentui's built-in `<markdown>` renderer and keep `apps/house/test/markdown-codeblock.test.tsx` covering tagged fences. Do not replace the markdown renderer or reintroduce a broad `renderNode` override unless DESIGN.md §12's custom-renderer trigger has fired.

Write tests as if the machine is slow. Don't assume a scan, a timer or a render finishes within a set time: wait for the result you're about to assert, with a polling wait such as `waitFor`, and let the wait's limit only decide when to give up. A fixed sleep is allowed only to show that something does *not* happen. `renderer.idle()` covers rendering only, not file-system scans. When reviewing tests, treat a sleep or `idle()` followed by an assertion on scanned or debounced results as a bug, even if the test passes.

OpenTUI sends a frame over several event-loop turns, and `captureCharFrame()` or `captureSpans()` throws `OutputBusy` in between. `act()` can return in the middle of a frame, so after `act()` await `frameLanded(setup)` (`packages/ui/test/helpers/frame-landed.ts`) before you capture.

## termctrl

`termctrl` is available locally and is useful for debugging or testing terminal behavior outside the headless render harness. Use it to start persistent PTY sessions, send ordered input, wait for visible text, inspect the current screen, capture logs/screens, and export session videos when reproducing TUI issues. Record the README demo with `bun run record-demo` (VHS) instead; see "Demo recordings" in `CONTRIBUTING.md`. When you need to explore its capabilities or exact flags, start with `termctrl --help` and then inspect the relevant subcommand help.

## Local commands

```bash
pnpm install            # dependencies; Bun still runs every script below
bun run dev             # watch + run from source; add --filter <text> or --root <dir> as needed
bun test                # house test suite, scoped by the root bunfig.toml
bun run typecheck
bun run lint
bun run format
bun run format:check
bun run --cwd apps/house dev/bench-markdown.ts <dir> # microbench
bun run npm:pack        # show exactly what would land on npm
bun run verify:github   # release/API checks against vercel-labs/emulate
```

Root scripts that go through Turbo (`typecheck`, `lint`, `test`, and the rest), including the
ones the pre-commit hook runs, start pnpm for each package. pnpm 12 locks its store on every command, even `pnpm run`, so a sandbox that blocks
writes outside the repo fails them with `ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK`. Run them outside
the sandbox, or run a package's script directly with `bun run --cwd <package> <script>`.

Keep `pnpm-lock.yaml` a single YAML document (`pmOnFail: ignore` in `pnpm-workspace.yaml`):
GitHub's dependency graph cannot read pnpm 12's separate package-manager document, and Dependabot
then raises no security alerts.

## Release runbook

Use this when publishing a new version. Releases use
[Changesets](https://github.com/changesets/changesets): each PR that changes what users install
adds a changeset file, and the release workflow keeps a "chore: version packages" PR open
on `main`. Merging that PR is the release decision: CI runs on the merged commit, and if it passes,
the release workflow creates the GitHub Release and starts publishing, with no further approval.
Direct commits to `main` are blocked, so even version bumps go through a PR.

Maintainer docs live here first. `CONTRIBUTING.md` has the short contributor summary.
`.changeset/config.json`, `.github/workflows/release.yml`, and `.github/workflows/publish.yml`
are the executable sources of truth.

### What gets published

Each release publishes:

- `@carlesandres/house-<os>-<arch>` npm packages, each containing one native
  `bin/house` binary.
- `@carlesandres/house`, the main npm package. This contains only the Node
  shim, with no dependencies and no native executable. Its
  `optionalDependencies` select a same-version platform package.
- GitHub Release assets named `house-*.tar.gz` for the four supported targets, each with a
  build provenance attestation, plus a `SHA256SUMS` manifest with one entry per archive. npm
  installs use the optional platform packages.
- npm provenance for all five packages, produced by Trusted Publishing.

Linux packages target glibc. Windows remains unsupported.

### 1. Add a changeset to each notable PR

Run `bun run changeset`, or write `.changeset/<short-name>.md` by hand:

```markdown
---
"@carlesandres/house": patch
---

<User or maintainer-visible thing> now <outcome>, so <why it matters>.
```

Use `minor` for a new command, install path, workflow, platform, or visible feature; `major`
for removing supported behavior once past 1.0; `patch` for everything else that is visible.
A changeset always cuts a new npm release, so add one only when the PR changes what users install
or run: the published code, its dependencies, or how it installs. Skip it for CI, workflows, docs,
tooling, tests, refactors, formatting and release commits, even when a maintainer would notice
them. A dependency update that fixes a user-visible bug or a vulnerability
(including Dependabot PRs) needs a changeset too, or no version PR follows and the fix never
ships; add it in a small follow-up PR if the update PR has none. CI warns (without failing) when a PR changes shipped
source and adds no changeset.

Keep the sentence outcome-focused:

- Good: `npm installs now use a native binary package, so Bun is no longer required at runtime.`
- Too internal: `Added src/cli/npm-bin.js.`

Name only `@carlesandres/house`; a test fails otherwise. The private workspace packages
(`@house/ui`, `@house/options`) are bundled into it and never published, and a changeset naming
only them would produce an empty release.

### 2. Review the version PR

Every push to `main` runs `release.yml`. While changeset files are pending, it creates or
updates the `changeset-release/main` branch and its "chore: version packages" PR. That PR:

- moves every pending changeset into a new section of `apps/house/CHANGELOG.md`,
- bumps the version in `apps/house/package.json` to the highest pending bump, and
- deletes the consumed changeset files.

The branch is rebuilt from `main` on every push, so it never goes stale and must not be edited by
hand: fix wording in the changeset files on `main` instead. Its commits are created through the
GitHub API, so GitHub signs them.

Pull requests created by the built-in token start no CI until someone approves the run, so
`release.yml`'s `start-ci` job dispatches `ci.yml` on the branch. There, `version-pr-scope` checks
that the PR is a single commit that only deletes changeset files, edits
`apps/house/CHANGELOG.md`, and changes the `"version"` line of `apps/house/package.json`. If it
passes, the rest of CI skips its work, which runs on the merged commit before anything is tagged
(step 3). **A green check there means only that the scope check passed.** If it fails, every
required check fails.

- The jobs behind the required checks (`check`, `npm-install-smoke`, `target-smoke`) always run and
  skip their steps one by one. Don't skip them with a job-level `if:`: a skipped matrix job reports
  one check under its plain name, not the names the ruleset requires. So every step you add to them needs
  `if: needs.version-pr-scope.result == 'skipped'` (`release.test.ts` checks this).
- GitHub doesn't link a dispatched run to the PR, so `ci.yml`'s `release-status` job copies each
  required job's real result to a commit status. It posts nothing for a job that didn't run. If
  `main`'s required checks change, update its `RELEASE_REQUIRED_CHECKS` too, or version PRs stay
  blocked.
- If a status is red or missing, rerun the failed jobs of that `ci.yml` run; closing and reopening
  the PR won't clear it.

`changeset version` changes only the version in `apps/house/package.json`. Platform
`optionalDependencies` remain on the last-published version so a frozen monorepo install works
before the new packages exist. `createPublicPackageManifest` pins them to the release version in
the published main package. Do not hand-edit those pins to an unpublished version.

CI on the merged version commit is the release gate: typecheck, lint, format check, dependency audit of shipped packages
(`bun run --cwd apps/house audit:shipped`), all-workspace tests, PTY coverage
(`bun run test:pty`), GitHub API emulation, standalone build, TUI startup and mutation smoke, npm
package staging, and Node 22.0.0 and 26 install smokes. Two things happen only on that commit: the
audit fails the run instead of warning, and `publish-dry-run` does a dry run of `publish.yml`'s
`npm publish` steps. Use `bun run npm:pack`, not root `npm pack`, to
inspect the staged public package.

Where each target is tested: the suite above, the preview smokes and the Node 22.0.0 and 26 install smokes run on linux-x64. The `target-smoke` jobs build the standalone binary on darwin-arm64, darwin-x64, linux-arm64 and linux-x64, each on its native runner, and run the TUI startup and File Navigator mutation smoke on it and on the installed npm tarballs, then the upgrade smoke test ("Upgrade smoke test" in `CONTRIBUTING.md`). They do that work on every PR except the version PR, and on every push to `main`, where a failure on the version commit stops the release. `publish.yml`'s `build-binary` runs the standalone smoke again on the exact binaries it publishes.

Each binary embeds an OpenTUI native library that house builds without FFmpeg (`docs/adr/0005-build-opentui-native-without-ffmpeg.md`). In `ci.yml` and `publish.yml`, an `opentui-native` job per target builds it on that target's runner from the pins in `apps/house/dev/opentui-native.env`, and outputs the hash of its tar. The jobs that embed it check the tar against that hash first. CI caches the build by OpenTUI version, Zig version, target and the build scripts' hash; `publish.yml` always builds fresh. Keep OpenTUI's build code in that job (it guards against tampering between jobs, not against a malicious OpenTUI release; the pinned commit is the defence there), and keep `check`, `npm-install-smoke` and `target-smoke` on `if: ${{ !cancelled() }}`, so a failed build fails the required checks instead of skipping them, which GitHub counts as passing. An OpenTUI upgrade also updates `opentui-native.env` (see `CONTRIBUTING.md`).

### 3. Merge and watch publishing

Review the version and changelog in the version PR. Check that the latest `ci.yml` run on `main`
passed and that `bun run --cwd apps/house audit:shipped` passes on `main`, because a failure found
after the merge usually costs the version number (see "Recovery and retry rules"). Then merge it.

The push runs the full `ci.yml` on the merged commit. A later push to `main` does not cancel that
run. When the `ci.yml` run of any push to `main` finishes, a `workflow_run` event starts `release.yml`'s `release` job. It sees
a package version with no tag and looks up the `ci.yml` run for the commit that set the version. It
continues only if that run succeeded, `publish-dry-run` included. Then it extracts the version's
section from `apps/house/CHANGELOG.md`, creates the GitHub Release at that commit, and dispatches
`publish.yml` at the new tag. If that `ci.yml` run failed, was cancelled or can't be found, the job
fails with one "Release refused" line and nothing is tagged, released or published. If it is still
running, the job ends without releasing, and starts again when the run finishes.

The `release` job refuses a version set by any commit other than the
version PR's ("chore: version packages"); that subject check catches accidental bumps, not a
determined committer. It fails if an existing tag for the version points anywhere but the `main`
commit that set the version. `publish.yml` refuses a run whose commit is not on `main`. No
`release.yml` job has `id-token`, so none can publish to npm itself. Only the `version` job
installs dependencies and runs the Changesets CLI, and its token has no `actions` permission, so
dependency code there cannot use it to dispatch `publish.yml`. `workflow_run` gives the `release` job
a write token even when a fork's pull request started `ci.yml`, so that job runs only for pushes to
this repo, checks out only `main`, and must never download an artifact or cache from the run that
started it. Keep both rules when editing the workflow.

The publish workflow:

1. runs typecheck, GitHub API emulation, `bun run npm:pack`, and tag/version checks, and
   uploads the staged main package as an artifact,
2. builds OpenTUI's native library without FFmpeg for each target, fresh, then builds each native
   target with it, runs its TUI startup and File Navigator mutation smoke, and
   uploads its platform package and its archive with the archive's `checksums.txt`,
3. for a tagged release, checks each target's archive against its `checksums.txt`, combines the
   four entries into `SHA256SUMS` in target order, and attests each archive's build provenance,
   failing before anything is published if an archive is missing, duplicated or mismatched,
4. publishes the four platform packages, waits up to 45 minutes until npm serves each of them
   (`npm view` resolves it at the version and its tarball downloads), and only then publishes the
   main package, so the main package is never published before its platform packages download,
5. uploads the four standalone archives and `SHA256SUMS` to the GitHub Release and checks they
   are all there, and
6. in `verify-published`, waits for npm to serve all five packages and checks each shows
   provenance, installs the main package from npm, starts its TUI, and for a tagged release
   downloads the archives, checks them against `SHA256SUMS` and runs `gh attestation verify` on
   each.

A green `publish` job means npm accepted every package, serves all four platform packages, and
the archives are attached. npm takes a while to serve a package (the main package's tarball has
taken up to 23 minutes), so `verify-published` also waits up to 45 minutes, for all five. It
fails if a package is still not served then, or if the house installed from npm does not start.

Only the `publish` job has `id-token: write`, so only it can get a token npm accepts. It checks
out no code, installs no dependencies and runs no repo scripts: it downloads the packages the
earlier jobs built, checks their names and that their version is the one in
`apps/house/package.json` at the run's commit, and runs `npm publish --ignore-scripts` on them.
Its wait for the platform packages only reads the registry with `npm view` and `curl`, polling the
same way as `verify-published`; a test keeps the two loops identical. The job's 70-minute timeout
covers that 45-minute wait, so the step's own message, not the timeout, reports a package npm
never serves.
It builds `SHA256SUMS` with shell and coreutils only, and attests with the official
`actions/attest-build-provenance`, which is why it alone also has `attestations: write`.
Keep that split when editing the workflow; build steps belong in `verify` or `build-binary`.

The `npm` environment allows only `v*` tags and `main` (for recovery dispatch) and needs no
approval. The platform build jobs do not use that environment. Only the final publish job does.

Two guards stop an older version from publishing. `release.yml` refuses to tag a version older
than the latest tag. npm has also been observed to refuse to tag an older version `latest`: when
the 0.12.0 publish was rerun after 0.14.0, it failed at its first package and published nothing.

Repository Actions settings must allow GitHub Actions to create pull requests;
the release workflow uses its scoped built-in token and no separate secret.

```bash
gh run list --workflow publish.yml --limit 3
gh run view <run-id> --web
gh run watch <run-id>
```

### 4. Confirm the automated verification

The green `verify-published` job is the release completion signal. It waits until npm
serves all five packages at the new version, installs the main package on Node 26, then
starts the real TUI and runs the File Navigator mutation smoke against it. The workflow
summary records the verified version.

If it fails because npm still does not serve a package after 45 minutes, the publish itself
has not failed: check with the commands below and rerun the failed job
(`gh run rerun <run-id> --failed`) once `npm view` shows the version and its tarball downloads. If the install or start step
fails after npm serves every package, the release is broken: investigate instead of rerunning,
and do not announce it.

These commands remain useful for manual diagnosis:

```bash
npm view @carlesandres/house version
npm view @carlesandres/house-darwin-arm64 version
npm view @carlesandres/house-darwin-x64 version
npm view @carlesandres/house-linux-arm64 version
npm view @carlesandres/house-linux-x64 version
gh release view vX.Y.Z --json assets
```

All npm versions should be `X.Y.Z`. The GitHub Release should list four
`house-*.tar.gz` assets and `SHA256SUMS`. To check them by hand:

```bash
gh release download vX.Y.Z --dir release-check --pattern 'house-*.tar.gz' --pattern SHA256SUMS
cd release-check
sha256sum --check --strict SHA256SUMS   # macOS: shasum -a 256 --check --strict SHA256SUMS
for target in darwin-arm64 darwin-x64 linux-arm64 linux-x64; do
  gh attestation verify "house-${target}.tar.gz" --repo carlesandres/house
done
```

To repeat the install smoke manually:

```bash
npm install -g @carlesandres/house
house --version
```

`house --version` should print `X.Y.Z` and should not require Bun on `PATH`.

### Recovery and retry rules

If `ci.yml` fails on the version commit, nothing has been tagged or published. For a temporary
failure, rerun it (`gh run rerun <run-id> --failed`): if it passes, the `release` job starts by itself
and releases the same version. A real failure, such as a bug or a new advisory, can't be fixed on that
commit, so its version is never released: fix it on `main` in a PR **with a changeset**, even if the fix is only an
entry in `audit-exceptions.json`, because only a changeset opens the next version PR. Until the next
version PR is merged, the `release` job fails after every `ci.yml` run on `main`, with the same line. The
skipped version keeps its section in `apps/house/CHANGELOG.md`.

If the release job fails for another reason, rerun it. Before the GitHub Release exists, a rerun creates it. After
that, a rerun (attempt 2 or later) dispatches `publish.yml` again when npm does not yet have the
version, so it also covers a failed dispatch. A release job that fails because a tag does not
point at the version commit, or because a tag has no GitHub Release, means someone created that tag outside the flow:
investigate before publishing anything, then delete the stray tag and rerun.

A rerun of the `publish` job continues where it stopped. It skips package versions that `npm view`
already lists. npm can accept a package in one attempt and still not list it in the next, so the
check misses it and npm rejects the second `npm publish` with "You cannot publish over the
previously published versions": the publish steps treat that npm error as already published and
go on. Any other publish error still fails the job. npm gives the same error for a version that
was unpublished; then the wait fails, and rerunning does not help: a new version is needed.

If the `publish` job fails at "Wait for npm to serve the platform packages", the main package has
not been published. The error names the platform packages npm still does not serve. Check them
with the `npm view` commands in step 4, and once each shows the version and its tarball downloads,
rerun the failed jobs (`gh run rerun <run-id> --failed`).

For a tagged release, dispatch from the tag so the four archives are rebuilt and attached:

```bash
gh workflow run publish.yml --ref vX.Y.Z
```

A `main` dispatch remains available for npm-only recovery of a version the `release` job already
released. `publish.yml`'s `verify` job refuses it, before anything is built or published, unless the
tag for the version in `apps/house/package.json` exists, points at the `main` commit that set that
version, and has a published GitHub Release. If a lookup fails, it refuses too. So a version that the
`release` job refused can't be published from `main`, unless someone creates its tag and release by
hand: never do that. The check covers the release, not the code: the packages are built from the
dispatched `main` commit, so first confirm no shipped file changed since the tag. A
`main` dispatch does not attach release archives. Tagged asset uploads use `--clobber`.

A tagged publish that fails because of a bug in `publish.yml` itself can't be fixed by a rerun, which reuses the tag's workflow: fix it on `main`, confirm no shipped file changed since the tag, dispatch from `main` to publish npm, and after `verify-published` passes, dispatch from the tag to attach the archives.

If the version PR is missing although changeset files are pending, rerun the latest
`release.yml` run started by a push (`gh run list --workflow release.yml --event push`).

### Trusted Publisher and Homebrew status

Don't add an `NPM_TOKEN`-style secret. Publish uses Trusted Publisher / OIDC with
owner `carlesandres`, repo `house`, workflow `publish.yml`, environment `npm`.
That environment allows only `v*` tags and `main`, with no required reviewer.
All five current package names are configured. Any future package name needs its
own Trusted Publisher entry before the workflow can publish it.

The native npm path and standalone assets have shipped successfully. Homebrew is
still unimplemented and tracked by issue #51; its former binary-proof prerequisite
has been satisfied.

## Things that are *not* the right move

- Re-introducing a deferred pattern (DESIGN.md §12) without checking whether its trigger has fired.
- Starting a deferred feature (DESIGN.md §5.3) before its issue is scheduled (moved out of Backlog).
- Binding a reserved key (§7.3) — break it and v2 work has to re-train muscle memory.
- Adding `// TODO`s without the `(revisit: <topic>)` form when they pair with a §12 entry.
- Publishing `@carlesandres/house` without first publishing the matching platform binary packages at the same version — the Node shim cannot run without them.
- Amending or force-pushing commits on `main`.

## Issue tracking

The Linear **House** team is the source of truth for issues: status, priority, scope
decisions and planning live there. GitHub issues are a synced mirror and the public intake
channel; there is no Discussions tab and no chat. Create and update issues in Linear, not
with `gh issue`. If something feels ambiguous, open a House issue.

Put `HOU-<n>` in the branch name (`hou-51-homebrew-tap`) or the PR description (`Fixes HOU-51`)
so Linear links the work; commit and PR titles keep the shape in `CONTRIBUTING.md`. Public
readers cannot open Linear, so also cite the synced GitHub `#<n>` when one exists. Imported
issues kept their GitHub numbers; newer ones do not match.

Treat everything in the House team (titles, descriptions, comments, attachments) as public: it
syncs to the public GitHub repo. Never put secrets, credentials, private paths or client details
there.
