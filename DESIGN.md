# house — Design

> **Status:** Draft.
> **Inspiration:** [`glow`](https://github.com/charmbracelet/glow) (Go, bubbletea/glamour).
> **Stack target:** [`opentui`](https://github.com/anomalyco/opentui) on Bun + TypeScript.

## 1. Overview

`house` is a TUI-first markdown reader for the terminal. In folder mode it opens in a discovery root (the current directory by default, configurable with `defaultRoot`, or the folder named in `house open <folder>`), shows a sidebar of markdown files, and renders the selected file in an adjacent reader pane. In single-file mode (`house open <file>`) it shows only that file (§7.4). It is meant to be a great daily-driver for reading local project docs, and a showcase for what `opentui` can do in a real app.

It is explicitly **not** glow rewritten in TypeScript: glow's center of gravity is a CLI formatter that also happens to have a TUI; ours is a TUI that also happens to have a minimal CLI.

## 2. Goals

- Be the most pleasant way to read markdown sitting on your local filesystem.
- Take full advantage of `opentui`'s layout primitives — typographic, whitespace-rich presentation rather than the dense terminal aesthetic glow inherits from its rendering stack.
- Provide a foundation that can grow into a documentation explorer (cross-file navigation, search) without architectural rework.
- Serve as a learning vehicle for [Effect](https://effect.website) — the author has not used it before and wants to build production familiarity with it on a realistic but bounded codebase. In practice Effect ended up in only a few files, and the Effect architecture once planned (§9.3) was not adopted; see §8.
- **Show it running.** house has its own web page with a demo video of the real app, and near the top of the README a smaller looping image of the same video. The published film was made outside this repo, from recordings of real house screens (0.18.1) animated with Bloodshot. `bun run record-demo` still makes the earlier, VHS-based video, and copying its files over would replace the film (`CONTRIBUTING.md`, "Demo recordings").

## 3. Non-Goals

These are hard non-goals. We will say no to PRs that pull in this direction.

- **Not an editor.** No buffer, no insert mode, no in-app editing. Explicit file actions may touch the disk: **New file** (`N`) creates an empty markdown file at the Discovery Root (exclusive create, never overwrite) as a prelude to `$EDITOR`; **Rename** (`R`) changes only the basename of an Action Target in place (no Move, no overwrite); **Move to trash** (`D`) moves one file, the Action Target named in a confirmation, to the system trash, and never deletes it, not even when no trash can take it. None is an in-app buffer.
- **Not Windows-supported in v1.** Target platforms are macOS and Linux. Bun runs on Windows, but `house` has never been validated there — see the tracking epic [#129](https://github.com/carlesandres/house/issues/129) for the gap list. We will not block PRs that incidentally improve Windows compat, but we will not accept Windows-only complexity until the tier is explicitly chosen.
- **Not an exporter.** No HTML, PDF, or image output.
- **Not a cloud / sync service.** Glow had a stash feature; it was removed. We will not reintroduce that class of feature.
- **Not a general-purpose pager.** We will not try to replace `less`. Piping arbitrary text into `house` is out of scope.
- **Not a custom-stylesheet platform** in v1. No user-supplied JSON/YAML theme files. Themes are bundled opencode-derived definitions shipped with the binary.
- **No custom TUI markdown parser.** v1 uses opentui's built-in `<markdown>` renderer. The separate
  browser preview uses Marked behind an extractable rendering API. We reserve the right to swap the
  TUI to a custom remark/mdast pipeline only if a concrete need forces it.
- **No settings from environment variables.** Settings come from the flags, then the config file, then the defaults; a third place to set the same thing is not worth its upkeep. Variables that are not house settings, such as `XDG_CONFIG_HOME` and `NO_UPDATE_NOTIFIER`, still apply.

## 4. Target User & Use Cases

The primary user is a **developer reading local docs**: someone who has a repo open, wants to skim the README and `docs/`, and would rather stay in the terminal than open a browser or VS Code preview.

The likely future user is a **documentation explorer**: someone pointing `house` at a `docs/` tree (or a wiki, or an Obsidian vault) and navigating it like a small static site. v1 is built so this is reachable, not delivered.

Out of scope for both: scripts piping markdown through a CLI formatter (glow's other persona). We will keep stdin support on the post-beta list, but it is not the design center.

## 5. Product Scope

### 5.1 v1 — MVP

v1 began as a personal-use MVP to prove the architecture and UX. The current supported distribution, and the one the public launch ships with, is the four-target npm binary path and the GitHub Release archives; the Homebrew tap follows after launch (§10.5, ADR 0004).

v1 ships when (the original v1 checklist; items marked _historical_ describe what v1 shipped, not the current app):

1. `house` opens a TUI with a sidebar of `.md` / `.markdown` files discovered recursively from the configured discovery root (default cwd), plus any extra extensions configured by the user. `house --filter <text>` seeds the initial sidebar filter query; every launch except `house serve` uses the Browser model from §7.4. _(Since HOU-218, `house open <file>` starts the Browser in single-file mode, with no sidebar.)_
2. Discovery leaves out what git ignores (§6), skips `node_modules` / `.git` / `.venv` unconditionally, and does not follow symlinks.
3. Selecting a file renders it in the reader pane with support for: headings, paragraphs, lists (ordered, unordered, nested), blockquotes, GFM tables, inline emphasis (bold, italic, and strike — strike drawn with the terminal's strikethrough style, in the muted colour), inline code, links (rendered, not followed), images-as-alt-text, horizontal rules, fenced code blocks, including language-tagged fences.
4. The keymap in §7.2 works end-to-end, including the help overlay. _(Historical: the command palette, `ctrl+p` / `?`, has since replaced the help overlay.)_
5. Dark and light themes ship; `--theme dark|light` selects (default `dark`). Terminal-background auto-detect is deferred to beta (§12). _(Historical: 33 bundled themes now ship; `--theme <name>` defaults to `opencode` and `--tone dark|light` sets the tone, default `dark`.)_
6. `width` / `--width N` controls the reader wrap column (default 80), while `wrap` / `--wrap` / `--no-wrap` controls whether the session starts with fixed-width reader wrapping enabled. During a session, `w` toggles between the fixed wrap width and filling the reader pane. `align` / `--align left|center` (default `left`) sets where the fixed-width column, front matter included, sits in the reader pane: against the left edge or with equal margins. It never changes text alignment inside the column and has no visible effect while wrap is off. During a session, `a` steps to the next value; nothing is written to the config file.
7. The app ships as Bun standalone archives and through four-target npm platform packages. Supported
   npm installs run without Bun on `PATH`; standalone runners use the matching static Parcel host.
8. `README.md` covers install + run; `DESIGN.md` reflects shipped behavior.

**v1 status: shipped** (see `LICENSE`, `README.md`, and the commit log up to and including the LICENSE commit). Subsequent work targets the release quality gates in §10 and the deferred items in §5.3.

There is no performance gate, no coverage gate, and no public release in v1.

### 5.2 beta — Public release gates

`beta` is when we put the project in front of strangers. The gates are in §10. Note that `beta` here describes a release _state_ (the first public announcement), not a semver version. The release itself may ship as `0.x` or `1.0`.

### 5.3 Deferred / future

The deferred list is the set of open feature issues, tracked in the maintainer's Linear House team (which owns priority and status) and mirrored to public GitHub issues where one exists. Imported issues keep their numbers (HOU-n = #n). Confirmed competitive gaps against mdcat / frogmouth / mdr (issue #16) are labelled `competitive-gap` in Linear: #26, #29, #30, #31, #33. Markdown links (#32) render as OSC 8 hyperlinks on terminals that OpenTUI detects as supporting them, and as the link text followed by the URL elsewhere; `apps/house/test/pty/markdown-links.test.ts` checks the raw bytes. Two items still need a design pass before concrete issues: custom per-file actions (HOU-257, #281) and broader mouse polish (HOU-258, #283; the sidebar filter row is #67).

Key reservations for deferred features (search, navigation history, bookmarks, etc.) live in §7.3 — consult that section before binding new keys.

### 5.4 Current focus

house is publicly launched. It installs from npm and from the GitHub Release archives (§10.5). The launch scope was deliberately narrow, daily-driver essentials only. Release gate gaps that were not fixed before launch are tracked as their own issues or, where the maintainer waives them, noted in §10.

Post-launch follow-ups are the Homebrew tap (#51), measuring the §10.1 performance targets with a checked-in benchmark (#331), and File Navigator startup performance on large trees (#242). Full-text search and fuzzy title/content search (#202, #203) are spikes, labelled `spike`: worth exploring, but not the next work.

Everything else in the backlog is an idea with no commitment to ship. Issues are grouped by `area:*` labels (navigation, rendering, config, and so on).

## 6. Discovery Rules

| Rule         | v1 behavior                                                                                                                               |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Root         | The folder `house open <folder>` names if given, else `defaultRoot` in the config file (`cwd` or `git`), else `cwd`. `--filter` does not set the discovery root. Single-file mode discovers nothing (§7.4). |
| Recursion    | Unbounded depth from root.                                                                                                                |
| Extensions   | `.md`, `.markdown`, plus user-configured extras. Extra extensions are opt-in via `--ext` or `extensions = []`.                             |
| Ignore files | Inside a git repo, house lists what `git ls-files --cached --others --exclude-standard` lists, so every ignore source git reads applies and tracked files show even when a rule matches them. Outside a repo, or when git is missing or refuses the repo, the folder is walked with no ignore rules, and any repo the walk finds is listed by git. A folder its own repo ignores is walked. `--show gitignored` walks everything. |
| Hard skips   | `node_modules`, `.git`, `.venv` (always, even with `--show`).                                                                             |
| Hidden files | Skipped by default; `--show hidden` to include.                                                                                           |
| Symlinks     | Not followed (loop hazard). `house open` resolves a link it is given to the file it points to (§7.4).                                                                                                               |
| Order        | `recent` (default): filesystem `mtime` descending, then tree order, then relative path. Nested files may precede root files when they were modified more recently. `tree`: files before directories, alphabetical within each group, so current-directory files appear before nested subtrees. Selected via `--order` or `order` in the config file. `o` switches it for the session. The Sidebar shows headings for each order (§7.1). |

Discovery is a **non-trivial product decision** — users notice when their mental model of "what shows up" doesn't match. Changing these rules is a versioned change.

**First scan.** The File Navigator scanner (`scanFiles` in `@house/ui/file-navigator`) walks the whole tree before the sidebar lists anything: the sidebar shows its loading state while the footer shows that discovery is running, and the complete, ordered list then appears at once (Invariant 9). Cancellation is best-effort: the scan checks its `AbortSignal` between entries, but a single in-flight `readdir` on a slow filesystem still runs to completion. Per-walk traversal caps are tracked in #80/#81.

## 7. UX Architecture

### 7.1 Layout — wide two-pane, narrow single-pane stack

Layout shape switches on viewport. The boundary is `canFitInline(width)` — true when `SIDEBAR_MIN + DIVIDER + READER_MIN` (69 cols) fits side-by-side.

**Wide (≥ 69 cols) — inline two-pane.** Two pieces of state: `shown` (the user's sticky sidebar preference) and `focus` (which pane has the keyboard). Visibility is derived:

```
visible = shown || focus === "sidebar"
```

That rule means a hidden sidebar becomes reachable just by focusing it (via `/`, `tab`, Reader
Back, or `s`), without a separate "open sidebar" operation.

**Narrow (< 69 cols) — single-pane stack.** Only one pane renders at a time, filling the entire pane area. `focus` is the single source of truth for which screen is up; `shown` is silently ignored for render but kept in sync so a later resize to wide opens with the right pane visible. No drawer, no overlay — the reader doesn't render underneath the sidebar.

Width is a pure function of viewport, decoupled from visibility:

```
resolveSidebarWidth(viewport, preferred) =
  clamp(preferred, SIDEBAR_MIN, viewport - DIVIDER - READER_MIN)
```

No option sets the sidebar width yet (§12), so `preferred` is derived from viewport (`floor(width * 0.16)` clamped to `[28, 60]`).

**File list headings.** With no filter applied, the Sidebar groups files under muted headings. In `tree` order a heading is the path of the files' folder, and files directly in the discovery root come first with no heading. In `recent` order the headings are Today, Yesterday, This week (2 to 6 days ago) and Older, by the local calendar day of the last change, not by 24-hour periods; a time in the future counts as Today. A row under a heading is indented and shows only the file name; in `recent` order the folder follows in the muted colour when two or more listed files share a name. A long heading is shortened in the middle. While a filter is applied there are no headings, and each row is the file name followed by its folder. Headings are presentation only (Invariant 1): moving, jumping and paging skip them (§7.2), and the selected file stays in view, together with its heading when it is the first file under it and the pane has room for both. The generic Sidebar draws the heading its caller gives each item and knows nothing about files; the File Navigator decides it from the order its list was really sorted in, so changing the order never puts one order's headings over a list sorted the other way.

Browser owns responsive visibility and the wide/narrow pane composition. Once it supplies the
resolved variant, width, height, visibility, and active state, `@house/ui`'s `FileNavigator` owns the
navigator frame, rows, empty-state placement, and retained visible window.

**Single-file mode** (§7.4) has no Sidebar: the Reader fills the pane area at every width and always has the keyboard, so neither layout shape, `shown` nor `focus` changes anything there.

**Launch and Open file** — `shown=true` at launch, so every viewport boots with the Sidebar visible.
The startup-only `autoHideSidebar` Option defaults to `true`. A confirmed **Open file** with a real
selection sets `shown=false` and focuses the Reader; with the Option disabled it preserves `shown`
and only focuses the Reader. Selection movement and automatic selection never change visibility.
`s`, `/`, `tab`, and Reader Back retain their existing reveal/focus behavior.

**Resize** — switching layouts preserves intent:

- wide → narrow: whichever pane was focused becomes the single visible screen.
- narrow → wide: the visible pane becomes the focused inline pane; the other pane appears according to the wide visibility rule.

**Filter discoverability** — the active query stays visible in the sidebar filter row. Filter actions that are not in the footer (`/`, `ctrl+\`) remain available through the command palette rather than adding contextual footer hints.

**Footer vs. reader tips** — these surfaces do different jobs. The footer is operational chrome: two shortcuts, `? help` and `q quit`, plus Notices, scan progress and the `!` scan warning. `?` opens the command palette, which lists every other action and the key for each that has one. Changing browse order, with `o` or the palette, lasts for the session: the config file is not rewritten. When space runs out, scan progress shortens first, then `q quit` drops, then `!`, and `? help` goes last. While the filter, the palette or a name prompt is open, `?` and `q` are typed characters, so the footer shows no shortcuts.

**Header and footer cells share one background.** No cell in the first or last row may have a different background from the rest of its row: some terminals extend the colour of the edge cells into the window margin, so a badge there spills out of its line. Show state with text colour or weight instead. Nothing in either row is clickable unless it plainly looks it.

**Scan warning.** A coloured `!` in the footer means some folders could not be read, or live updates stopped. The palette command **Show scan warning**, present only while there is a warning, opens the details; `escape` closes them.

**Reader tips.** The reader empty state is product guidance: one short natural-language sentence about a capability or workflow, usually naming the relevant key (`/`, `ctrl+\`, `tab`, `ctrl+p`) but not trying to mirror the footer one-for-one. Tips are ordered by relevance and rotate one-at-a-time each time the reader empty state appears; clarity of feature guidance wins over strict derivation.

```
wide, shown=true, inline           narrow, focus=sidebar, tree order
┌────┬─────────────────┐           ┌──────────────────────┐
│ ▸R │ # Title         │           │ ▸ README.md          │
│ do │                 │           │   docs               │
│   g│ Body...         │           │     guide.md         │
└────┴─────────────────┘           └──────────────────────┘
```

This is more work than glow's sequential full-screen views, but it is what `opentui`'s layout system was designed for, and it is the natural seed for the future doc-explorer (a tree sidebar already in the right place).

### 7.2 Keymap — v1

Conventions follow `ghui` (escape-to-back, return-to-confirm, vim letters as arrow-key siblings) rather than glow.

| Key                                                       | Action                                                 |
| --------------------------------------------------------- | ------------------------------------------------------ |
| `j` / `k`, `↑` / `↓`                                      | Move selection / scroll line                           |
| `shift+j` / `shift+k`                                     | Jump (8 lines)                                         |
| `space` / `b`, `pagedown` / `pageup`, `ctrl+d` / `ctrl+u` | Page / half-page                                       |
| `g` / `G`                                                 | Top / bottom                                           |
| `return`, `l`, `→`                                        | Open file / focus reader / optionally hide Sidebar     |
| `escape`, `h`, `←`                                        | Back / focus sidebar                                   |
| `[` / `]`                                                 | Previous / next file in list (from reader)             |
| `tab`                                                     | Toggle focus between sidebar and reader                |
| `s`                                                       | Toggle sidebar visibility                              |
| `w`                                                       | Toggle reader wrap                                     |
| `a`                                                       | Toggle reader alignment (left / center); with wrap off, choosing center shows a Notice and leaves wrap off |
| `o`                                                       | Toggle browse order (`recent` / `tree`) for the session; keeps the selection |
| `N`                                                       | Prompt for a name, create an empty `.md` at the discovery root, select it, open in the editor `E` uses |
| `R`                                                       | Prompt to rename the selected file's basename (same parent; no Move) |
| `D`                                                       | Ask, then move a file to the system trash: the selection from the Sidebar, the Reader File from the Reader (§7.8) |
| `/`                                                       | Open filter input (basename-first fuzzy match on path) |
| `O`                                                       | Open the selected file as HTML in the browser preview  |
| `E`                                                       | Open the selected file in `$VISUAL`, else `$EDITOR`, else the first of `vim` → `nano` → `vi` on `PATH` (a Success Notice names a fallback); reload after |
| `r`                                                       | Reload the Reader File from disk at once, keeping the reader's place (§7.7) |
| `t` / `T`                                                 | Next / previous theme                                  |
| `L`                                                       | Toggle dark / light tone                               |
| `A`                                                       | Toggle hidden + gitignored entries for the session     |
| `ctrl+\`                                                  | Clear the filter and edit a new query                  |
| `?`, `ctrl+p`                                             | Command palette (`?` only when no text field is focused; while typing in filter / palette / prompts, `?` inserts a literal `?`) |
| `q`, `ctrl+c`                                             | Quit                                                   |

In the Sidebar, moving, jumping and paging count files, never headings: a page moves the selection eight files, whatever the headings between them.

The filter is a modal-edit input rendered as a row inside the sidebar (above the file list, suppressed on an empty vault). Three reachable states: **idle** (`/ filter…` placeholder), **editing** (`/<query>▏` while the modal is open), and **applied** (`/<query>` after `Return` commits; the list stays narrowed and Reader navigation keys operate on the filtered set). Empty query preserves the selected browse order (`tree` or `recent`). Non-empty query ranking is relevance-first on the relative path, then the selected browse order, then relative path. `Esc` closes the modal without reverting — the typed query is kept as the applied filter, so re-opening with `/` resumes editing it. `Ctrl+\` is the single "clear filter" chord, deliberately a chord (not a bare key) so it works _inside_ the filter input without colliding with typed characters: from outside the modal it clears the applied filter and reopens for editing; from inside the modal it clears the current input and stays in editing mode. `Ctrl+U` is _not_ overloaded for this — it stays reserved for sidebar/reader half-page-up to avoid mental overload. The footer stays fixed; clear/filter affordances are exposed by the sidebar filter row and command palette. `Return` on a real match is an **Open file** action and applies `autoHideSidebar`; `Return` on a zero-match list is treated as `Esc` (close, keep the query applied). `Backspace`/`Delete` while the query is empty closes the modal — the slash _is_ the prompt, so deleting it dismisses the prompt. Pattern adapted from ghui's PR list (a filter row that lives inside the list it filters), not from hunk's StatusBar.

### 7.3 Reserved keys (future)

Do not bind these in v1:

| Key                 | Reserved for                      |
| ------------------- | --------------------------------- |
| `B`                 | Bookmarks panel                   |
| `ctrl+[` / `ctrl+]` | Navigation history back / forward |

`E` (open in `$EDITOR`), `N` (prompt-create-select-edit at the discovery root), `R` (basename rename via the same prompt shell), `D` (move to trash, §7.8), `r` (Reload) and `O` (open externally, currently HTML browser) are shipped — see the keymap. The browser preview uses an extractable Marked renderer with sanitized HTML, static Shiki highlighting, native document contents, and locally bundled Mermaid enhancement; see [`docs/adr/0001-streamdown-preview-renderer.md`](./docs/adr/0001-streamdown-preview-renderer.md). This does not change the independent OpenTUI renderer. Reload semantics: `E`'s post-edit reload is automatic. A change made outside house does not replace the reader's text; a Notice in the footer says that the file changed on disk (§7.7), and `r`, or opening the file again, loads the new text. See [`docs/adr/0003-rename-basename-prompt.md`](./docs/adr/0003-rename-basename-prompt.md).

### 7.4 Unified browser model

**Status: implemented and shipped.** The principles below describe the current Browser and File
Navigator contract.

The Browser is the only render target (besides `house serve`), and it starts in one of two modes, chosen at launch:

| Command | Mode |
| -- | -- |
| `house open <file>` | **Single-file mode**: only the document |
| `house open <file> --sidebar` | **Folder mode**, with the file selected |
| `house open <folder>`, or `house` on its own | **Folder mode** |

The principle behind the rules: when the user states an explicit intention that isn't unsafe, house tries to fulfil it. Someone who names one file wants to read that file, so `house open <file>` shows it without the sidebar, the scan of the folder around it and the attention both take, most of all in a narrow pane beside other work; `--sidebar` asks for the folder too. The mode can't change while house runs (HOU-386). Both modes use the same width, wrap, alignment and theme settings.

**Folder mode** is Browser + sidebar + reader. The differences between "I named a file" and "I named a directory" collapse into three inputs: which folder is the discovery root, what filter query is preloaded, and, for `house open <file> --sidebar`, which file is selected first. Invariants 1 to 9 below are about folder mode.

**Single-file mode** is the reader alone. No File Navigator is mounted, so nothing is scanned and nothing is listed: the Browser stands one record of the file in for the navigator's list and selection, so the reader and the file actions treat it as a selected file. It keeps scrolling, wrap, alignment, theme, tone, copy, reload, the Notice about a change on disk (§7.7), open in browser, open in editor, the command palette and quit. It has no sidebar, filter, browse order, hidden files switch (`A`), previous and next file, New file, Rename or Move to trash: their bindings are gated on folder mode, so their keys do nothing and neither the palette nor the footer offers them, and the Reader always has the keyboard, so `tab`, `s` and Reader Back do nothing either. In place of the File Navigator's watcher, `apps/house/src/io/watchFile.ts` watches the file's folder, not recursively, so a file in the home folder or `node_modules` costs one watch, and the terminal regaining focus still checks the file. A watch that stops is the `!` warning that live updates stopped (§7.1).

- **Which files open.** Any Markdown file the user names, even hidden, ignored by git, or in a folder the scanner never enters (`node_modules`, `.git`, `.venv`): the user named it, and nothing else is listed. Other extensions still need `--ext`. A linked file opens the file it points to; the folder stays as typed.
- **Options about the sidebar.** `--order`, `--focus`, `--show`, `--auto-hide-sidebar` and `--no-auto-hide-sidebar` have nothing to act on, so on the command line with a file and no `--sidebar` they fail with exit code 2 and suggest `--sidebar`; in the config file they are ignored without an error (their values are still checked, as for every launch). `--filter` with a file is an error in both modes. `defaultRoot` is ignored.
- **`--sidebar`** is a flag only, with no config file setting and no values. With a folder it changes nothing.

**Invariant 1 — the sidebar is populated by search, never imperatively.** Sidebar contents are exactly `filter(discoveredPool, query)`. No code path may push entries into the sidebar by any other route. Refactors that need to "show entry X" must reframe as "what `(discoveryRoot, query)` pair selects X". This invariant exists so the sidebar has one source of truth; imperative population would diverge from the active filter under any edit / re-discovery / user input.

**Invariant 2 — the discovery root and the query are independent inputs.** Discovery root is resolved from (highest wins): the folder `house open <folder>` names → `defaultRoot` config → built-in `"cwd"`. `defaultRoot` is `"cwd"` (default) or `"git"` (repo root via parent walk, silent cwd fallback when no repo is found). Unknown `defaultRoot` values fail at load like other scalar options. `--filter` never controls discovery root; that surface is reserved for `house open <folder>` and config. A folder is named one way only: there is no `--root` flag for the terminal interface (HOU-372, GitHub #525, removed it; it fails with exit code 2 and points to `house open <folder>`). `house serve` keeps a `--root` of its own, which only sets the folder its preview may load images and videos from, and must contain the file (compared on disk, as for `house open`); anything else fails with exit code 2 before the server starts.

**Invariant 3 — bare words are commands; everything else needs a flag.** A bare word is a command-line word that is neither a flag nor a flag's value. The first bare word must name a command that house defines: `upgrade`, `serve` or `open`. A command can define its own arguments, such as the file in `house serve <file>` or the file or folder in `house open`, and the options it accepts; anything else on its command line is an error (exit code 2). Without a command, filter text, file paths and any other user input go in a flag's value, and a bare word is an error (exit code 2), even when a file with that name exists. The error points to `house open` when the word names a file or a folder, and to `--filter` otherwise: `house docs` fails even when `docs/` exists. This lets house add commands without changing what existing command lines mean, and a mistyped command fails instead of silently becoming a filter. `apps/house/src/cli/commands.ts` declares each command, its file or folder and the options it takes in one table (for `open`, also those it takes with a file only together with `--sidebar`), and a command line that doesn't fit the table fails there, with an error worded from it. Errors about a value itself, such as a port number or a file house can't list, come from that command's own code.

**`house open <folder>` browses that folder.** The folder, relative to the working directory or absolute, becomes the discovery root as typed, so a link to a folder keeps its name in the header. `--filter` works with it as without a command: its text is read relative to the working directory, so `house open docs --filter docs/guide` starts with the query `guide`. A path that names nothing fails with exit code 2 before the terminal interface starts.

**The terminal interface needs a terminal.** When its input or its output is not a terminal, as when a script or a coding agent starts house, house writes nothing to stdout and exits with code 1 after one message on stderr, which shows the same command line in a new Rex pane and in a new tmux pane. It checks last, so a command line that doesn't fit, a value house refuses or a path it can't open keeps its own error and code 2. The input and the output are checked apart (`apps/house/src/cli/terminal.ts`): reading Markdown from a pipe (HOU-23) will need only the output to be a terminal. `--help`, `--version`, `--config-path`, `house serve` and `house upgrade` need no terminal. Every command has its own help (`house <command> --help`), and only `house --help`, without a command, prints the full one. A command's help takes the lines of its options from the same list as `house --help`, so the two can't disagree, and `house open --help` is enough for a person or an agent to open a file.

**`house open <file> --sidebar` selects a file without changing what the Sidebar shows.** It keeps Invariant 1: the discovery root, the query and the discovery policy stay the only inputs of the Sidebar. The query is empty (`open` refuses `--filter` with a file), and the file is the File Navigator's Initial Selection (see `CONTEXT.md`), which it keeps once the scan lists it even when other files rank ahead of it. "Inside" compares real folders on disk (device and inode), not path text, so neither a link nor a path typed in another case can make a file look outside the root. Inside it, the selection is the file as the scanner lists it, under real folders; outside it, house browses the file's folder as typed, as `house open <folder>` would. Below the root, each name is the one its folder holds, so on a disk that ignores case (macOS by default) `house open notes/TODO.md --sidebar` selects `Notes/todo.md`, the name the scanner lists. A linked file itself, which the scanner never lists, opens the file it points to. The root is the usual discovery root when the file is inside it, and the file's own folder otherwise. Browsing a different, wider folder than that while opening a file is not possible: the folder and the file are the same argument.

A file the scanner would not list because it is hidden or ignored by git still opens: for the session, the discovery policy also shows that kind of file (as `--show hidden` or `--show gitignored` would), so the sidebar lists the file through discovery, never by adding it (Invariant 1), together with every other file of that kind. A dialog over the open file, titled **More files in the sidebar**, says so once at the start (`It is ignored by git. To list it, the sidebar will also show other git-ignored files until you quit.`, under the file's path), and closes with Enter or Escape; other keys wait for it, and so does the update Notice, since a Notice closes overlays. The dialog is skipped only for a kind that `--show` on the command line already includes; when the config file already shows it, the dialog, titled **Listed by your settings**, says so instead of "until you quit". A file in a folder the scanner never enters (`node_modules`, `.git` or `.venv`) can't be listed even then, so `--sidebar` with it fails with exit code 2 and suggests opening it without `--sidebar`; so does an extension house doesn't list, which suggests `--ext`. Both are checked before the terminal interface starts with the same rules the scanner uses.

`--filter` sets the initial filter query. `house --filter README.md` → the package
File Navigator scans the discovery root and receives `"README.md"` as its initial query. Its built-in
fuzzy search ranks the result, sticky auto-select lands on it, and the reader renders it. Clearing the
filter (`Ctrl+\`) reveals the full tree; `Esc` closes editing without reverting the typed query. The
CLI query is _applied_ (live filter, visible in the filter chip), not _consumed_ (silently picks
selection and clears) — applied is the only shape that honors Invariant 1.

**Invariant 4 — the selected file drives the reader, regardless of focus.** As long as exactly one file is the active selection, that file's content is in the reader pane. Focus determines where keystrokes land, not what is shown. Empty selection → blank reader. There is no separate "open this file in the reader" action distinct from "select it". One exception: when the Reader File leaves the list because it was deleted or moved outside house, the reader keeps it until the user moves the selection, opens a file or presses `E` (§7.7).

**Invariant 5 — file-scoped actions are gated on `hasSelected`, not on `haveFiles`.** The File keymap group (`O` open-in-browser, `[` prev, `]` next) is available iff `selected !== null`. `haveFiles` (list non-empty) is a sloppy proxy that breaks under debounced filter + sticky select, where the list can be non-empty while no row is the selection. `hasSelected` is the honest predicate.

**Invariant 6 — filter input and applied filter are separated by a 50ms debounce.** Browser owns
`filterInput` (immediate), prompt/modal semantics, and key routing. `@house/ui/file-navigator` owns
the debounced applied query, fuzzy filtering, filtered snapshot, and ID-based selection. Launch applies
a seeded query synchronously; `Esc` flushes the latest input and closes without reverting; `Return`
flushes and opens the post-flush selection; `Ctrl+\` flushes an empty query and stays in editing mode.

**Invariant 7 — sticky first-match auto-select.** Once the applied query produces its first non-empty result, selection snaps to the first file and stays by stable file-path ID. Files that arrive later through live updates may rank higher and change its derived index but never reseat selection under the user. The gate re-arms when the applied query changes.

**Invariant 8 — the reader pane holds only the content of the Reader File.** The reader shows the Reader File's text (its front matter and Markdown body) and nothing about its state. A message about an event or a state, including a change to the Reader File on disk, goes through a Notice in the footer (§7.6, §7.7) and never takes a row in the reader or covers it. Two states show something else because there is no content to show: with no file selected, the reader shows its empty state (the brand mark, or `No files match: <query>`, with a tip; §7.1); when the Reader File can't be loaded, the reader shows why in place of the text (`<file> was deleted or moved`, or `Cannot read <path>: <error>`). Overlays the user opens (the command palette, the name prompts, the scan warning's details) float over the reader; they are not messages.

**Invariant 9 — the first scan shows its list once, complete.** No row, selection or Reader File comes from a scan of a discovery root that has not finished. Until the first scan ends, the sidebar shows its loading state, never the message for a folder with no files, and the header and reader show no file. Then the complete list appears in one update, already in its order, with the Initial Selection or else the first row selected, so `house open <file> --sidebar` never shows another file first. The same holds for the first scan of a new root, and when live updates turn off during a scan: the scan finishes without them. A slow disk or a very large folder makes the list wait for the whole scan; showing part of it early is a separate decision.

**Empty states.** Post-discovery, with nothing to select, the sidebar shows a single dim row in place of the file list: `no markdown files in <rootDir>` (empty pool) or `no matches for "<query>"` (pool non-empty, zero matches). The reader stays blank. The footer keeps its two shortcuts.

**What this replaces.** The previous design had an `App` component for file targets and a `Browser` for directory targets, each with its own keymap. That split is the bug that motivated this work: `s` and `O` silently no-op in `App` because they're `Browser`-scoped. Under the unified model, `App` is deleted, `house serve <file>` takes its own explicit path, and `house --filter docs/` walks `defaultRoot` and filter-matches `"docs/"` instead of walking `./docs/` directly. Single-file mode is not that split coming back: it is the same Browser with the same keymap, whose bindings say themselves which mode they need, so a key can't silently work in one component and not the other.

**`house --filter docs/` versus `house open docs`.** Both surface the docs files in the common case, but the mechanics differ: with `--filter`, the entire discovery root is scanned, not just `docs/`.

### 7.5 Theming

**Every colour in the terminal interface comes from the active opencode theme.** House defines, adds and hard-codes none of its own. Where a theme leaves its background to the terminal, house lets it show through. The web pages house produces (`src/serve`, `src/markdown-html`) are separate and have their own colours.

Themes are files in V2 of opencode's theme format, from [`@carlesandres/tui-kit`](https://github.com/carlesandres/tui-kit/tree/main/packages/tui-kit), the theme code house shares with folio. The kit resolves the active one into named tokens with opencode's own resolver, and components read them from the `colors` singleton (`apps/house/src/theme/colors.ts`). Anything that floats over the page reads `dialogColors()` instead: the same tokens with the theme's dialog overrides, on a background that is never see-through. Selection is via config/CLI and can be cycled at runtime. Reusable package components do not import that singleton: House adapters pass them the colours they need on every render, and those props have no defaults.

Choose a token by what it means, never by which one looks closest. Do not read `hue` or `categorical` directly: those are raw palette steps with no meaning.

| Token | Use in house |
| --- | --- |
| `background.base` | The active pane. |
| `background.raised.base` | Header, footer, inactive panes, and code in a document. |
| `background.action.primary.focused` with `text.action.primary.focused` | The row the keyboard is on, in the sidebar and in the command palette. Only this text colour is made to be read on that fill, so use it for everything in the row. |
| `background.action.primary.selected` with `text.action.primary.selected` | The open file's row while the reader has the keyboard. |
| `text.action.primary.base` | Every other row in those lists. |
| `text.base` | Default text: the open file in the header, shortcut keys, front matter keys, dialog titles. |
| `text.muted` | Secondary text: labels, separators, category headers (bold), hints, placeholders, parent folders, front matter values. |
| `text.formfield.focused`, `text.formfield.base` | The filter or prompt field, while it is being edited and while it is not. |
| `text.feedback.error`, `.warning`, `.success`, `.info` | Notices by their kind, failures, scan warnings, and scan progress (`info`). |
| `border.base` | Pane and dialog borders, and the lines OpenTUI draws in a document: tables, rules and the bar beside a quote. |
| `scrollbar.base` | The scrollbar's thumb. Its track is the pane's background. |
| `background.selection`, `text.selection` | Text selected with the mouse. |
| `markdown.*`, `syntax.*` | Document content, through `syntaxStyles()`. Never use UI tokens for it, or these for UI. |

V2 has no token for three things, so house uses the nearest meaning:

- **The layer that dims the page behind a dialog** is `background.base`, partly see-through. tui-kit's `Dialog` draws it for the command palette and the name prompts, and `scrimColor()` gives it to the trash confirmation.
- **The border of the scan warning popover** is `text.feedback.warning`, because V2 has a single border colour.
- **A muted text colour on the focused row**: the row uses one text colour.

Token application rules for common chrome patterns:

- **Section/category headers inside palettes and lists** are organizational chrome, not active state — use `text.muted` (optionally bold).
- **Pane frames** use `border.base` in both states; full-frame accent borders are visually too loud. Pane focus is carried by the active pane body tint and local interaction chrome.

Two checks enforce the rule. The lint rule `theme/no-hard-coded-color` (tui-kit's, loaded in `.oxlintrc.json`) fails on a colour written in the code. `apps/house/test/theme-coverage.test.tsx` draws the screens and fails on a colour the theme does not have, which also catches OpenTUI's own default colours.

Terminal-background auto-detect (OSC 11 / `COLORFGBG` / fallback) is **deferred to beta** — see §12. Until that lands, users opt in via `--theme`.

Visual direction is **typographic**: generous whitespace, light accents, lots of contrast on headings. Glow's dense background-bar style is a workaround for constrained renderers — we are not constrained.

### 7.6 Floating overlay coordination

Floating UI is coordinated by the Browser, not by individual leaf components. The Browser owns a single `floatingOverlay` state machine with mutually-exclusive variants such as `command-palette`, `prompt`, and `status-popover`. Opening one floating overlay replaces any existing one; closing returns to `none`.

The practical rule is: **at most one floating popover/modal is open at a time**. This keeps z-index ordering deterministic and prevents stale popovers from sitting above newer modal surfaces. Inline chrome such as the sidebar filter row is not a floating overlay, but opening it closes floating overlays because it becomes the user's active interaction target.

Layer priority is intentionally simple:

1. Base UI: header, sidebar, reader, footer.
2. Inline input chrome: the sidebar filter row.
3. Floating popovers: compact status/details panels.
4. Modal overlays: command palette, name prompts (New file / Rename), the trash confirmation, the warning at the start of `house open <file> --sidebar` (§7.4), and future help modals.
5. Future blocking overlays: fatal/error recovery flows, if needed.

**Keys in the palette and the name prompts.** Both are tui-kit's `Dialog`, with the title in the top border. While one is on screen it takes every key except ctrl+c before house's `useKeyboard` and anything focused behind it, and hands each to its `onKey` (Browser's `handlePaletteKey` or `handlePromptKey`), then to Esc, then to its input. So no key typed into it reaches a house shortcut or the panes. The first key that arrives in the same read as the key that opened it (`ctrl+p`, `?`, `N`, `R`) comes before the dialog is listening; `useKeyboard` passes it to the same handler, and lets it through to the dialog's input if that already has focus, as it does since OpenTUI 0.9.19 commits updates between keys. ctrl+c reaches `useKeyboard` too, and does nothing while one is open. The other way round, a dialog keeps its keys until React takes it off screen, so keys in the same read after Enter ran a command (which may open the name prompt or the trash confirmation) still reach its `onKey`; it sends them on to the handler behind `useKeyboard`, which acts for whatever is open by then. Until the input has focus, the handler itself types into the query and deletes from it. While a create or rename runs, every key but Esc is ignored; Esc closes the prompt and the result comes as a Notice.

Because only one floating overlay is rendered at a time, the layer list is a policy guide rather than a stack allocator. If a future feature truly needs nested floating surfaces, add that feature deliberately with tests for render order, keyboard ownership, and dismissal. Do not let unrelated components each manage their own independent `open` boolean.

Notices also close floating overlays. The footer remains presentational; the Browser observes that a Notice is active and dismisses transient overlays from the parent, where both pieces of state are visible.

**Notices.** A Notice is a short footer message that clears itself after one shared display time (`NOTICE_DISPLAY_MS` in `apps/house/src/notice.ts`). Every call states its kind through `notify.success`, `notify.error` or `notify.info` (see `CONTEXT.md`). Every asynchronous user action (open in editor, New file, Rename, move to trash, copy, serve) ends with a Success Notice or an Error Notice; Option changes such as the theme show an Info Notice. Each kind renders in its own feedback token: `text.feedback.error`, `.success` or `.info` (§7.5). Two Notices stay up for 10 seconds instead of the shared display time: the update-available Info Notice, as decided when it shipped (#100), and the Notice about a change to the Reader File on disk (§7.7). Neither comes from something the user just did, so neither replaces a Notice that is showing: each waits until it clears. Errors inside an open prompt stay in the prompt's status line, because a Notice closes floating overlays.

`StatusPopoverPanel` is the root-rendered panel for a Browser-owned status popover such as the scan warning's details. It only draws its content; the Browser owns opening and closing it.

This component contract intentionally does not expose anchor coordinates or placement. If a future surface needs true anchor-based placement, add that behavior deliberately with clamp/flip tests instead of advertising unsupported geometry props.

### 7.7 The Reader File changes on disk

Changing the text under someone who is reading loses their place, so a change made outside house never replaces the Reader's text. The Reader compares its file on disk (the Reader File, see `CONTEXT.md`) with the text it shows after a watcher event for that file, and whenever the terminal window regains focus, because the watcher can miss a change. If they differ, a Notice in the footer says so, never the reader itself (Invariant 8): the Info Notice `<file> changed on disk · press r for the new text`, the Info Notice `<file> was deleted or moved · showing the text it had`, or the Error Notice `<file> changed on disk and can't be read`. The name and what happened come first, so a narrow footer that cuts the end still says them.

The change can come at any moment, while the user is typing or looking away, so this Notice is handled with care (`apps/house/src/Browser.tsx`, `readerFileChange.ts`):

- It stays up for 10 seconds (`READER_FILE_NOTICE_DISPLAY_MS`), not the shared 2.
- A Notice closes floating overlays, so it waits while an overlay or the filter is open, and while another Notice shows. By then, if the Reader's text is up to date again, nothing shows.
- When the terminal window regains focus while the Reader's text is still out of date, it shows again with its full display time.
- The same change seen again, as with rapid saves, shows nothing new, so the Notice neither flickers nor starts its display time over. A different change (changed, then deleted) replaces it.
- Once the Reader shows the new text, or another file, the Notice goes, so it never claims that up-to-date text is old.

It still clears itself: someone who missed it sees the old text with nothing saying it is old, until the window regains focus (in a terminal that reports focus), they press `r` or they open the file again.

**Reload (`r`).** `r` reads the Reader File again and shows its current text at once, with no question, whether or not a Notice said it changed (HOU-340, #454; a confirmation was dropped because the user asked for the new text). It is in the File group: it works from the Sidebar and the Reader whenever the Reader shows a file, also one kept after it left the list, and is a typed character in the filter, the palette and the name prompts. It loads the Reader File, not the selection, and any Notice about a change to it goes.

- New text: the Reader shows it and a Success Notice says `<file> reloaded`.
- The same text: nothing in the Reader changes, so nothing moves or flickers, and a Success Notice says `<file> is up to date`, so the key never seems to do nothing.
- Deleted, moved or unreadable: the Reader keeps its text, and the Notice about the change (`was deleted or moved`, or `changed on disk and can't be read`) shows at once, replacing any Notice showing, even if it showed before. No raw error ever shows.
- No text yet, or the Reader shows why its file couldn't be loaded: `r` loads it as selecting it would.
- Another file selected while the reload reads: the reload is dropped, so the Reader never shows one file's text under another's name.

The Reader keeps its place in the document (`apps/house/src/readerPlace.ts`). Before the new text goes in, it notes the block at the top of the view (the innermost one spanning the top row, else the first below it) by the text it shows, and how many of its rows are above the view. In the first layout of the new text, before it paints (`ScrollBoxRenderable.afterLayout`), it finds a block with the same text, the one nearest its old place in the document if there are several, and scrolls with `scrollTo` so that block is where it was. So text added, changed or removed above or below leaves the same text at the top. If no block has that text (the block itself changed or went), the scrollbox keeps its offset from the top, which it clamps to the new end: a file now shorter than the place shows its end, and one shorter than the Reader shows all of it. `anchor` was not used: it keeps one renderable in place, but Markdown matches blocks by their index, so after an insertion above, the renderable at a place shows other text. `E` reloads the same way, with its own Notices.

When the Reader File leaves the list (deleted, renamed, saved by renaming it away and writing a new file, or hidden by `A`), the File Navigator selects another file, but the Reader keeps its file and the Header keeps its name, until the user moves the selection, runs Open file or presses `E`. If the file comes back, it is selected again; a file still on disk but not yet back in the list stays in the Reader meanwhile. A rename made with `R` moves the Reader to the new name instead. A move to the trash with `D` moves the Reader to the new selection (§7.8).

Selecting the Reader File again, running Open file on it, or pressing `r` loads its new text. `E` reloads as soon as the editor closes, because the user asked for it. A check of the file that started while new text was loading is repeated once the text is shown, so a save made during a reload is not missed. Focus events need a terminal that reports focus: since 0.9.18, OpenTUI asks every terminal for reports, also one that doesn't say it supports them.

### 7.8 Move to trash

`D` moves one file to the system trash, so that a reader can remove a note without leaving for a shell or a file manager. The word the user reads is always trash, never delete, because the file can be restored; delete is only a search word for the command palette entry **Move to trash…**.

- **What it acts on.** From the Sidebar, the selected file; from the Reader, the Reader File, which can be a file that already left the list (§7.7). With nothing there, `D` does nothing and the palette does not list it.
- **The confirmation.** A centred dialog names the path relative to the discovery root, wrapped rather than shortened (a terminal too short for all of it drops the message, then the start of the path, so the file name and the keys stay on screen), and says that the file will go to the trash. Opening it captures that path (the Action Target): exactly that path is trashed, whatever the list, the selection or the Reader do while it is open. Only `y` or `Y` confirms; every other key cancels and changes nothing, Return, Escape and `n` included. Pasted text does not confirm: OpenTUI turns bracketed paste on, so a paste is not a key and cancels; in a terminal without bracketed paste, a `y` that arrives in the same read as the `D`, or with more input after it, cancels, though a lone pasted `y` there can't be told from a key press. While one move to the trash is still running, `D` does nothing. No option skips the dialog.
- **Never a permanent delete.** House never unlinks the file, not even as a fallback. Only regular files go: a folder is refused, and so is a symbolic link, so a link's target is never touched. `apps/house/src/io/trash.ts` holds all of it behind one function, which tests replace.
  - macOS: `/usr/bin/trash`, which first appeared in macOS 15 (its manual page, trash(8)), called by its full path with the absolute path as its one argument, never through a shell, so a name starting with `-` can't be read as an option. A missing program is the Error Notice `no trash available · <path> stays where it is`.
  - Linux: the home trash of the [freedesktop.org Trash specification](https://specifications.freedesktop.org/trash-spec/latest/), `$XDG_DATA_HOME/Trash` (default `~/.local/share/Trash`). The `.trashinfo` file is created exclusively first to reserve a name; a name already in `files/` or `info/` gets the next free `name.N.ext`, so nothing in the trash is overwritten; then the file is renamed into `files/`. A file on another file system is refused rather than copied, because the per-drive trash folders the specification also allows are not implemented. `gio trash` was not used: it is often not installed, and its errors are text to parse.
  - Elsewhere (Windows is not supported, §3): no trash available.
- **After.** A Success Notice `moved <path> to the trash`, or an Error Notice that says what went wrong: no permission, already gone, not a file, no trash available. It says where the file is only when house knows. With no trash available, the file stays where it is. When the macOS trash command fails or times out, house looks at the folder again and says that the file stays where it is or that it is no longer in its folder; when the command succeeds, the file must be gone from its folder, or the move counts as failed. If house can't look, the notice says nothing about where the file is. A failure never says that the file is in the trash. The command's own error output is never shown, because it is a raw system log line. Before the list drops the file, the selection moves to the next file in the list as shown (filter and order included), or the previous one if it was last; an empty list shows its empty state. The list then drops it through the File Navigator's usual reconciliation, a full scan like any other change (`refresh()`, also run by the watcher), so there is no second way to remove a row. The Reader File leaves the Reader on purpose, so the Reader neither keeps it nor says it was deleted or moved (§7.7).

### 7.9 Copying text

House captures the mouse, so the terminal's own selection never sees a drag. OpenTUI 0.9.19 highlights a drag and emits a `selection` event on release, but never copies: the Browser copies the selected text on that event (HOU-311). The highlight stays after copying. A plain click, or a drag that selects nothing or only blank cells, copies nothing and shows nothing.

- **Only the reader is a source.** The text of the Reader (front matter and Markdown body, its empty state and its load error) is selectable; every other `<text>` and `<input>` sets OpenTUI's `selectable={false}`: the header, the sidebar (in `packages/ui` too), the footer, the palette, the prompts, the confirmation and the status popover. A drag that starts there selects nothing; a drag from the reader into them highlights and copies only the reader's text. New text outside the reader needs `selectable={false}` as well. The titles of the palette and the name prompts come from tui-kit's `Dialog`, which makes them unselectable itself (since 0.2.1) and tests that.
- **One path for every copy.** The selection and the palette's **Copy file contents** both go through `apps/house/src/io/clipboard.ts`, OpenTUI's `createClipboard` with `createHostClipboard` and `createRendererClipboardAdapter`, and the destination `best-available`. On a local terminal it writes to the clipboard of the machine through OpenTUI's native library (the pasteboard on macOS; Wayland or X11 on Linux, but never X11 on WSL, with no `wl-copy` or `xclip`), and falls back to OSC 52 when that clipboard is missing or fails; a write that times out does not fall back and is a failed copy. On a remote terminal (OpenTUI sees `SSH_TTY`, `SSH_CONNECTION` or `SSH_CLIENT`) it sends only OSC 52, so the text reaches the computer the user sits at, never the remote machine's clipboard. Under tmux, OpenTUI wraps OSC 52 for passthrough, so it gets out only with tmux's `allow-passthrough on` (README). The service starts on the first copy and lives until house exits, because on Linux the process that copied serves the text to other apps.
- **Notices.** The machine's clipboard took it: Success Notice `copied <what>`. Only the terminal got it, which never confirms: Success Notice `asked the terminal to copy <what>`, which claims no more than house knows. Neither: Error Notice `copy failed: no clipboard available`, in fixed words, never raw error output. `<what>` is `the selection` or the file's path.
- **Known limit.** OpenTUI joins the selected blocks with one line break and drops the blank lines between them, which are layout gaps, not text. House does not rebuild the text itself.

## 8. Technical Constraints / Stack

| Layer              | Choice                                                   | Rationale                                                                                                                                                                                                                               |
| ------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime            | Bun                                                      | Matches `ghui`; standalone-binary build pipeline already proven.                                                                                                                                                                        |
| Language           | TypeScript                                               | Strict mode.                                                                                                                                                                                                                            |
| TUI framework      | `@opentui/react`                                         | JSX + hooks fit a multi-view app; matches `ghui`.                                                                                                                                                                                       |
| State / IO         | Plain TypeScript + [Effect](https://effect.website)      | Effect is used only for config loading, file reads and the theme atom; the rest of the app and both workspace packages are plain TypeScript. See the note below.                                                                        |
| Markdown rendering | `opentui`'s built-in `<markdown>` (`MarkdownRenderable`) | opentui ships a production-hardened markdown renderer with tables, tree-sitter syntax highlighting, and theme support via `SyntaxStyle`. Reusing it skips a large class of parsing/layout work and matches the "showcase opentui" goal. |
| Linter             | `oxlint`                                                 | Matches `ghui`.                                                                                                                                                                                                                         |
| Formatter          | `oxfmt`                                                  | Matches `ghui`.                                                                                                                                                                                                                         |
| Tests              | `bun test`                                               | Stays in-runtime.                                                                                                                                                                                                                       |
| Distribution       | Four-target npm platform packages + standalone archives  | Homebrew tap follows after launch as the main install ([ADR 0004](docs/adr/0004-homebrew-tap-and-slim-npm-shim.md), #51).                                                                                                               |

**Note on Effect.** Effect was meant to carry the app's state and IO (§9.3), but it ended up in only five files: `config/load.ts` (config loading with Effect `Config`), `io/readFile.ts` (file reads), `theme/atom.ts` (the theme atom, read through `@effect/atom-react`), and `index.tsx` and `Browser.tsx`, which run those effects and use the atom. There are no Effect services or Layers, and most code throws plain errors. A rewrite toward idiomatic Effect is not planned: it would change nothing users see, and the §10.3 gate that asked for it is waived.

## 9. Architecture Sketch

### 9.1 Module map

House is the publishable app in the repository's Turborepo workspace. `packages/ui` is a private
workspace package for reusable OpenTUI components, bundled into House through its public `./sidebar`
and `./file-navigator` subpaths. Its components must have narrow responsibilities and remain
agnostic to House-specific discovery rules, configuration, product copy, themes, keyboard routing,
and application state. House supplies such policy through typed inputs rather than package imports or
embedded assumptions.

`packages/options` (`@house/options`) is a private workspace package for options whose initial
values come from CLI / file / defaults and that may be mutated at runtime. It is
framework-free: the consumer maps argv and the config file onto catalog keys, then holds a
session for in-app changes. House's catalog lives in
`apps/house/src/config/options.ts` (`theme`, `tone`, `focus`, `defaultRoot`, `width`, `wrap`,
`align`, `autoHideSidebar`, `order`). Persist policy is `session` (memory only) or `file` (caller
writes). Do not put House-specific TOML, Commander, or Effect ConfigProvider code in the package.

The shipped architecture in [`docs/file-navigator-design.md`](./docs/file-navigator-design.md) places
the Node-compatible, local-filesystem-aware File Navigator in that boundary while keeping House policy
caller-supplied. Within the app, top-level components remain directly under `src/` until a
second view forces a `tui/` subdirectory:

```
apps/house/src/
├── cli/argv.ts            argv parsing + usage string
├── cli/commands.ts        the commands, their file argument and options, and their errors
├── config/options.ts      scalar catalog for `@house/options`
├── io/readFile.ts         Effect.tryPromise wrapper around fs/promises.readFile
├── keymap/keymap.ts       KeyBinding<C> + parseChord/dispatch
├── keymap/browser.ts      browserBindings + BrowserCtx (single source for bindings + help)
├── theme/colors.ts        sets the default theme on tui-kit's `colors` (§7.5 tokens); passes on colors, dialogColors, setActiveTheme; adds scrimColor, syntaxStyles
├── markdown-html/         extractable safe HTML renderer, styles, Mermaid enhancer
├── discovery/policy.ts    which files the scanner lists, and why one is left out
├── discovery/openTarget.ts where `house open <file>` starts: the single file, or root and selected file
├── io/watchFile.ts        the watch on single-file mode's file
├── serve/                 browser-preview shell, loopback server, reload, embedded assets
├── Browser.tsx            orchestration, focus, immediate filter input, reader, overlays
├── commands/              palette commands: KeyBinding[] plus palette-only commands
├── CommandPalette.tsx     searchable command palette on tui-kit's `Dialog` (replaces the v1 help overlay)
├── PromptModal.tsx        the New file and Rename prompt on tui-kit's `Dialog`
├── ui/dialog.ts           width, content rows and cell fitting shared by those two windows
└── index.tsx              entry: parseArgv → a command (`house serve`, `house upgrade`), single-file mode, or resolve root/query (and `house open`'s file) → <Browser>
```

```
packages/ui/src/
├── sidebar/               filesystem-free generic sidebar presentation
└── file-navigator/        scanner, Parcel watcher, fuzzy query, selection, and navigator pane

packages/options/src/      catalog + layered resolve + runtime session for session-mutable options
```

A separate `reader/` module did not justify itself in v1: opentui's `<markdown>` plus a `<scrollbox>` wrapper is small enough to live inline in `Browser.tsx`. Extracting it is a follow-up once a second consumer (e.g., URL-fetched markdown, search-result preview) appears.

### 9.2 Data flow

```
argv ──► cli/config ──► (root, query, policy)
                    │
                    ▼
               @house/ui/file-navigator
               (scanner + Parcel watcher + policy)
               (fuzzy applied query + selected ID)
                                         │
                              selected file ▼
                          read file → string
                                │
                                ▼
                          <markdown content={...} syntaxStyle={theme} />
                                │
                                ▼
                          rendered pane (inside scrollbox)
```

House resolves the root and supplies discovery policy, copy, theme, dimensions, and keyboard actions.
The package owns scanner membership, live reconciliation, fuzzy projection, selection, and the generic
Sidebar presentation. Browser owns the immediate filter input and reader; its reader invalidation epoch
rejects stale reads after selection, explicit refresh, or teardown. A selected-file update only
checks the file on disk and never replaces the text the reader shows (§7.7).

### 9.3 Effect layering (historical sketch)

> **Historical.** This was the v1 plan and no longer describes the code. None of these services or Layers exist; Effect appears in only a few files (§8), and errors are mostly thrown. The §10.3 gate that required this design is waived. The sketch is kept as a record of the original intent.

- `File Navigator` service — policy-aware scan and Parcel-backed live reconciliation.
- `FileReader` service — `read(path) → Effect<string, ReadError>`.
- `Theme` service — `detect() → Effect<Theme, never>`; produces a `SyntaxStyle` for `<markdown>`.
- App `Layer` composes these and hands the live runtime to the React tree via `@effect/atom-react`.

Errors are tagged unions. No `throw` in domain code; errors-as-values flow up to the TUI layer, which renders them inline (e.g., a "couldn't parse this file" box).

## 10. Release Quality Gates

These are the release and regression gates for the supported public distribution, not blockers for
individual documentation changes.

### 10.1 Performance (targets to validate)

Numbers below are guesses informed by "feels fast" expectations; treat them as targets to validate against measured baselines, not hard contracts.

| Metric                                    | Target        |
| ----------------------------------------- | ------------- |
| Cold start to first paint (200-file repo) | <150ms        |
| Render of a typical README (≤500 lines)   | <50ms         |
| Render of a 5,000-line stress doc         | <250ms        |
| Scroll latency (input → frame)            | <16ms (60fps) |
| Discovery on a 10k-file monorepo          | <500ms        |
| Resident memory on a typical repo         | <80MB         |

A benchmark script checks these against a fixture corpus checked into `apps/house/test/fixtures/`.

`bun run --cwd apps/house bench:startup` measures the cold-start row: from launch until a file name shows, on a generated 200-file repo. It repeats launches, so the files are usually already in the disk cache. The target itself doesn't block a release, but a first screen clearly slower than the last release's does (`CONTRIBUTING.md`, "Startup limit").

### 10.2 Tests

- The theme's tree-sitter scope map (`syntaxStyles` in `apps/house/src/theme/colors.ts`) has an entry for every markdown node type §5.1.3 promises. This is the integration surface we own; opentui's own test suite covers the renderer end. Regression-style tests for _our_ uses of `<markdown>` (e.g. the code-block invisibility bug in `apps/house/test/markdown-codeblock.test.tsx`) are kept as targeted coverage, not blanket per-node snapshots.
- Every keymap binding has at least one integration test (boot TUI, send keys, assert state).
- Discovery edge cases covered: the file list matches real git (nested `.gitignore`, ignore files above the opened folder, `.git/info/exclude`, the global ignore file, `core.ignorecase`), hidden files, symlinks not followed, missing dir, empty dir.
- Smoke test on the built standalone binary in CI.
- No coverage % gate. Coverage rewards the wrong thing.

### 10.3 Structure

- Module boundaries from §9.1 enforced. No circular imports: oxlint's `import/no-cycle` rule, set in the root `.oxlintrc.json` that every workspace `lint` script loads.
- ~~Effect services exposed as Layers; errors as tagged unions; no `throw` in domain code.~~ **Waived (2026-11-19).** Effect is used in only a few files, the code relies on plain `throw` and has no Layers, and restructuring it would change nothing users see. §9.3 is kept as a historical sketch.
- Every symbol exported from the public entry points of the internal packages `@house/ui` and `@house/options` (what their `package.json` `exports` expose) has TSDoc. The app's own modules are not covered, since no other package imports them.

### 10.4 Documentation

- `README.md` — install, run, screenshots / asciicast, key cheatsheet.
- `DESIGN.md` — shipped behavior matches doc.
- `CONTRIBUTING.md` — dev, build, test, release flow.
- `apps/house/CHANGELOG.md` — generated from changeset files by Changesets.

### 10.5 Release / OSS hygiene

- **Distribution model ([ADR 0004](docs/adr/0004-homebrew-tap-and-slim-npm-shim.md)).** One set of native builds (darwin-arm64, darwin-x64, linux-arm64, linux-x64), none needing Bun at runtime. Windows remains out of scope until the Windows support epic is resolved.
  - **Shipped today, and what the public launch ships with:**
    - **npm.** `@carlesandres/house` is a Node shim; `optionalDependencies` pull the matching platform package (`@carlesandres/house-darwin-arm64`, `house-darwin-x64`, `house-linux-arm64`, `house-linux-x64`). The published main package contains only that shim and has no dependencies.
    - **GitHub Release archives.** One `house-*.tar.gz` per target, each with a build provenance attestation, plus a `SHA256SUMS` manifest covering all four ([#229](https://github.com/carlesandres/house/issues/229)).
  - **After launch:**
    - **Homebrew tap ([#51](https://github.com/carlesandres/house/issues/51)).** Not a launch blocker; it follows the launch and will become the main documented install: `brew install carlesandres/tap/house` will install the release archive for the user's platform, pinned by checksum, and a job in `publish.yml` will update the formula after `verify-published` passes. homebrew/core waits for the notability bar ([#342](https://github.com/carlesandres/house/issues/342)).
- **Release publish:** after the version PR merges and `ci.yml` passes on the merged commit, `release.yml` creates the GitHub Release and dispatches `publish.yml`, which builds and smoke-tests each binary on a native runner, publishes the four platform packages and, once npm serves them, the main package via Trusted Publisher, attaches the archives, and verifies the published install.

- Semver from v0.1.0 onward; pre-v0.1 may break.
- Changesets: each notable PR adds a `.changeset/*.md` note; `release.yml` keeps a version PR open, and once CI passes on its merged commit, creates the GitHub Release and dispatches `publish.yml`.
- CI (`ci.yml`) on every PR except the version PR, and on every push to `main`: shipped-dependency audit (blocking on the merged version commit), typecheck, lint, format:check, unit, preview and PTY tests, GitHub API emulation, a standalone build with preview and File Navigator smokes, npm package staging, and npm install smokes on Node 22.0.0 and 26, all on linux-x64; plus standalone and npm-installed File Navigator smokes and the upgrade smoke test (real npm and Bun upgrades from a fake npm registry) on all four targets, each on its native runner, which must pass on the merged version commit before it is tagged.
- Issue & PR templates; GitHub issues are the public intake, synced with the maintainer's Linear House team, which owns planning.
- MIT license, single `LICENSE` file.

## 11. Open Questions

Things we will learn by building, not by debating.

- ~~Does Effect's Layer model fit a single-process TUI cleanly, or does it feel oversized for the amount of IO we actually do? Revisit before beta.~~ Answered: it was not adopted. The app uses Effect in a few places and no Layers (§8, §10.3).
- How much does `opentui`'s React reconciler cost on full re-renders of long documents? May need windowing/virtualization for large files; will be measured against §10.1 targets.
- What's the right boundary between "render plain markdown" (v1) and "follow a link to another file" (post-v1)? Done well, the renderer already produces navigable link nodes; done poorly, we re-architect.
- Bun's standalone binary size — acceptable, or do we need a slim build path?

## 12. Patterns to revisit

Approaches we deliberately did _not_ adopt, with the trigger that should bring us back. Each entry pairs a deferred pattern with a concrete signal — when that signal fires, re-read this section.

Inline `// TODO(revisit: <topic>)` markers in the code point here from the relevant call sites. Grep for `TODO(revisit:` to enumerate them.

- **Declarative keymap as data — small in-house version landed.** Bindings as values with `{ id, description, keys, when?, run }` and a pure `dispatch` live in `apps/house/src/keymap/`. The shape is enough to drive `useKeyboard` _and_ the upcoming `?` help overlay from one source of truth.
  - **Outstanding ghui machinery (still deferred):** chord sequences (`g g`), vim count prefixes (`5j`), scoped contexts via contramap, conflict detection, command-palette routing.
  - Trigger to revisit: a third interactive overlay/modal lands (search, filter, command palette), OR a real need for chord/count input emerges.
  - **Trigger status:** the third-overlay threshold has started to fire. Browser now owns a small single-`floatingOverlay` state machine (§7.6) so floating surfaces do not stack accidentally, but scoped keymap composition remains deferred until keyboard routing itself becomes hard to follow.

- **Theme as a typed token interface — landed.** Implemented in `apps/house/src/theme/`: opencode's V2 tokens (§7.5), a `themeDefinitions` registry, and a mutable singleton `colors` consumers read directly. Modeled on ghui but at our smaller scale.
  - **Since landed:** 33 bundled themes with dark and light tones, `theme` / `tone` keys in the config file, and runtime cycling (`t` / `T`, `L`).
  - **Outstanding ghui machinery (still deferred):** `ThemeConfig` distinguishing fixed-vs-system mode, OS appearance auto-detect.
  - Trigger to revisit (system mode + auto-detect): a user explicitly asks for it. The other original trigger, the persistent config file, has fired: the global config file shipped.

- **Keymap composition / scoped contexts**
  - What it is: per-view keymaps that compose via `Keymap.scope(predicate)` so modal bindings stack on top of base bindings without giant if/else routing in one handler.
  - Why deferred: routing-by-state in our single `useKeyboard` is still readable, and the current overlay fix is state coordination rather than full key-routing composition.
  - Trigger: when the third overlay surface lands, OR when the focus-routing `if` chain in `Browser.tsx` gets uncomfortable to read.

- **Scrolling inside the shared dialog**
  - What it is: the command palette shows its list in tui-kit's `Dialog`, which cuts content that doesn't fit and doesn't scroll (tui-kit 0.2.0). House works out how many rows the dialog leaves (`dialogContentRows` in `apps/house/src/ui/dialog.ts`, a copy of the kit's sizing rule) and shows the slice of the list around the selected command. On a terminal with room for one row, the query moves into the title so the selected command stays.
  - Why deferred: scrolling belongs in the kit (TUI-28), and until then the palette must keep its selected row on screen.
  - Trigger: a tui-kit release whose `Dialog` scrolls its content and keeps a chosen row in view, or tells the app how many rows it has. Then drop `dialogContentRows` and the palette's own windowing.

- **User-configurable sidebar width**
  - What it is: a setting (CLI flag and/or config file) that overrides the sidebar width heuristic. Power users with strong layout preferences want this; the heuristic alone won't satisfy everyone.
  - Why deferred: the in-code heuristic `clamp(28, floor(width * 0.16), 60)` is a sensible default and ships with zero ceremony.
  - Trigger status: the global config file has landed but has no `sidebarWidth` key; add one when the set of config options expands (#63). A standalone `--sidebar-width` flag is fine sooner if a real user asks.

- **Sidebar truncation strategy**
  - What it is: how long names and paths are shortened when they exceed the sidebar's width. Today: a file name is cut at its end (`a-very-long-n…`); a folder heading, and the muted folder after a file name while a filter is applied or when names repeat, is shortened in the middle (`projects/…or-notes`). Plausible alternatives: dropping whole folders from the left (`…/notes`), or a two-line entry.
  - Why deferred: the current forms are fine for a first pass; we don't yet know which case is actually annoying in real use.
  - Trigger: real-use friction with the current forms, OR feedback that filename context is being lost.

- **Custom remark/mdast renderer (replacing opentui's `<markdown>`)**
  - What it is: parse with `remark` + `remark-gfm`, walk the mdast, emit opentui boxes/text directly. Already noted in §3 non-goals as a reserved-right swap.
  - Trigger: a concrete need we can't solve inside `<markdown>` — cross-file link following, in-document search highlighting, theming tokens that `SyntaxStyle` doesn't expose.

- **Listing files without the git program (gitoxide)**
  - What it is: build the file list with gitoxide (`gix`, a git implementation in Rust) through a native add-on, instead of running `git ls-files` (§6).
  - Why deferred: running the user's git matches git by definition and needs no native add-on. In the December 2026 research (HOU-324) gitoxide matched git in every test; JavaScript reimplementations and libgit2 bindings did not, or had security problems.
  - Trigger: people without git installed report that house shows files their `.gitignore` excludes.

## 13. References

- glow — https://github.com/charmbracelet/glow (Go reference; in `reference/glow/`)
- ghui — https://github.com/kitlangton/ghui (opentui+Effect precedent; in `reference/ghui/`)
- hunk — https://github.com/modem-dev/hunk (responsive-layout reference; in `reference/hunk/`)
- opentui — https://github.com/anomalyco/opentui (rendering core; in `reference/opentui/`)
- Effect — https://effect.website
- remark / mdast — https://github.com/remarkjs/remark
