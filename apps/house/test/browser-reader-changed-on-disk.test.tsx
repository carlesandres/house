import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { rename, rm, writeFile } from "node:fs/promises"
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

/** Two files on disk, `a.md` open in the reader, watched through the fake watcher. */
const openA = async (
	props: Partial<React.ComponentProps<typeof Browser>> = {},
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
			VIEWPORT,
		)
	})
	await waitForCondition(() => watcher.callbacks.size === 1, "watcher subscription")
	await waitForFrameContaining("FIRST TEXT OF A")
	return { root, aPath, bPath, watcher }
}

const occurrences = (frame: string, text: string): number => frame.split(text).length - 1

describe("Browser — the reader's file changes on disk", () => {
	test("an outside edit keeps the text and says that the file changed", async () => {
		const { aPath, watcher } = await openA()
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])

		const frame = await waitForFrameContaining("a.md changed on disk")
		expect(frame).toContain("a.md changed on disk")
		expect(frame).toContain("FIRST TEXT OF A")
		expect(frame).not.toContain("SECOND TEXT OF A")
	})

	test("rapid saves show the line once, and it stays", async () => {
		const { aPath, watcher } = await openA()
		const recorder = new TestRecorder(setup!.renderer)
		recorder.rec()
		for (let save = 1; save <= 5; save++) {
			await writeFile(aPath, `SAVE ${save}`)
			watcher.emit([{ type: "update", path: aPath }])
			await act(async () => setup!.renderOnce())
		}
		const frame = await waitForFrameContaining("a.md changed on disk")
		expect(frame).toContain("a.md changed on disk")
		await settleBrowser(300)
		recorder.stop()

		// Every frame drawn from the first save on: the line appears once and never goes away.
		const shown = recorder.recordedFrames.map((recorded) =>
			recorded.frame.includes("changed on disk"),
		)
		const appearances = shown.filter((on, index) => on && !(shown[index - 1] ?? false)).length
		expect(appearances).toBe(1)
		expect(shown.at(-1)).toBe(true)
		expect(occurrences(setup!.captureCharFrame(), "changed on disk")).toBe(1)
		expect(setup!.captureCharFrame()).toContain("FIRST TEXT OF A")
	})

	test("a save that leaves the text as it was shows no disk status line", async () => {
		const { aPath, watcher } = await openA()
		await writeFile(aPath, "FIRST TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])
		await writeFile(join(aPath, "..", "b.md"), "TEXT OF B, EDITED")
		watcher.emit([{ type: "update", path: join(aPath, "..", "b.md") }])

		// Nothing to wait for: the line must not appear.
		await settleBrowser(300)
		expect(setup!.captureCharFrame()).not.toContain("changed on disk")
	})

	test("selecting the file again loads the new text", async () => {
		const { aPath, watcher } = await openA()
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])
		expect(await waitForFrameContaining("a.md changed on disk")).toContain("a.md changed on disk")

		await act(async () => {
			setup!.mockInput.pressKey("j")
			setup!.mockInput.pressKey("k")
		})
		const frame = await waitForFrameContaining("SECOND TEXT OF A")
		expect(frame).toContain("SECOND TEXT OF A")
		expect(frame).not.toContain("changed on disk")
	})

	test("opening the selected file again loads the new text", async () => {
		const { aPath, watcher } = await openA()
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])
		expect(await waitForFrameContaining("a.md changed on disk")).toContain("a.md changed on disk")

		await act(async () => setup!.mockInput.pressEnter())
		const frame = await waitForFrameContaining("SECOND TEXT OF A")
		expect(frame).toContain("SECOND TEXT OF A")
		expect(frame).not.toContain("changed on disk")
	})

	test("a deleted Reader File keeps its text and says it was deleted or moved", async () => {
		const { aPath, watcher } = await openA()
		await rm(aPath)
		watcher.emit([{ type: "delete", path: aPath }])

		const frame = await waitForFrameContaining("a.md was deleted or moved")
		expect(frame).toContain("a.md was deleted or moved")
		expect(frame).toContain("FIRST TEXT OF A")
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

		const frame = await waitForFrameContaining("a.md was deleted or moved")
		expect(frame).toContain("a.md was deleted or moved")
		expect(frame).toContain("FIRST TEXT OF A")
		expect(frame).toContain("c.md")
		expect(frame).not.toContain("ENOENT")
	})

	test("after a delete, opening the selected file shows it", async () => {
		const { aPath, watcher } = await openA()
		await rm(aPath)
		watcher.emit([{ type: "delete", path: aPath }])
		expect(await waitForFrameContaining("a.md was deleted or moved")).toContain("deleted or moved")

		// The list selected b.md, the only file left, so there is nowhere to move to.
		await act(async () => setup!.mockInput.pressEnter())
		const frame = await waitForFrameContaining("TEXT OF B")
		expect(frame).toContain("TEXT OF B")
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
		expect(await waitForFrameContaining("a.md was deleted or moved")).toContain("deleted or moved")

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

	test("a rename made in house moves the reader to the new name, with no disk status line", async () => {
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
		expect(frame).toContain("FIRST TEXT OF A")
		expect(frame).not.toContain("deleted or moved")
		expect(existsSync(join(root, "c.md"))).toBe(true)
	})

	test("a file saved by renaming it away and writing it again counts as changed", async () => {
		const { aPath, watcher } = await openA()
		// Vim's default save: the original becomes the backup, the new text goes to a new file.
		await rename(aPath, `${aPath}~`)
		watcher.emit([{ type: "delete", path: aPath }])
		expect(await waitForFrameContaining("a.md was deleted or moved")).toContain("deleted or moved")
		await writeFile(aPath, "SECOND TEXT OF A")
		await rm(`${aPath}~`)
		watcher.emit([{ type: "create", path: aPath }])

		const frame = await waitForFrameContaining("a.md changed on disk")
		expect(frame).toContain("a.md changed on disk")
		expect(frame).toContain("FIRST TEXT OF A")
		expect(frame).not.toContain("deleted or moved")
		expect(readerTitleContains(frame, "a.md")).toBe(true)
	})

	test("E still reloads straight away, with no disk status line", async () => {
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
			expect(frame).toContain("EDITED IN HOUSE")
			expect(frame).not.toContain("FIRST TEXT OF A")
			// A late watcher event about the same save must not bring the disk status line.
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
		const frame = await waitForFrame((current) => current.includes("a.md changed on disk"))
		expect(frame).toContain("a.md changed on disk")
		expect(frame).toContain("FIRST TEXT OF A")
	})

	test("a deletion the watcher missed is noticed when the terminal regains focus", async () => {
		const { aPath } = await openA()
		await rm(aPath)

		await act(async () => setup!.mockInput.pressKey("\x1b[I"))
		const frame = await waitForFrame((current) => current.includes("a.md was deleted or moved"))
		expect(frame).toContain("a.md was deleted or moved")
		expect(frame).toContain("FIRST TEXT OF A")
		expect(frame).not.toContain("ENOENT")
	})

	test("after a rename made in house, deleting a new file at the old name is still reported", async () => {
		const { root, aPath, watcher } = await openA()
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

		const frame = await waitForFrameContaining("a.md was deleted or moved")
		expect(frame).toContain("a.md was deleted or moved")
		expect(frame).toContain("A NEW FILE AT THE OLD NAME")
	})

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
			expect(await waitForFrameContaining("a.md changed on disk")).toContain("changed on disk")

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

			const frame = await waitForFrame(
				(current) => current.includes("VERSION 2") && current.includes("changed on disk"),
			)
			expect(frame).toContain("VERSION 2")
			expect(frame).toContain("a.md changed on disk")
		})
	}

	test("a file that could not be read loads when opened again", async () => {
		const { reads } = await openWithHeldReads()
		await act(async () =>
			reads[1]!.reject(Object.assign(new Error("permission denied"), { code: "EACCES" })),
		)
		expect(await waitForFrameContaining("can't be read")).toContain(
			"a.md changed on disk and can't be read",
		)

		await act(async () => setup!.mockInput.pressEnter())
		await waitForCondition(() => reads.length === 3, "the reload")
		await act(async () => reads[2]!.resolve("VERSION 2"))
		const frame = await waitForFrameContaining("VERSION 2")
		expect(frame).toContain("VERSION 2")
		expect(frame).not.toContain("can't be read")
	})

	test("a rename made in house shows no line when its prompt is closed before the rename ends", async () => {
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
		expect(waiting).toContain("VERSION 1")
		expect(waiting).not.toContain("TEXT OF B")

		// The list catches up: a.md is selected again, with the line.
		watcher.emit([{ type: "create", path: aPath }])
		await waitForCondition(() => reads.length === 3, "check after a.md is back")
		await act(async () => reads[2]!.resolve("VERSION 2"))
		const frame = await waitForFrameContaining("a.md changed on disk")
		expect(frame).toContain("a.md changed on disk")
		expect(frame).toContain("VERSION 1")
	})
})
