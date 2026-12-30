import { describe, expect, test } from "bun:test"
import type { FileRecord } from "@house/ui/file-navigator"
import { browserBindings, type BrowserCtx } from "../src/keymap/browser.ts"
import { dispatch, type KeyBinding, type KeyMatch } from "../src/keymap/keymap.ts"

const k = (
	name: string,
	mods: { shift?: boolean; ctrl?: boolean; meta?: boolean } = {},
): KeyMatch => ({
	name,
	shift: mods.shift ?? false,
	ctrl: mods.ctrl ?? false,
	meta: mods.meta ?? false,
})

const file = (name: string): FileRecord => ({
	absolutePath: `/v/${name}`,
	relativePath: name,
	basename: name,
	extension: ".md",
	size: 0,
	mtimeMs: 0,
})

describe("dispatch — basic matching", () => {
	test("fires the first binding whose key matches", () => {
		const calls: string[] = []
		const bindings: KeyBinding<null>[] = [
			{ id: "a", description: "", keys: ["j"], run: () => calls.push("a") },
			{ id: "b", description: "", keys: ["k"], run: () => calls.push("b") },
		]
		const fired = dispatch(bindings, null, k("j"))
		expect(fired?.id).toBe("a")
		expect(calls).toEqual(["a"])
	})

	test("returns null when no binding matches", () => {
		const calls: string[] = []
		const bindings: KeyBinding<null>[] = [
			{ id: "a", description: "", keys: ["j"], run: () => calls.push("a") },
		]
		const fired = dispatch(bindings, null, k("x"))
		expect(fired).toBeNull()
		expect(calls).toEqual([])
	})

	test("a binding can have multiple key aliases", () => {
		const calls: string[] = []
		const bindings: KeyBinding<null>[] = [
			{ id: "down", description: "", keys: ["j", "down"], run: () => calls.push("d") },
		]
		dispatch(bindings, null, k("down"))
		dispatch(bindings, null, k("j"))
		expect(calls).toEqual(["d", "d"])
	})
})

describe("dispatch — modifiers", () => {
	test("ctrl+i is normalized as tab", () => {
		const calls: string[] = []
		const bindings: KeyBinding<null>[] = [
			{ id: "focus", description: "", keys: ["tab"], run: () => calls.push("focus") },
		]
		const fired = dispatch(bindings, null, k("i", { ctrl: true }))
		expect(fired?.id).toBe("focus")
		expect(calls).toEqual(["focus"])
	})

	test("shift+k matches only with shift", () => {
		const calls: string[] = []
		const bindings: KeyBinding<null>[] = [
			{ id: "jump", description: "", keys: ["shift+k"], run: () => calls.push("jump") },
		]
		dispatch(bindings, null, k("k", { shift: true }))
		expect(calls).toEqual(["jump"])

		dispatch(bindings, null, k("k"))
		expect(calls).toEqual(["jump"]) // unchanged — plain k did not match
	})

	test("plain k does not match shift+k", () => {
		const calls: string[] = []
		const bindings: KeyBinding<null>[] = [
			{ id: "plain", description: "", keys: ["k"], run: () => calls.push("plain") },
			{ id: "shift", description: "", keys: ["shift+k"], run: () => calls.push("shift") },
		]
		dispatch(bindings, null, k("k", { shift: true }))
		expect(calls).toEqual(["shift"])
	})

	test("ctrl+c matches only with ctrl", () => {
		const calls: string[] = []
		const bindings: KeyBinding<null>[] = [
			{ id: "quit", description: "", keys: ["ctrl+c"], run: () => calls.push("quit") },
		]
		dispatch(bindings, null, k("c", { ctrl: true }))
		dispatch(bindings, null, k("c"))
		expect(calls).toEqual(["quit"])
	})
})

describe("dispatch — when-gating", () => {
	interface Ctx {
		readonly mode: "a" | "b"
	}
	test("`when` predicate gates whether a binding fires", () => {
		const calls: string[] = []
		const bindings: KeyBinding<Ctx>[] = [
			{
				id: "a-only",
				description: "",
				keys: ["j"],
				when: (c) => c.mode === "a",
				run: () => calls.push("a"),
			},
			{
				id: "b-only",
				description: "",
				keys: ["j"],
				when: (c) => c.mode === "b",
				run: () => calls.push("b"),
			},
		]
		dispatch(bindings, { mode: "a" }, k("j"))
		dispatch(bindings, { mode: "b" }, k("j"))
		expect(calls).toEqual(["a", "b"])
	})

	test("first matching enabled binding wins; later ones are skipped", () => {
		const calls: string[] = []
		const bindings: KeyBinding<Ctx>[] = [
			{
				id: "first",
				description: "",
				keys: ["j"],
				when: () => true,
				run: () => calls.push("first"),
			},
			{ id: "second", description: "", keys: ["j"], run: () => calls.push("second") },
		]
		dispatch(bindings, { mode: "a" }, k("j"))
		expect(calls).toEqual(["first"])
	})
})

describe("browserBindings — discovery.toggleAll", () => {
	const noop = () => {}
	const stubCtx = (overrides: Partial<BrowserCtx> = {}): BrowserCtx => ({
		singleFile: false,
		files: [],
		hasSelected: false,
		hasReaderFile: false,
		focus: "sidebar",
		sidebarShown: true,
		filterOpen: false,
		restoreFilterOnSidebarFocus: false,
		filterQuery: "",
		paletteOpen: false,
		wrapEnabled: false,
		setFocus: noop,
		openSelectedFile: noop,
		moveSelectionBy: noop,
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
		serveCurrent: noop,
		editCurrent: noop,
		reloadReaderFile: noop,
		openNewFilePrompt: noop,
		openRenamePrompt: noop,
		openTrashConfirm: noop,
		copyCurrentContents: noop,
		toggleAll: noop,
		...overrides,
	})

	test("shift+a dispatches discovery.toggleAll", () => {
		let fired = 0
		const fired_binding = dispatch(
			browserBindings,
			stubCtx({ toggleAll: () => (fired += 1) }),
			k("a", { shift: true }),
		)
		expect(fired_binding?.id).toBe("discovery.toggleAll")
		expect(fired).toBe(1)
	})

	test("plain `a` does not fire discovery.toggleAll", () => {
		let fired = 0
		dispatch(browserBindings, stubCtx({ toggleAll: () => (fired += 1) }), k("a"))
		expect(fired).toBe(0)
	})

	test("`?` dispatches palette.open when the palette is closed", () => {
		let fired = 0
		const binding = dispatch(
			browserBindings,
			stubCtx({ openPalette: () => (fired += 1) }),
			k("?"),
		)
		expect(binding?.id).toBe("palette.open")
		expect(fired).toBe(1)
	})

	test("the footer's shortcuts are `? help` then `q quit`; ctrl+p still opens the palette", () => {
		const hinted = browserBindings.filter((b) => b.hint !== undefined)
		expect(hinted.map((b) => `${b.keys[0]} ${b.hint}`)).toEqual(["? help", "q quit"])
		expect(hinted[0]?.keys).toContain("ctrl+p")
	})

	test("`?` does not dispatch palette.open when the palette is already open", () => {
		let fired = 0
		const binding = dispatch(
			browserBindings,
			stubCtx({ paletteOpen: true, openPalette: () => (fired += 1) }),
			k("?"),
		)
		expect(binding).toBeNull()
		expect(fired).toBe(0)
	})

	test("the binding is exposed as a command in the palette pipeline", async () => {
		const { buildCommands } = await import("../src/commands/buildCommands.ts")
		const commands = buildCommands(stubCtx())
		expect(commands.find((c) => c.id === "discovery.toggleAll")).toBeTruthy()
	})

	test("all currently enabled actions are available in the palette except palette.open", async () => {
		const { buildCommands } = await import("../src/commands/buildCommands.ts")
		const files = [file("0.md"), file("1.md")] as const
		const readerIds = new Set(
			buildCommands(
				stubCtx({
					files,
					hasSelected: true,
					focus: "reader",
					filterQuery: "abc",
				}),
			).map((c) => c.id),
		)
		const sidebarIds = new Set(
			buildCommands(
				stubCtx({
					files,
					hasSelected: true,
					focus: "sidebar",
					filterQuery: "abc",
				}),
			).map((c) => c.id),
		)
		expect(readerIds.has("palette.open")).toBe(false)
		expect(readerIds.has("quit")).toBe(true)
		expect(readerIds.has("focus.toggle")).toBe(true)
		expect(readerIds.has("sidebar.toggle")).toBe(true)
		expect(readerIds.has("filter.open")).toBe(true)
		expect(readerIds.has("filter.clearOrOpen")).toBe(true)
		expect(readerIds.has("discovery.toggleAll")).toBe(true)
		expect(readerIds.has("theme.next")).toBe(true)
		expect(readerIds.has("theme.prev")).toBe(true)
		expect(readerIds.has("theme.toneToggle")).toBe(true)
		expect(readerIds.has("reader.back")).toBe(true)
		expect(readerIds.has("reader.prevFile")).toBe(true)
		expect(readerIds.has("reader.nextFile")).toBe(true)
		expect(readerIds.has("serve.current")).toBe(true)
		expect(readerIds.has("file.edit")).toBe(true)
		expect(readerIds.has("file.new")).toBe(true)
		expect(readerIds.has("file.rename")).toBe(true)
		expect(readerIds.has("file.copyContents")).toBe(true)
		expect(sidebarIds.has("sidebar.down")).toBe(true)
		expect(sidebarIds.has("sidebar.up")).toBe(true)
		expect(sidebarIds.has("sidebar.jumpDown")).toBe(true)
		expect(sidebarIds.has("sidebar.jumpUp")).toBe(true)
		expect(sidebarIds.has("sidebar.pageDown")).toBe(true)
		expect(sidebarIds.has("sidebar.pageUp")).toBe(true)
		expect(sidebarIds.has("sidebar.top")).toBe(true)
		expect(sidebarIds.has("sidebar.bottom")).toBe(true)
		expect(sidebarIds.has("sidebar.open")).toBe(true)
	})

	test("wrap, theme and file order can all be changed from the palette", async () => {
		const { buildCommands } = await import("../src/commands/buildCommands.ts")
		let cycled = 0
		const commands = buildCommands(stubCtx({ cycleOrder: () => (cycled += 1) }))
		const ids = commands.map((c) => c.id)
		expect(ids).toContain("reader.wrap.toggle")
		expect(ids).toContain("theme.next")
		const order = commands.find((c) => c.id === "order.cycle")
		expect(order).toMatchObject({
			title: "Toggle file order (recent / tree)",
			category: "View",
			shortcut: "o",
		})
		order?.run()
		expect(cycled).toBe(1)
	})

	test("o toggles the file order from the sidebar and from the reader", () => {
		let cycled = 0
		for (const focus of ["sidebar", "reader"] as const) {
			dispatch(browserBindings, stubCtx({ focus, cycleOrder: () => (cycled += 1) }), k("o"))
		}
		expect(cycled).toBe(2)
	})

	test("a and its palette command step the reader alignment; shift+a only toggles files", async () => {
		const { buildCommands } = await import("../src/commands/buildCommands.ts")
		const calls: string[] = []
		const ctx = stubCtx({
			cycleAlign: () => calls.push("align"),
			toggleAll: () => calls.push("files"),
		})
		dispatch(browserBindings, ctx, k("a"))
		expect(calls).toEqual(["align"])
		dispatch(browserBindings, ctx, k("a", { shift: true }))
		expect(calls).toEqual(["align", "files"])
		const command = buildCommands(ctx).find((c) => c.id === "reader.align.cycle")
		expect(command).toMatchObject({
			title: "Toggle reader alignment (left / center)",
			category: "View",
			shortcut: "a",
		})
		command?.run()
		expect(calls).toEqual(["align", "files", "align"])
	})

	test("plain c is unbound", () => {
		expect(dispatch(browserBindings, stubCtx(), k("c"))).toBeNull()
	})

	test("the scan warning command exists only while there is a warning", async () => {
		const { buildCommands } = await import("../src/commands/buildCommands.ts")
		const find = (ctx: BrowserCtx) => buildCommands(ctx).find((c) => c.id === "scanWarning.show")
		expect(find(stubCtx())).toBeUndefined()
		let shown = 0
		const command = find(stubCtx({ hasScanWarning: true, showScanWarning: () => (shown += 1) }))
		expect(command).toMatchObject({ title: "Show scan warning", category: "View" })
		command?.run()
		expect(shown).toBe(1)
	})

	test("palette commands use the supported intent categories", async () => {
		const { buildCommands } = await import("../src/commands/buildCommands.ts")
		const allowed = new Set(["Navigation", "View", "File", "Appearance", "App"])
		const files = [file("0.md"), file("1.md")] as const
		const commands = [
			...buildCommands(stubCtx({ files, hasSelected: true, focus: "reader", filterQuery: "abc" })),
			...buildCommands(stubCtx({ files, hasSelected: true, focus: "sidebar", filterQuery: "abc" })),
		]
		const invalid = commands.filter(
			(command) => command.category === undefined || !allowed.has(command.category),
		)

		expect(invalid.map((command) => command.id)).toEqual([])
	})

	test("file.new is in the palette without a selection and has no footer hint", async () => {
		const { buildCommands } = await import("../src/commands/buildCommands.ts")
		const cmd = buildCommands(stubCtx({ hasSelected: false })).find((c) => c.id === "file.new")
		expect(cmd).toMatchObject({
			id: "file.new",
			title: "New file…",
			category: "File",
			shortcut: "shift+n",
		})
		const binding = browserBindings.find((b) => b.id === "file.new")
		expect(binding?.hint).toBeUndefined()
	})

	test("file.rename is in the palette only with a selection and has no footer hint", async () => {
		const { buildCommands } = await import("../src/commands/buildCommands.ts")
		expect(
			buildCommands(stubCtx({ hasSelected: false })).find((c) => c.id === "file.rename"),
		).toBeUndefined()
		const cmd = buildCommands(stubCtx({ hasSelected: true })).find((c) => c.id === "file.rename")
		expect(cmd).toMatchObject({
			id: "file.rename",
			title: "Rename…",
			category: "File",
			shortcut: "shift+r",
		})
		const binding = browserBindings.find((b) => b.id === "file.rename")
		expect(binding?.hint).toBeUndefined()
	})

	test("file.trash is in the palette as Move to trash…, also found by delete, with no footer hint", async () => {
		const { buildCommands } = await import("../src/commands/buildCommands.ts")
		const { filterCommands } = await import("../src/commands/score.ts")
		const commands = buildCommands(stubCtx({ hasSelected: true }))
		expect(commands.find((c) => c.id === "file.trash")).toMatchObject({
			title: "Move to trash…",
			category: "File",
			shortcut: "shift+d",
		})
		expect(filterCommands(commands, "delete").map((c) => c.id)).toContain("file.trash")
		expect(browserBindings.find((b) => b.id === "file.trash")?.hint).toBeUndefined()
	})

	test("file.reload is in the palette only while the reader shows a file, with key r", async () => {
		const { buildCommands } = await import("../src/commands/buildCommands.ts")
		expect(
			buildCommands(stubCtx({ hasSelected: true, hasReaderFile: false })).find(
				(c) => c.id === "file.reload",
			),
		).toBeUndefined()
		const cmd = buildCommands(stubCtx({ hasReaderFile: true })).find((c) => c.id === "file.reload")
		expect(cmd).toMatchObject({
			id: "file.reload",
			title: "Reload file",
			category: "File",
			shortcut: "r",
		})
		const binding = browserBindings.find((b) => b.id === "file.reload")
		expect(binding?.hint).toBeUndefined()
	})

	test("palette-only copy command is hidden when there is no selected file", async () => {
		const { buildCommands } = await import("../src/commands/buildCommands.ts")
		const ids = new Set(
			buildCommands(stubCtx({ files: [file("0.md")], hasSelected: false })).map((c) => c.id),
		)
		expect(ids.has("file.copyContents")).toBe(false)
	})
})
