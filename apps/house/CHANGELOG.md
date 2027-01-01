# Changelog

## 0.19.1

### Patch Changes

- house now runs on OpenTUI 0.9.19, the library that draws its screens:

  - In Konsole, Zellij and mosh, coming back to the terminal window now makes house look at the open file again, so it can say that the file changed on disk.
  - Wrapped text no longer starts a line with the full stop or comma that follows a closing bracket.
  - Double-clicking a word in a table selects and copies that word.
  - Copying over ssh no longer freezes the output of older versions of Konsole, and of Yakuake and Deepin Terminal.
  - When another program stops house (`kill -TSTP`), your shell gets a normal terminal back, and house works again after `fg`.

## 0.19.0

### Minor Changes

- Every command now has a short help of its own: `house open --help`, `house serve --help` and `house upgrade --help` each say what the command does, how to run it, the options it takes and an example, and `house open --help` also shows how to open a file in a new Rex or tmux pane. Only `house --help` still prints everything, and it now says that each command has its own help. Started without a terminal, for example from a script or with its output redirected, house no longer keeps running and writes control codes: it says on stderr that it needs a terminal, shows how to open the file in a new pane, and exits with code 1. A bad option still gets its own error first.
- Breaking: house no longer reads its settings from environment variables. `HOUSE_THEME`, `HOUSE_TONE`, `HOUSE_WIDTH`, `HOUSE_WRAP`, `HOUSE_ALIGN`, `HOUSE_AUTO_HIDE_SIDEBAR`, `HOUSE_EXTENSIONS`, `HOUSE_SHOW`, `HOUSE_FOCUS`, `HOUSE_DEFAULT_ROOT` and `HOUSE_ORDER` are now ignored. Set these options in the config file instead (`house --config-path` prints where it is), or with the matching flags (`--theme`, `--tone`, `--width`, `--wrap` / `--no-wrap`, `--align`, `--auto-hide-sidebar` / `--no-auto-hide-sidebar`, `--ext`, `--show`, `--focus`, `--order`); `defaultRoot` is set only in the config file. Flags win over the config file.
- Breaking: the `recently-modified` file order is now called `recent`. It still lists the most recently modified files first, and it is still the default. If you set it yourself, replace `recently-modified` with `recent` in your config file (`order = "recent"`) and in `--order`; the old name is now rejected as an invalid value.
- `house open <file>` now opens the file on its own, in single-file mode: only the document, with no sidebar and no scan of the folder around it, so it fits a narrow pane beside other work. Any Markdown file opens this way, even a hidden one, one git ignores, or one in `node_modules`. `house open <file> --sidebar` keeps what `house open <file>` did before: the sidebar, with the file selected; for a hidden or git-ignored file it now opens too, listing files of that kind until you quit, and says so in a window at the start. With a file and no `--sidebar`, `--order`, `--focus`, `--show` and `--auto-hide-sidebar` / `--no-auto-hide-sidebar` are errors that suggest `--sidebar`.

### Patch Changes

- `house serve <file> --root <dir>` now refuses a folder that doesn't contain the file, instead of quietly loading images and videos from the file's own folder. It says which, on stderr, and exits with code 2 before the server starts. The same goes for a `--root` folder that doesn't exist or isn't a folder, and for `--root` with no folder, which used to be ignored, or with an empty one, which used to serve the working directory. A file inside the folder once symbolic links are followed, such as through `/tmp` on macOS or a linked file that points into the folder, is now served with that folder, and its images load.

## 0.18.1

### Patch Changes

- Dragging the mouse over the title of a window, such as the command palette or the New file and Rename prompts, no longer copies the title or closes the window. This fixes the known gap in the shared dialog, through tui-kit 0.2.1.
- The command palette and the New file and Rename prompts now use tui-kit's shared dialog. They keep their title in the top border, stay two rows clear of the top and bottom edges of the terminal, and show their keys under a line at the bottom. Command names, key hints and messages are shortened by the room they take on screen, so wide characters such as emoji or CJK text no longer push past the edge. On a short terminal the palette's list still scrolls and the selected command stays in view. Known gap: dragging the mouse over a window's title copies the title; a tui-kit update will fix it.

## 0.18.0

### Minor Changes

- Select text in the reader with the mouse to copy it. When you let go of the button, house copies the highlighted text and the footer says so; a plain click copies nothing. Only the reader's text can be selected, so a drag over the sidebar, the header, the footer or a window no longer highlights anything. Over ssh, house asks your terminal to copy the text (OSC 52), so it lands on the computer you sit at, and the footer says it asked rather than claiming it copied; inside tmux this needs `set -g allow-passthrough on`. **Copy file contents** in the command palette now copies the same way, and on Linux no longer needs `wl-copy` or `xclip`. If nothing can take the text, the footer says `copy failed: no clipboard available`.
- Press `D` to move a file to the trash without leaving house: the selected file from the sidebar, or the file you are reading from the reader. A window names the file and asks first; only `y` moves it, and any other key, including Return and Escape, leaves it where it is. The next file in the list is selected, or the previous one if it was last. On macOS house uses the system's `trash` command, which needs macOS 15 or later, and shows an error on older versions; on Linux it uses your home trash, as file managers do. House only ever moves files to the trash: if no trash can take one, for example on another drive on Linux, the footer says so and the file stays. Folders and symbolic links are never moved. It is also in the command palette as Move to trash….

### Patch Changes

- Struck-through text (`~~like this~~`) now has a line through it in the reader, instead of only looking dim.

## 0.17.0

### Minor Changes

- The file list now groups files under headings, so you can see where each one lives without reading a path on every row. In tree order each folder's files sit under its path, and files directly in the folder you opened come first. In recently-modified order, the default, they sit under Today, Yesterday, This week and Older. A row shows just the file name; in recently-modified order it also shows its folder when two files share a name. While a filter is applied the list looks as before. The sidebar is also narrower on wide terminals, taking 16% of the width instead of 25%, still between 28 and 60 columns.
- Press `o` to switch the file list between recently modified and tree order, from the sidebar or the reader, instead of opening the command palette. The selected file stays selected, the change lasts until you quit, and your config file is not rewritten. In the filter, the palette and name prompts, `o` is still typed as a letter.
- Press `r` to load the new text of the file you are reading after another program changes it. The text at the top of the reader stays there, even if lines were added or removed above it, and if the file was deleted or can't be read, the reader keeps the old text and the footer says why.

### Patch Changes

- The file list no longer reshuffles while house scans a folder for the first time. The sidebar shows Scanning until the scan finishes, then the whole list appears at once, in order, with the right file selected. `house open <file>` now goes straight to that file instead of briefly showing another one. In a very large folder or on a slow disk, the list appears when the whole scan is done.

## 0.16.0

### Minor Changes

- `house open <file>` starts house with exactly that file shown in the reader, even when other files match its name, so you no longer have to work out a folder and a `--filter` yourself. A file outside the folder house would browse opens with its own folder as the root. `--filter` stays a search, and `house README.md` still fails, now suggesting `house open README.md`.
- `house open <folder>` now browses that folder, and the `--root` flag is gone from the terminal interface, so there is one way to say what to open. Replace `house --root docs` with `house open docs`, and `house --root docs --filter guide` with `house open docs --filter guide`. The old flag stops with exit code 2 and an error that shows the new command, and `house docs` now suggests `house open docs`. A file opens as before: house browses the usual folder when the file is inside it, and the file's own folder otherwise; opening a file while browsing a different, wider folder is no longer possible. `house serve <file> --root <folder>` is unchanged: there `--root` sets the folder the preview may load images and videos from.
- Previewing a file in the browser is now a command, `house serve <file>`, and the `--serve` flag is gone: replace `house --serve README.md --port 3000` with `house serve README.md --port 3000`. The old flag now stops with an error that shows the new command. `house serve` takes only `--port`, `--root` and `--no-update-check`, stops with exit code 2 on any other option or on a file that doesn't exist (a missing file used to exit with code 1), and no longer reads the config file.

### Patch Changes

- The notice after an action, such as which editor opened, now stays up its full time instead of being cleared early or replaced by the update notice, so you can read what you just did.
- The reader now keeps the text you are reading when another program changes, deletes or renames that file, so you no longer lose your place. A message in the footer says what happened and stays for 10 seconds. If you were away and the text is still old, it shows again when you come back to the terminal window (in terminals that report focus); otherwise nothing says the text is old until you open the file again to see the new text.

## 0.15.0

### Minor Changes

- The reader column can now sit in the middle of its pane when wrapping is on: press `a`, or start with `--align center`, `HOUSE_ALIGN=center` or `align = "center"` in the config file. Front matter now keeps to the same width and position as the text below it.
- Every colour in the terminal now comes from the theme you chose, exactly as opencode ships it, in opencode's newer theme format. The selected row has the theme's own quiet fill, with text that is easy to read in every theme, the open file is marked by its text colour alone while you read, `lucent-orng` lets your terminal's own background show through as its theme asks, and dialogs, the dimmed page behind them, the scrollbar, mouse selection and footer messages all follow the theme.
- The footer now shows only `? help` and `q quit`, without coloured badges that spilled into the window margin in some terminals. The Commands window, which `?` opens, lists every other action and can now change the file order and show the details of a scan warning.

### Patch Changes

- Clicking in the reader now moves the keyboard there, so the first `j` scrolls the text instead of also selecting the next file in the sidebar.
- house reaches its first screen sooner: it now ships React's production build, and no longer reads the browser preview's code on every launch.
- The lines around the sidebar and the reader now join where the two panes meet, so the frame no longer has a gap at the top and bottom of the divider.
- house no longer leaves a new copy of a 5 MB library in the temp folder on every launch, and reaches its first screen sooner: its binaries are now built with Bun 1.4.5.
- The reader no longer hides the last character of a line behind the scrollbar, so you can read every line of a long document.

## 0.14.0

### Minor Changes

- The reader now uses OpenTUI 0.9, whose Markdown renderer follows CommonMark and GitHub Flavored Markdown more closely: headings never show their leading `#` (before, some terminals showed it), task lists show ☐ and ☑, table columns keep their left, centre or right alignment, a trailing backslash makes a line break instead of showing, and reference-link definitions no longer show as text. house's binaries embed an OpenTUI native library built without FFmpeg, so they carry no LGPL video code, and the release archives and npm platform packages now include the licence notices of the libraries built into them.

### Patch Changes

- The `THIRD_PARTY_NOTICES` in the release archives and npm platform packages now also covers the Bun runtime built into house: it names Bun, JavaScriptCore and TinyCC, includes Bun's licence and the LGPL texts, and says where to get the matching source and how to rebuild the binary.
- Inside a git repo, the file list now comes from git itself, so it matches what git shows: a nested `.gitignore` can bring back a file a parent one excludes, the `.gitignore` files above the opened folder apply, as do `.git/info/exclude`, your global ignore file and `core.ignorecase`, and tracked files show even when an ignore rule matches them. Outside a repo, or when git isn't installed, house applies no `.gitignore` rules, as git wouldn't; repos inside the opened folder are still listed by git.
- house no longer checks the code-block highlighter before drawing its first screen, so it appears about 0.09s sooner. If the highlighter can't start, house still runs and code blocks show without colours, where before house refused to start.
- The update-available notice now waits until any other notice has cleared, so it no longer replaces the feedback for a key you just pressed.

## 0.13.0

### Minor Changes

- Filter text and file paths now always need a flag, because words without one are reserved for future commands: use `house --filter README.md` instead of `house README.md`, and put the file directly after `--serve`, as in `house --serve README.md --port 3000`.
- `house upgrade` installs the newest version with the tool that installed your copy, npm or Bun, and checks the result, so you no longer have to pick the right command. If anything goes wrong, it puts the old version back and prints the command to run by hand.

### Patch Changes

- Command line mistakes now get a fitting hint: `house --filter -draft` says how to filter by text that starts with a dash, `house README.md --serve` says where the file goes, and the word after a removed option such as `--sort` is reported instead of ignored.
- The macOS programs now have a valid code signature, the seal macOS uses to check that a file has not been altered, so macOS 27 and later should not stop `house` for having a broken one.

## 0.12.0

### Minor Changes

- `E` (open in editor) and `N` (new file) now work when neither `$VISUAL` nor `$EDITOR` is set (or both are empty): house opens the first of `vim`, `nano` or `vi` that is installed, and when the editor closes the footer says `opened in vim · set $EDITOR to choose your editor`. If none is installed, the footer says `no editor found · set $EDITOR or install vim or nano`.

  The footer now reports how every file action ended. After the editor closes it says `opened in <editor>`; a new file shows `created <name>` and a rename shows `renamed to <name>`, even if you closed the prompt before it finished, and a failure says what went wrong. Failures show in the theme's error colour. Editor failures now name the program and where it came from, for example `$EDITOR "vimm" not found`, `vim (from $EDITOR) exited 1` or `$EDITOR has no command in it` (instead of `editor not found: vimm`, `editor exited 1` or `no editor found`).
- The browser preview (`shift+o`) now shows the table of contents in a sidebar beside the document on wide windows and adapts its spacing on phones, so long documents stay easy to navigate at any size.

### Patch Changes

- The browser preview (`shift+o`) now shows clean heading text in its contents sidebar for headings with nested formatting, such as `***both***`, instead of leftover Markdown symbols. Its HTML cleaner also now treats a stray `<![CDATA[` the way a browser does, so text after it is no longer hidden.
- The browser preview (`shift+o`) now bundles DOMPurify 3.5.1, which Mermaid uses to sanitize diagrams, so the preview no longer ships a DOMPurify release with known security advisories.
- The file filter (`/`) now uses fuzzysort 4, which ranks a query that matches a whole word in the path, such as a folder or a hyphen-separated part of a file name, slightly higher than before. For example, filtering for `plan` now lists `docs/footer-plan.md` above `plans/006-core.md`, and filtering for `design` lists `design/overview.md` above `docs/designs.md`. The filter also treats a few look-alike characters as the same: `ø`, `ı`, `ł`, `đ`, `ð`, `ħ` and `ŧ` match their plain letters, dashes and the minus sign match `-`, curly quotes, `"`, `` ` `` and angle quotes match `'`, `…` matches `.`, and `\` and other slash variants match `/`.
- house now loads the browser preview server only when you open a preview (`shift+o` or `--serve`), so the reader reaches its first screen sooner.
- On a folder with many Markdown files, house now selects and opens the first file in the sidebar when the list finishes loading, instead of a file further down the list.
- The browser preview now shows relative images and videos (such as a README's demo recording or `../assets/logo.png` from a subfolder), served only from inside the folder house is browsing, and the preview URL now carries a per-session token so other pages in the browser can't read it.
- Reference-style Markdown links (`[text][label]`, `[text][]` and `[text]`) are now clickable in the reader like inline links: terminals with OSC 8 support get a hyperlink on the link text, and other terminals show the URL after it. Before, the reader showed only their text.
- When the file watcher cannot start, house no longer keeps showing that it is scanning: the spinner stops, the sidebar stops saying "Scanning", and the footer names the step that failed (scan, watch or file list) and its error instead of always saying "unable to read discovery root". If the file watcher breaks after the files are listed, the list stays and the footer shows a "live updates stopped" warning instead of a failure.

## 0.11.1

### Patch Changes

- `house --serve` now tells you when a newer version is available, printing the upgrade tip to stderr like the TUI does on quit. `--no-update-check` now actually turns the check off (it was ignored before; `NO_UPDATE_NOTIFIER=1` always worked). The update check also stops reading an unexpectedly large registry response instead of downloading and parsing all of it.

## 0.11.0

### Minor Changes

- `npm install -g @carlesandres/house` now downloads only a small launcher and the binary for your platform, with no other dependencies, so installs are faster and no longer print engine or peer-dependency warnings. It works on Node 22 or newer, and `house --version` now reports the version of the binary that actually runs.

## 0.10.3

### Patch Changes

- A Markdown file deleted or renamed while house scans the folder is now skipped, instead of failing the scan with "scan failed: unable to read discovery root".

## 0.10.2

### Patch Changes

- House now runs on OpenTUI 0.6 and Effect 4.0 stable, and its binaries are built with Bun 1.3.14, the oldest Bun that OpenTUI 0.6 supports.

  Over SSH, House now takes its color depth from `TERM` and `COLORTERM`. A truecolor terminal reached through a client that doesn't forward `COLORTERM`, such as the stock macOS ssh, now shows 256-color approximations: set `COLORTERM=truecolor` on the server, or forward it with `SendEnv COLORTERM` and the server's `AcceptEnv COLORTERM`.

## 0.10.1

### Patch Changes

- `house` starts again: 0.10.0 exited at launch with "markdown highlighter unavailable". Markdown and code highlighting now work in the installed binary.

## 0.10.0

### Minor Changes

- Browser previews now include static syntax highlighting, a native collapsible table of contents,
  and locally bundled Mermaid rendering with readable source fallbacks, so project documentation
  remains useful offline and when browser enhancement fails.

### Patch Changes

- Browser previews now sanitize authored HTML and URLs, apply a restrictive local-page policy, and
  serve only immutable built-in assets from loopback-validated requests.
- Releases now use Changesets: each pull request carries its own release note, and a bot keeps a
  "chore: version packages" pull request current, so publishing a version is a single merge.
- CI now runs the PTY suite (`bun run test:pty`) after workspace tests, so real-terminal regressions
  for editor, new-file, sidebar selection, status popover, and extension allow-list paths are gated.
- npm-installed `house` run from a deleted or inaccessible directory now says so and exits,
  instead of failing with an unknown error, so the fix (`cd` elsewhere) is clear.
- The Browser TUI now exits at startup if the markdown highlighter cannot initialize, instead of
  rendering raw source. CLI and standalone builds fail the same check.
- `house --root` pointing at a file, missing path or unreadable directory now prints an error before
  the TUI starts, instead of exiting silently, so the bad root is obvious.
- npm install smoke (and publish verification) now use Node `>=26.4.0`, matching OpenTUI 0.5.11’s
  engine floor so `engine-strict` installs succeed.
- CI and release workflows now pin every action to a commit SHA, kept current by Dependabot, so a
  moved or compromised tag cannot change what runs.
- Contributors now install dependencies with pnpm instead of Bun, so Dependabot can raise security
  alerts and open updates that include the lockfile. Bun still builds and runs house.
- `ROADMAP.md` is removed; planned work is now tracked in Linear (House team), with public items
  mirrored to GitHub issues, so plans no longer drift between a file and the issue tracker.
- Markdown headings, emphasis, and fenced code now highlight again. `web-tree-sitter` is pinned to
  OpenTUI's `0.25.10` peer so the highlighter can load `tree-sitter.wasm`.

## [0.9.0] — 2026-09-12

### Changed

- Opening a selected file now hides the Sidebar by default so the Reader gets the full pane; set
  `autoHideSidebar = false` or use `--no-auto-hide-sidebar` to keep the two-pane view.
- Release preparation now runs from a dispatchable GitHub workflow, and merging its PR creates and verifies the release, so publishing no longer depends on a clean local checkout or a long-running terminal.
- The publish job no longer waits for a GitHub `npm` environment reviewer, so creating the GitHub Release (or a `main` dispatch) is enough to ship. The environment still allows only `v*` tags and `main`.
- Empty CLI `--extensions` / `--show` again override file and env lists after the Effect 4.0.0-beta.107 bump, so an explicit empty allow-list still wins.
- House now runs on OpenTUI 0.5.9, matching `@house/ui` and the current renderer/input stack.

### Fixed

- Release preparation now creates GitHub-verified commits, so release pull requests satisfy the
  repository's signed-commit rule and can be merged normally.
- Release preparation now rejects stale managed branches, requests maintainer review, and reports
  dispatched CI on the pull request, so release approvals remain visible through GitHub and `gh`.
- Release preparation now passes GitHub authentication and step outputs through Turborepo, so
  dispatches can create release pull requests and start their CI.
- Shift+A no longer drops a hidden-file selection when toggling hidden files back on, so the original file is reselected after the re-walk.
- Theme resolution now keeps 8-digit hex alpha from bundled palettes, so muted and border tokens in themes like Cursor stay distinct from opaque text.


## [0.8.0] — 2026-08-30

### Added

- `@house/options` specs may declare `footer: { icon, activate? }` so House can derive clickable footer controls from the catalog; wrap's `W` indicator now comes from that opt-in instead of a hard-coded Browser entry.
- Footer `T` and `O` controls cycle theme and File Navigator browse order one step forward (with a short notice), so multi-value options are adjustable without leaving the keyboard-or-click chrome.
- Choice footer controls show a declared short abbreviation of the current value (for example `op` / `re`) instead of a fixed letter, so the chip itself reflects state between Activate clicks.


## [0.7.0] — 2026-08-30

### Added

- `?` opens the command palette outside text inputs (same action as `ctrl+p`), so a single-key discovery path works without stealing `?` from the filter, palette query, or name prompts.
- `R` (`shift+r`) renames the selected file's basename via the same prompt shell as New file, so nested files stay in place without leaving House.

### Changed

- Filter, command palette, and name prompts now use OpenTUI's single-line input, so left/right (and home/end) move the caret instead of only deleting from the end.


## [0.6.0] — 2026-08-24

### Added

- Internal `@house/options` package: a typed catalog for options whose initial values come from CLI, env, and config, and that can be changed during a session. House's scalar config (`theme`, `tone`, `focus`, `defaultRoot`, `width`, `wrap`) now resolves through it.
- File Navigator browse order is now configurable (`tree` or `recently-modified`) via `--order`, `HOUSE_ORDER`, and the `order` config key. The default is `recently-modified`, so the most recently updated files appear first.

### Changed

- `N` now prompts for a file name, creates an empty `.md` at the discovery root, selects it in the File Navigator, and opens it in `$EDITOR` / `$VISUAL`. It no longer launches a nameless editor session in the discovery root.
- Invalid `defaultRoot` values fail at load instead of warning and falling back to `"cwd"`.
- Theme and tone cycling now go through the options session and persist via the same catalog policy as other file-backed options.
- Large-tree File Navigator startup no longer waits for a topology-only warmup: the watcher
  subscribes before the first authoritative scan, missing ignore files are not probed, and the first
  visible batch can paint while the rest of the tree is still scanning.


## [0.5.2] — 2026-08-01

### Changed

- Converted the repository to a Turborepo monorepo with house under `apps/house`.
- CI, npm packaging, standalone builds, and release publishing now run through workspace tasks.
- Added local GitHub release/API verification with `vercel-labs/emulate`.
- Extracted the House-specific sidebar pane from Browser without changing behavior.
- House now uses the filesystem-aware File Navigator from `@house/ui/file-navigator` and the generic
  `@house/ui/sidebar` presentation boundary.
- File discovery now stays synchronized with live filesystem changes, with strict extension, hidden,
  ignore, and hard-skip policy applied to scanner membership.
- File navigation uses the package's fuzzy default behavior, including debounced query projection and
  stable selection through streaming and reordering.
- Selected-file updates, explicit refreshes, and stale reads are coordinated through reader invalidation
  epochs.
- Release builds now run filesystem mutation coverage inside the exact House artifact, with static
  Parcel hosts for the four supported targets and installed npm execution without Bun on `PATH`.
- Large-tree File Navigator startup now avoids redundant entry lookups and metadata work, uses a
  topology-only readiness pass, and preserves scanner order while streaming built-in tree projections.

### Fixed

- Streamed matches that rank ahead of the current row no longer change the selected file.
- Pressing Return before the filter debounce elapses now opens the post-flush matching file.
- A stable File Navigator ref now switches to the committed root instead of retaining its first root.
- Reader loads now reject stale path/epoch completions across selection, root, watcher, editor, and
  teardown changes; coalesced selected-file events trigger one fresh read.
- Standalone/npm binaries again render markdown with syntax highlighting. The compile step
  now embeds OpenTUI's tree-sitter parser worker and sets `OTUI_TREE_SITTER_WORKER_PATH`
  (same approach as OpenCode; see opentui#807).
- Release version bumps no longer retarget unpublished platform optionalDependencies in the
  monorepo lockfile, so CI can install before those packages are on npm. The published main
  package still pins platform packages to the release version.


## [0.5.1] — 2026-07-25

### Fixed

- Platform npm packages now preserve an executable `bin/house` after passing through GitHub Actions artifacts.

## [0.5.0] — 2026-07-23

### Added

- Added a lightweight `src/standalone.ts` CLI entrypoint for fast `--help` / `--version` exits and future compiled-binary builds.
- Added `bun run build:standalone` to compile and package per-platform standalone binaries.
- Added `bun run build:npm-packages` to prepare per-platform binary npm packages.
- Switched the published `house` bin to a small Node shim that loads the matching optional binary package.
- Added `bun run build:cli` + `prepack` to publish a bundled `dist/` package.
- Release publish now builds binaries on native runners (macOS arm64/x64, Linux arm64/x64), publishes the four platform npm packages, then the main package, and attaches `house-*.tar.gz` archives to the GitHub Release.
- Added `bun run version:set X.Y.Z` and release-time validation to keep the main and platform package versions in sync.

### Fixed

- Publish credentials now use least privilege: build jobs are read-only, while only the final publish job can write release assets or request an npm OIDC token.
- Manual publish dispatch now rejects refs other than `main` before building or publishing artifacts.
- Published package `files` now lists only `dist/bin.js` and `dist/index.js`, so standalone/npm binary build outputs under `dist/` are not packed into the main tarball.
- `build:cli` no longer wipes all of `dist/` (preserves `dist/release` and `dist/npm` during `prepack`).

## [0.4.14] — 2026-06-15

### Added

- Browser header now shows the active discovery root, and empty states reuse the same canonical root label for consistent launch context.

### Changed

- Footer hints are now limited to essential app controls, leaving other actions discoverable through the command palette.

## [0.4.13] — 2026-06-15

### Added

- Command palette now includes a `Copy file contents` action for the selected markdown file, copying the exact on-disk text to the system clipboard on macOS and Linux.

### Changed

- Reader wrapping is now a session mode toggled with `w`: `width` / `--width` defines the fixed wrap width, while `wrap` / `--wrap` / `--no-wrap` controls startup mode. The footer now keeps a persistent `W` indicator for wrap state.
- The built-in startup focus now defaults to `sidebar` instead of opening the filter prompt immediately; use `--focus filter`, `HOUSE_FOCUS=filter`, or `focus = "filter"` to keep the previous behavior.
- Removed `--sidebar` as a startup mode; the sidebar now starts visible and remains controlled interactively with `s`, `tab`, and `/` during the session.

### Fixed

- Footer status chrome, palette sizing, and reader wrap width calculations now stay within the visible pane.

## [0.4.12] — 2026-06-14

### Fixed

- Pinned the Effect runtime stack to the latest beta that does not pull `ini@7`, avoiding npm install engine warnings for users on older Node 22 installers.

## [0.4.11] — 2026-06-14

### Fixed

- Removed the package-level Node engine requirement so npm installs do not warn about `house` itself; Bun remains the supported runtime and installer path until standalone binaries land.

## [0.4.10] — 2026-06-14

### Added

- Active theme selection is now persisted globally, with hardened config saving that preserves symlinked config files.

### Changed

- Sidebar parent paths now middle-truncate in deep trees to keep filenames scannable.
- Markdown discovery now uses an extension allow-list for supported markdown file types.

## [0.4.9] — 2026-06-09

### Fixed

- Sidebar rows now keep a tighter single-space filename/path gap, and footer hint width calculation better handles wide glyphs.

### Changed

- Removed the experimental `--sort` option. The sidebar now consistently lists files before directories, so current-directory files appear before nested subtrees in the base list. This makes less-nested files naturally rank higher even without a search term. When a filter query is active the existing `filterFiles` / `rankFile` scoring (filename bias + strengthened depth penalties) still applies on top.

### Docs

- Demo recording now lives in `recordings/record-demo.sh`, with docs and recorded assets updated to match the new capture flow.

## [0.4.8] — 2026-06-02

### Fixed

- Discovery scan failures now render short, user-facing footer status instead of raw Effect diagnostics.
- Partial discovery warnings now show a compact footer trigger that opens root-relative skipped-directory details.
- Sidebar empty states now distinguish empty roots from zero-match filters with specific copy.
- Pane frames stay neutral while selected sidebar rows remain highlighted even when the sidebar is inactive.

### Docs

- Corrected usage docs and `--help` text: directory browsing is controlled by `--root` / `defaultRoot`; the positional path now seeds the initial browser filter query.
- Refreshed unified-browser docs, pruned shipped roadmap items, and updated demo tapes after the single Browser model landed.
- Added ADR 0001 documenting the decision to keep the current `marked`-based browser preview instead of adopting Streamdown for now.

### Changed

- Removed the separate file-target launch path: non-serve launches always open the browser over the discovery root, with any positional path applied as the initial sidebar filter.

### Tests

- Added reusable status popover coverage for parent-owned panels, long-line wrapping, and small-viewport clipping.

## [0.4.7] — 2026-05-27

### Added

- `--root <path>` and TOML `defaultRoot` let launches default to a configured browsing root while preserving explicit path arguments.
- Discovery/indexing status now shows a spinner in the chrome instead of only static text.

### Changed

- File actions now use uppercase `E` / `O` instead of lowercase `e` / `o`, adding a small amount of friction to edit and open-in-browser actions.
- Sidebar filtering now applies after a short debounce to reduce churn while typing.
- Filtered browsing now keeps the first match sticky/selected as results update.

### Fixed

- PTY typing coverage and footer hint tests now match the shifted file-action bindings.
- CI typechecking now satisfies exact optional prop typing in the release branch.

### Docs

- Removed the obsolete `CONTEXT.md` glossary and inlined the beta-term explanation into `DESIGN.md` with cleaned-up cross-references.
- ROADMAP shipped items were pruned after the covered work landed.

### Tests

- Browser test noise from React act warnings was reduced around the new filter behavior coverage.

## [0.4.6] — 2026-05-25

### Added

- Reader empty states now show one tip at a time and rotate through a relevance-ordered set of workflow hints.

### Changed

- Startup behavior now uses `--focus <sidebar|reader|filter>`, `HOUSE_FOCUS`, and TOML `focus = "..."`; the built-in startup default is now `filter`.
- Active filter/status metadata now uses the secondary theme token, matching opencode's use of `secondary` for active contextual metadata.
- UI theme consumers now use the opencode-aligned `primary` token directly for strong emphasis and selected foreground.
- UI chrome no longer uses house-only aliases (`surface`, `selectedBg`, `selectedBgInactive`), and background/backgroundPanel are no longer reordered by luminance.
- Sidebar filtering now ranks basename matches above folder-only matches and softly prefers current-folder files over deeper nested paths, while keeping empty-query tree order unchanged.

### Fixed

- Tabbing away from the sidebar filter now lands on the reader without dropping filter mode, and the next `Tab` restores focus to the filter input instead of the sidebar list.
- Batched key input no longer clears active filter focus unexpectedly during tab cycling.

### Docs

- Added semantic token usage guidance for supported theme tokens.
- DESIGN now documents the sidebar filter's basename-first, pure-function ranking model.

### Tests

- Added headless and PTY regression coverage for filter tab-cycle focus restoration.

## [0.4.5] — 2026-05-24

### Changed

- npm install/upgrade runtime baseline is now explicit: Node `>=22.22.2` is required when installing `@carlesandres/house` via npm, matching transitive engine requirements.

### Docs

- README now calls out the Node `>=22.22.2` requirement for npm-based install/upgrade.

### Tests

- CI now includes an npm global-install smoke matrix on Node `22.22.2` and Node `24` with `engine-strict=true`, catching runtime-floor regressions before release.

## [0.4.4] — 2026-05-24

### Added

- Discovery visibility controls: new `--show <list>` CLI flag, `HOUSE_SHOW` env var, and TOML `show = ["..."]` config, replacing boolean discovery toggles with explicit categories (`hidden`, `gitignored`).
- Session visibility toggle: `shift+a` flips discovery between the configured visibility set and showing all categories, preserving selection across the re-walk.

### Changed

- Discovery plumbing now uses a first-class visibility-category model so future categories can be added without reshaping CLI/config/TUI surfaces.

### Docs

- README updated for the discovery-show vocabulary (`--show`, `HOUSE_SHOW`, `show=[...]`) and the `shift+a` keybind.

## [0.4.3] — 2026-05-23

### Fixed

- Dependency alignment: bumped `effect` to `4.0.0-beta.70` to match `@effect/atom-react@4.0.0-beta.70`, removing npm `ERESOLVE overriding peer dependency` warnings during global installs.

## [0.4.2] — 2026-05-23

### Added

- Editor hand-off: press `E` to open the selected file in `$EDITOR`/`$VISUAL` (`#19`).
- Sidebar rows now render basename-first with segment-aware parent-path elision, improving scanability in deep trees.
- `ctrl+\\` clears an active sidebar filter query without leaving filter mode.

### Changed

- Sidebar filter input and command palette input now share a single `PromptRow` UI path for consistent rendering and behavior.

### Fixed

- Dev server SSE stream (`/__reload`) now stays open past Bun's 10s idle timeout.
- Filter Escape behavior no longer reverts to the pre-filter selection; Escape now closes/clears filter predictably.

### Docs

- README synced with current features, options, keys, and config behavior.
- Windows support is now documented as POSIX-only for this release line, with tracking issues linked.
- ROADMAP docs updated for release tooling and standalone-binary epic breakdown.

### Tests

- Added PTY regression coverage for selection background behavior.
- Added sidebar coverage for basename+parent rendering and `fitTail` behavior at very narrow widths.

## [0.4.1] — 2026-05-22

### Added

- Header chrome: borderless one-row identity strip above the panes carries the ⌂ brand mark and running version. Renders in the Browser UI for both directory and named-file launches. Hidden on terminals shorter than 20 rows so tight panes keep the reader breathable.

## [0.4.0] — 2026-05-21

### Added

- Command palette v1: `ctrl+p` opens a modal palette with visible browser commands derived from the keymap, including quit, sidebar toggle, help, filter, open-in-browser, and theme controls.
- Palette search uses a small tiered scorer so empty queries stay in keymap order while typed queries rank stronger title and word-boundary matches.

### Fixed

- Reader scroll focus is suspended while overlays are open, preventing palette arrow navigation from scrolling the markdown pane behind the modal.

### Tests

- Added command-palette interaction coverage plus scroll regression checks.

## [0.3.1] — 2026-05-17

Beta release gates (DESIGN §10.2) closed.

### Fixed

- Language-tagged fenced code blocks no longer disappear while markdown highlighting settles. `house` now uses opentui `0.2.12`, which includes markdown/code-block rendering fixes, and the browser pane no longer remounts markdown for one file while still holding another file's loaded content.
- Strikethrough text (`~~strike~~`) now renders distinctly (dim + muted foreground) instead of as plain body text. opentui's syntax-style API has no true strikethrough attribute; this is the closest visual we can produce, documented in DESIGN §5.1.

### Changed

- Reduced re-renders and allocations in `Browser` / `Footer` hot paths.
- DESIGN §10.2 test gate rephrased to target the integration surface house owns (the tree-sitter scope map) rather than re-testing opentui's renderer; `test/theme-syntax-map.test.ts` enforces scope coverage for every node type §5.1.3 promises.

### Docs

- README embeds the recorded demo asset; `recordings/` holds the capture workflow.
- `CONTRIBUTING.md` documents the `captureSpans()` / `MockTreeSitterClient` / `TestRecorder` testing patterns and the "before blaming `<markdown>`" stale-watcher debugging checklist.

## [0.3.0] — 2026-05-16

### Changed

- **Project renamed from `openmdr` to `house`.** The npm package is now `@carlesandres/house`; `@carlesandres/openmdr` is deprecated and will not receive further releases. The CLI binary is now `house` (was `openmdr`). The GitHub repository moved to `https://github.com/carlesandres/house`; GitHub auto-redirects old URLs and issue/PR numbers are preserved. The theme schema file moved to `schema/house-theme.schema.json` and its `$id` is now a GitHub URL on the new repo.
- `/` is no longer reserved (DESIGN.md §7.3) — it now drives the filter input.

### Added

- `--sort <mode>` flag selecting the per-directory group order in the sidebar. `dirs-first` (the existing default) keeps directories above files; `files-first` flips it, surfacing top-level files like `README.md` before nested subtrees.
- `/` opens a filter input at the bottom of the sidebar. Typed characters narrow the list with a fuzzy subsequence match on the file's relative path; matches are re-ranked by score (word-boundary and consecutive-character bonuses). Esc clears the query and closes the filter; Return closes it and focuses the reader on the highlighted match.

## [0.2.1] — 2026-05-13

### Added

- Footer hint row in the browser pane, generated from the keymap so the visible hints stay in sync with the bindings.
- `ROADMAP.md` as the single index of planned work; footer/header chrome issues registered there.

### Changed

- Sidebar toggle rebound from `\` to `s`.
- Help overlay: theme keys (`t` / `T` / `L`) now cycle while the overlay is open; the help hint label switches to `close` while the overlay is showing.
- `DESIGN.md` §5.3 expanded with competitive-review gaps; keys reserved for history and bookmarks.

### Fixed

- Footer falls back to the bare first key on ultra-narrow viewports.
- `q` quit is stubbed on the help-open context (regression-tested).

## [0.2.0] — 2026-05-11

### Added — themes

- **33 bundled JSON themes** selectable via `--theme <id>`: `aura`, `ayu`, `carbonfox`, `catppuccin`, `catppuccin-frappe`, `catppuccin-macchiato`, `cobalt2`, `cursor`, `dracula`, `everforest`, `flexoki`, `github`, `gruvbox`, `kanagawa`, `lucent-orng`, `material`, `matrix`, `mercury`, `monokai`, `nightowl`, `nord`, `one-dark`, `opencode`, `orng`, `osaka-jade`, `palenight`, `rosepine`, `solarized`, `synthwave84`, `tokyonight`, `vercel`, `vesper`, `zenburn`. Token values sourced directly from each upstream's canonical palette via `dev/build-themes.ts`.
- **`--tone dark|light`** flag to select the variant of a theme. Defaults to `dark`. Not all themes have a well-tuned light variant; quality is best-effort for those.
- **JSON theme format**: each theme is a `{defs, theme: {dark, light}}` file validated against `schema/openmdr-theme.schema.json`. The format mirrors opencode's TUI theme shape; `defs` supports variable substitution.
- **`dev/build-themes.ts`**: fetches themes from the opencode GitHub API, strips diff tokens, resolves variables, and regenerates `src/theme/loader.ts`. Supports `GITHUB_TOKEN` and `--dry-run`. Not shipped in the npm package.
- **Runtime theme cycling**: press `t` / `T` to step forward / backward through all themes without restarting. Press `L` (shift+l) to toggle between dark and light tone. Works in the Browser UI for both directory and named-file launches. Theme changes take effect immediately; syntax highlighting rebuilds with the new palette.

### Changed

- Theme system replaced: derivation engine (`derive.ts`) and the 12 TS-value themes removed in favour of the JSON format above. The `ColorPalette` interface is unchanged; existing consumers (`Browser`, `App`, `HelpOverlay`) required no changes beyond the re-render wiring.
- `--theme` default changed from `dark` to `opencode` (the opencode project's own palette).
- Effect Atoms (`@effect/atom-react`) wired for re-render signalling: `themeAtom` holds `{ id, tone }`; `RegistryProvider` wraps both render paths in `index.tsx`.

## [0.1.0] — 2026-05-10

The v1 MVP, published as `@carlesandres/openmdr` on npm.

### Added — TUI

- Two-pane browser: sidebar + reader, with a focus model, sidebar visibility toggle (`\`), and a `?` help overlay generated from the bindings array.
- Single-file mode when invoked on a file path.
- Themes: dark + light as typed `ColorPalette` values, mutable singleton consumer, selected via `--theme`.

### Added — discovery

- Recursive walk from the path argument (or cwd), limited to markdown extensions.
- Honors `.gitignore` (root + nested).
- Hard-skips `node_modules`, `.git`, `.venv` (always, even with `--all`).
- Does not follow symlinks.

### Added — CLI

- `--help`, `--version`, `--width <N>`, `--all`, `--theme <id>`.

### Added — keymap

- `KeyBinding[]` with `id` / `description` / `keys` / `group` / optional `when` / `run`. Single source for both `useKeyboard` dispatch and the help overlay.
- Bindings: `j`/`k` + arrows, shift-jump, page/half-page, `g`/`G`, `return`/`l`/`→`, `escape`/`h`/`←`, `[`/`]`, `tab`, `\`, `?`, `q`/`ctrl+c`. Reserved (not bound): `/`, `r`.

### Added — release infra

- Distribution as `@carlesandres/openmdr` on npm (Bun runtime required on user's `PATH`, no compiled binary). Modeled on ghui.
- `.github/workflows/ci.yml`: typecheck, lint, format:check, test, and `npm pack --dry-run` on every push and PR.
- `.github/workflows/publish.yml`: `release: published` triggers `npm publish` via Trusted Publisher (OIDC, no token), with a tag-vs-`package.json`-version assertion before publish.
- `.oxfmtrc.json`: pinned formatting so `format:check` is meaningful.

### Added — docs

- `DESIGN.md`: foundational design doc (13 sections; §3 non-goals, §5.3 deferred, §7.3 reserved keys, §10 v2 gates, §12 deferred patterns with triggers).
- `README.md`, `CONTRIBUTING.md`, `AGENTS.md` (cookbook for AI assistants), `LICENSE` (MIT).
- Issue templates (bug + feature + blank), PR template. All communication routes through GitHub issues.

### Added — tests

- 75 headless tests via `testRender` + `captureCharFrame` + `mockInput`.

### Out of scope (deliberate, see DESIGN.md §3 / §5.3)

Search, stdin, URL fetching, cross-file link following, `$EDITOR` hand-off, syntax highlighting, persistent config, OS-appearance auto-detect, single-binary distribution (issue [#2](https://github.com/carlesandres/openmdr/issues/2)), Homebrew tap. All tracked.

[0.9.0]: https://github.com/carlesandres/house/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/carlesandres/house/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/carlesandres/house/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/carlesandres/house/compare/v0.5.2...v0.6.0
[0.5.2]: https://github.com/carlesandres/house/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/carlesandres/house/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/carlesandres/house/compare/v0.4.14...v0.5.0
[0.4.14]: https://github.com/carlesandres/house/compare/v0.4.13...v0.4.14
[0.4.13]: https://github.com/carlesandres/house/compare/v0.4.12...v0.4.13
[0.4.12]: https://github.com/carlesandres/house/compare/v0.4.11...v0.4.12
[0.4.11]: https://github.com/carlesandres/house/compare/v0.4.10...v0.4.11
[0.4.10]: https://github.com/carlesandres/house/compare/v0.4.9...v0.4.10
[0.4.9]: https://github.com/carlesandres/house/compare/v0.4.8...v0.4.9
[0.4.8]: https://github.com/carlesandres/house/compare/v0.4.7...v0.4.8
[0.4.7]: https://github.com/carlesandres/house/compare/v0.4.6...v0.4.7
[0.4.6]: https://github.com/carlesandres/house/compare/v0.4.5...v0.4.6
[0.4.5]: https://github.com/carlesandres/house/compare/v0.4.4...v0.4.5
[0.4.4]: https://github.com/carlesandres/house/compare/v0.4.3...v0.4.4
[0.4.3]: https://github.com/carlesandres/house/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/carlesandres/house/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/carlesandres/house/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/carlesandres/house/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/carlesandres/house/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/carlesandres/house/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/carlesandres/house/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/carlesandres/house/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/carlesandres/house/releases/tag/v0.1.0
