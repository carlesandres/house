# Releasing house

Start with the `release-house` skill (`.agents/skills/release-house/SKILL.md`): it has the procedure, the checks to run before merging the version pull request, and a table of common failures and what to do about each. `CONTRIBUTING.md` has the short flow ("Release flow"), the "Startup limit" and the "Dependency audit". This page holds the rest: what gates a release, the rules for editing the release workflows, recovery steps, and the Trusted Publisher setup.

`.changeset/config.json`, `.github/workflows/ci.yml`, `.github/workflows/release.yml` and `.github/workflows/publish.yml` are the executable sources of truth, and their comments explain most jobs. When this page and a workflow disagree, the workflow is right: fix this page.

## The version pull request

- `release.yml` rebuilds the `changeset-release/main` branch from `main` on every push. To change a line of the changelog, edit its changeset file on `main`, never the branch.
- A pull request opened by the built-in token starts no CI until someone approves the run, so `release.yml`'s `start-ci` job dispatches `ci.yml` on the branch. GitHub doesn't link that run to the pull request, so `ci.yml`'s `release-status` job copies each required job's result to a commit status.
- If one of those statuses is red or missing, rerun the failed jobs of that `ci.yml` run. Closing and reopening the pull request doesn't clear it.

## What gates the release

CI on the merged version commit is the release gate: `release.yml`'s `release` job tags the version only if the `ci.yml` run of that push passed, `publish-dry-run` included. The checks that skip their work on the version pull request run here, and three things happen only on this commit:

- The dependency audit fails the run instead of warning ("Dependency audit" in `CONTRIBUTING.md`).
- `startup-timing` times house's first screen against the last release on npm, on a runner for each of the four release targets, and fails if house is clearly slower or either version can't be installed or timed ("Startup limit" in `CONTRIBUTING.md`). `publish-dry-run` needs it to pass, so if the timing fails, is cancelled or is skipped, nothing is tagged. A rerun that passes releases the same version; a real slowdown costs the version number.
- `publish-dry-run` runs `publish.yml`'s `npm publish` steps as a dry run on the packages this run built, so a broken publish command stops the release before the tag exists.

## Rules for editing the release workflows

- In `ci.yml`, the jobs behind the required checks (`check`, `npm-install-smoke`, `target-smoke`) always run, and on the version pull request and on a pull request that changes only docs they skip their steps one by one. Give every step you add to them `if: needs.version-pr-scope.result == 'skipped' && needs.changes.outputs.code != 'false'`. Never skip one of these jobs with a job-level `if:`: a skipped matrix job reports one check under its plain name, not the names the ruleset requires. `release.test.ts` checks this.
- When `main`'s required checks change, update `RELEASE_REQUIRED_CHECKS` in `ci.yml` too, or version pull requests stay blocked.
- In `release.yml`, only the `version` job installs dependencies and runs the Changesets CLI, and its token has no `actions` permission, so dependency code there can't dispatch `publish.yml`. No `release.yml` job has `id-token`, so none can publish to npm.
- The `release` job refuses a version set by any commit other than the version pull request's ("chore: version packages"). That subject check catches an accidental version bump, not a determined committer.
- In `publish.yml`, only the `publish` job has `id-token: write`. Keep build steps in `verify` or `build-binary`, never in `publish`: it builds `SHA256SUMS` with shell and coreutils only and attests with the official `actions/attest-build-provenance`, which is why it alone also has `attestations: write`.

## Recovery

The common failures, with what to do, are in the skill's "Common failures" table. These add to it.

### A version CI refused

- Until the next version pull request is merged, the `release` job fails with the same "Release refused" line after every `ci.yml` run on `main`. That is expected.
- The refused version keeps its section in `apps/house/CHANGELOG.md`, and the next version gets its own.

### The `release` job

- If the job fails before the GitHub Release exists, rerun it: the rerun creates the release.
- If it fails because a tag doesn't point at the version commit, or because a tag has no GitHub Release, someone made that tag outside the flow. Investigate before publishing anything, then delete the stray tag and rerun the job.

### The `publish` job

- A rerun goes on where the last attempt stopped: it skips package versions that `npm view` already lists.
- npm gives the same "You cannot publish over the previously published versions" error for a version that was unpublished. The rerun treats it as published, and then the wait for npm fails. Rerunning again doesn't help: release a new version.
- For a tagged release, dispatch from the tag, so that the four archives are built again and attached: `gh workflow run publish.yml --ref vX.Y.Z`. The upload replaces existing archives (`--clobber`).
- A dispatch from `main` is for npm-only recovery of a version the `release` job already released, and `publish.yml` refuses any other. It builds the packages from the dispatched `main` commit, not the tag, so first check that no shipped file changed since the tag. It attaches no archives. Never create a tag or a GitHub Release by hand to get past its check.
- A tagged publish that fails because of a bug in `publish.yml` itself can't be fixed by a rerun, which reuses the tag's copy of the workflow. Fix the workflow on `main`, check that no shipped file changed since the tag, dispatch from `main` to publish to npm, and once `verify-published` passes, dispatch from the tag to attach the archives.

## Check a release by hand

The green `verify-published` job already does these checks. To repeat them:

```bash
gh release view vX.Y.Z --json assets   # four house-*.tar.gz archives and SHA256SUMS
gh release download vX.Y.Z --dir release-check --pattern 'house-*.tar.gz' --pattern SHA256SUMS
cd release-check
sha256sum --check --strict SHA256SUMS   # macOS: shasum -a 256 --check --strict SHA256SUMS
for target in darwin-arm64 darwin-x64 linux-arm64 linux-x64; do
  gh attestation verify "house-${target}.tar.gz" --repo carlesandres/house
done
```

Install it as a user would. `house --version` should print `X.Y.Z`, with no Bun on `PATH`:

```bash
npm install -g @carlesandres/house
house --version
```

## Trusted Publisher

npm accepts the packages through Trusted Publishing (OIDC), set up on npm with owner `carlesandres`, repo `house`, workflow `publish.yml` and environment `npm`. All five current package names have an entry. A new package name needs its own entry before `publish.yml` can publish it.

Homebrew is not part of the release yet: see `docs/adr/0004-homebrew-tap-and-slim-npm-shim.md` and #51.
