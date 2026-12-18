---
name: release-house
description: >
  Release @carlesandres/house (changesets, version PR, GitHub release, npm
  publish). Use when the user asks to release house, cut a version, ship a
  patch/minor/major, publish to npm, or runs /release-house.
---

# Release house

Ship a stable version of `@carlesandres/house` and its platform binary packages.

## Goal

A published version on npm matching a GitHub release tag `vX.Y.Z`, with all four
platform packages at the same version.

## Hard rules

- Release notes come from `.changeset/*.md` files; never edit
  `apps/house/CHANGELOG.md` or the version in `apps/house/package.json` by hand.
- Merging the "chore: version packages" PR starts the release: the release workflow creates the GitHub Release and dispatches publishing, which needs no further approval, so that merge is the release decision. Merge it only when the user asks.
- Never push to or edit the `changeset-release/main` branch; the workflow
  rebuilds it from `main` on every push.
- Repository Actions settings must allow GitHub Actions to create pull requests.
- Do not amend or force-push `main`.
- Do not invent `NPM_TOKEN` secrets (OIDC / Trusted Publisher only).
- Platform optionalDependencies in the monorepo may lag last-published versions
  so CI can install; the published main package pins them via
  `createPublicPackageManifest`. Do not "fix" CI by retargeting lockfile
  platform packages to an unpublished version.

## Procedure

### 1. Check the pending notes

```bash
git fetch origin main --tags
git ls-tree --name-only origin/main .changeset/
git log --first-parent --oneline "$(git tag --sort=-v:refname | head -1)..origin/main"
```

Every user- or maintainer-visible change since the latest tag should have a
changeset file, including dependency updates that fix a bug or vulnerability. If one is
missing, add it in a PR to `main` (see `AGENTS.md`,
"Add a changeset to each notable PR"). A `minor` changeset raises the release to
minor; the highest pending bump wins.

### 2. Find the version PR

```bash
gh pr list --head changeset-release/main --state open
```

If it is missing while changesets are pending, rerun the latest `release.yml`
run on `main`. Check its CI (all required statuses) and review the version and the new
`apps/house/CHANGELOG.md` section.

### 3. Merge

Merge only when the user asks. On that push to `main`, `release.yml` should:

1. Find the new version untagged.
2. Create the GitHub Release `vX.Y.Z` with that version's changelog section.
3. Dispatch `publish.yml` from the new tag.

### 4. Watch publish and verify

```bash
gh run list --workflow publish.yml --limit 3
gh run watch <id>
```

The `publish` job refuses a version older than npm's `latest`, checks the four release assets, publishes the four platform packages,
waits up to 45 minutes until npm serves each of them (it resolves and its tarball downloads),
and only then publishes the main package. The green `verify-published` job waits up to 45
minutes for npm to serve all five packages, then installs house from npm and starts its TUI.
For manual diagnosis:

```bash
npm view @carlesandres/house version
npm view @carlesandres/house-darwin-arm64 version
npm view @carlesandres/house-darwin-x64 version
npm view @carlesandres/house-linux-arm64 version
npm view @carlesandres/house-linux-x64 version
```

### 5. Report

Return:

- Version `vX.Y.Z`
- Version PR URL
- GitHub release URL
- Publish workflow URL + conclusion
- npm versions for main + four platform packages

## Common failures

| Symptom | Likely cause | What to do |
|--------|--------------|------------|
| CI `pnpm install` 404 on `@carlesandres/house-*-0.x.y` | Lockfile/package.json retargeted platform optionalDeps to unpublished version | Keep monorepo platform pins on last-published; public manifest pins to release version |
| Version PR has no CI | Built-in token did not emit a PR workflow | Rerun `release.yml` on `main`; it dispatches `ci.yml` |
| Version PR stays `BLOCKED` after CI passes | `RELEASE_REQUIRED_CHECKS` in `ci.yml` no longer matches `main`'s required checks | Fix the list in a PR to `main`; never edit the version PR |
| Release created but no publish run | Dispatch step failed | Rerun the failed `release.yml` job; it dispatches again while npm lacks the version |
| Release job: tag "points at …, not the X.Y.Z commit" or "exists without a GitHub Release" | Tag created outside the flow | Stop and report; do not publish from that tag |
| Version PR `check` fails in `version-pr-scope` | The version PR has more than one commit or touches more than release files | Stop and report; do not merge |
| Version PR `check` fails at "Audit shipped dependencies" | A dependency that ships in house has a high or critical advisory; `audit-exceptions.json` is invalid; pnpm's `auditConfig` is set; or the audit could not get or read pnpm's report | Read the annotations. For an advisory, update the dependency on `main` or add a reasoned, dated entry to `apps/house/dev/audit-exceptions.json` on `main`. Otherwise fix the exceptions file, the config, or the script on `main`, or rerun if the registry was down. Never edit the version PR |
| Version PR `check` fails in a `smoke <target>` job | The standalone binary or the installed npm package breaks on that platform | Read that job's log and fix on `main`; never edit the version PR |
| `publish` fails at "Require a version newer than npm's latest" | The run's version is older than npm's `latest` (a newer release was published first), or npm did not answer | If npm was down, rerun the failed jobs; otherwise stop and report, and do not rerun or dispatch again |
| Version PR `publish-dry-run` fails at "Require a version newer than npm's latest" | The version is not newer than npm's `latest`, or npm did not answer | If npm was down, rerun the job; otherwise stop and report |
| `publish` fails at "Publish npm binary packages" with `Cannot implicitly apply the "latest" tag` | A run from a tag that predates the check above, for a version below npm's `latest` (such as `v0.12.0`); npm refused it, so nothing was published | Expected; do not rerun. That version stays off npm |
| `publish` job cancelled before it started | A third publish run started while one published and one waited; GitHub keeps only one waiting | Rerun the cancelled run once the others finish |
| Publish job rejected by the `npm` environment | Run ref is not a `v*` tag or `main` | Dispatch from the release tag, or from `main` for npm-only recovery |
| Main package on npm without matching platform packages | Partial publish | Do not announce success; inspect publish job logs |
| `publish` fails at "Wait for npm to serve the platform packages" | npm accepted the platform packages but has not served them within 45 minutes; the main package is not published | Check the packages the error names with `npm view`; once each shows the version and its tarball downloads, rerun the failed jobs |
| A rerun's `publish` log says "npm already has … an earlier run published it" | npm accepted that package in an earlier attempt but did not list it yet, and rejected the second publish | Expected; the rerun goes on. Any other `npm publish` error fails the job |
| `verify-published` times out waiting for npm while `publish` is green | npm is slow to serve the new versions, not a failed publish | Rerun the failed job once `npm view` shows the version and its tarball downloads |
| `verify-published` install or start step fails after npm serves every package | The published package is broken | Do not announce; investigate before anything else |

## Out of scope

- Homebrew tap (planned in ADR 0004 and #51; not yet part of the release flow)
- Windows packages
- Changing Trusted Publisher / OIDC config unless the user asks
