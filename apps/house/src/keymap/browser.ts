/**
 * Browser keymap — the data backing `Browser.tsx`'s `useKeyboard` handler.
 */

import type { FileRecord } from "@house/ui/file-navigator"
import type { KeyBinding } from "./keymap.ts"

export type BrowserFocus = "sidebar" | "reader"

export interface BrowserCtx {
	/** True in single-file mode (`house open <file>`): no sidebar, so nothing that needs one or acts
	 *  on other files, and the reader always has the keyboard (DESIGN.md §7.4). */
	readonly singleFile: boolean
	readonly files: readonly FileRecord[]
	/** True iff `files[selectedIndex]` resolves to an entry. The honest
	 *  predicate for File-group actions (`O`, `E`, `[`, `]`): with debounced
	 *  filter and sticky auto-select, `files.length > 0` can be true while
	 *  `selectedIndex` is invalid for the displayed list. See #115. */
	readonly hasSelected: boolean
	/** True while the reader shows a file (the Reader File). It can be a file that left the list,
	 *  with another file or none selected (DESIGN.md §7.7). */
	readonly hasReaderFile: boolean
	readonly focus: BrowserFocus
	/** User's sticky sidebar preference. Visibility is `shown || focus==="sidebar"`. */
	readonly sidebarShown: boolean
	readonly filterOpen: boolean
	readonly restoreFilterOnSidebarFocus: boolean
	/** Current applied/edited filter query. Used by `filter.clearOrOpen`'s
	 *  hint gate so the hint only appears when there is something to clear. */
	readonly filterQuery: string
	readonly paletteOpen: boolean
	readonly wrapEnabled: boolean
	readonly setFocus: (next: BrowserFocus | ((prev: BrowserFocus) => BrowserFocus)) => void
	/** Focus the Reader for the selected file and apply the startup auto-hide policy. */
	readonly openSelectedFile: () => void
	readonly moveSelectionBy: (delta: number) => void
	readonly selectFirst: () => void
	readonly selectLast: () => void
	/** Toggle `shown` and adjust focus per DESIGN.md §7.1 (see s-behavior table). */
	readonly toggleShown: () => void
	readonly openFilter: () => void
	/** Clear the current filter query and open the filter modal in a single
	 *  action. Bound to `\` so users can reset a stranded zero-match filter
	 *  without first reopening with `/` and backspacing. */
	readonly clearAndOpenFilter: () => void
	readonly openPalette: () => void
	readonly toggleWrap: () => void
	/** Step to the next reader column alignment, for this session only. */
	readonly cycleAlign: () => void
	readonly cycleTheme: (delta: 1 | -1) => void
	readonly toggleTone: () => void
	/** Step to the next File Navigator browse order, for this session only. */
	readonly cycleOrder: () => void
	/** True while the footer shows the `!` scan warning. */
	readonly hasScanWarning: boolean
	/** Open the popover with the scan warning's details. */
	readonly showScanWarning: () => void
	readonly quit: () => void
	/** Start (or retarget) the HTML preview server on the focused file. */
	readonly serveCurrent: () => void
	/** Suspend the TUI, hand the TTY to the editor, resume and re-read on
	 *  exit. No-op when nothing is selected; gating is the binding's job. */
	readonly editCurrent: () => void
	/** Read the Reader File again and show its text now, keeping the reader's place. */
	readonly reloadReaderFile: () => void
	/** Open the New-file prompt. Gating for a missing editor / renderer lives in
	 *  the action; the binding itself is focus-agnostic and selection-free. */
	readonly openNewFilePrompt: () => void
	/** Open the Rename prompt for the selected file. Gated on `hasSelected`
	 *  by the binding; no `$EDITOR` requirement (ADR 0003). */
	readonly openRenamePrompt: () => void
	/** Ask before moving a file to the system trash: the selected file from the Sidebar, the
	 *  Reader File from the Reader. */
	readonly openTrashConfirm: () => void
	/** Copy the currently-selected file's raw contents to the system
	 *  clipboard. No-op when nothing is selected; palette gating is the
	 *  primary availability control. */
	readonly copyCurrentContents: () => void
	/** Toggle hidden + gitignored discovery axes together (#145 — UI sugar
	 *  for `shift+a`; the underlying flags stay independent everywhere
	 *  else). Snapshots the current selected path so it can be restored
	 *  once the re-walk completes. */
	readonly toggleAll: () => void
}

/** Step size for shift+j/k and the space/b/page keys. Constant for v1; could
 *  later be derived from the visible window height. */
const JUMP = 8

const haveFiles = (c: BrowserCtx) => c.files.length > 0
const hasSelected = (c: BrowserCtx) => c.hasSelected
const hasReaderFile = (c: BrowserCtx) => c.hasReaderFile

/** Folder mode: there is a sidebar, and files besides the Reader File. */
const folderMode = (c: BrowserCtx) => !c.singleFile
const inSidebar = (c: BrowserCtx) => folderMode(c) && c.focus === "sidebar"
const filterClosed = (c: BrowserCtx) => !c.filterOpen
const paletteClosed = (c: BrowserCtx) => !c.paletteOpen
const inReader = (c: BrowserCtx) => c.focus === "reader"
const inSidebarWithFiles = (c: BrowserCtx) => inSidebar(c) && haveFiles(c)
/** Reader-only sibling-step gate: needs a current selection plus a sibling
 *  to step to. `hasSelected` implies `files.length >= 1`, so `>= 2` is the
 *  meaningful extra condition. */
const inReaderWithSibling = (c: BrowserCtx) =>
	folderMode(c) && inReader(c) && hasSelected(c) && c.files.length >= 2

export const browserBindings: readonly KeyBinding<BrowserCtx>[] = [
	// Global
	{
		id: "palette.open",
		group: "Global",
		description: "Command palette",
		hint: "help",
		// First in the array so the footer drops `? help` last, and `?` first in
		// `keys` because the footer shows a binding's first key. `?` is a typed
		// character wherever text is entered: the filter / palette / name-prompt
		// input branches in Browser.tsx must not special-case it the way they do
		// `ctrl+p`, and Browser hides the footer's shortcuts there.
		keys: ["?", "ctrl+p"],
		// The filter modal handles ctrl+p directly so the palette can open
		// while filter input owns the rest of the keyboard. This gate keeps the
		// normal dispatcher from reopening an already-open palette.
		when: paletteClosed,
		run: (c) => c.openPalette(),
	},
	{
		id: "quit",
		group: "Global",
		description: "Quit",
		hint: "quit",
		keys: ["q", "ctrl+c"],
		run: (c) => c.quit(),
	},
	{
		id: "focus.toggle",
		group: "Global",
		description: "Toggle focus (sidebar ↔ reader)",
		keys: ["tab"],
		when: folderMode,
		run: (c) => {
			if (c.focus === "reader" && c.restoreFilterOnSidebarFocus) {
				c.openFilter()
			} else {
				c.setFocus((f) => (f === "sidebar" ? "reader" : "sidebar"))
			}
		},
	},
	{
		id: "sidebar.toggle",
		group: "Global",
		description: "Toggle sidebar visibility",
		keys: ["s"],
		when: folderMode,
		run: (c) => c.toggleShown(),
	},
	{
		id: "filter.open",
		group: "Sidebar",
		description: "Filter files (fuzzy match on path)",
		keys: ["/"],
		// Fires from anywhere except inside an already-open filter. `openFilter`
		// itself force-opens the sidebar and moves focus there, so the binding
		// no longer needs to gate on focus or sidebar visibility.
		when: (c) => folderMode(c) && filterClosed(c),
		run: (c) => c.openFilter(),
	},
	{
		id: "filter.clearOrOpen",
		group: "Sidebar",
		description: "Clear filter",
		keys: ["ctrl+\\"],
		// Fires from anywhere outside the filter modal via the keymap.
		// Inside the filter modal it's intercepted directly in Browser.tsx
		// (the filter mode owns key handling), but the action is the same —
		// clear input, keep modal open. Palette branches short-circuit
		// dispatch in Browser.tsx, so we don't need to gate on them here.
		// Chord chosen over single `\` so the binding works inside the
		// filter input without colliding with the typed character; ctrl+u
		// is deliberately left to its reader/sidebar half-page-up role to
		// avoid overload.
		when: (c) => folderMode(c) && filterClosed(c),
		run: (c) => c.clearAndOpenFilter(),
	},
	{
		id: "discovery.toggleAll",
		group: "Sidebar",
		description: "Show / hide hidden and gitignored files",
		keys: ["shift+a"],
		when: folderMode,
		// Selection-preservation logic lives in Browser.tsx — see the
		// `pendingSelectionPath` ref. The toggle itself is session-only and
		// does not write back to the TOML config.
		run: (c) => c.toggleAll(),
	},
	{
		id: "reader.wrap.toggle",
		group: "Global",
		description: "Toggle reader wrap",
		keys: ["w"],
		run: (c) => c.toggleWrap(),
	},
	{
		id: "reader.align.cycle",
		group: "Global",
		description: "Toggle reader alignment (left / center)",
		keys: ["a"],
		run: (c) => c.cycleAlign(),
	},
	{
		id: "order.cycle",
		group: "Global",
		description: "Toggle file order (recent / tree)",
		keys: ["o"],
		when: folderMode,
		run: (c) => c.cycleOrder(),
	},
	{
		id: "theme.next",
		group: "Global",
		description: "Next theme",
		keys: ["t"],
		run: (c) => c.cycleTheme(1),
	},
	{
		id: "theme.prev",
		group: "Global",
		description: "Previous theme",
		keys: ["shift+t"],
		run: (c) => c.cycleTheme(-1),
	},
	{
		id: "theme.toneToggle",
		group: "Global",
		description: "Toggle dark / light tone",
		keys: ["shift+l"],
		run: (c) => c.toggleTone(),
	},

	// Sidebar
	{
		id: "sidebar.down",
		group: "Sidebar",
		description: "Move selection down",
		keys: ["j", "down"],
		when: inSidebarWithFiles,
		run: (c) => c.moveSelectionBy(1),
	},
	{
		id: "sidebar.up",
		group: "Sidebar",
		description: "Move selection up",
		keys: ["k", "up"],
		when: inSidebarWithFiles,
		run: (c) => c.moveSelectionBy(-1),
	},
	{
		id: "sidebar.jumpDown",
		group: "Sidebar",
		description: `Jump down ${JUMP}`,
		keys: ["shift+j"],
		when: inSidebarWithFiles,
		run: (c) => c.moveSelectionBy(JUMP),
	},
	{
		id: "sidebar.jumpUp",
		group: "Sidebar",
		description: `Jump up ${JUMP}`,
		keys: ["shift+k"],
		when: inSidebarWithFiles,
		run: (c) => c.moveSelectionBy(-JUMP),
	},
	{
		id: "sidebar.pageDown",
		group: "Sidebar",
		description: "Page down",
		keys: ["space", "pagedown", "ctrl+d"],
		when: inSidebarWithFiles,
		run: (c) => c.moveSelectionBy(JUMP),
	},
	{
		id: "sidebar.pageUp",
		group: "Sidebar",
		description: "Page up",
		keys: ["b", "pageup", "ctrl+u"],
		when: inSidebarWithFiles,
		run: (c) => c.moveSelectionBy(-JUMP),
	},
	{
		id: "sidebar.top",
		group: "Sidebar",
		description: "Jump to first file",
		keys: ["g"],
		when: inSidebarWithFiles,
		run: (c) => c.selectFirst(),
	},
	{
		id: "sidebar.bottom",
		group: "Sidebar",
		description: "Jump to last file",
		keys: ["shift+g"],
		when: inSidebarWithFiles,
		run: (c) => c.selectLast(),
	},
	{
		id: "sidebar.open",
		group: "Sidebar",
		description: "Open file (focus reader)",
		keys: ["return", "right", "l"],
		when: inSidebar,
		run: (c) => c.openSelectedFile(),
	},

	// File — actions on the currently-selected file. Gated on `hasSelected`
	// (per #115) so they're available exactly when the reader has something
	// to act on, regardless of focus or filter state.
	{
		id: "serve.current",
		group: "File",
		description: "Open current file in browser as HTML",
		keys: ["shift+o"],
		when: hasSelected,
		run: (c) => c.serveCurrent(),
	},
	{
		id: "file.edit",
		group: "File",
		description: "Open current file in $EDITOR",
		keys: ["shift+e"],
		when: hasSelected,
		run: (c) => c.editCurrent(),
	},
	{
		// Acts on the Reader File, not the selection: the two differ while the reader keeps a file
		// that left the list.
		id: "file.reload",
		group: "File",
		description: "Reload file",
		keys: ["r"],
		when: hasReaderFile,
		run: (c) => c.reloadReaderFile(),
	},
	{
		id: "file.new",
		group: "File",
		description: "New file at discovery root",
		keys: ["shift+n"],
		when: folderMode,
		run: (c) => c.openNewFilePrompt(),
	},
	{
		id: "file.rename",
		group: "File",
		description: "Rename selected file",
		keys: ["shift+r"],
		when: (c) => folderMode(c) && hasSelected(c),
		run: (c) => c.openRenamePrompt(),
	},
	{
		// Acts on what the focused pane shows: the selection in the Sidebar, the Reader File in the
		// Reader (they differ while the reader keeps a file that left the list).
		id: "file.trash",
		group: "File",
		description: "Move to trash",
		keys: ["shift+d"],
		when: (c) => folderMode(c) && (inReader(c) ? hasReaderFile(c) : hasSelected(c)),
		run: (c) => c.openTrashConfirm(),
	},
	{
		// `[`/`]` keep the `inReader` clause so they're only typed from the
		// reader (sidebar uses j/k for stepping). The File-group predicate is
		// additive: needs a selection *and* a sibling to step to.
		id: "reader.prevFile",
		group: "File",
		description: "Prev file",
		keys: ["["],
		when: inReaderWithSibling,
		run: (c) => c.moveSelectionBy(-1),
	},
	{
		id: "reader.nextFile",
		group: "File",
		description: "Next file",
		keys: ["]"],
		when: inReaderWithSibling,
		run: (c) => c.moveSelectionBy(1),
	},

	// Reader
	{
		id: "reader.back",
		group: "Reader",
		description: "Back to sidebar",
		keys: ["escape", "left", "h"],
		when: (c) => folderMode(c) && inReader(c),
		run: (c) => c.setFocus("sidebar"),
	},
]
