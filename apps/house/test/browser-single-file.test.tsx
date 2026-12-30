import { describe, expect, test } from "bun:test"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import type React from "react"
import { act } from "react"
import { Browser } from "../src/Browser.tsx"
import { buildCommands } from "../src/commands/buildCommands.ts"
import type { WatchFile } from "../src/io/watchFile.ts"
import {
	type BrowserTestSetup,
	VIEWPORT,
	footerText,
	installFakeWatcher,
	makeFiles,
	readerTitleContains,
	registerBrowserTestHooks,
	renderBrowser,
	settleBrowser,
	stepFrame,
	waitForFrame,
	waitForFrameContaining,
} from "./helpers/browser.ts"

let setup: BrowserTestSetup | null = null
registerBrowserTestHooks(
	() => setup,
	() => {
		setup = null
	},
)

/** A watch on the single file that the test triggers by hand. */
const fakeWatchFile = () => {
	const watched: { path: string; onChange: () => void; onError: (error: Error) => void }[] = []
	const watchFile: WatchFile = (path, onChange, onError) => {
		watched.push({ path, onChange, onError })
		return () => {}
	}
	return { watched, watchFile }
}

/** `a.md` in single-file mode, with `b.md` beside it in the same folder. */
const openSingle = async (
	props: Partial<React.ComponentProps<typeof Browser>> = {},
	viewport: { width: number; height: number } = VIEWPORT,
) => {
	const root = makeFiles(["a.md", "b.md"])
	const aPath = join(root, "a.md")
	await writeFile(aPath, "# Alpha\n\nTEXT OF A")
	await writeFile(join(root, "b.md"), "TEXT OF B")
	const navigatorWatcher = installFakeWatcher()
	const watch = fakeWatchFile()
	const read: string[] = []
	let quit = 0
	await act(async () => {
		setup = await renderBrowser(
			<Browser
				root={root}
				singleFile={aPath}
				watch
				watchFile={watch.watchFile}
				readFile={async (path) => {
					read.push(path)
					return Bun.file(path).text()
				}}
				onQuit={() => {
					quit += 1
				}}
				disableNoticeAutoClear
				{...props}
			/>,
			viewport,
		)
	})
	const frame = await waitForFrameContaining("TEXT OF A")
	return { root, aPath, frame, navigatorWatcher, watch, read, quits: () => quit }
}

/** Presses a key as a terminal sends it: the named keys through the mock's own helpers. */
const press = async (name: string, modifiers: { shift?: boolean; ctrl?: boolean } = {}) => {
	await act(async () => {
		const input = setup!.mockInput
		if (name === "return") input.pressEnter()
		else if (name === "escape") input.pressEscape()
		else if (name === "tab") input.pressTab()
		else if (name === "left") input.pressArrow("left")
		else input.pressKey(name, modifiers)
		// OpenTUI waits this long to tell a lone Escape from the start of a sequence.
		if (name === "escape") await new Promise<void>((resolve) => setTimeout(resolve, 60))
	})
	await settleBrowser()
}

describe("Browser — single-file mode", () => {
	for (const viewport of [VIEWPORT, { width: 50, height: 20 }]) {
		test(`shows only the document, at ${viewport.width}x${viewport.height}`, async () => {
			const { frame } = await openSingle({}, viewport)
			expect(readerTitleContains(frame, "a.md")).toBe(true)
			expect(frame).toContain("TEXT OF A")
			// No sidebar: no divider, no filter row, and not the other file in the folder.
			expect(frame).not.toContain("┬")
			expect(frame).not.toContain("/ filter")
			expect(frame).not.toContain("b.md")
		})
	}

	test("scans nothing: no File Navigator watch, and only its own file is read", async () => {
		const { aPath, navigatorWatcher, watch, read } = await openSingle()
		expect(navigatorWatcher.callbacks.size).toBe(0)
		expect(watch.watched.map(({ path }) => path)).toEqual([aPath])
		expect(new Set(read)).toEqual(new Set([aPath]))
	})

	test("the keys of the sidebar and of actions on other files do nothing", async () => {
		await openSingle()
		// Colours too: a key that moved the keyboard to a sidebar would dim the reader.
		const screen = () => JSON.stringify(setup!.captureSpans().lines)
		const before = screen()
		const keys: [string, { shift?: boolean; ctrl?: boolean }?][] = [
			["s"],
			["tab"],
			["/"],
			["\\", { ctrl: true }],
			["a", { shift: true }],
			["o"],
			["n", { shift: true }],
			["r", { shift: true }],
			["d", { shift: true }],
			["["],
			["]"],
			["h"],
			["left"],
			["escape"],
			["return"],
		]
		for (const [name, modifiers] of keys) {
			await press(name, modifiers)
			expect({ key: name, same: screen() === before }).toEqual({ key: name, same: true })
		}
	})

	test("the reader's own keys still work: wrap, alignment, theme, tone and quit", async () => {
		const line = "one two three four five six seven eight nine ten"
		const { aPath, watch, quits } = await openSingle({ wrapWidth: 20 })
		await writeFile(aPath, line)
		await act(async () => {
			watch.watched[0]!.onChange()
		})
		await waitForFrame(() => footerText().includes("changed on disk"))
		await press("r")
		expect(await waitForFrameContaining(line)).toContain(line)
		await press("a")
		expect(footerText()).toContain("centering shows when wrap is on")
		await press("w")
		const wrapped = await waitForFrame((frame) => !frame.includes(line))
		expect(wrapped).not.toContain(line)
		expect(wrapped).toContain("one two three four")
		await press("t")
		expect(footerText()).toContain("theme:")
		await press("l", { shift: true })
		expect(footerText()).toContain("tone: light")
		await press("q")
		expect(quits()).toBe(1)
	})

	test("the command palette leaves out what needs a sidebar or another file", async () => {
		await openSingle()
		await press("?")
		const frame = await waitForFrameContaining("Reload file")
		for (const title of ["Toggle sidebar", "Filter files", "Toggle focus", "New file"]) {
			expect(frame).not.toContain(title)
		}
	})

	test("a change on disk shows the Notice, and r loads the new text", async () => {
		const { aPath, watch } = await openSingle()
		await writeFile(aPath, "# Alpha\n\nNEW TEXT OF A")
		await act(async () => {
			watch.watched[0]!.onChange()
		})
		await waitForFrame((frame) => footerText().includes("changed on disk") && frame.length > 0)
		expect(footerText()).toBe("a.md changed on disk · press r for the new text")
		expect(setup!.captureCharFrame()).toContain("TEXT OF A")
		await press("r")
		const frame = await waitForFrameContaining("NEW TEXT OF A")
		expect(frame).toContain("NEW TEXT OF A")
		expect(footerText()).toBe("a.md reloaded")
	})

	test("a watch that stops shows the scan warning", async () => {
		const { watch } = await openSingle()
		await act(async () => {
			watch.watched[0]!.onError(new Error("too many open files"))
		})
		await settleBrowser()
		expect(footerText()).toContain("!")
		await press("?")
		expect(await waitForFrameContaining("Show scan warning")).toContain("Show scan warning")
	})
})

describe("buildCommands — single-file mode", () => {
	const noop = () => {}
	const titles = (singleFile: boolean): string[] =>
		buildCommands({
			singleFile,
			files: [
				{
					absolutePath: "/r/a.md",
					relativePath: "a.md",
					basename: "a.md",
					extension: ".md",
					size: 0,
					mtimeMs: 0,
				},
				{
					absolutePath: "/r/b.md",
					relativePath: "b.md",
					basename: "b.md",
					extension: ".md",
					size: 0,
					mtimeMs: 0,
				},
			],
			hasSelected: true,
			hasReaderFile: true,
			focus: "reader",
			sidebarShown: !singleFile,
			filterOpen: false,
			restoreFilterOnSidebarFocus: false,
			filterQuery: "",
			paletteOpen: false,
			wrapEnabled: false,
			hasScanWarning: false,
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
		}).map((command) => command.title)

	test("keeps the reader's commands and drops the sidebar's and those on other files", () => {
		const folderOnly = [
			"Toggle focus",
			"Toggle sidebar",
			"Filter files…",
			"Clear filter",
			"Toggle hidden / gitignored files",
			"Toggle file order (recent / tree)",
			"New file…",
			"Rename…",
			"Move to trash…",
			"Previous file",
			"Next file",
			"Back to sidebar",
		]
		const kept = [
			"Quit",
			"Toggle reader wrap",
			"Toggle reader alignment (left / center)",
			"Next theme",
			"Previous theme",
			"Toggle dark/light tone",
			"Open in browser",
			"Open in editor",
			"Reload file",
			"Copy file contents",
		]
		const folder = titles(false)
		const single = titles(true)
		for (const title of [...folderOnly, ...kept]) expect(folder).toContain(title)
		for (const title of folderOnly) expect(single).not.toContain(title)
		for (const title of kept) expect(single).toContain(title)
	})
})

describe("Browser — the warning at the start", () => {
	const WARNING = {
		title: "More files in the sidebar",
		context: "draft.md",
		message:
			"It is ignored by git. To list it, the sidebar will also show other git-ignored files until you quit.",
	}
	let quits = 0

	const openWithWarning = async (props: Partial<React.ComponentProps<typeof Browser>> = {}) => {
		const root = makeFiles(["draft.md", "kept.md"])
		const draft = join(root, "draft.md")
		await writeFile(draft, "DRAFT TEXT")
		await writeFile(join(root, "kept.md"), "KEPT TEXT")
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					initialSelectedPath={draft}
					launchWarning={WARNING}
					onQuit={() => {
						quits += 1
					}}
					disableNoticeAutoClear
					{...props}
				/>,
				VIEWPORT,
			)
		})
		return waitForFrame((frame) => frame.includes("DRAFT TEXT") && frame.includes("kept.md"))
	}

	for (const key of ["return", "escape"]) {
		test(`shows once over the open file and closes with ${key}`, async () => {
			quits = 0
			const frame = await openWithWarning()
			expect(frame).toContain("More files in the sidebar")
			expect(frame).toContain("It is ignored by git.")
			expect(frame).toContain("DRAFT TEXT")
			// Other keys wait for it.
			await press("j")
			await press("q")
			expect(setup!.captureCharFrame()).toContain("More files in the sidebar")
			expect(quits).toBe(0)
			expect(readerTitleContains(setup!.captureCharFrame(), "draft.md")).toBe(true)
			await press(key)
			await stepFrame(setup!.renderOnce)
			const closed = setup!.captureCharFrame()
			expect(closed).not.toContain("More files in the sidebar")
			expect(readerTitleContains(closed, "draft.md")).toBe(true)
		})
	}

	test("the update Notice waits until it closes", async () => {
		await openWithWarning({ updateNotice: "house 99.0.0 is available" })
		expect(footerText()).not.toContain("99.0.0")
		expect(setup!.captureCharFrame()).toContain("More files in the sidebar")
		await press("return")
		await waitForFrame(() => footerText().includes("99.0.0"))
		expect(footerText()).toContain("house 99.0.0 is available")
	})
})
