# ⌂ house

A terminal markdown reader and navigator — themable and configurable, with a keyboard-driven modern UI. Browse a directory of `.md` files without leaving the terminal.

Web page: https://house.carlesandres.com

![Demo of house in a terminal, with feature names as headlines: formatted Markdown, sorting the sidebar by date or folder, filtering, the sidebar hiding itself, wrapping long lines and centring the text, syntax highlighting, copying with a mouse drag, switching themes, the command palette and opening the file in a browser](https://raw.githubusercontent.com/carlesandres/house/main/apps/house/recordings/house-demo.webp)

## Features

- **30+ themes** with dark and light tones
- **Responsive layout**
- **Fuzzy search** across nested folders (`.gitignore`-aware)
- **Command palette**
- **Keyboard-driven**
- **Open in browser** with syntax highlighting, document contents, and Mermaid diagrams
- **Open in `$EDITOR`**

Install with npm or Bun. Prebuilt binaries cover macOS and Linux (arm64/x64); no Bun required to *run* on those platforms.

## Runtime requirements

- **Run:** a prebuilt binary for your platform (pulled in automatically on install). No Bun needed at runtime on supported platforms.
- **Install:** Node/npm (`>=22`) or Bun both work. Prefer `npm install -g` for the normal end-user path.

Supported on macOS and Linux (arm64/x64, glibc Linux). Windows is unsupported and unvalidated (see [#129](https://github.com/carlesandres/house/issues/129)).

## Install

```bash
npm install -g @carlesandres/house
# or:
bun add -g @carlesandres/house
```

house installs from npm or from the standalone archives below. A Homebrew tap
([#51](https://github.com/carlesandres/house/issues/51)) follows after the public launch.

### Upgrade

```bash
house upgrade
```

This works for a global npm or Bun install. house finds out which of the two installed the copy you are running, installs the newest version with it, and checks that this copy really changed. If the upgrade fails, it puts the old version back and prints the command to run by hand. It never uses `sudo`.

When house can't tell how it was installed, or is a standalone archive, it changes nothing and prints how to upgrade by hand.

### Standalone archives

Each [GitHub Release](https://github.com/carlesandres/house/releases) also has a
`house-<os>-<arch>.tar.gz` archive per platform, holding the `house` binary, its `LICENSE` and
the `THIRD_PARTY_NOTICES` of the libraries built into it, and a `SHA256SUMS` manifest. Download your archive and `SHA256SUMS` into one directory, then check the archive
against the manifest and, with the [GitHub CLI](https://cli.github.com/) logged in, confirm
this repository's release workflow built it:

```bash
sha256sum --check --ignore-missing SHA256SUMS   # macOS: shasum -a 256 --check --ignore-missing SHA256SUMS
gh attestation verify house-darwin-arm64.tar.gz --repo carlesandres/house
```

## Usage

```
house [options]
house upgrade
house serve <file> [--port N] [--root dir] [--no-update-check]
house open <file|folder> [options]
```

By default, `house` opens the browser over the configured discovery root: the current directory, or the git root when `defaultRoot = "git"` is configured. Use `house open <folder>` to browse a specific folder; the path can be relative, absolute or a link to a folder.

Use `--filter <text>` to start with the sidebar filtered. The text can be a filename, a relative path, or any path fragment you want to match. It does **not** set the discovery root; use `house open <folder>` for that. The two combine: `house open docs --filter guide` browses `docs/` with `guide` as the filter.

house starts in one of two modes:

- **Single-file mode**, with `house open <file>`: only the document, with no sidebar, and nothing around the file is scanned. It suits a narrow pane beside other work. Scrolling, wrap, alignment, themes, dark and light, copy, reload, the "changed on disk" message, open in browser, open in editor, the command palette and quit work as usual. There is no sidebar, filter, file order, hidden files switch, previous or next file, new file, rename or move to trash: their keys do nothing, and the command palette leaves them out. Any Markdown file opens, even a hidden one, one git ignores, or one in a folder house never lists, such as `node_modules`; other file types need `--ext`. A link opens the file it points to. The options about the sidebar (`--order`, `--focus`, `--show`, `--auto-hide-sidebar` and `--no-auto-hide-sidebar`) are errors here that suggest `--sidebar`; set in the config file or the environment, they are ignored.
- **Folder mode**, with `house` on its own, `house open <folder>`, or `house open <file> --sidebar`: the sidebar and the reader. With a file, that file is selected, even when other files match its name. house browses the discovery root as usual when the file is inside it, and the file's own folder when it is outside it, as in `house open ../notes/todo.md --sidebar`. With a folder, `--sidebar` changes nothing.

If the sidebar doesn't usually list the file you name with `--sidebar`, because it is hidden or ignored by git, it lists files of that kind too until you quit, and a window over the file says so at the start; press `↵` or `esc` to close it. The window doesn't appear when `--show` on the command line already includes that kind. A file in `node_modules`, `.git` or `.venv` can't be shown with `--sidebar`: open it without.

The mode is chosen when house starts. `open` takes the options listed under [Options](#options) except `--port`, `--root` and `--config-path`, and `--filter` only with a folder.

Filter text and file paths always need a flag or a command. Words without one are reserved for commands such as `house upgrade`, so `house README.md` is an error that suggests `house open README.md`, and `house docs` one that suggests `house open docs`. If the text starts with a dash, write `--filter="-draft"`.

Examples:

```bash
house                     # browse the configured discovery root
house --filter README.md  # browse with README.md preloaded as the sidebar filter
house open README.md      # read README.md on its own, with no sidebar
house open README.md --sidebar  # browse with exactly README.md shown in the reader
house open docs           # browse docs/ as the discovery root
house --order tree        # files-before-directories instead of recency
house serve README.md     # preview README.md in the browser
```

Press `O` in the TUI, choose **Open in browser** from the command palette, or run `house serve <file>` to open a live local preview without the TUI. `--port <N>` picks its port. Code highlighting and a collapsible table of contents are present in the HTML itself. Mermaid diagrams enhance in the browser from assets bundled with house; their source remains readable if JavaScript is unavailable or a diagram cannot render. Built-in preview features work offline while house is running. Relative images and videos (PNG, JPEG, GIF, WebP, AVIF, MP4, WebM) load from anywhere inside the folder house is browsing, so `../assets/logo.png` works from a subfolder. With `house serve`, that folder is the file's own folder unless you pass `--root`. Files inside hidden folders (such as `.github/`) or `node_modules`, and other file types, are never served.

### Options

| Flag                 | Default           | Description                                                                                                  |
| -------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------ |
| `--filter <text>`    | none              | Start with the sidebar filtered by a filename, path, or part of one                                          |
| `--sidebar`          | off               | With `house open <file>`: start in folder mode, with the sidebar and the file selected. A flag only, with no config key |
| `--theme <name>`     | `opencode`        | Starting theme (see list below)                                                                              |
| `--tone dark\|light` | `dark`            | Starting tone                                                                                                |
| `--width <N>`        | `80`              | Reader wrap width used when wrapping is enabled                                                              |
| `--wrap`             | off               | Start with reader wrapping enabled                                                                           |
| `--no-wrap`          | off               | Start with reader wrapping disabled                                                                          |
| `--align <mode>`     | `left`            | Reader column position when wrapping is enabled: `left` or `center`                                          |
| `--auto-hide-sidebar` | on               | Hide the sidebar after explicitly opening a file                                                             |
| `--no-auto-hide-sidebar` | off           | Keep the sidebar visible after explicitly opening a file                                                     |
| `--show <list>`      | `""`              | Reveal normally-skipped entries; comma-separated subset of `hidden`, `gitignored`. Use `--show ""` to clear. |
| `--focus <mode>`     | `sidebar`         | Startup focus: `sidebar`, `reader`, or `filter`. `filter` opens the sidebar filter prompt immediately.       |
| `--order <mode>`     | `recently-modified` | File Navigator browse order when the filter is empty: `tree` or `recently-modified`.                      |
| `--port <N>`         | OS-assigned       | Port for `house serve`                                                                                       |
| `--root <dir>`       | the file's folder | `house serve` only: the folder its preview may load images and videos from                                   |
| `--ext <list>`       | none              | Include extra file extensions (comma-separated)                                                               |
| `--no-update-check`  | off               | Suppress the "newer version available" check, in the TUI and with `house serve` (also via `NO_UPDATE_NOTIFIER=1`) |
| `--config-path`      | —                 | Print the resolved config-file path and exit                                                                 |
| `-h`, `--help`       | —                 | Show help and exit                                                                                           |
| `-v`, `--version`    | —                 | Print version and exit                                                                                       |

## Configuration

house reads optional defaults from a TOML file:

```
$XDG_CONFIG_HOME/house/config.toml   (defaults to ~/.config/house/config.toml)
```

Run `house --config-path` to print the exact location.

```toml
# ~/.config/house/config.toml
theme = "tokyonight"
tone  = "dark"
extensions = []
width = 80
wrap = false
align = "left" # or "center"
autoHideSidebar = true
show  = ["hidden", "gitignored"]
focus = "sidebar"
defaultRoot = "cwd" # or "git"
order = "recently-modified" # or "tree"
```

Supported keys: `theme`, `tone`, `extensions`, `width`, `wrap`, `align`, `autoHideSidebar`, `show`, `focus`, `defaultRoot`, `order`.

`show` is a list of normally-skipped categories to opt into. Known categories: `hidden` (dot-prefixed entries), `gitignored` (files git ignores: inside a git repo house lists only what git lists, which is tracked files plus untracked files that no `.gitignore`, `.git/info/exclude` or global ignore file excludes). Default is the empty list. Hard skips (`node_modules`, `.git`, `.venv`) always apply.

Precedence, highest to lowest:

1. CLI flags (`--theme`, `--tone`, `--ext`, `--width`, `--wrap`, `--no-wrap`, `--align`, `--auto-hide-sidebar`, `--no-auto-hide-sidebar`, `--show`, `--focus`, `--order`, and the folder `house open <folder>` names)
2. Env vars (`HOUSE_THEME`, `HOUSE_TONE`, `HOUSE_EXTENSIONS`, `HOUSE_WIDTH`, `HOUSE_WRAP`, `HOUSE_ALIGN`, `HOUSE_AUTO_HIDE_SIDEBAR`, `HOUSE_SHOW`, `HOUSE_FOCUS`, `HOUSE_DEFAULT_ROOT`, `HOUSE_ORDER`)
3. Config file
4. Built-in defaults (`opencode` / `dark` / `extensions = []` / `width = 80` / `wrap = false` / `align = "left"` / `autoHideSidebar = true` / `show = []` / `focus = "sidebar"` / `defaultRoot = "cwd"` / `order = "recently-modified"`)

`HOUSE_SHOW` takes a comma-separated list (`HOUSE_SHOW=hidden,gitignored`). For `show` specifically, each source completely replaces the next — categories don't merge across layers. Press `shift+a` in the TUI to round-trip between the configured set and the full vocabulary without editing config.

`width` is the fixed reader width used when wrapping is enabled. `wrap` controls startup mode; press `w` in the TUI to toggle reader wrapping for the current session without editing config.

`align` sets where the reader column sits when wrapping is enabled: `left` (default) against the left edge of the reader pane, or `center` with equal margins. Lines inside the column stay left-aligned. Press `a` in the TUI to switch for the current session without editing config. With wrapping off, the text fills the pane, so `align` has no visible effect.

`autoHideSidebar` hides the sidebar when you explicitly open a selected file with `↵`, `→`, `l`,
the command palette, or a matching filter Return. Selection movement still previews files without
hiding it. Press `s` or `/` to bring the sidebar back. Set the option to `false` to retain the
two-pane view after Open file.

`order` is the File Navigator browse order when no filter query is active. `recently-modified` (default) lists the most recently updated files first, using filesystem modification time, then tree order for ties. `tree` lists files before directories, alphabetically within each group, so current-directory files appear before nested subtrees. An active filter still ranks by relevance first. Press `o` in the TUI to switch the order for the current session without editing config; the selected file stays selected.

The file is optional — a missing file is fine. Invalid keys, unknown themes, invalid `defaultRoot`, or malformed TOML fail loudly with a one-line error. Per-project config (`.house/config.toml`) and additional keys are deferred.

## When the file you are reading changes on disk

house watches the folder it shows, or in single-file mode the file's own folder. When another program changes the file you are reading, the reader keeps the text it shows, so you don't lose your place, and the footer says `note.md changed on disk · press r for the new text`. The message stays for 10 seconds and waits until you close the command palette, a prompt or the filter, so it never interrupts your typing. If you were away, it shows again when you come back to the window and the text is still old. To see the new text, press `r`, from the reader or the sidebar, even after the message has gone. The reader keeps your place: the text at the top of the screen stays there, even if lines were added or removed above it. If that text itself changed or went, the reader stays the same distance from the top of the file, and if the file is now shorter than that, it shows the end. If nothing changed, the reader stays as it is and the footer says `note.md is up to date`. Opening the file again from the sidebar also loads the new text. After you edit a file with `E`, the reader shows your changes as soon as the editor closes.

If the file is deleted or renamed, the reader keeps the last text it read and the footer says `note.md was deleted or moved · showing the text it had`; `r` says the same. Open any file in the sidebar to move on; in single-file mode, `r` loads the file again once it is back.

The watcher can miss a change, for example on some network drives. In a terminal that reports when its window gets focus, house looks at the file again each time you come back to the window.

## Copying text

Select text in the reader with the mouse to copy it: when you let go of the button, house copies the highlighted text, and the highlight stays. The footer says `copied the selection` when the text is on your computer's clipboard. Over ssh, or when house can't reach the clipboard of the computer it runs on, it asks your terminal to copy the text instead (with an OSC 52 request), and the footer says `asked the terminal to copy the selection`, because the terminal never says whether it did: some terminals ignore the request or ask you first. If neither way works, the footer says `copy failed: no clipboard available`. Only the reader's text can be selected, not the sidebar, the header, the footer or a window. **Copy file contents** in the command palette copies the whole file the same way. Blank lines between paragraphs are not kept in the copied text.

Inside tmux, the request reaches your terminal only when tmux lets it through: add `set -g allow-passthrough on` to your tmux configuration. You need it when house runs over ssh inside tmux, on either side of the connection.

## Keys

The footer shows two shortcuts: `? help` and `q quit`. `?` opens the command palette (the Commands window), which lists every other action with its key. If house could not read some folders, or live updates stopped, the footer shows a coloured `!`: run **Show scan warning** in the command palette for the details, and press `esc` to close them.

In single-file mode the keys below that need the sidebar or act on other files do nothing: `tab`, `s`, `o`, `N`, `R`, `D`, `/`, `ctrl+\`, `A`, `esc`, `[` and `]`. The moving keys (`j`, `k`, `space`, `g` and the others) scroll the reader, as they do whenever it has the keyboard.

### Global

| Key            | Action                                                      |
| -------------- | ----------------------------------------------------------- |
| `q` / `ctrl+c` | Quit                                                        |
| `tab`          | Toggle focus (sidebar ↔ reader)                             |
| `s`            | Toggle sidebar visibility                                   |
| `?` / `ctrl+p` | Command palette (`?` does not fire while typing in filter, palette, or name prompts) |
| `w`            | Toggle reader wrap                                          |
| `a`            | Toggle reader alignment (left / center); shows when wrap is on |
| `o`            | Toggle file order (recent / tree) for the session            |
| `O`            | Open current file in browser as HTML                        |
| `r`            | Reload the file in the reader from disk, keeping your place  |
| `E`            | Open current file in `$EDITOR` (`$VISUAL` takes precedence; if neither is set or both are empty, the first of `vim`, `nano`, `vi` that is installed) |
| `N`            | Prompt for a name, create an empty markdown file at the discovery root, then open it in your editor (same choice as `E`) |
| `R`            | Rename the selected file's basename (same folder; does not move) |
| `D`            | Move a file to the trash, after a confirmation: the selected file from the sidebar, the file you are reading from the reader. Only `y` confirms; house only ever moves files to the trash |
| `t`            | Next theme                                                  |
| `T`            | Previous theme                                              |
| `L`            | Toggle dark / light tone                                    |

### Sidebar

| Key                             | Action                                                                                    |
| ------------------------------- | ----------------------------------------------------------------------------------------- |
| `j` / `↓`                       | Move selection down                                                                       |
| `k` / `↑`                       | Move selection up                                                                         |
| `J`                             | Jump down 8                                                                               |
| `K`                             | Jump up 8                                                                                 |
| `space` / `pagedown` / `ctrl+d` | Page down                                                                                 |
| `b` / `pageup` / `ctrl+u`       | Page up                                                                                   |
| `g`                             | First file                                                                                |
| `G`                             | Last file                                                                                 |
| `/`                             | Filter files (fuzzy match on path)                                                        |
| `ctrl+\`                        | Clear the filter and keep typing a new one (works inside the filter too)                  |
| `A`                             | Toggle hidden + gitignored entries (session-only; round-trips with the configured `show`) |
| `↵` / `→` / `l`                 | Open file (focus reader and auto-hide the sidebar when enabled)                           |

### Reader

| Key               | Action          |
| ----------------- | --------------- |
| `esc` / `←` / `h` | Back to sidebar |
| `[`               | Previous file   |
| `]`               | Next file       |

## Themes

33 built-in themes, all sourced from the [opencode](https://github.com/anomalyco/opencode) TUI palette:

`aura` · `ayu` · `carbonfox` · `catppuccin` · `catppuccin-frappe` · `catppuccin-macchiato` · `cobalt2` · `cursor` · `dracula` · `everforest` · `flexoki` · `github` · `gruvbox` · `kanagawa` · `lucent-orng` · `material` · `matrix` · `mercury` · `monokai` · `nightowl` · `nord` · `one-dark` · `opencode` · `orng` · `osaka-jade` · `palenight` · `rosepine` · `solarized` · `synthwave84` · `tokyonight` · `vercel` · `vesper` · `zenburn`

Each theme supports dark and light tones. Cycle with `t` / `T`; toggle tone with `L`.

For the supported semantic theme tokens and their intended usage, see
[DESIGN.md §7.5](https://github.com/carlesandres/house/blob/main/DESIGN.md#75-theming).

## Inspiration

- [glow](https://github.com/charmbracelet/glow) — render markdown on the CLI, with pizzazz
- [ghui](https://github.com/kitlangton/ghui) — keyboard-driven terminal UI for GitHub pull requests
- [hunk](https://github.com/modem-dev/hunk) — review-first terminal diff viewer for agent-authored changesets
- [opencode](https://github.com/anomalyco/opencode) — terminal UI whose palette inspired house's themes

## License

MIT
