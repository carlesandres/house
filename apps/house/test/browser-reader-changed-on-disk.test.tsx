import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type React from "react"
import { act, useState } from "react"
import { TestRecorder } from "@opentui/core/testing"
import { Browser } from "../src/Browser.tsx"
import {
	type BrowserTestSetup,
	VIEWPORT,
	deferred,
	installFakeWatcher,
	makeFiles,
	readerTitleContains,
	registerBrowserTestHooks,
	renderBrowser,
	settleBrowser,
	waitForCondition,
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

const CHANGED = "a.md changed on disk · open it again for the new text"
const GONE = "a.md was deleted or moved · showing the text it had"
const UNREADABLE = "a.md changed on disk and can't be read"

/** Two files on disk, `a.md` open in the reader, watched through the fake watcher. */
const openA = async (
	props: Partial<React.ComponentProps<typeof Browser>> = {},
	viewport: { width: number; height: number } = VIEWPORT,
): Promise<{
	root: string
	aPath: string
	bPath: string
	watcher: ReturnType<typeof installFakeWatcher>
}> => {
	const root = makeFiles(["a.md", "b.md"])
	const aPath = join(root, "a.md")
	const bPath = join(root, "b.md")
	await writeFile(aPath, "FIRST TEXT OF A")
	await writeFile(bPath, "TEXT OF B")
	const watcher = installFakeWatcher()
	await act(async () => {
		setup = await renderBrowser(
			<Browser root={root} watch onQuit={() => {}} disableNoticeAutoClear {...props} />,
			viewport,
		)
	})
	await waitForCondition(() => watcher.callbacks.size === 1, "watcher subscription")
	await waitForFrameContaining("FIRST TEXT OF A")
	return { root, aPath, bPath, watcher }
}

const rows = (frame: string): string[] => frame.replace(/\n$/, "").split("\n")
/** The footer: the last row, where Notices show. */
const footerRow = (frame: string): string => (rows(frame).at(-1) ?? "").trim()
/** The reader pane: the rows between the borders, right of the divider if the sidebar shows. */
const readerArea = (frame: string): string => {
	const lines = rows(frame)
	const divider = [...(lines[1] ?? "")].indexOf("┬")
	return lines
		.slice(2, -2)
		.map((line) => [...line].slice(divider + 1).join(""))
		.join("\n")
}

/**
 * The current frame, once `predicate` holds or `timeoutMs` has passed (a limit, not a delay). The
 * limit stays under the test's own timeout, so the wait never runs on into the next test.
 */
const waitForFrameWithin = async (
	predicate: (frame: string) => boolean,
	timeoutMs = 3_000,
): Promise<string> => {
	const deadline = Date.now() + timeoutMs
	for (;;) {
		await settleBrowser(50)
		const frame = setup!.captureCharFrame()
		if (predicate(frame) || Date.now() > deadline) return frame
	}
}
const waitForNotice = (text: string, timeoutMs?: number): Promise<string> =>
	waitForFrameWithin((frame) => footerRow(frame).includes(text), timeoutMs)

const occurrences = (frame: string, text: string): number => frame.split(text).length - 1

describe("Browser — the reader's file changes on disk", () => {
	test("an outside edit keeps the text and says so in a Notice", async () => {
		const { aPath, watcher } = await openA()
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])

		const frame = await waitForNotice(CHANGED)
		expect(footerRow(frame)).toBe(CHANGED)
		expect(readerArea(frame)).toContain("FIRST TEXT OF A")
		expect(frame).not.toContain("SECOND TEXT OF A")
	})

	// DESIGN.md Invariant 8: the reader shows only the file's content, so news about the file on
	// disk never adds a row to it or covers it.
	describe("the reader area is the same before and after an outside change", () => {
		test("an edit", async () => {
			const { aPath, watcher } = await openA()
			const before = readerArea(setup!.captureCharFrame())
			await writeFile(aPath, "SECOND TEXT OF A")
			watcher.emit([{ type: "update", path: aPath }])

			const after = await waitForNotice(CHANGED)
			expect(footerRow(after)).toBe(CHANGED)
			expect(readerArea(after)).toBe(before)
		})

		test("a delete", async () => {
			const { aPath, watcher } = await openA()
			const before = readerArea(setup!.captureCharFrame())
			await rm(aPath)
			watcher.emit([{ type: "delete", path: aPath }])

			const after = await waitForNotice(GONE)
			expect(footerRow(after)).toBe(GONE)
			expect(readerArea(after)).toBe(before)
		})

		test("a file that can't be read", async () => {
			const { reads } = await openWithHeldReads()
			const before = readerArea(setup!.captureCharFrame())
			await act(async () =>
				reads[1]!.reject(Object.assign(new Error("permission denied"), { code: "EACCES" })),
			)

			const after = await waitForNotice(UNREADABLE)
			expect(footerRow(after)).toBe(UNREADABLE)
			expect(readerArea(after)).toBe(before)
		})
	})

	test("the Notice fits a narrow footer", async () => {
		const narrow = { width: 60, height: 20 }
		const { aPath, watcher } = await openA({ startupFocus: "reader" }, narrow)
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])

		const frame = await waitForNotice(CHANGED)
		expect(footerRow(frame)).toBe(CHANGED)
		expect(occurrences(frame, "changed on disk")).toBe(1)
		expect(frame).toContain("FIRST TEXT OF A")
	})

	test("rapid saves show the Notice once, and it stays", async () => {
		const { aPath, watcher } = await openA()
		const recorder = new TestRecorder(setup!.renderer)
		recorder.rec()
		for (let save = 1; save <= 5; save++) {
			await writeFile(aPath, `SAVE ${save}`)
			watcher.emit([{ type: "update", path: aPath }])
			await act(async () => setup!.renderOnce())
		}
		const frame = await waitForNotice(CHANGED)
		expect(footerRow(frame)).toBe(CHANGED)
		await settleBrowser(300)
		recorder.stop()

		// Every frame drawn from the first save on: the Notice appears once and never goes away.
		const shown = recorder.recordedFrames.map((recorded) =>
			footerRow(recorded.frame).includes("changed on disk"),
		)
		const appearances = shown.filter((on, index) => on && !(shown[index - 1] ?? false)).length
		expect(appearances).toBe(1)
		expect(shown.at(-1)).toBe(true)
		expect(occurrences(setup!.captureCharFrame(), "changed on disk")).toBe(1)
		expect(readerArea(setup!.captureCharFrame())).toContain("FIRST TEXT OF A")
	})

	test("saves that keep coming do not keep the Notice up past its display time", async () => {
		const { aPath, watcher } = await openA({
			disableNoticeAutoClear: false,
			readerFileNoticeDisplayMs: 400,
		})
		await writeFile(aPath, "SAVE 0")
		watcher.emit([{ type: "update", path: aPath }])
		expect(footerRow(await waitForNotice(CHANGED))).toBe(CHANGED)

		// Keep saving until the Notice clears. A Notice shown again for each save would never clear.
		let save = 1
		while (save <= 200 && footerRow(setup!.captureCharFrame()).includes("changed on disk")) {
			await writeFile(aPath, `SAVE ${save++}`)
			watcher.emit([{ type: "update", path: aPath }])
			await settleBrowser(20)
		}
		expect(footerRow(setup!.captureCharFrame())).not.toContain("changed on disk")
		expect(readerArea(setup!.captureCharFrame())).toContain("FIRST TEXT OF A")
	})

	test("the Notice shows again when the terminal regains focus while the text is out of date", async () => {
		const { aPath, watcher } = await openA({
			disableNoticeAutoClear: false,
			readerFileNoticeDisplayMs: 300,
		})
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])
		expect(footerRow(await waitForNotice(CHANGED))).toBe(CHANGED)
		const cleared = await waitForFrameWithin(
			(frame) => !footerRow(frame).includes("changed on disk"),
		)
		expect(footerRow(cleared)).not.toContain("changed on disk")

		// The terminal reports focus-in as CSI I.
		await act(async () => setup!.mockInput.pressKey("\x1b[I"))
		const again = await waitForNotice(CHANGED)
		expect(footerRow(again)).toBe(CHANGED)
		expect(readerArea(again)).toContain("FIRST TEXT OF A")
	})

	test("once the new text is loaded, regaining focus shows no Notice", async () => {
		const { aPath, watcher } = await openA()
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])
		expect(footerRow(await waitForNotice(CHANGED))).toBe(CHANGED)
		await act(async () => setup!.mockInput.pressEnter())
		expect(readerArea(await waitForFrameContaining("SECOND TEXT OF A"))).toContain(
			"SECOND TEXT OF A",
		)

		await act(async () => setup!.mockInput.pressKey("\x1b[I"))
		// Nothing to wait for: the Notice must not come back.
		await settleBrowser(300)
		expect(setup!.captureCharFrame()).not.toContain("changed on disk")
	})

	test("a save that leaves the text as it was shows no Notice", async () => {
		const { aPath, watcher } = await openA()
		await writeFile(aPath, "FIRST TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])
		await writeFile(join(aPath, "..", "b.md"), "TEXT OF B, EDITED")
		watcher.emit([{ type: "update", path: join(aPath, "..", "b.md") }])

		// Nothing to wait for: the Notice must not appear.
		await settleBrowser(300)
		expect(setup!.captureCharFrame()).not.toContain("changed on disk")
	})

	describe("an outside change waits while the user is typing", () => {
		const overlays = [
			{
				name: "the command palette",
				open: () => setup!.mockInput.pressKey("p", { ctrl: true }),
				isOpen: (frame: string) => frame.includes("Commands (ctrl+p)"),
				showsWhenClosed: false,
			},
			{
				name: "the New file prompt",
				open: () => setup!.mockInput.pressKey("n", { shift: true }),
				isOpen: (frame: string) => frame.includes("esc cancel"),
				showsWhenClosed: false,
			},
			{
				name: "the filter",
				open: () => {
					setup!.mockInput.pressKey("/")
					setup!.mockInput.pressKey("a")
				},
				// "a" keeps a.md in the list, so the reader keeps it. The query stays on show after the
				// filter closes, so its row can't tell open from closed: only check it while open.
				isOpen: (frame: string) => frame.includes("> a"),
				showsWhenClosed: true,
			},
		] as const

		for (const overlay of overlays) {
			test(`${overlay.name} stays open, and the Notice shows once it closes`, async () => {
				const { aPath, watcher } = await openA()
				await act(async () => overlay.open())
				expect(overlay.isOpen(await waitForFrame(overlay.isOpen))).toBe(true)

				await writeFile(aPath, "SECOND TEXT OF A")
				watcher.emit([{ type: "update", path: aPath }])
				// Nothing to wait for: the overlay must stay open and the Notice must wait.
				await settleBrowser(300)
				const held = setup!.captureCharFrame()
				expect(overlay.isOpen(held)).toBe(true)
				expect(held).not.toContain("changed on disk")

				await act(async () => setup!.mockInput.pressEscape())
				const frame = await waitForNotice(CHANGED)
				expect(footerRow(frame)).toBe(CHANGED)
				if (!overlay.showsWhenClosed) expect(overlay.isOpen(frame)).toBe(false)
			})
		}

		test("if the text is up to date again when the palette closes, nothing shows", async () => {
			// a.md has changed on disk; the check that will find it is waiting for its read.
			const { aPath, watcher, reads } = await openWithHeldReads()
			await act(async () => setup!.mockInput.pressKey("p", { ctrl: true }))
			expect(await waitForFrameContaining("Commands (ctrl+p)")).toContain("Commands (ctrl+p)")
			await act(async () => reads[1]!.resolve("VERSION 2"))
			// The file goes back to the text on screen while the palette is still open.
			watcher.emit([{ type: "update", path: aPath }])
			await waitForCondition(() => reads.length === 3, "check after the second save")
			await act(async () => reads[2]!.resolve("VERSION 1"))
			expect(setup!.captureCharFrame()).toContain("Commands (ctrl+p)")

			await act(async () => setup!.mockInput.pressEscape())
			// Nothing to wait for: the Notice must not appear.
			await settleBrowser(300)
			const frame = setup!.captureCharFrame()
			expect(frame).not.toContain("Commands (ctrl+p)")
			expect(frame).not.toContain("changed on disk")
		})
	})

	test("the Notice waits for a Notice already showing instead of replacing it", async () => {
		const { aPath, watcher } = await openA({ disableNoticeAutoClear: false })
		await act(async () => setup!.mockInput.pressKey("l", { shift: true }))
		expect(footerRow(await waitForNotice("tone:"))).toContain("tone:")

		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])
		// The tone Notice stays for its own display time; ours comes after it.
		await settleBrowser(300)
		expect(footerRow(setup!.captureCharFrame())).toContain("tone:")
		const frame = await waitForNotice(CHANGED, 10_000)
		expect(footerRow(frame)).toBe(CHANGED)
	}, 20_000)

	// Another Notice can be set after a render and before the Notice's effect runs, as when an editor
	// closes just as the watcher reports its save. An update that arrives in the same render as the
	// change does the same thing every time: its Notice is set first, by an earlier effect.
	test("the Notice waits for a Notice set since the last render instead of replacing it", async () => {
		const UPDATE = "update available: 0.5.0 (current 0.4.0)"
		const root = makeFiles(["a.md", "b.md"])
		const aPath = join(root, "a.md")
		const watcher = installFakeWatcher()
		const reads: Array<ReturnType<typeof deferred<string>>> = []
		let deliverUpdate!: (text: string) => void
		const UpdateArrivesLater = () => {
			const [updateNotice, setUpdateNotice] = useState<string | null>(null)
			deliverUpdate = setUpdateNotice
			return (
				<Browser
					root={root}
					watch
					order="tree"
					renderedPathDebounceMs={0}
					onQuit={() => {}}
					disableNoticeAutoClear
					updateNotice={updateNotice}
					readFile={() => {
						const read = deferred<string>()
						reads.push(read)
						return read.promise
					}}
				/>
			)
		}
		await act(async () => {
			setup = await renderBrowser(<UpdateArrivesLater />, VIEWPORT)
		})
		await waitForCondition(() => reads.length === 1 && watcher.callbacks.size === 1, "first read")
		await act(async () => reads[0]!.resolve("VERSION 1"))
		await waitForCondition(() => setup!.captureCharFrame().includes("VERSION 1"), "first text")
		watcher.emit([{ type: "update", path: aPath }])
		await waitForCondition(() => reads.length === 2, "check after the change")

		await act(async () => {
			reads[1]!.resolve("VERSION 2")
			await reads[1]!.promise
			deliverUpdate(UPDATE)
		})
		await waitForCondition(() => {
			const footer = footerRow(setup!.captureCharFrame())
			return footer.includes(UPDATE) || footer.includes(CHANGED)
		}, "a Notice")
		expect(footerRow(setup!.captureCharFrame())).toBe(UPDATE)
	})

	test("selecting the file again loads the new text and clears the Notice", async () => {
		const { aPath, watcher } = await openA()
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])
		expect(footerRow(await waitForNotice(CHANGED))).toBe(CHANGED)

		await act(async () => {
			setup!.mockInput.pressKey("j")
			setup!.mockInput.pressKey("k")
		})
		const frame = await waitForFrameContaining("SECOND TEXT OF A")
		expect(readerArea(frame)).toContain("SECOND TEXT OF A")
		expect(frame).not.toContain("changed on disk")
	})

	test("opening the selected file again loads the new text and clears the Notice", async () => {
		const { aPath, watcher } = await openA()
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])
		expect(footerRow(await waitForNotice(CHANGED))).toBe(CHANGED)

		await act(async () => setup!.mockInput.pressEnter())
		const frame = await waitForFrameContaining("SECOND TEXT OF A")
		expect(readerArea(frame)).toContain("SECOND TEXT OF A")
		expect(frame).not.toContain("changed on disk")
	})

	test("a deleted Reader File keeps its text and says it was deleted or moved", async () => {
		const { aPath, watcher } = await openA()
		await rm(aPath)
		watcher.emit([{ type: "delete", path: aPath }])

		const frame = await waitForNotice(GONE)
		expect(footerRow(frame)).toBe(GONE)
		expect(readerArea(frame)).toContain("FIRST TEXT OF A")
		expect(frame).not.toContain("TEXT OF B")
		expect(frame).not.toContain("ENOENT")
		expect(readerTitleContains(frame, "a.md")).toBe(true)
	})

	test("a renamed Reader File is reported the same way", async () => {
		const { root, aPath, watcher } = await openA()
		const cPath = join(root, "c.md")
		await rename(aPath, cPath)
		watcher.emit([
			{ type: "delete", path: aPath },
			{ type: "create", path: cPath },
		])

		const frame = await waitForNotice(GONE)
		expect(footerRow(frame)).toBe(GONE)
		expect(readerArea(frame)).toContain("FIRST TEXT OF A")
		expect(frame).toContain("c.md")
		expect(frame).not.toContain("ENOENT")
	})

	test("after a delete, opening the selected file shows it", async () => {
		const { aPath, watcher } = await openA()
		await rm(aPath)
		watcher.emit([{ type: "delete", path: aPath }])
		expect(footerRow(await waitForNotice(GONE))).toBe(GONE)

		// The list selected b.md, the only file left, so there is nowhere to move to.
		await act(async () => setup!.mockInput.pressEnter())
		const frame = await waitForFrameContaining("TEXT OF B")
		expect(readerArea(frame)).toContain("TEXT OF B")
		expect(frame).not.toContain("deleted or moved")
		expect(frame).not.toContain("FIRST TEXT OF A")
	})

	test("after a rename, moving the selection opens the selected file", async () => {
		const { root, aPath, watcher } = await openA()
		const cPath = join(root, "c.md")
		await rename(aPath, cPath)
		watcher.emit([
			{ type: "delete", path: aPath },
			{ type: "create", path: cPath },
		])
		expect(footerRow(await waitForNotice(GONE))).toBe(GONE)

		await act(async () => setup!.mockInput.pressKey("j"))
		// The reader shows the newly selected file, whichever it is: c.md holds a.md's old text.
		const showsSelected = (current: string) =>
			(readerTitleContains(current, "b.md") && current.includes("TEXT OF B")) ||
			(readerTitleContains(current, "c.md") && current.includes("FIRST TEXT OF A"))
		const frame = await waitForFrame(
			(current) => !current.includes("deleted or moved") && showsSelected(current),
		)
		expect(frame).not.toContain("deleted or moved")
		expect(showsSelected(frame)).toBe(true)
	})

	test("a rename made in house moves the reader to the new name, with no Notice about it", async () => {
		const { root, aPath } = await openA()
		await act(async () => setup!.mockInput.pressKey("r", { shift: true }))
		await settleBrowser()
		await act(async () => {
			for (let i = 0; i < "a.md".length; i++) setup!.mockInput.pressBackspace()
			setup!.mockInput.pressKey("c")
			setup!.mockInput.pressEnter()
		})
		await waitForCondition(() => !existsSync(aPath), "the rename")

		const frame = await waitForFrame(
			(current) => readerTitleContains(current, "c.md") && current.includes("FIRST TEXT OF A"),
		)
		expect(readerTitleContains(frame, "c.md")).toBe(true)
		expect(readerArea(frame)).toContain("FIRST TEXT OF A")
		expect(frame).not.toContain("deleted or moved")
		expect(existsSync(join(root, "c.md"))).toBe(true)
	})

	test("a file saved by renaming it away and writing it again counts as changed", async () => {
		const { aPath, watcher } = await openA()
		// Vim's default save: the original becomes the backup, the new text goes to a new file.
		await rename(aPath, `${aPath}~`)
		watcher.emit([{ type: "delete", path: aPath }])
		expect(footerRow(await waitForNotice(GONE))).toBe(GONE)
		await writeFile(aPath, "SECOND TEXT OF A")
		await rm(`${aPath}~`)
		watcher.emit([{ type: "create", path: aPath }])

		const frame = await waitForNotice(CHANGED)
		expect(footerRow(frame)).toBe(CHANGED)
		expect(readerArea(frame)).toContain("FIRST TEXT OF A")
		expect(frame).not.toContain("deleted or moved")
		expect(readerTitleContains(frame, "a.md")).toBe(true)
	})

	test("E still reloads straight away, with no Notice about the change", async () => {
		let watcher: ReturnType<typeof installFakeWatcher> | null = null
		const opened = await openA({
			findExecutable: (name) => `/usr/bin/${name}`,
			launchEditor: async ({ filePath }) => {
				if (filePath === undefined) throw new Error("E opened no file")
				await writeFile(filePath, "EDITED IN HOUSE")
				watcher!.emit([{ type: "update", path: filePath }])
				return { ok: true, exitCode: 0 }
			},
		})
		watcher = opened.watcher
		const aPath = opened.aPath
		const previous = { VISUAL: process.env.VISUAL, EDITOR: process.env.EDITOR }
		process.env.VISUAL = ""
		process.env.EDITOR = "vim"
		try {
			await act(async () => setup!.mockInput.pressKey("e", { shift: true }))
			const frame = await waitForFrameContaining("EDITED IN HOUSE")
			expect(readerArea(frame)).toContain("EDITED IN HOUSE")
			expect(frame).not.toContain("FIRST TEXT OF A")
			// A late watcher event about the same save must not bring a Notice.
			watcher!.emit([{ type: "update", path: aPath }])
			await settleBrowser(300)
			expect(setup!.captureCharFrame()).not.toContain("changed on disk")
		} finally {
			for (const [key, value] of Object.entries(previous)) {
				if (value === undefined) delete process.env[key]
				else process.env[key] = value
			}
		}
	})

	test("a change the watcher missed is noticed when the terminal regains focus", async () => {
		const { aPath } = await openA()
		await writeFile(aPath, "SECOND TEXT OF A")
		// No watcher event: the change was missed.
		await settleBrowser(200)
		expect(setup!.captureCharFrame()).not.toContain("changed on disk")

		// The terminal reports focus-in as CSI I.
		await act(async () => setup!.mockInput.pressKey("\x1b[I"))
		const frame = await waitForNotice(CHANGED)
		expect(footerRow(frame)).toBe(CHANGED)
		expect(readerArea(frame)).toContain("FIRST TEXT OF A")
	})

	test("a deletion the watcher missed is noticed when the terminal regains focus", async () => {
		const { aPath } = await openA()
		await rm(aPath)

		await act(async () => setup!.mockInput.pressKey("\x1b[I"))
		const frame = await waitForNotice(GONE)
		expect(footerRow(frame)).toBe(GONE)
		expect(readerArea(frame)).toContain("FIRST TEXT OF A")
		expect(frame).not.toContain("ENOENT")
	})

	test("after a rename made in house, deleting a new file at the old name is still reported", async () => {
		// The rename's Success Notice must clear before the Notice about the delete can show.
		const { root, aPath, watcher } = await openA({ disableNoticeAutoClear: false })
		await act(async () => setup!.mockInput.pressKey("r", { shift: true }))
		await settleBrowser()
		await act(async () => {
			for (let i = 0; i < "a.md".length; i++) setup!.mockInput.pressBackspace()
			setup!.mockInput.pressKey("c")
			setup!.mockInput.pressEnter()
		})
		await waitForCondition(() => existsSync(join(root, "c.md")), "the rename")
		const renamed = await waitForFrame((current) => readerTitleContains(current, "c.md"))
		expect(readerTitleContains(renamed, "c.md")).toBe(true)

		// Another program makes a new a.md, the user opens it, and the program deletes it.
		await writeFile(aPath, "A NEW FILE AT THE OLD NAME")
		watcher.emit([{ type: "create", path: aPath }])
		await waitForFrame((current) => current.includes(" a.md "))
		await act(async () => setup!.mockInput.pressKey("g"))
		expect(await waitForFrameContaining("A NEW FILE AT THE OLD NAME")).toContain(
			"A NEW FILE AT THE OLD NAME",
		)
		await rm(aPath)
		watcher.emit([{ type: "delete", path: aPath }])

		const frame = await waitForNotice(GONE, 10_000)
		expect(footerRow(frame)).toBe(GONE)
		expect(readerArea(frame)).toContain("A NEW FILE AT THE OLD NAME")
	}, 20_000)

	/** `a.md` open, its reads under the test's control; a.md has changed on disk once. */
	const openWithHeldReads = async () => {
		const root = makeFiles(["a.md", "b.md"])
		const aPath = join(root, "a.md")
		const watcher = installFakeWatcher()
		const reads: Array<ReturnType<typeof deferred<string>>> = []
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					watch
					onQuit={() => {}}
					disableNoticeAutoClear
					readFile={() => {
						const read = deferred<string>()
						reads.push(read)
						return read.promise
					}}
				/>,
				VIEWPORT,
			)
		})
		await waitForCondition(() => reads.length === 1 && watcher.callbacks.size === 1, "first read")
		await act(async () => reads[0]!.resolve("VERSION 1"))
		expect(await waitForFrameContaining("VERSION 1")).toContain("VERSION 1")
		watcher.emit([{ type: "update", path: aPath }])
		await waitForCondition(() => reads.length === 2, "check after the change")
		return { aPath, watcher, reads }
	}

	for (const order of ["the load", "the check"] as const) {
		test(`a change during a reload is still reported when ${order} finishes first`, async () => {
			const { aPath, watcher, reads } = await openWithHeldReads()
			await act(async () => reads[1]!.resolve("VERSION 2"))
			expect(footerRow(await waitForNotice(CHANGED))).toBe(CHANGED)

			await act(async () => setup!.mockInput.pressEnter())
			await waitForCondition(() => reads.length === 3, "the reload")
			// Version 3 is saved while version 2 loads.
			watcher.emit([{ type: "update", path: aPath }])
			await waitForCondition(() => reads.length === 4, "check during the reload")
			const [load, check] = [reads[2]!, reads[3]!]
			if (order === "the load") {
				await act(async () => load.resolve("VERSION 2"))
				await act(async () => check.resolve("VERSION 3"))
			} else {
				await act(async () => check.resolve("VERSION 3"))
				await act(async () => load.resolve("VERSION 2"))
			}
			// The reader looks at the file again and finds version 3.
			await waitForCondition(() => reads.length === 5, "check after the reload")
			await act(async () => reads[4]!.resolve("VERSION 3"))

			const frame = await waitForFrameWithin(
				(current) => readerArea(current).includes("VERSION 2") && footerRow(current) === CHANGED,
			)
			expect(readerArea(frame)).toContain("VERSION 2")
			expect(footerRow(frame)).toBe(CHANGED)
		})
	}

	test("a file that could not be read loads when opened again", async () => {
		const { reads } = await openWithHeldReads()
		await act(async () =>
			reads[1]!.reject(Object.assign(new Error("permission denied"), { code: "EACCES" })),
		)
		expect(footerRow(await waitForNotice(UNREADABLE))).toBe(UNREADABLE)

		await act(async () => setup!.mockInput.pressEnter())
		await waitForCondition(() => reads.length === 3, "the reload")
		await act(async () => reads[2]!.resolve("VERSION 2"))
		const frame = await waitForFrameContaining("VERSION 2")
		expect(readerArea(frame)).toContain("VERSION 2")
		expect(frame).not.toContain("can't be read")
	})

	test("a rename made in house shows no Notice when its prompt is closed before the rename ends", async () => {
		const renameStarted = deferred<void>()
		const finishRename = deferred<void>()
		const { root, aPath, watcher } = await openA({
			renameFile: async () => {
				renameStarted.resolve()
				await finishRename.promise
				await rename(aPath, join(root, "c.md"))
				return { ok: true, from: aPath, to: join(root, "c.md") }
			},
		})
		await act(async () => setup!.mockInput.pressKey("r", { shift: true }))
		await settleBrowser()
		await act(async () => {
			for (let i = 0; i < "a.md".length; i++) setup!.mockInput.pressBackspace()
			setup!.mockInput.pressKey("c")
			setup!.mockInput.pressEnter()
		})
		await act(async () => renameStarted.promise)
		// The user closes the prompt while the rename is still running.
		await act(async () => setup!.mockInput.pressEscape())
		const closed = await waitForFrame((current) => !current.includes("esc cancel"))
		expect(closed).not.toContain("esc cancel")
		await act(async () => finishRename.resolve())
		await waitForCondition(() => existsSync(join(root, "c.md")), "the rename")
		watcher.emit([
			{ type: "delete", path: aPath },
			{ type: "create", path: join(root, "c.md") },
		])

		const frame = await waitForFrame((current) => !readerTitleContains(current, "a.md"))
		expect(readerTitleContains(frame, "a.md")).toBe(false)
		expect(frame).not.toContain("deleted or moved")
	})

	test("a file saved by renaming it away stays in the reader while the list catches up", async () => {
		const root = makeFiles(["a.md", "b.md"])
		const aPath = join(root, "a.md")
		const watcher = installFakeWatcher()
		const reads: Array<ReturnType<typeof deferred<string>>> = []
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					watch
					onQuit={() => {}}
					disableNoticeAutoClear
					readFile={(path) => {
						const read = deferred<string>()
						if (path === aPath) reads.push(read)
						else read.resolve("TEXT OF B")
						return read.promise
					}}
				/>,
				VIEWPORT,
			)
		})
		await waitForCondition(() => reads.length === 1 && watcher.callbacks.size === 1, "first read")
		await act(async () => reads[0]!.resolve("VERSION 1"))
		expect(await waitForFrameContaining("VERSION 1")).toContain("VERSION 1")

		// The list rescans in the gap of the save: a.md is gone, so the reader keeps it and checks it.
		await rename(aPath, `${aPath}~`)
		watcher.emit([{ type: "delete", path: aPath }])
		await waitForCondition(() => reads.length === 2, "check of the kept file")
		// By the time the check reads it, the new a.md is on disk, but the list doesn't have it yet.
		await writeFile(aPath, "VERSION 2")
		await rm(`${aPath}~`)
		await act(async () => reads[1]!.resolve("VERSION 2"))
		await settleBrowser(300)
		const waiting = setup!.captureCharFrame()
		expect(readerTitleContains(waiting, "a.md")).toBe(true)
		expect(readerArea(waiting)).toContain("VERSION 1")
		expect(waiting).not.toContain("TEXT OF B")

		// The list catches up: a.md is selected again, and the Notice says it changed.
		watcher.emit([{ type: "create", path: aPath }])
		await waitForCondition(() => reads.length === 3, "check after a.md is back")
		await act(async () => reads[2]!.resolve("VERSION 2"))
		const frame = await waitForNotice(CHANGED)
		expect(footerRow(frame)).toBe(CHANGED)
		expect(readerArea(frame)).toContain("VERSION 1")
	})
})
