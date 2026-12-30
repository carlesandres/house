# Working on house

## Read before you change

- Behaviour or features: `DESIGN.md`. §3 lists non-goals, §5.3 deferred features, §7.3 reserved keys, and §12 deferred patterns with the trigger that brings each back.
- Files, selection, filter or reader: `DESIGN.md` §7.4 invariants, and `CONTEXT.md` for the terms.
- Commands, tests, keys, themes, demo recordings and PR shape: the matching section of `CONTRIBUTING.md`.
- Releases, including a failed one: the `release-house` skill, then `docs/releasing.md`.

## Rules

- Tell the user about events and state with a Notice (`apps/house/src/notice.ts`), never inside the reader pane (DESIGN.md Invariant 8).
- Declare options that hold a single value in `apps/house/src/config/options.ts`, with no parser of their own. The lists (`show`, `extensions`) stay on Effect Config.
- Write tests as if the machine is slow: poll for the result you're about to assert. A fixed sleep may only show that something does not happen, and `renderer.idle()` doesn't wait for file scans.
- `README.md` is for users. Implementation detail goes in `CONTRIBUTING.md`, scope and intent in `DESIGN.md`.
- Pair a `TODO(revisit: <topic>)` comment with its `DESIGN.md` §12 entry.

## Pull requests

- Add a changeset when the PR changes what users install or run, including a dependency update that fixes a vulnerability or a bug users see. Skip it for CI, docs, tests and refactors.
- A PR that changes app code needs before and after pictures, or a `No visual change: <reason>` line.
- If the PR is `BEHIND`, merge `origin/main` into the branch; don't rebase.
- Never push to `changeset-release/main`: a workflow rebuilds it.
- Never stack PRs: branch from `main` and target `main`. If work depends on an open PR, add it to that PR or wait for it to merge.

## Issues

- Linear's House team is the source of truth; GitHub issues are a synced mirror. Never use `gh issue` to create or edit one.
- Everything in House issues is public: no secrets, private paths or client details.
- Put `HOU-<n>` in the branch name or `Fixes HOU-<n>` in the PR description.

## Sandbox

- pnpm locks its store even for `pnpm run`, so Turbo scripts and the pre-commit hook fail with `ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK` when writes outside the repo are blocked. Run a package's script directly with `bun run --cwd <package> <script>`.
