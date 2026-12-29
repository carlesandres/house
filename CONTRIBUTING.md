# Contributing to house

Thanks for considering a contribution. house is a small project; the bar for changes is "reads cleanly, fits the design, doesn't accidentally bind a reserved key." This doc covers the local loop and the rules that aren't obvious from the code.

Read [`DESIGN.md`](./DESIGN.md) before opening a PR that adds a feature. §3 lists hard non-goals, §5.3 explains where deliberately deferred work is tracked, and §7.3 lists keys reserved for future features. Don't start a deferred feature before its issue is scheduled (moved out of Backlog).

Use **GitHub issues** for bugs, feature requests, design questions, and scope debates. They sync to the maintainer's Linear workspace, which tracks status and planning but isn't publicly browsable. There is no Discussions tab, no Discord, no chat. If you're not sure whether something is a bug or by design, open an issue.

If you're an AI assistant pairing on this repo, also read [`AGENTS.md`](./AGENTS.md): where to read before a change, and the few rules an agent would otherwise get wrong. This file stays the reference for commands, tests and pull requests, and [`docs/releasing.md`](./docs/releasing.md) is the maintainer's release runbook.

## Local loop

Install [pnpm](https://pnpm.io/installation) 12 and Bun. Use the pnpm version in the root
`package.json` `packageManager` field and the Bun version in `.bun-version`; CI uses exactly those.
pnpm does not switch to the pinned version for you (`pmOnFail: ignore` in `pnpm-workspace.yaml`
keeps the lockfile readable by GitHub's dependency graph), so check `pnpm --version` yourself.
pnpm installs dependencies, and Bun runs the app, scripts and tests.

Keep `pnpm-lock.yaml` a single YAML document: GitHub's dependency graph can't read pnpm 12's separate package-manager document, and Dependabot then raises no security alerts.

```bash
pnpm install
bun run dev             # watch + run from source; add open <folder>, --filter <text> or both as needed
bun test                # House app tests, one file after another (root bunfig.toml scope)
bun run test            # all workspace tests through Turbo; House's run eight files at a time
bun run test:preview    # Chromium: the preview smoke, and the web page's accessibility (builds it first)
bun run test:pty        # opt-in PTY suite (HOUSE_PTY=1), three files at a time; also run by CI
bun run --cwd packages/ui test # reusable UI package tests only
bun run --cwd packages/options test # options catalog / session tests
bun run typecheck
bun run lint
bun run format          # write
bun run format:check    # check (CI uses this)

bun run --cwd apps/house bench:file-navigator
bun run --cwd apps/house dev/bench-markdown.ts <dir> # Markdown rendering microbenchmark
bun run --cwd apps/house bench:startup # time a built house to its first screen
bun run build:standalone
bun run --cwd apps/house smoke:preview:artifact standalone
bun run --cwd apps/house smoke:file-navigator:standalone
bun run --cwd apps/house smoke:file-navigator:installed # also runs the upgrade smoke test
bun run --cwd apps/house smoke:upgrade # build house and test real npm and Bun upgrades of it
bun run npm:pack        # stage the app package and show exactly what would ship to npm; not root `npm pack`
bun run verify:github   # exercise release APIs against vercel-labs/emulate
```

`bench:file-navigator --record` rewrites
`apps/house/recordings/file-navigator-production-benchmark.json` with raw old/current 1k, 5k, and 10k
trials. Keep the deterministic fixture and report first-visible/completion, scan transactions, React
snapshots/commits, reader reads, event batches/snapshot publications, CPU/RSS, and mixed-burst latency. Old live
mutation metrics remain unsupported because pre-migration production had no watcher.

`bench:startup` times the standalone binary you built last, from launch to its first screen, on a generated repo of 200 files (DESIGN.md §10.1). Pass `label=path` pairs to compare builds or to time an installed `house` command: each round launches every one, and a second table shows the differences within a round. `--pause <seconds>` waits before every launch, to time first launches after a pause. Run it on an idle machine, with no build or test running.

`.github/workflows/startup-timing.yml` uses it to compare two versions on Linux x64, Linux arm64, Apple silicon and Intel Mac runners, and puts the tables in the job summary. It times launches one after another, without a pause. Trust the differences, not the absolute numbers: a runner is not a user's computer. It runs in two cases:

- **For every release.** `ci.yml` runs it on the merged version commit, against the last release on npm. If it fails, is cancelled or is skipped, nothing is tagged. It doesn't run on other commits or pull requests.
- **By hand.** `gh workflow run startup-timing.yml --ref <branch>` compares a branch with its merge base (or `main` with the commit before) and never fails on a slow result. Add `-f compare-with=last-release` to compare with the last release and apply the same limit as a release.

### Startup limit

A release fails if house's first screen is clearly slower than in the last release, as the standalone binary or as the installed npm package, on any of the four runners, one for each release target. "Clearly" means that the low end of the interval printed for the median difference is above 10% of the last release's median, so noise alone doesn't fail it. The limit is `SLOWDOWN_LIMIT` in `apps/house/dev/startup-limit.ts`. A version that can't be installed or timed fails too.

Run the comparison by hand before you merge the version PR: a version commit that is too slow is never tagged, and its version number is lost.

To accept a slowdown on purpose:

1. Raise `SLOWDOWN_LIMIT` in a PR that says how much slower house gets and why. Update the "startup limit" tests in `apps/house/test/startup-timing.test.ts` too: they fix the value on purpose. If the version commit has already failed, add a changeset to that PR, because only a changeset opens the next version PR.
2. Release.
3. Set `SLOWDOWN_LIMIT` and its tests back. The next release is compared with the slower one, so it needs no exception.

Any PR has to pass `typecheck`, `lint`, `format:check`, `test`, `npm:pack`, and the
GitHub emulator verification — that's what `.github/workflows/ci.yml` enforces. A PR that changes app code also needs
pictures in its description (see "Pictures of what changed").

`test:preview` requires Playwright Chromium. Install it from `apps/house` so the browser matches the
Playwright pinned in its `package.json`: `pnpm exec playwright install chromium` (add
`--with-deps` on Linux). It keeps normal `bun test` browser-independent. `apps/web` pins the same
Playwright, so the one browser serves both; a test keeps the two pins equal.
The artifact preview smoke starts the actual compiled executable with Bun removed from `PATH`,
requests its embedded asset graph, and renders a real Mermaid SVG.

The File Navigator smoke commands also fail if launches pile up files in the temp folder. Bun copies each native library embedded in the binary there to load it. With Bun 1.4.5, launches share one copy of each, named `.bun-<user id>-<hash>`, unless another user already owns that name; Bun 1.3.14 left a new 5 MB copy of OpenTUI's library on every launch. Never delete these copies from house: another running program may be using them.

Bun 1.4.5 writes each shared copy through a private file named after the library's hash combined with the current time. Two launches that read the same time pick the same name: the second can't create the file, and if the library is the file watcher's, it crashes with `ERR_DLOPEN_FAILED` (HOU-362). On macOS the time only changes every microsecond, so this happens there more often. The standalone entry (`dev/standalone-host.ts`) therefore loads the watcher's library while holding a lock on an empty file in the same temp folder, `.house-<user id>.lock` (`src/native-library-lock.ts`), so a second launch waits and then finds the first one's copy. The smoke commands check that a launch waits while the lock is held, and allow that file in the temp folder. OpenTUI's library is not behind the lock: when its private file can't be created, Bun tries again under another name.

The File Navigator smoke commands first start the built House artifact's real TUI in a PTY from a
temporary directory with no `node_modules`, then invoke its private headless mode; they do not
compile a workspace-only substitute. Installed mode packs the staged main and host platform packages
into a temporary npm prefix unless CI supplies its already-installed `house` path. Artifact execution
removes Bun from `PATH` and exercises the embedded static Parcel binding through filesystem mutations.
Between the two, `dev/smoke-code-highlighting.ts` opens a document with a fenced code block three times. Each time, headings, bold, inline code and lists must be formatted. With Tree-sitter working, the code block must be coloured; with `OTUI_TREE_SITTER_WORKER_PATH` pointing at a missing file, and at a worker that fails to start, house must keep running and the code block must show in one colour. House runs no Tree-sitter check of its own, so these checks are what catches an OpenTUI change that makes a broken Tree-sitter show raw Markdown.

CI runs both File Navigator smokes and the upgrade smoke test on every PR on all four release targets (darwin-arm64, darwin-x64, linux-arm64, linux-x64), each on its native runner, and on pushes to `main`. These `smoke <target>` jobs are required on every PR. On the version PR they report without doing the smokes, which run on its merged commit before the release is tagged. On a PR that changes only docs they report on a Linux runner without doing them either: `ci.yml`'s `changes` job lists the paths that count as docs. The rest of CI, including the preview smokes, runs on linux-x64 only.

Versioned Git hooks live in `.githooks/`. `pnpm install` activates them (the `prepare` script in `package.json` sets `core.hooksPath`). The pre-commit hook runs `format:check` and `lint` so the cheap CI gates don't bite you on PR review. The pre-push hook fetches `origin/main` and blocks stale branch pushes; it is only a safeguard and does not merge, rebase, or run tests. If a hook blocks, prefer fixing the underlying issue over bypassing it.

If you use [worktrunk](https://worktrunk.dev), `wt switch --create <branch>` sets up the new worktree through the hooks in `.config/wt.toml`: it copies the git-ignored local files listed in `.worktreeinclude` (such as `.env`) from the main worktree, then runs `pnpm install --frozen-lockfile`.

### OpenTUI's native library

House's binaries embed an OpenTUI native library built without FFmpeg (`docs/adr/0005-build-opentui-native-without-ffmpeg.md`), so `build:standalone` needs one, and every command above that builds or smokes the standalone binary does too. `bun run dev` and the tests use the stock library from npm and need nothing extra. To build it on your machine:

1. Install the Zig version in `apps/house/dev/opentui-native.env` (`ZIG_VERSION`) and put it on `PATH`. On Linux, you also need `llvm-objcopy` or `objcopy`.
2. Clone OpenTUI at the pinned release: `git clone --depth 1 --branch v<OPENTUI_VERSION> https://github.com/anomalyco/opentui.git`, and check that `git rev-parse HEAD` prints `OPENTUI_COMMIT`.
3. Build your machine's target: `sh apps/house/dev/build-opentui-native.sh <opentui-clone> <out-dir> <target-id>`. macOS targets build only on a Mac.
4. Point the build at it: `HOUSE_OPENTUI_LIB_DIR=<out-dir> bun run build:standalone`.

`apps/house/dev/ci-build-opentui-native.sh <target-id> <out-tar>` does steps 1–3 and checks every pin, as CI does; set `RUNNER_TEMP` to a scratch directory to run it outside CI. To upgrade OpenTUI, update `opentui-native.env` with the new version, the commit its tag points to, and, if its `packages/native/build.zig.zon` asks for a new Zig, that version and its four checksums from https://ziglang.org/download/index.json. If its `packages/native/src/vendor/update-zig-deps.sh` pins other uucode commits, copy them into `UUCODE_OPENTUI_COMMIT` and `UUCODE_GHOSTTY_COMMIT` and run `bun run --cwd apps/house dev/update-third-party-licenses.ts`.

### Licence notices and Bun upgrades

`build:standalone` writes `THIRD_PARTY_NOTICES` beside the binary: the Bun runtime that `bun build --compile` embeds, with its version and the WebKit and TinyCC commits read from the Bun running the build, then the OpenTUI native library's notices, then opencode's licence for the themes (`docs/adr/0006-bun-lgpl-notices-without-forks.md`). The licence texts no build input carries live in `apps/house/dev/third-party-licenses/`, with their source URL and SHA-256 in `sources.json`; never edit them by hand. To upgrade Bun, change `.bun-version`, install that Bun, and run `bun run --cwd apps/house dev/update-third-party-licenses.ts` with it in the same PR. Until then a test fails and `build:standalone` refuses to build on a Bun other than the one the notices are for.

### Upgrade smoke test

`smoke:upgrade` checks that `house upgrade` works for the program users get. It needs `npm`, Node and `openssl` on `PATH`, a user other than root, and about 1 GB of free space for temporary files. It first checks that a standalone copy refuses to upgrade and stays unchanged. Then, for each of npm and Bun, it:

1. installs this checkout's house with both npm and Bun,
2. publishes version 99.0.0, the same program built with another version number, to a fake npm registry on this machine,
3. waits for the installed house to report that version and point to `house upgrade`, which proves house's own update check works,
4. runs `house upgrade` from the installed copy with one thing broken at a time (registry unreachable, install folder not writable, an install tool that does nothing, a damaged package, ctrl+c during the download), and checks after each that the message is right and the old copy still runs,
5. runs two upgrades at once, and checks that the second one refuses and the first one succeeds,
6. checks that this `house` now reports 99.0.0, that another `house upgrade` installs nothing, and that no file of the other copy changed.

`apps/house/dev/fake-npm-registry.ts` is the fake registry: an HTTPS server that answers as `registry.npmjs.org`, and a proxy that sends that one address to the server and refuses all others. The commands find it through the standard `HTTPS_PROXY` and `NODE_EXTRA_CA_CERTS` variables, so house has no test setting for the registry address or for HTTPS checks; don't add one, because an attacker could use it too. The certificates are created for each run and deleted with it. Every command runs with a temporary home folder and a fixed list of environment variables, so your own house, npm and Bun files are not touched.

In CI the test is the last part of `smoke:file-navigator:installed`, where it tests the packages the job has already built.

## Project layout

See `DESIGN.md` §9.1 for the module map. The root is a private pnpm workspace and Turborepo
orchestrator; the publishable app lives in `apps/house`, while reusable controlled OpenTUI
components live in the private `packages/ui` source package:

- `apps/house/src/cli/` — argv parsing
- `apps/house/src/discovery/` — root resolution, which files are listed (`policy.ts`), where `house open` starts (`openTarget.ts`), show policy, and root labels
- `apps/house/src/io/` — file reads (Effect)
- `apps/house/src/keymap/` — declarative bindings + dispatch
- `apps/house/src/theme/` — opencode V2 themes + mutable singleton of the active one
- `apps/house/src/markdown-html/` — extractable text-in/safe-fragment-out renderer, content CSS,
  and optional root-scoped Mermaid enhancer
- `apps/house/src/serve/` — House preview shell, loopback server, live reload, and embedded assets
- `apps/house/src/Browser.tsx`, `apps/house/src/index.tsx` — TUI
- `apps/house/test/` — tests; the root `bunfig.toml` keeps direct `bun test` scoped here
- `apps/house/dev/` — build, release, smoke, and benchmark scripts
- `packages/ui/src/sidebar/` — filesystem-free generic sidebar presentation
- `packages/ui/src/file-navigator/` — policy-aware scanner, watcher, projection, selection, and rendering
- `packages/ui/test/` — package-local navigator and headless render tests
- `packages/options/` — catalog, layered resolve, and runtime session for CLI/env/config-seeded options
- `apps/house/src/config/options.ts` — House's scalar options catalog consumed by load + Browser
- `apps/web/` — the public web page (see "Web page"); never part of house

## Testing

The headless test pattern is shown in the `apps/house/test/browser-*.test.tsx` files, which share their setup and helpers through `apps/house/test/helpers/browser.ts`. Use `testRender` + `captureCharFrame` + `mockInput`. When asserting on `<markdown>` body content, prefer asserting on stable surfaces (border titles, sidebar rows) — the markdown body has first-frame quirks in headless render. After `pressEscape()`, wait about 60 ms inside the same `act()` before asserting: OpenTUI's input parser waits that long to tell a lone Escape from the start of an escape sequence.

OpenTUI sends a frame over several event-loop turns, and `captureCharFrame()` or `captureSpans()` throws `OutputBusy` in between. `act()` can return in the middle of a frame, so after `act()`, await `frameLanded(setup)` (`packages/ui/test/helpers/frame-landed.ts`) before you capture.

Don't assume a scan, a timer or a render finishes within a set time: wait for the result you're about to assert with a polling wait, such as `waitForFrame` or `waitForCondition` in `apps/house/test/helpers/browser.ts`, and let the wait's limit only decide when to give up. When you review tests, treat a fixed sleep or `renderer.idle()` followed by an assertion on scanned or debounced results as a bug, even if the test passes.

Direct `bun test` remains intentionally scoped to `apps/house/test` by the root `bunfig.toml`. Use
`bun run test` for the CI-equivalent all-workspace test gate, or
`bun run --cwd packages/ui test` while iterating on the reusable package. PTY coverage under
`apps/house/test/pty/` stays skipped unless `HOUSE_PTY=1` (or `bun run test:pty`); CI runs that
suite after the normal workspace tests.

`test/pty/reader-changed-on-disk.test.ts` and `test/pty/reader-refresh.test.ts` edit the Reader File (the file the reader shows) with real editors, each in its own terminal next to house: vim and nano. Install them to run it; a missing editor skips its tests locally and fails them in CI. GitHub's Ubuntu runner has both. Neither can be set to save by writing a temporary file and renaming it over the file, so the test does that save itself with `node:fs`.

House's `bun run test` is `bun test --parallel=8`: Bun starts up to eight worker processes and hands each one test file at a time, so up to eight files run at once. It finds files the same way plain `bun test` does, so a new file needs nothing. Bun runs the tests inside one file one after another, so keep a slow file short; the Browser suite is split into topic files for that reason. Most of the run is waiting rather than processor work, so eight workers take about the same time on four cores as on eight. Bun's default (`--parallel` with no number) starts one worker per core, which on four cores (as on CI) took 45 s instead of 32 s when measured locally. `test:pty` runs three files at a time (`--parallel=3`): its slowest file sets its time, and six workers took no less time than three. Pass a file or a filter as usual, for example `bun run --cwd apps/house test test/cli.test.ts` or `… test -t "rename"`; they run with the same workers.

With `--parallel`, Bun runs each file with its own fresh globals and its own copy of every module it imports, so a test can't rely on what another file left behind, and files run beside each other: create temporary folders with `mkdtemp`, prefer listening on port 0 (the system picks a free port) to a fixed port, and keep changes to `process.env` inside the test that makes them.

Native backend feasibility probes are intentionally outside the release gate now that their durable
evidence is recorded and exact House artifacts run the mutation matrix. Use
`bun run --cwd packages/ui evidence:parcel` for the approved Parcel experiments or
`bun run --cwd packages/ui evidence:rejected-backend` for Chokidar; either empirical command can fail
when the host does not reproduce its recorded result. The normal suite still validates topology,
evidence parsing, core synchronization, and the active release path.

Add tests alongside features. We don't enforce coverage, but every keymap binding should have at least one integration test (see §10.2 of DESIGN.md for the v2 gate).

The `markdown-html` entry must remain usable without House: it accepts Markdown strings, returns
HTML plus headings, Mermaid presence, and diagnostics, and owns only its lazy highlighter. Keep file
I/O, URLs, serving, live reload, and asset building in `serve/`. Its content CSS and browser enhancer
are separate exports; importing the renderer must not initialize Mermaid or require a DOM.

For reader empty-state guidance, test the product contract rather than the exact source shape: the footer should keep its two shortcuts (none while text is being typed), while the reader tips should read like short English guidance about features/workflows and usually mention the relevant key inside the sentence. Only one reader tip should appear at a time; tips are ordered by relevance and rotate each time the reader empty state appears. Prefer asserting on representative sentences in the generic empty state and the zero-match filtered state, plus at least one leave/re-enter rotation check.

### Validating rendered output deeper than text

`captureCharFrame()` returns characters only. For bugs where the character is correct but the _style_ isn't — code block rendered with `bg == fg` so it looks invisible, span dropped to zero width, wrong attribute applied — reach for `captureSpans()` instead. It returns `{ cols, rows, cursor, lines: [{ spans: [{ text, fg, bg, attributes, width }] }] }`, which lets you assert on colors and widths.

Three other primitives from `@opentui/core/testing` are worth knowing:

- `renderer.idle()` — awaits the renderer's own pending frames and scheduled work. Prefer this over a loop of `renderOnce()` when you only need rendering to settle. `renderOnce()` only flushes one paint; `idle()` waits for the renderer to stop. It doesn't wait for work the renderer isn't tracking, such as file-system scans, debounce timers or a real tree-sitter highlight: for those, poll for the result you're about to assert.
- `MockTreeSitterClient` — pass it via the `treeSitterClient` prop on `<markdown>` (or any `<code>`) to take the highlighter out of the loop. `setMockResult({ highlights, warning })` controls what `highlightOnce` returns, and `resolveAllHighlightOnce()` releases pending calls on demand. This is how you simulate "no parser for this language" deterministically. Real wasm loading is flaky in tests; mocking it is not.
- `TestRecorder` — `new TestRecorder(renderer); recorder.rec(); ... recorder.stop()` captures every intermediate frame. Use it when you suspect a "renders then disappears" race, or when you need to compare frame _N_ vs. frame _N+1_.

`apps/house/test/markdown-codeblock.test.tsx` is the worked example. opentui's own `Markdown.code-colors.test.ts` (under `reference/opentui/`) is the canonical pattern reference.

### When you reach for a PTY, stop

Spawning house under `script(1)` to capture real terminal output is slower, brittle, and gives you characters but not colors. The `captureSpans()` path above is strictly more powerful for everything we care about. Keep PTY-based testing in reserve for bugs that only manifest against a real terminal emulator (e.g. an OSC sequence the in-process renderer doesn't model) — and prefer adding a minimal reproducer to the opentui test suite over carrying a PTY harness here. `apps/house/test/pty/markdown-links.test.ts` is such an exception: it reads the raw bytes of the OSC 8 hyperlinks house writes to the terminal.

### Before changing markdown rendering

If `bun dev` and `bun run dev` appear to render differently, first check for stale watchers. Bun expands both forms to the package `dev` script when it exists, but old `bun --watch src/index.tsx ...` processes can survive as orphaned children after terminal/session timeouts and keep showing pre-fix code.

Use this before changing renderer code:

```bash
ps -axo pid,ppid,lstart,command | rg 'bun (run )?dev|bun --watch src/index.tsx|src/index.tsx'
```

Then inspect any suspicious process with:

```bash
lsof -a -p <pid> -d cwd
```

Do not replace opentui's markdown renderer wholesale just because a running TUI looks stale. First reproduce in-process with `testRender`, `renderer.idle()`, and `captureSpans()` against the current checkout.

Tagged fenced-code blocks are covered by `apps/house/test/markdown-codeblock.test.tsx`. If a future opentui upgrade regresses them, prefer a focused upstream-style reproducer over adding a custom parser or custom `renderNode` tree.

## Keymap changes

Bindings are data: `apps/house/src/keymap/browser.ts` is the single source for `useKeyboard` and command-palette derivation. To add a binding, append a `KeyBinding` to `browserBindings` with `id`, `description`, `keys`, an optional `group`, optional `when` predicate, and `run`. Do not add `hint`: the footer shows only `? help` and `q quit`, and the palette lists everything else.

Do not bind the keys DESIGN.md §7.3 reserves for future features: `B`, `ctrl+[` and `ctrl+]`. `/` is taken by the filter.

## Themes

Every colour in the terminal interface comes from the active theme, through `colors` or `dialogColors()` in `apps/house/src/theme/colors.ts`. `colors` is a mutable singleton: don't add a React Context for the theme. Before using a token, check DESIGN.md §7.5's table and choose by meaning, not by the colour one theme happens to give it. Never read `hue` or `categorical`: they are raw palette steps with no meaning. `bun run lint` fails on a colour written in the code (tui-kit's rule `theme/no-hard-coded-color`, loaded in `.oxlintrc.json`), and `apps/house/test/theme-coverage.test.tsx` fails on one that OpenTUI falls back to.

House's themes and the code that reads them come from [`@carlesandres/tui-kit`](https://github.com/carlesandres/tui-kit/tree/main/packages/tui-kit), the package of theme code and components that house and folio share: opencode's themes in V2 of its theme format, `themeDefinitions` (the order `t` cycles through), the resolver that turns a theme into named tokens, `colors`, `dialogColors()`, the lint rule, `Dialog`, which the command palette and the name prompts are built on (DESIGN.md §7.6), and `truncateText`, which shortens text to a number of terminal cells. `apps/house/src/theme/colors.ts` sets house's default theme, opencode's dark tone, and adds `scrimColor()` and `syntaxStyles()`. Import `colors`, `dialogColors()` and `setActiveTheme` from there, never from the kit: the kit's `colors` is empty until that module sets the default theme.

tui-kit holds the themes as opencode ships them, and tests them, its resolver and its lint rule; its README says how the themes are made and how to add or update one. Do that in tui-kit, publish a new version, then update the exact version in `apps/house/package.json` here and in folio, so that both apps keep the same list. `pnpm-workspace.yaml` exempts `@carlesandres/tui-kit` from the week-long `minimumReleaseAge` wait, so a new kit release installs on the day it is published. The cost is that whoever takes over Carles's npm or GitHub account can publish a kit version that house installs that same day, with no week in which someone might notice it, and the kit's code runs inside house and in `bun run lint`. Exempt no other package for convenience; a security update is the only other reason to list one there.

The kit and OpenTUI are pinned to exact versions. The kit depends on `@opencode/theme` for its types, and that package asks for older exact versions of OpenTUI and effect, so the overrides in `pnpm-workspace.yaml` give it house's: without them, a second copy of each is installed. Keep them equal to the versions in `apps/house/package.json`; `apps/house/test/theme.test.ts` checks that, and that the only other OpenTUI installed is tuistory's own. When a kit update changes the version of `@opencode/theme` it depends on, rerun `apps/house/dev/update-third-party-licenses.ts`, which copies opencode's licence for that release.

## Demo recordings

The published demo, on the web page and at the top of `README.md`, is a film made outside this repo, from recordings of real house screens (0.18.1) animated with Bloodshot. `bun run record-demo` still makes the earlier, VHS-based video; copying its files over the published ones, as below, would replace the film.

`bun run record-demo` records that earlier video, of real house footage with feature names as headlines, and writes it, under the names the web page and `README.md` use, into `apps/house/recordings/out/` (git-ignored). It takes a few minutes. You need VHS 2.0.1, an `ffmpeg` with the `libx264`, `libvpx-vp9` and `libwebp_anim` encoders on `PATH` (`ffmpeg -encoders` lists what yours has; Ubuntu 26.04's package has all three, Homebrew's formula has no libwebp), the Chromium that Playwright installs (`pnpm exec playwright install chromium` in `apps/house`), and on Linux `Xvfb`. Record on the machine you sit at, not over ssh: over ssh, house only hands the copied text to the terminal and its footer says so, so the copy take, which waits for `copied the selection`, fails.

| File | Use |
| --- | --- |
| `house-demo.webm`, `house-demo.mp4` | the web page's video, VP9 and H.264, labelled BT.709 |
| `house-demo-poster.png` | the web page's poster, also the picture for shared links |
| `house-demo.webp` | the looping image at the top of `README.md`, smaller and with fewer frames per second |
| `takes/` | the raw footage the video is cut from |

- `apps/house/dev/demo-scenes.ts` is the script. `TAKES` are the VHS recordings, each a fresh house on a copy of `apps/house/recordings/samples/`, which start recording once house is ready and wait for text on screen where they can. `SHOTS` cut them into the video: the part of a take, its speed, where the camera looks, and the headline. Headlines sit over the footage on a panel of their own, never in a band around it: each goes where the scene leaves calm space, so it never covers what the scene shows. `SAMPLE_AGES` gives each sample its age, because the sidebar groups files by day. The takes wait for some of the samples' text, so change both together.
- VHS cannot drag the mouse or change a file mid-recording, so `apps/house/dev/demo-pty.ts` runs house in a pseudo-terminal of its own. Each Ctrl+] in a take runs the take's next cue instead of reaching house. A cue is a mouse drag, sent as the reports a terminal sends, or another program's edit to a sample.
- On Linux, house copies the dragged text to a private Xvfb display, never to your clipboard, and moves the trashed sample to the temporary home folder's trash. On macOS, house uses the system's own: the dragged text lands in your clipboard, and the trashed sample in your Trash, which needs macOS 15 or later.
- `apps/house/dev/record-demo.ts` runs the takes. It starts house from this checkout's source, never an installed one, in a temporary folder with its own home folder, so your config and paths stay out of the video. It checks that a still contains the exact colours of the theme on screen, and fails if it doesn't. It also captures the browser preview of a sample, served by this checkout's `house serve`, in Chromium.
- `apps/house/dev/demo-compose.ts` draws every frame in Chromium, in OpenMono from `apps/web/app/`, and encodes the files. `bun run --cwd apps/house record-demo --compose` composes the takes of the last run again, for changing `SHOTS` without recording; `HOUSE_DEMO_KEEP_FRAMES=1` also keeps the frames in `out/frames/`, for looking at them one by one.

The recorder refuses any VHS version other than 2.0.1, because output changes between versions. To try another one, name it: `HOUSE_DEMO_VHS_VERSION=2.0.0 bun run record-demo`. To move to a new version, change `VHS_VERSION` in `record-demo.ts` and this section.

Watch the whole video, and look at single frames, before using it: when house is slow to answer a key, a take's timing moves and a shot may need new times. To publish a new recording, copy the files from `out/`:

```bash
cd apps/house/recordings/out
cp house-demo.webm house-demo.mp4 house-demo-poster.png ../../../web/public/
cp house-demo.webp ..
```

Then update `DEMO_STEPS` in `apps/web/content/site.ts`, `width` and `height` there, and the MP4's codec string in `apps/web/components/demo.tsx`, if they changed (`ffprobe` shows the profile and level). Keep each video under 3 MB and the image under 5 MB. `README.md` loads the image from `main` by its full URL, because the same README is published to npm, so GitHub and npm show the new image only after the merge.

The takes set no font, so VHS uses a monospace font it finds on your machine, and the same takes can look slightly different elsewhere.

## Web page

`apps/web` is house's web page, for https://house.carlesandres.com: one static page built with Next.js (App Router), Tailwind and shadcn/ui components copied by hand into `components/ui/`. It is a private workspace package, so it is never published, bundled into the binary or versioned by Changesets (`ignore` in `.changeset/config.json`).

```bash
bun run --cwd apps/web dev     # Next.js dev server
bun run --cwd apps/web build   # check the types, then write static files in apps/web/out/
bun run --cwd apps/web start   # serve out/ on a free port; PORT=<n> and HOST=<address> pick them
bun run --cwd apps/web test:preview # accessibility of out/ in Chromium; build first
```

`apps/web/test/accessibility.browser.ts` tests the built page in Chromium, light and dark, at 1280 and 390 px wide: an axe-core scan for WCAG 2.2 A and AA and best practices, what a screen reader is given (the browser's accessibility tree), keyboard use, and reduced motion. It asserts meaning, such as one `h1` or a named control, not the exact text. Where axe can't decide, the test settles it with a check of its own; anything new that axe can't decide fails until it gets one. CI runs it in `bun run test:preview`, which builds the page first.

- The page describes the version on npm, not `main`: add a feature to `apps/web/content/site.ts` in the release that ships it, not in the PR that adds it, and set `RELEASED_VERSION` there to that release (the page links to the README at its tag). `apps/web/test/content.test.ts` checks the install commands against `README.md` and every key against `apps/house/src/keymap/browser.ts`.
- The colours are opencode's tokens, house's default theme, as CSS variables with shadcn/ui's names in `apps/web/app/globals.css`. The page follows the system's dark or light setting; its toggle lasts for the visit and stores nothing.
- The typeface is OpenMono, set in one module, `apps/web/app/font.ts`, with `next/font/local`. Its two files there are the Latin subsets of the regular and bold weights from https://openmono.com/fonts/OpenMono/ (the subset's Unicode range is in `fonts.css` there). Their licence, `apps/web/public/fonts/OpenMono/OFL.txt`, must stay with them, served at `/fonts/OpenMono/OFL.txt` (`test/accessibility.browser.ts` checks it is), and any copy or new version of the fonts must keep it, byte for byte.
- The demo is a video in `apps/web/public/`, `house-demo.webm` (VP9) and `house-demo.mp4` (H.264), with a still, `house-demo-poster.png`: the film made outside this repo, not by `bun run record-demo` (see Demo recordings). Nothing shows under the video: screen readers get `DEMO_STEPS` as its description, and a message appears there only if it cannot load.
- No cookies, analytics, or files from other sites.

## Patterns we deliberately did not adopt

DESIGN.md §12 records design choices we deferred and the trigger that should bring each one back. If you're tempted to land one of those patterns, check that the trigger has fired — or update §12 with a new one.

## Commits, branches, PRs

- Branch off `main`. Force-pushes to `main` are not allowed.
- Commit messages: imperative, lowercase prefix (`feat:`, `fix:`, `refactor:`, `docs:`, `ci:`, `chore:`, `build:`, `test:`). The one-line subject is the contract; bodies are encouraged when the _why_ isn't obvious.
- PR titles match the same shape. Keep PRs small enough to review in one sitting.
- `main` takes squash merges only, and GitHub signs the squash commit, so branch commits need no signature.
- When the PR's House issue has a synced GitHub issue, cite its `#<n>` too: public readers can't open Linear. Imported issues kept their GitHub number (HOU-51 is #51); newer ones don't match, so look the number up.

### Pictures of what changed

A PR that changes app code shows what a user sees, in its description. App code is the source that ships: `src/` of `apps/house` and of the packages in `packages/`, which are bundled into house, without test files. The `pr-pictures` check (`.github/workflows/pr-pictures.yml`, logic in `apps/house/dev/check-pr-pictures.ts`) passes at once on a PR that changes no app code. Otherwise it needs one of these, outside HTML comments (`<!-- -->`), so the template's examples never pass:

- a picture or video uploaded to GitHub, in any layout: an image, an `<img>` or `<video>` tag, or a bare link to the upload. Save the description in `body.md` and run `gh pr edit <number> --body-file body.md --attach ./before.png --attach ./after.png` (your gh must list `--attach` in `gh pr edit --help`), which uploads each file and replaces its path, or drag the file into the description on github.com. A path to a file on your machine is not a picture: nobody else can open it. Never commit captures.
- a line such as `No visual change: only renames an internal function`, with the real reason. The reviewer blocks on a reason that isn't true.

Take the pictures with the same steps, sample files and window size on a commit of the base branch and on your PR, and name both commits, each on its own line:

```markdown
- **Before:** `<commit on the base branch, or none for a new screen>`
- **After:** `<commit of this PR>`

![<what the picture shows>](./after.png)
```

The check does not read these lines or look at the pictures: the reviewer checks that Before is on the base branch and that the pictures show the PR's current app code.

The check runs again when you push, edit the description or change the base branch. The version PR (`changeset-release/main`) never starts it, so `ci.yml`'s `release-status` job reports it as passed once `version-pr-scope` has checked the PR's files. The check runs the PR's own copy of the workflow, as every `pull_request` workflow does, so review changes to it like any workflow change.

## Preview server security

The browser preview reads the user's files, and any page open in their browser can send requests to
`localhost`. `apps/house/src/serve/server.ts` therefore:

- binds to `127.0.0.1` and answers only requests whose `Host` is `localhost:<port>` or
  `127.0.0.1:<port>` (DNS rebinding), and whose `Origin`, if present, matches;
- puts every route that touches the user's files under a random per-session token
  (`/<token>/<path from root>`, live reload at `/__house/<token>/reload`), so knowing the port is
  not enough;
- serves the previewed document only at its own path, and other files only through
  `resolvePreviewAsset` in `static.ts`: inert image and video extensions, inside the root after
  `realpath`, no dotfile component and no `node_modules`. Every refusal is a 404.

Do not add SVG, HTML, JS or CSS to that allowlist without a plan for script and style running in the
preview's origin. `apps/house/test/serve-assets.test.ts` covers each refusal.

## Update notifier

When a newer published version is available on npm, house shows a one-line Info Notice in the footer at startup and a copy-pasteable upgrade tip on quit. Both point to `house upgrade` when it supports the running copy. To know that, house runs `npm root -g` or `bun pm ls -g` in the background, only when there is a newer version and its path looks like that tool's install. With `house serve` there is no footer, so the same upgrade tip goes to stderr as soon as the check finishes; stdout only carries the URL lines, and the check never holds up shutdown. The registry response is capped at 64 KB: a larger body is abandoned mid-read and treated as no update. The check is opt-out: set `NO_UPDATE_NOTIFIER=1` (any non-empty, non-`0` value works) or pass `--no-update-check`. The check is also skipped under CI (any non-empty `CI` value).

## `house upgrade`

The code is in `apps/house/src/update/`. The rules it follows:

- `install.ts` decides which tool installed the running copy. The path of the running program and the global folder that the tool on `PATH` reports must agree; otherwise house changes nothing. A wrong guess would upgrade a different copy.
- It asks for the exact version, and tells the tool not to trust its cached package list, which can lack a new version for a few minutes.
- It runs the tool without a shell, from the tool's own global folder, and with only absolute `PATH` entries, so a downloaded project can't supply the `npm`, the registry or the settings. The version from the registry must be three plain numbers.
- `lock.ts` locks the global `node_modules` folder itself with `flock`. The system releases it when the process ends, so there is no lock file.
- `backup.ts` copies the installed files first and puts them back if the tool fails or the check afterwards does. This is needed because npm reports success when it skips a damaged platform package, which leaves no program, and Bun fails halfway, which leaves a mix of versions.

## Release flow

Releases use [Changesets](https://github.com/changesets/changesets). See [`docs/releasing.md`](./docs/releasing.md) for the maintainer runbook, `.github/workflows/release.yml` for the version PR and release automation, and `.github/workflows/publish.yml` for publishing and verification.

1. In a PR that changes what users install, run `bun run changeset` or add
   `.changeset/<short-name>.md` by hand:

   ```markdown
   ---
   "@carlesandres/house": patch
   ---

   <User or maintainer-visible thing> now <outcome>, so <why it matters>.
   ```

   Use `minor` for a new feature, command, install path or platform, `major` for removing supported behavior once house is past 1.0, and `patch` otherwise. Every changeset cuts a new npm release, so CI, workflow, docs, tooling, test-only, refactor and typo changes need no changeset, even when maintainers notice them. A dependency update that fixes a user-visible bug or vulnerability does, Dependabot's included: add it in a small follow-up PR if the update PR has none, or no version PR follows and the fix never ships. CI warns, without failing, when a PR changes shipped source and adds no changeset.

   Write the outcome, not the code: "npm installs now use a native binary package, so Bun is no longer required at runtime", not "Added src/cli/npm-bin.js". Name only `@carlesandres/house` (a test fails otherwise): `@house/ui` and `@house/options` are bundled into it and never published, so a changeset naming only them would make an empty release. Never edit `apps/house/CHANGELOG.md` by hand. Older plans and ADRs that say to add notes under its `[Unreleased]` heading predate Changesets: add a changeset instead.
2. After that PR merges, `release.yml` opens or updates the "chore: version packages" PR. It
   moves pending changesets into `apps/house/CHANGELOG.md` and bumps the version in
   `apps/house/package.json`.
   CI on that PR only checks that it changes nothing but the version, the changelog and changesets.
   The other required checks still report, but skip their work.
3. To find a slowdown before it costs a version number, run
   `gh workflow run startup-timing.yml --ref main -f compare-with=last-release` (see "Startup limit").
   Then review and merge the version PR. The full CI then runs on the merged commit, startup timing
   against the last release included. If it passes,
   `release.yml` creates the GitHub Release with that version's changelog section and starts
   publishing. If it fails, nothing is tagged or published; if a rerun passes, the release goes
   ahead with the same version. Nothing after the merge needs approval.
4. Treat the green `verify-published` job as completion: it waits up to 45 minutes for npm to
   serve all five packages, then installs house from npm and starts its TUI, and checks the
   release archives against the `SHA256SUMS` asset and their provenance attestations.

The version bump deliberately leaves monorepo platform pins on their last-published versions;
the staged public manifest pins all four platform packages to the release version.
Publishing uses Trusted Publisher/OIDC, never an `NPM_TOKEN`. The four platform
packages provide native executables; the main package provides only the Node shim, with no
dependencies.

## Dependency audit

`bun run --cwd apps/house audit:shipped` runs `pnpm audit` and fails on high or critical advisories in dependencies that ship in house. A package ships when a workspace package lists it in `dependencies` or `optionalDependencies`, or when its `src/` imports it: the build bundles `src/`, so devDependencies such as `mermaid` ship too. Every workspace package counts as bundled into house, except the web page (`NOT_BUNDLED` in `apps/house/dev/audit-shipped.ts`). Test-only tooling such as `tuistory` does not count.

CI runs the audit on every pull request except the version pull request, and on pushes to `main`. It fails only on the merged version commit, before the release is tagged; elsewhere it reports warnings. An advisory found there stops the release, and the fix needs a new version, so run the audit on `main` before merging a version pull request. The audit also reports a problem when it cannot read pnpm's report, so a pnpm upgrade that changes the report format fails the version commit, and warns on the upgrade's own pull request when the report lists any advisory. Fix an advisory by updating the dependency on `main` (a release newer than a week needs `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`). If no fix exists or the vulnerable code is unreachable, accept it in `apps/house/dev/audit-exceptions.json`, not in pnpm's `auditConfig`, which the audit rejects. After a failed release, either fix also needs a changeset, so that a new version pull request opens:

```json
[{ "advisory": "GHSA-xxxx-xxxx-xxxx", "reason": "Why house is not affected", "expires": "2026-12-31" }]
```

`expires` is a UTC date at most 90 days away. An expired entry fails the audit, so each accepted advisory is looked at again.

## License

By contributing, you agree your contribution is licensed under MIT, the same as the rest of the project.
