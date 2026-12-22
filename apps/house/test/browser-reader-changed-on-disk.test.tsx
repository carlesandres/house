import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type React from "react"
import { act } from "react"
import { Browser } from "../src/Browser.tsx"
import {
	type BrowserTestSetup,
	VIEWPORT,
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

describe("Browser — the open file changes on disk", () => {
	test("an outside edit keeps the text and says that the file changed", async () => {
		const { aPath, watcher } = await openA()
		await writeFile(aPath, "SECOND TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])

		const frame = await waitForFrameContaining("a.md changed on disk")
		expect(frame).toContain("a.md changed on disk")
		expect(frame).toContain("FIRST TEXT OF A")
		expect(frame).not.toContain("SECOND TEXT OF A")
	})

	test("rapid saves show one notice", async () => {
		const { aPath, watcher } = await openA()
		for (let save = 1; save <= 5; save++) {
			await writeFile(aPath, `SAVE ${save}`)
			watcher.emit([{ type: "update", path: aPath }])
			await act(async () => setup!.renderOnce())
		}

		const frame = await waitForFrameContaining("a.md changed on disk")
		expect(frame).toContain("a.md changed on disk")
		expect(occurrences(frame, "changed on disk")).toBe(1)
		expect(frame).toContain("FIRST TEXT OF A")
	})

	test("a save that leaves the text as it was shows no notice", async () => {
		const { aPath, watcher } = await openA()
		await writeFile(aPath, "FIRST TEXT OF A")
		watcher.emit([{ type: "update", path: aPath }])
		await writeFile(join(aPath, "..", "b.md"), "TEXT OF B, EDITED")
		watcher.emit([{ type: "update", path: join(aPath, "..", "b.md") }])

		// Nothing to wait for: the notice must not appear.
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

	test("a deleted open file keeps its text and says it was deleted or moved", async () => {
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

	test("a renamed open file is reported the same way", async () => {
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
		const frame = await waitForFrame((current) => !current.includes("deleted or moved"))
		expect(frame).not.toContain("deleted or moved")
		expect(frame).not.toContain("FIRST TEXT OF A")
		expect(readerTitleContains(frame, "c.md") || readerTitleContains(frame, "b.md")).toBe(true)
	})

	test("a rename made in house moves the reader to the new name, with no notice", async () => {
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

	test("E still reloads straight away, with no notice", async () => {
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
			// A late watcher event about the same save must not bring the notice.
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
})
