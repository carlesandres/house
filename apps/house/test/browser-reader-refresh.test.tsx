import { describe, expect, test } from "bun:test"
import { chmod, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type React from "react"
import { act } from "react"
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
	runPaletteCommand,
	settleBrowser,
	waitForCondition,
	waitForFrame,
	waitForFrameContaining,
} from "./helpers/browser.ts"

// HOU-340: `r` loads the Reader File's current text from disk, at once, with no question.

let setup: BrowserTestSetup | null = null
registerBrowserTestHooks(
	() => setup,
	() => {
		setup = null
	},
)

const CHANGED = "a.md changed on disk · press r for the new text"
const GONE = "a.md was deleted or moved · showing the text it had"
const UNREADABLE = "a.md changed on disk and can't be read"
const RELOADED = "a.md reloaded"
const UP_TO_DATE = "a.md is up to date"

/** Two files on disk, `a.md` open in the reader, watched through the fake watcher. */
const openA = async (
	props: Partial<React.ComponentProps<typeof Browser>> = {},
	text = "FIRST TEXT OF A",
): Promise<{
	root: string
	aPath: string
	watcher: ReturnType<typeof installFakeWatcher>
}> => {
	const root = makeFiles(["a.md", "b.md"])
	const aPath = join(root, "a.md")
	await writeFile(aPath, text)
	await writeFile(join(root, "b.md"), "TEXT OF B")
	const watcher = installFakeWatcher()
	await act(async () => {
		setup = await renderBrowser(
			<Browser
				root={root}
				watch
				order="tree"
				onQuit={() => {}}
				disableNoticeAutoClear
				{...props}
			/>,
			VIEWPORT,
		)
	})
	await waitForCondition(() => watcher.callbacks.size === 1, "watcher subscription")
	await waitForFrameContaining(text.split("\n")[0]!)
	return { root, aPath, watcher }
}

const rows = (frame: string): string[] => frame.replace(/\n$/, "").split("\n")
/** The footer: the last row, where Notices show. */
const footerRow = (frame: string): string => (rows(frame).at(-1) ?? "").trim()
/** The reader pane: the rows between the borders, right of the divider if the sidebar shows. */
const readerRows = (frame: string): string[] => {
	const lines = rows(frame)
	const divider = [...(lines[1] ?? "")].indexOf("┬")
	return lines.slice(2, -2).map((line) =>
		[...line]
			.slice(divider + 1)
			.join("")
			.replace(/│\s*$/, "")
			.trim(),
	)
}
const readerArea = (frame: string): string => readerRows(frame).join("\n")

/** The current frame, once `predicate` holds or `timeoutMs` has passed (a limit, not a delay). */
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

const press = async (key: string, modifiers?: { shift?: boolean; ctrl?: boolean }) => {
	await act(async () => setup!.mockInput.pressKey(key, modifiers))
}

describe("Browser — r reloads the Reader File", () => {
	test("the change Notice names the key", async () => {
		const { aPath, watcher } = await openA()
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])

		const frame = await waitForNotice(CHANGED)
		expect(footerRow(frame)).toBe(CHANGED)
		expect(frame).not.toContain("open it again")
	})

	test("from the reader, r shows the new text and the change Notice goes", async () => {
		const { aPath, watcher } = await openA({ startupFocus: "reader" })
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])
		expect(footerRow(await waitForNotice(CHANGED))).toBe(CHANGED)

		await press("r")
		const frame = await waitForNotice(RELOADED)
		expect(readerArea(frame)).toContain("SECOND TEXT OF A")
		expect(readerArea(frame)).not.toContain("FIRST TEXT OF A")
		expect(footerRow(frame)).toBe(RELOADED)
		expect(frame).not.toContain("changed on disk")
	})

	test("from the sidebar, r reloads the reader without moving the selection", async () => {
		const { aPath, watcher } = await openA({ startupFocus: "sidebar" })
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])
		expect(footerRow(await waitForNotice(CHANGED))).toBe(CHANGED)

		await press("r")
		const frame = await waitForNotice(RELOADED)
		expect(readerArea(frame)).toContain("SECOND TEXT OF A")
		expect(readerTitleContains(frame, "a.md")).toBe(true)
		expect(frame).not.toContain("changed on disk")
	})

	test("r loads the new text after the change Notice has cleared", async () => {
		const { aPath, watcher } = await openA({
			disableNoticeAutoClear: false,
			readerFileNoticeDisplayMs: 200,
		})
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])
		expect(footerRow(await waitForNotice(CHANGED))).toBe(CHANGED)
		const cleared = await waitForFrameWithin(
			(frame) => !footerRow(frame).includes("changed on disk"),
		)
		expect(readerArea(cleared)).toContain("FIRST TEXT OF A")

		await press("r")
		const frame = await waitForFrameWithin((current) =>
			readerArea(current).includes("SECOND TEXT OF A"),
		)
		expect(readerArea(frame)).toContain("SECOND TEXT OF A")
	})

	test("r loads a change the watcher never reported", async () => {
		const { aPath } = await openA()
		await writeFile(aPath, "SECOND TEXT OF A")

		await press("r")
		const frame = await waitForNotice(RELOADED)
		expect(readerArea(frame)).toContain("SECOND TEXT OF A")
	})

	test("the palette lists Reload file with its key, and running it reloads", async () => {
		const { aPath } = await openA()
		await press("p", { ctrl: true })
		expect(await waitForFrameContaining("Commands (ctrl+p)")).toContain("Commands (ctrl+p)")
		for (const character of "reload") await press(character)
		const palette = await waitForFrameContaining("> reload")
		const row = rows(palette).find((line) => line.includes("Reload file"))
		expect(row).toBeDefined()
		expect(row).toMatch(/Reload file\s+r\b/)
		await act(async () => setup!.mockInput.pressEscape())
		await settleBrowser(80)

		await writeFile(aPath, "SECOND TEXT OF A")
		await runPaletteCommand("reload file")
		const frame = await waitForNotice(RELOADED)
		expect(readerArea(frame)).toContain("SECOND TEXT OF A")
		expect(frame).not.toContain("Commands (ctrl+p)")
	})

	describe("r is a typed character while text is being entered", () => {
		test("in the filter", async () => {
			const { aPath } = await openA()
			await press("/")
			await press("r")
			const frame = await waitForFrameContaining("> r")
			expect(frame).toContain("> r")
			await writeFile(aPath, "SECOND TEXT OF A")
			await settleBrowser(200)
			expect(setup!.captureCharFrame()).not.toContain("reloaded")
		})

		test("in the New file prompt", async () => {
			const { aPath } = await openA()
			await writeFile(aPath, "SECOND TEXT OF A")
			await press("n", { shift: true })
			expect(await waitForFrameContaining("esc cancel")).toContain("esc cancel")
			await press("r")
			// Nothing to wait for: the reader must keep its text.
			await settleBrowser(200)
			const frame = setup!.captureCharFrame()
			expect(frame).toContain("esc cancel")
			expect(readerArea(frame)).toContain("FIRST TEXT OF A")
			expect(frame).not.toContain("reloaded")
		})

		test("in the command palette", async () => {
			const { aPath } = await openA()
			await writeFile(aPath, "SECOND TEXT OF A")
			await press("p", { ctrl: true })
			expect(await waitForFrameContaining("Commands (ctrl+p)")).toContain("Commands (ctrl+p)")
			await press("r")
			expect(await waitForFrameContaining("> r")).toContain("Commands (ctrl+p)")
			await act(async () => setup!.mockInput.pressEscape())
			// The palette covers the reader: look once it has closed. Nothing to wait for after that.
			const frame = await waitForFrame((current) => !current.includes("Commands (ctrl+p)"))
			await settleBrowser(200)
			expect(readerArea(frame)).toContain("FIRST TEXT OF A")
			expect(setup!.captureCharFrame()).not.toContain("reloaded")
		})
	})

	test("a deleted Reader File keeps its text, and r says so in a Notice", async () => {
		const { aPath } = await openA({ startupFocus: "reader" })
		const before = readerArea(setup!.captureCharFrame())
		// No watcher event: r finds out by itself.
		await rm(aPath)

		await press("r")
		const frame = await waitForNotice(GONE)
		expect(footerRow(frame)).toBe(GONE)
		expect(readerArea(frame)).toBe(before)
		expect(frame).not.toContain("ENOENT")
	})

	test("r says again that the file is gone after that Notice cleared", async () => {
		const { aPath, watcher } = await openA({
			startupFocus: "reader",
			disableNoticeAutoClear: false,
			readerFileNoticeDisplayMs: 200,
		})
		await rm(aPath)
		watcher.emit([{ type: "delete", path: aPath }])
		expect(footerRow(await waitForNotice(GONE))).toBe(GONE)
		await waitForFrameWithin((frame) => !footerRow(frame).includes("deleted or moved"))

		await press("r")
		const frame = await waitForNotice(GONE)
		expect(footerRow(frame)).toBe(GONE)
		expect(readerArea(frame)).toContain("FIRST TEXT OF A")
	})

	test("a Reader File that can't be read keeps its text, and r says so with no raw error", async () => {
		const reads: Array<ReturnType<typeof deferred<string>>> = []
		await openA({
			startupFocus: "reader",
			renderedPathDebounceMs: 0,
			readFile: (path) => {
				if (!path.endsWith("a.md")) return Promise.resolve("TEXT OF B")
				const read = deferred<string>()
				reads.push(read)
				if (reads.length === 1) read.resolve("FIRST TEXT OF A")
				return read.promise
			},
		})
		const before = readerArea(setup!.captureCharFrame())

		await press("r")
		await waitForCondition(() => reads.length === 2, "the reload")
		await act(async () =>
			reads[1]!.reject(Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" })),
		)
		const frame = await waitForNotice(UNREADABLE)
		expect(footerRow(frame)).toBe(UNREADABLE)
		expect(readerArea(frame)).toBe(before)
		expect(frame).not.toContain("EACCES")
		expect(frame).not.toContain("permission denied")
	})

	test("r replaces a Notice already showing with its own", async () => {
		const { aPath } = await openA()
		await press("l", { shift: true })
		expect(footerRow(await waitForNotice("tone:"))).toContain("tone:")
		await rm(aPath)

		await press("r")
		const frame = await waitForNotice(GONE)
		expect(footerRow(frame)).toBe(GONE)
	})

	test("when nothing changed, r leaves the reader as it was and says it is up to date", async () => {
		const { watcher } = await openA({ startupFocus: "reader" })
		const before = readerArea(setup!.captureCharFrame())
		const recorder = new TestRecorder(setup!.renderer)
		recorder.rec()

		await press("r")
		const frame = await waitForNotice(UP_TO_DATE)
		recorder.stop()
		expect(footerRow(frame)).toBe(UP_TO_DATE)
		// Every frame drawn since the key: the reader never changed, not even for one frame.
		for (const recorded of recorder.recordedFrames) expect(readerArea(recorded.frame)).toBe(before)
		expect(watcher.callbacks.size).toBe(1)
	})

	test("r on text that is up to date clears a stale change Notice", async () => {
		const { aPath, watcher } = await openA()
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])
		expect(footerRow(await waitForNotice(CHANGED))).toBe(CHANGED)
		// The file goes back to the text on screen before the user presses r.
		await writeFile(aPath, "FIRST TEXT OF A")

		await press("r")
		const frame = await waitForNotice(UP_TO_DATE)
		expect(footerRow(frame)).toBe(UP_TO_DATE)
		expect(frame).not.toContain("changed on disk")
	})

	describe("switching file while a reload is loading never shows the wrong text", () => {
		const openWithHeldReads = async () => {
			const reads: Array<{ path: string; read: ReturnType<typeof deferred<string>> }> = []
			await openA({
				startupFocus: "sidebar",
				renderedPathDebounceMs: 0,
				readFile: (path) => {
					const read = deferred<string>()
					reads.push({ path, read })
					if (reads.length === 1) read.resolve("FIRST TEXT OF A")
					return read.promise
				},
			})
			return reads
		}

		for (const order of ["after", "before"] as const) {
			test(`the reload finishes ${order} the other file loads`, async () => {
				const reads = await openWithHeldReads()
				await press("r")
				await waitForCondition(() => reads.length === 2, "the reload")
				const reload = reads[1]!

				await press("j")
				await waitForCondition(() => reads.length === 3, "the read of b.md")
				const other = reads[2]!
				expect(other.path.endsWith("b.md")).toBe(true)
				if (order === "after") {
					await act(async () => other.read.resolve("TEXT OF B"))
					await act(async () => reload.read.resolve("NEW TEXT OF A"))
				} else {
					await act(async () => reload.read.resolve("NEW TEXT OF A"))
					await act(async () => other.read.resolve("TEXT OF B"))
				}

				const frame = await waitForFrame((current) => readerArea(current).includes("TEXT OF B"))
				expect(readerTitleContains(frame, "b.md")).toBe(true)
				expect(readerArea(frame)).toContain("TEXT OF B")
				await settleBrowser(200)
				const settled = setup!.captureCharFrame()
				expect(settled).not.toContain("NEW TEXT OF A")
				expect(settled).not.toContain("reloaded")
			})
		}

		test("a failed reload of the old file says nothing once another file shows", async () => {
			const reads = await openWithHeldReads()
			await press("r")
			await waitForCondition(() => reads.length === 2, "the reload")
			await press("j")
			await waitForCondition(() => reads.length === 3, "the read of b.md")
			await act(async () => reads[2]!.read.resolve("TEXT OF B"))
			await act(async () =>
				reads[1]!.read.reject(Object.assign(new Error("gone"), { code: "ENOENT" })),
			)

			await settleBrowser(200)
			const frame = setup!.captureCharFrame()
			expect(readerArea(frame)).toContain("TEXT OF B")
			expect(frame).not.toContain("deleted or moved")
		})
	})

	test("r does nothing when no file is open", async () => {
		const root = makeFiles([])
		installFakeWatcher()
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={root} watch onQuit={() => {}} disableNoticeAutoClear />,
				VIEWPORT,
			)
		})
		await waitForFrameContaining("no markdown files")
		await press("r")
		await settleBrowser(200)
		expect(footerRow(setup!.captureCharFrame())).not.toContain("reloaded")
	})

	test("r on a file whose first load failed loads it now", async () => {
		const { root, aPath } = await openA()
		await chmod(aPath, 0o000)
		try {
			// Reopen house on the unreadable file: the reader shows why, in place of the text.
			await act(async () => setup!.renderer.destroy())
			setup = null
			installFakeWatcher()
			await act(async () => {
				setup = await renderBrowser(
					<Browser root={root} watch order="tree" onQuit={() => {}} disableNoticeAutoClear />,
					VIEWPORT,
				)
			})
			const failed = await waitForFrameContaining("Cannot read")
			if (!failed.includes("Cannot read")) return // Running as root: every file can be read.
			await chmod(aPath, 0o644)
			await press("r")
			const frame = await waitForFrameContaining("FIRST TEXT OF A")
			expect(readerArea(frame)).toContain("FIRST TEXT OF A")
			expect(frame).not.toContain("Cannot read")
		} finally {
			await chmod(aPath, 0o644)
		}
	})
})

describe("Browser — r keeps the reader's place", () => {
	/** A list of `count` items, `L001` onwards, one row each. */
	const items = (from: number, to: number, prefix = "L"): string[] => {
		const out: string[] = []
		for (let n = from; n <= to; n++) out.push(`- ${prefix}${String(n).padStart(3, "0")}`)
		return out
	}
	const doc = (lines: readonly string[]): string => `${lines.join("\n")}\n`
	/** The first and last item rows the reader shows. */
	const shownItems = (frame: string): string[] =>
		readerRows(frame)
			.map((row) => row.match(/\b[LN]\d{3}\b/)?.[0])
			.filter((item): item is string => item !== undefined)

	/** `a.md` open in the reader with items 1 to `count`, scrolled so `top` is the first row. */
	const openScrolled = async (count: number, top: string) => {
		const opened = await openA({ startupFocus: "reader" }, doc(items(1, count)))
		for (let step = 0; step < count && shownItems(setup!.captureCharFrame())[0] !== top; step++) {
			await press("j")
			await settleBrowser(20)
		}
		expect(shownItems(setup!.captureCharFrame())[0]).toBe(top)
		return opened
	}

	const reload = async (aPath: string, lines: readonly string[]): Promise<string[]> => {
		await writeFile(aPath, doc(lines))
		await press("r")
		const frame = await waitForNotice(RELOADED)
		expect(footerRow(frame)).toBe(RELOADED)
		// Wait for a few frames after the new text to catch a late jump.
		await settleBrowser(150)
		return shownItems(setup!.captureCharFrame())
	}

	test("text added below: the same rows stay on screen", async () => {
		const { aPath } = await openScrolled(80, "L031")
		const before = shownItems(setup!.captureCharFrame())
		const after = await reload(aPath, [...items(1, 80), ...items(81, 90)])
		expect(after).toEqual(before)
	})

	test("a line changed on screen: the reader stays where it was", async () => {
		const { aPath } = await openScrolled(80, "L031")
		const lines = items(1, 80)
		lines[34] = "- L035 EDITED"
		const after = await reload(aPath, lines)
		expect(after[0]).toBe("L031")
		expect(readerArea(setup!.captureCharFrame())).toContain("L035 EDITED")
	})

	test("text added above: the same text stays at the top", async () => {
		const { aPath } = await openScrolled(80, "L031")
		const after = await reload(aPath, [...items(1, 5, "N"), ...items(1, 80)])
		expect(after[0]).toBe("L031")
	})

	test("text removed above: the same text stays at the top", async () => {
		const { aPath } = await openScrolled(80, "L031")
		const after = await reload(aPath, items(6, 80))
		expect(after[0]).toBe("L031")
	})

	test("the same text added above too: the copy nearest the old place stays at the top", async () => {
		const { aPath } = await openScrolled(80, "L031")
		const after = await reload(aPath, [...items(31, 31), ...items(1, 80)])
		expect(after.slice(0, 2)).toEqual(["L031", "L032"])
	})

	test("the text at the top changed: the reader keeps its distance from the top", async () => {
		const { aPath } = await openScrolled(80, "L031")
		const lines = items(1, 80)
		lines[30] = "- L031 EDITED"
		const after = await reload(aPath, lines)
		expect(after[0]).toBe("L031")
		expect(readerArea(setup!.captureCharFrame())).toContain("L031 EDITED")
	})

	test("a file now shorter than the place: the reader shows its end", async () => {
		const { aPath } = await openScrolled(80, "L031")
		const after = await reload(aPath, items(1, 40))
		expect(after.at(-1)).toBe("L040")
		expect(after[0]).not.toBe("L001")
	})

	test("a file now much shorter: the reader shows all of it from the top", async () => {
		const { aPath } = await openScrolled(80, "L031")
		const after = await reload(aPath, items(1, 5))
		expect(after).toEqual(["L001", "L002", "L003", "L004", "L005"])
	})
})
