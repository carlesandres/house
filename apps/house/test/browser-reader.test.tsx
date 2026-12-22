import { describe, expect, test } from "bun:test"
import { stat, utimes, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { act } from "react"
import React from "react"
import { Browser } from "../src/Browser.tsx"
import {
	type BrowserTestSetup,
	VIEWPORT,
	deferred,
	footerText,
	installFakeWatcher,
	makeFiles,
	makeReader,
	readerTitleContains,
	registerBrowserTestHooks,
	renderBrowser,
	settleBrowser,
	stepFrame,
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

describe("Browser — reader invalidation", () => {
	test("an equal-metadata burst keeps the text and says once, in a Notice, that the file changed", async () => {
		const root = makeFiles(["selected.md"])
		const path = join(root, "selected.md")
		const watcher = installFakeWatcher()
		const reads: string[] = []
		let content = "VALUE OLD"
		const fixedTime = new Date("2026-01-01T00:00:00.000Z")
		await writeFile(path, content)
		await utimes(path, fixedTime, fixedTime)
		const metadataBefore = await stat(path)
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					watch
					readFile={(readPath) => {
						reads.push(readPath)
						return Promise.resolve(content)
					}}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForFrameContaining("VALUE OLD")
		expect(reads).toEqual([path])
		await writeFile(path, "VALUE NEW")
		await utimes(path, fixedTime, fixedTime)
		content = "VALUE NEW"
		const metadataAfter = await stat(path)
		expect({ size: metadataAfter.size, mtimeMs: metadataAfter.mtimeMs }).toEqual({
			size: metadataBefore.size,
			mtimeMs: metadataBefore.mtimeMs,
		})

		watcher.emit([
			{ type: "update", path },
			{ type: "update", path },
			{ type: "update", path },
		])
		// One read checks the file on disk; the reader keeps what it showed.
		await waitForCondition(() => reads.length === 2, "coalesced check of the file on disk")
		const frame = await waitForFrameContaining("changed on disk")
		expect(frame).toContain("VALUE OLD")
		expect(frame).not.toContain("VALUE NEW")
		// Said once, in a Notice in the footer.
		expect(frame.split("selected.md changed on disk")).toHaveLength(2)
		expect(footerText()).toStartWith("selected.md changed on disk")
		expect(reads).toEqual([path, path])
	})

	test("rejects an older selected-file read that resolves last", async () => {
		const root = makeFiles(["selected.md"])
		const path = join(root, "selected.md")
		const watcher = installFakeWatcher()
		const reads: Array<ReturnType<typeof deferred<string>>> = []
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					watch
					readFile={() => {
						const read = deferred<string>()
						reads.push(read)
						return read.promise
					}}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForCondition(() => reads.length === 1 && watcher.callbacks.size === 1, "initial read")
		await writeFile(path, "newest")
		watcher.emit([{ type: "update", path }])
		await waitForCondition(() => reads.length === 2, "replacement read")

		await act(async () => reads[1]!.resolve("NEWEST CONTENT"))
		expect(await waitForFrameContaining("NEWEST CONTENT")).toContain("NEWEST CONTENT")
		await act(async () => reads[0]!.resolve("STALE CONTENT"))
		await settleBrowser()
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("NEWEST CONTENT")
		expect(frame).not.toContain("STALE CONTENT")
	})

	test("does not reload the old reader when the selected file changes ahead of debounce", async () => {
		const root = makeFiles(["a.md", "b.md"])
		const aPath = join(root, "a.md")
		const bPath = join(root, "b.md")
		const watcher = installFakeWatcher()
		const reads: string[] = []
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					watch
					renderedPathDebounceMs={300}
					readFile={(path) => {
						reads.push(path)
						return Promise.resolve(path === aPath ? "FILE A" : "FILE B UPDATED")
					}}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForCondition(
			() => reads.length === 1 && watcher.callbacks.size === 1,
			"initial reader",
		)
		expect(reads).toEqual([aPath])
		await writeFile(bPath, "updated")
		await act(async () => {
			setup!.mockInput.pressKey("j")
			watcher.emit([{ type: "update", path: bPath }])
		})
		await waitForCondition(() => reads.includes(bPath), "debounced selected reader")
		expect(reads.filter((path) => path === aPath)).toHaveLength(1)
		expect(reads.filter((path) => path === bPath)).toHaveLength(1)
	})

	test("rejects a read from the previous root", async () => {
		const first = makeFiles(["same.md"])
		const second = makeFiles(["same.md"])
		const oldRead = deferred<string>()
		const reads: string[] = []
		let setRoot: ((root: string) => void) | null = null
		const Harness = () => {
			const [root, updateRoot] = React.useState(first)
			setRoot = updateRoot
			return (
				<Browser
					root={root}
					watch={false}
					renderedPathDebounceMs={0}
					readFile={(path) => {
						reads.push(path)
						return path.startsWith(second) ? Promise.resolve("ROOT B CONTENT") : oldRead.promise
					}}
					onQuit={() => {}}
				/>
			)
		}

		await act(async () => {
			setup = await renderBrowser(<Harness />, VIEWPORT)
		})
		await waitForCondition(() => reads.some((path) => path.startsWith(first)), "first-root read")
		await act(async () => setRoot!(second))
		expect(await waitForFrameContaining("ROOT B CONTENT")).toContain("ROOT B CONTENT")
		await act(async () => oldRead.resolve("ROOT A STALE"))
		await settleBrowser()
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("ROOT B CONTENT")
		expect(frame).not.toContain("ROOT A STALE")
	})
})

describe("Browser — jump and page keys", () => {
	const tenPaths = Array.from({ length: 10 }, (_, i) => `f${i}.md`)
	const tenFiles = makeFiles(tenPaths, true)
	const reader = makeReader(Object.fromEntries(tenPaths.map((path) => [path, path])))

	test("shift+j jumps 8 lines down", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={tenFiles} readFile={reader} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("j", { shift: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "f8.md")).toBe(true)
	})

	test("shift+k jumps 8 lines up", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={tenFiles} initialIndex={9} readFile={reader} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await waitForFrame((frame) => readerTitleContains(frame, "f9.md"))

		await act(async () => {
			setup!.mockInput.pressKey("k", { shift: true })
		})
		const frame = await waitForFrame((candidate) => readerTitleContains(candidate, "f1.md"))
		expect(readerTitleContains(frame, "f1.md")).toBe(true)
	})

	test("space pages selection down by 8", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={tenFiles} readFile={reader} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			// pressKey expects a single-char string for space — not the literal "space".
			setup!.mockInput.pressKey(" ")
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "f8.md")).toBe(true)
	})

	test("b pages selection up by 8", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={tenFiles} initialIndex={9} readFile={reader} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("b")
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "f1.md")).toBe(true)
	})
})

describe("Browser — reader [ / ] navigates files", () => {
	test("] selects next file while reader is focused", async () => {
		const files = makeFiles(["a.md", "b.md", "c.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "a.md": "x", "b.md": "y", "c.md": "z" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		// Switch to reader focus.
		await act(async () => {
			setup!.mockInput.pressTab()
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("]")
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "b.md")).toBe(true)
	})

	test("[ selects previous file while reader is focused", async () => {
		const files = makeFiles(["a.md", "b.md", "c.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					initialIndex={2}
					readFile={makeReader({ "a.md": "x", "b.md": "y", "c.md": "z" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressTab()
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("[")
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "b.md")).toBe(true)
	})
})

describe("Browser — click in the reader", () => {
	const FILES = ["a.md", "b.md", "c.md"]
	const text = (name: string) =>
		Array.from({ length: 80 }, (_, i) => `${name}-line${String(i).padStart(2, "0")}`).join("\n\n")

	const openAndClickReader = async (before: () => void = () => {}) => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(FILES)}
					readFile={makeReader(Object.fromEntries(FILES.map((name) => [name, text(name)])))}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForFrameContaining("a.md-line00")
		await act(async () => before())
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			await setup!.mockMouse.click(VIEWPORT.width - 10, 10)
		})
		await stepFrame(setup!.renderOnce)
	}

	const press = async (key: string) => {
		await act(async () => {
			setup!.mockInput.pressKey(key)
		})
		await stepFrame(setup!.renderOnce)
	}

	test("regression: the first j scrolls the open file instead of selecting the next one", async () => {
		await openAndClickReader()
		await press("j")
		const frame = await waitForFrame((next) => !next.includes("a.md-line00"))
		expect(readerTitleContains(frame, "a.md")).toBe(true)
		expect(frame).not.toContain("a.md-line00")
		expect(frame).toContain("a.md-line05")
	})

	test("leaves the filter as Tab does, so j scrolls and / opens the filter again", async () => {
		await openAndClickReader(() => setup!.mockInput.pressKey("/"))
		await press("j")
		const scrolled = await waitForFrame((frame) => !frame.includes("a.md-line00"))
		expect(scrolled).toContain("a.md-line05")
		await press("/")
		await press("b")
		expect(await waitForFrameContaining("b.md-line00")).toContain("> b")
	})
})
