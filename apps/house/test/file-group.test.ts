/**
 * #115 — File keymap group, gated on `hasSelected`.
 *
 * Drives `browserBindings` through the dispatcher with a synthetic
 * BrowserCtx so we cover gating without spinning up <Browser>.
 */

import { describe, expect, test } from "bun:test"
import type { FileRecord } from "@house/ui/file-navigator"
import { browserBindings, type BrowserCtx, type BrowserFocus } from "../src/keymap/browser.ts"
import { dispatch, type KeyMatch } from "../src/keymap/keymap.ts"

const noop = () => {}
const noopSetFocus: (next: BrowserFocus | ((prev: BrowserFocus) => BrowserFocus)) => void =
	() => {}

const makeFiles = (n: number): readonly FileRecord[] =>
	Array.from({ length: n }, (_, i) => ({
		absolutePath: `/v/${i}.md`,
		relativePath: `${i}.md`,
		basename: `${i}.md`,
		extension: ".md",
		size: 0,
		mtimeMs: 0,
	}))

interface CtxOverrides {
	readonly files?: readonly FileRecord[]
	readonly hasSelected?: boolean
	readonly hasReaderFile?: boolean
	readonly singleFile?: boolean
	readonly focus?: BrowserFocus
	readonly filterOpen?: boolean
	readonly filterQuery?: string
	readonly paletteOpen?: boolean
	readonly onServe?: () => void
	readonly onEdit?: () => void
	readonly onNewFile?: () => void
	readonly onRename?: () => void
	readonly onTrash?: () => void
	readonly onReload?: () => void
	readonly moveSelectionBy?: (delta: number) => void
}

const makeCtx = (o: CtxOverrides = {}): BrowserCtx => ({
	singleFile: o.singleFile ?? false,
	files: o.files ?? makeFiles(3),
	hasSelected: o.hasSelected ?? true,
	hasReaderFile: o.hasReaderFile ?? true,
	focus: o.focus ?? "sidebar",
	sidebarShown: true,
	filterOpen: o.filterOpen ?? false,
	restoreFilterOnSidebarFocus: false,
	filterQuery: o.filterQuery ?? "",
	paletteOpen: o.paletteOpen ?? false,
	wrapEnabled: false,
	setFocus: noopSetFocus,
	openSelectedFile: noop,
	moveSelectionBy: o.moveSelectionBy ?? noop,
	selectFirst: noop,
	selectLast: noop,
	toggleShown: noop,
	openFilter: noop,
	clearAndOpenFilter: noop,
	openPalette: noop,
	toggleWrap: noop,
	cycleAlign: noop,
	cycleTheme: noop,
	toggleTone: noop,
	cycleOrder: noop,
	hasScanWarning: false,
	showScanWarning: noop,
	quit: noop,
	serveCurrent: o.onServe ?? noop,
	editCurrent: o.onEdit ?? noop,
	reloadReaderFile: o.onReload ?? noop,
	openNewFilePrompt: o.onNewFile ?? noop,
	openRenamePrompt: o.onRename ?? noop,
	openTrashConfirm: o.onTrash ?? noop,
	copyCurrentContents: noop,
	toggleAll: noop,
})

const k = (name: string, mods: Partial<KeyMatch> = {}): KeyMatch => ({
	name,
	shift: false,
	ctrl: false,
	meta: false,
	...mods,
})

describe("File group — `O` (open in browser as HTML)", () => {
	test("fires when hasSelected", () => {
		let fired = false
		const ctx = makeCtx({ hasSelected: true, onServe: () => (fired = true) })
		const result = dispatch(browserBindings, ctx, k("o", { shift: true }))
		expect(result?.id).toBe("serve.current")
		expect(fired).toBe(true)
	})

	test("does not fire when !hasSelected, even if files.length > 0", () => {
		// The exact bug #115 calls out: filtered list is non-empty but the
		// current selectedIndex is stale and resolves to undefined.
		let fired = false
		const ctx = makeCtx({
			files: makeFiles(5),
			hasSelected: false,
			onServe: () => (fired = true),
		})
		const result = dispatch(browserBindings, ctx, k("o", { shift: true }))
		expect(result).toBeNull()
		expect(fired).toBe(false)
	})

	test("fires from the reader (focus-agnostic, only hasSelected matters)", () => {
		let fired = false
		const ctx = makeCtx({
			focus: "reader",
			hasSelected: true,
			onServe: () => (fired = true),
		})
		expect(dispatch(browserBindings, ctx, k("o", { shift: true }))?.id).toBe("serve.current")
		expect(fired).toBe(true)
	})
})

describe("File group — `[` / `]` (prev/next file)", () => {
	test("do not fire from the sidebar (inReader clause still applies)", () => {
		let steps = 0
		const ctx = makeCtx({
			focus: "sidebar",
			files: makeFiles(3),
			moveSelectionBy: () => steps++,
		})
		expect(dispatch(browserBindings, ctx, k("["))).toBeNull()
		expect(dispatch(browserBindings, ctx, k("]"))).toBeNull()
		expect(steps).toBe(0)
	})

	test("do not fire when only one file is displayed (no sibling to step to)", () => {
		let steps = 0
		const ctx = makeCtx({
			focus: "reader",
			files: makeFiles(1),
			moveSelectionBy: () => steps++,
		})
		expect(dispatch(browserBindings, ctx, k("["))).toBeNull()
		expect(dispatch(browserBindings, ctx, k("]"))).toBeNull()
		expect(steps).toBe(0)
	})

	test("fire from the reader when there is a sibling and a selection", () => {
		let steps = 0
		const ctx = makeCtx({
			focus: "reader",
			files: makeFiles(2),
			moveSelectionBy: () => steps++,
		})
		expect(dispatch(browserBindings, ctx, k("]"))?.id).toBe("reader.nextFile")
		expect(dispatch(browserBindings, ctx, k("["))?.id).toBe("reader.prevFile")
		expect(steps).toBe(2)
	})

	test("do not fire when !hasSelected even from the reader", () => {
		let steps = 0
		const ctx = makeCtx({
			focus: "reader",
			files: makeFiles(3),
			hasSelected: false,
			moveSelectionBy: () => steps++,
		})
		expect(dispatch(browserBindings, ctx, k("]"))).toBeNull()
		expect(steps).toBe(0)
	})
})

describe("File group — `E` (open in $EDITOR)", () => {
	test("fires when hasSelected", () => {
		let fired = false
		const ctx = makeCtx({ hasSelected: true, onEdit: () => (fired = true) })
		expect(dispatch(browserBindings, ctx, k("e", { shift: true }))?.id).toBe("file.edit")
		expect(fired).toBe(true)
	})

	test("does not fire when !hasSelected", () => {
		let fired = false
		const ctx = makeCtx({ hasSelected: false, onEdit: () => (fired = true) })
		expect(dispatch(browserBindings, ctx, k("e", { shift: true }))).toBeNull()
		expect(fired).toBe(false)
	})

	test("fires from the reader too (focus-agnostic)", () => {
		let fired = false
		const ctx = makeCtx({
			focus: "reader",
			hasSelected: true,
			onEdit: () => (fired = true),
		})
		expect(dispatch(browserBindings, ctx, k("e", { shift: true }))?.id).toBe("file.edit")
		expect(fired).toBe(true)
	})
})

describe("File group — `N` (new file prompt)", () => {
	test("fires when hasSelected", () => {
		let fired = false
		const ctx = makeCtx({ hasSelected: true, onNewFile: () => (fired = true) })
		expect(dispatch(browserBindings, ctx, k("n", { shift: true }))?.id).toBe("file.new")
		expect(fired).toBe(true)
	})

	test("fires when !hasSelected", () => {
		let fired = false
		const ctx = makeCtx({ hasSelected: false, onNewFile: () => (fired = true) })
		expect(dispatch(browserBindings, ctx, k("n", { shift: true }))?.id).toBe("file.new")
		expect(fired).toBe(true)
	})

	test("plain `n` does not fire", () => {
		let fired = false
		const ctx = makeCtx({ onNewFile: () => (fired = true) })
		expect(dispatch(browserBindings, ctx, k("n"))).toBeNull()
		expect(fired).toBe(false)
	})

	test("fires from the reader too (focus-agnostic)", () => {
		let fired = false
		const ctx = makeCtx({
			focus: "reader",
			hasSelected: false,
			onNewFile: () => (fired = true),
		})
		expect(dispatch(browserBindings, ctx, k("n", { shift: true }))?.id).toBe("file.new")
		expect(fired).toBe(true)
	})
})

describe("File group — `R` (rename prompt)", () => {
	test("fires when hasSelected", () => {
		let fired = false
		const ctx = makeCtx({ hasSelected: true, onRename: () => (fired = true) })
		expect(dispatch(browserBindings, ctx, k("r", { shift: true }))?.id).toBe("file.rename")
		expect(fired).toBe(true)
	})

	test("does not fire when !hasSelected", () => {
		let fired = false
		const ctx = makeCtx({ hasSelected: false, onRename: () => (fired = true) })
		expect(dispatch(browserBindings, ctx, k("r", { shift: true }))).toBeNull()
		expect(fired).toBe(false)
	})

	test("plain `r` does not rename (it reloads)", () => {
		let fired = false
		const ctx = makeCtx({ onRename: () => (fired = true) })
		expect(dispatch(browserBindings, ctx, k("r"))?.id).toBe("file.reload")
		expect(fired).toBe(false)
	})

	test("fires from the reader too (focus-agnostic)", () => {
		let fired = false
		const ctx = makeCtx({
			focus: "reader",
			hasSelected: true,
			onRename: () => (fired = true),
		})
		expect(dispatch(browserBindings, ctx, k("r", { shift: true }))?.id).toBe("file.rename")
		expect(fired).toBe(true)
	})
})

describe("File group — `D` (move to trash)", () => {
	const fires = (o: CtxOverrides) => {
		let fired = false
		const ctx = makeCtx({ ...o, onTrash: () => (fired = true) })
		const id = dispatch(browserBindings, ctx, k("d", { shift: true }))?.id ?? null
		return { id, fired }
	}

	test("fires in the Sidebar with a selection", () => {
		expect(fires({ focus: "sidebar", hasSelected: true })).toEqual({ id: "file.trash", fired: true })
	})

	test("does not fire in the Sidebar without a selection, even with a Reader File", () => {
		expect(fires({ focus: "sidebar", hasSelected: false, hasReaderFile: true })).toEqual({
			id: null,
			fired: false,
		})
	})

	test("fires in the Reader for a Reader File that left the list, with no selection", () => {
		expect(fires({ focus: "reader", hasSelected: false, hasReaderFile: true })).toEqual({
			id: "file.trash",
			fired: true,
		})
	})

	test("does not fire in the Reader without a Reader File", () => {
		expect(fires({ focus: "reader", hasSelected: true, hasReaderFile: false })).toEqual({
			id: null,
			fired: false,
		})
	})

	test("plain `d` does nothing", () => {
		let fired = false
		const ctx = makeCtx({ onTrash: () => (fired = true) })
		expect(dispatch(browserBindings, ctx, k("d"))).toBeNull()
		expect(fired).toBe(false)
	})
})

describe("File group — `r` (reload the Reader File)", () => {
	test("fires from the sidebar while the reader shows a file", () => {
		let fired = false
		const ctx = makeCtx({ focus: "sidebar", onReload: () => (fired = true) })
		expect(dispatch(browserBindings, ctx, k("r"))?.id).toBe("file.reload")
		expect(fired).toBe(true)
	})

	test("fires from the reader", () => {
		let fired = false
		const ctx = makeCtx({ focus: "reader", onReload: () => (fired = true) })
		expect(dispatch(browserBindings, ctx, k("r"))?.id).toBe("file.reload")
		expect(fired).toBe(true)
	})

	test("fires for a Reader File that left the list, with no selection", () => {
		let fired = false
		const ctx = makeCtx({ hasSelected: false, onReload: () => (fired = true) })
		expect(dispatch(browserBindings, ctx, k("r"))?.id).toBe("file.reload")
		expect(fired).toBe(true)
	})

	test("does not fire when the reader shows no file", () => {
		let fired = false
		const ctx = makeCtx({ hasReaderFile: false, onReload: () => (fired = true) })
		expect(dispatch(browserBindings, ctx, k("r"))).toBeNull()
		expect(fired).toBe(false)
	})
})

describe("File group — array layout", () => {
	test('`O`, `E`, `r`, `N`, `R`, `D`, `[`, `]` all carry group="File"', () => {
		const ids = [
			"serve.current",
			"file.edit",
			"file.reload",
			"file.new",
			"file.rename",
			"file.trash",
			"reader.prevFile",
			"reader.nextFile",
		] as const
		for (const id of ids) {
			const b = browserBindings.find((x) => x.id === id)
			expect(b?.group).toBe("File")
		}
	})
})
