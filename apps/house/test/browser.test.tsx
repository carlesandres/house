import { afterAll, afterEach, beforeAll, describe, expect } from "bun:test"
import { test } from "./helpers/test-shard.ts"
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { act } from "react"
import React from "react"
import { testRender } from "@opentui/react/test-utils"
import { RegistryProvider } from "@effect/atom-react"
import { RGBA } from "@opentui/core"
import type { CapturedFrame } from "@opentui/core"
import {
	Browser,
	resetReaderEmptyStateTipRotationForTests,
	setReaderEmptyStateTipRotationForTests,
} from "../src/Browser.tsx"
import { defaultPreferredWidth, resolveSidebarWidth } from "../src/layout/resolve.ts"
import { createEmptyFileExclusive } from "../src/io/createFile.ts"
import type { EditorRunResult, OpenInEditorOptions } from "../src/io/editor.ts"
import { DiscoverShell } from "../src/index.tsx"
import { resolveThemeDocument } from "@opencode/theme/tui"
import { colors, setActiveTheme } from "../src/theme/colors.ts"
import { themeAtom } from "../src/theme/atom.ts"
import { themeDefinitions } from "../src/theme/registry.ts"
import { frameLanded } from "../../../packages/ui/test/helpers/frame-landed.ts"
import { destroyTestRenderer } from "./helpers/opentui-test-cleanup.ts"

beforeAll(() => {
	// @ts-expect-error — globalThis.IS_REACT_ACT_ENVIRONMENT is a React internal
	globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

let setup: Awaited<ReturnType<typeof testRender>> | null = null
const fixtureRoots: string[] = []
const sharedFixtureRoots: string[] = []
const WATCHER_FACTORY_KEY = "__house_file_navigator_watcher_factory__"

type FakeWatcherEvent = {
	readonly type: "create" | "update" | "delete"
	readonly path: string
}

class FakeBrowserWatcher {
	readonly callbacks = new Set<(error: Error | null, events: readonly FakeWatcherEvent[]) => void>()

	subscribe(
		_directory: string,
		callback: (error: Error | null, events: readonly FakeWatcherEvent[]) => void,
	) {
		this.callbacks.add(callback)
		return Promise.resolve({ unsubscribe: async () => this.callbacks.delete(callback) })
	}

	emit(events: readonly FakeWatcherEvent[]): void {
		for (const callback of this.callbacks) callback(null, events)
	}

	fail(error: Error): void {
		for (const callback of this.callbacks) callback(error, [])
	}
}

const installFakeWatcher = (): FakeBrowserWatcher => {
	const watcher = new FakeBrowserWatcher()
	;(globalThis as Record<string, unknown>)[WATCHER_FACTORY_KEY] = () => watcher
	return watcher
}

const deferred = <T,>() => {
	let resolve!: (value: T | PromiseLike<T>) => void
	let reject!: (reason?: unknown) => void
	const promise = new Promise<T>((resolvePromise, rejectPromise) => {
		resolve = resolvePromise
		reject = rejectPromise
	})
	return { promise, reject, resolve }
}

// `colors` is a process-wide singleton and theme tests mutate it.
const initialColors = { ...colors }

afterEach(async () => {
	delete (globalThis as Record<string, unknown>)[WATCHER_FACTORY_KEY]
	Object.assign(colors, initialColors)
	navigatorBecameIdle = true
	await destroyTestRenderer(setup)
	setup = null
	await Promise.all(
		fixtureRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
	)
})

afterAll(async () => {
	await Promise.all(
		sharedFixtureRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
	)
})

const VIEWPORT = { width: 120, height: 30 }
// Keep the fixture focused on the fenced install examples. Rendering the full
// repository README makes the headless markdown pipeline slower than the test
// settle window without adding coverage for this navigation regression.
const README_FIXTURE = [
	"## Install",
	"",
	"```bash",
	"npm install -g @carlesandres/house",
	"bun add -g @carlesandres/house",
	"```",
	"",
].join("\n")

const makeFiles = (relativePaths: readonly string[], shared = false): string => {
	const root = mkdtempSync(join(tmpdir(), "house-browser-"))
	;(shared ? sharedFixtureRoots : fixtureRoots).push(root)
	for (const relativePath of relativePaths) {
		const path = join(root, relativePath)
		mkdirSync(join(path, ".."), { recursive: true })
		writeFileSync(path, "")
	}
	return root
}

// House asks git which files a `.gitignore` leaves out, so a fixture that relies on one must be
// a git repo. Outside a repo, git applies no ignore rules and neither does house.
const initRepo = (root: string): void => {
	const result = Bun.spawnSync(["git", "init", "-q"], { cwd: root, stderr: "pipe" })
	if (result.exitCode !== 0) throw new Error(`git init failed: ${result.stderr.toString()}`)
}

const makeReader =
	(contents: Record<string, string>) =>
	(path: string): Promise<string> => {
		const root = [...fixtureRoots, ...sharedFixtureRoots]
			.filter((candidate) => path.startsWith(`${candidate}/`))
			.sort((left, right) => right.length - left.length)[0]
		const rel = root ? path.slice(root.length + 1) : path
		const content = contents[rel] ?? (path.endsWith("/README.md") ? README_FIXTURE : undefined)
		return content !== undefined
			? Promise.resolve(content)
			: Promise.reject(new Error(`no fixture for ${rel}`))
	}

const yieldMacrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
let navigatorBecameIdle = true

/** Flush File Navigator publication without nested act() around mount.
 *  Waiting on `onNavigatorIdle` *inside* the mount `act()` never sees the
 *  scan: that callback is an effect, flushed only when `act()` returns. */
const drainNavigatorIdle = async () => {
	if (navigatorBecameIdle) return
	const deadline = Date.now() + 2000
	while (!navigatorBecameIdle && Date.now() < deadline) {
		await act(async () => {
			await new Promise<void>((resolve) => setImmediate(resolve))
			await setup?.renderOnce()
		})
	}
	await act(async () => {
		await yieldMacrotask()
		await setup?.renderOnce()
	})
}

/** Re-render and tick the event loop, in act(). */
const stepFrame = async (renderOnce: () => Promise<void>) => {
	await drainNavigatorIdle()
	await act(async () => {
		await renderOnce()
		await new Promise<void>((resolve) => setTimeout(resolve, 100))
		await renderOnce()
	})
	await frameLanded(setup!)
}

/** Wrap a <Browser> element in RegistryProvider so atom hooks resolve.
 *  Pass initialValues to seed atom state (e.g. active theme). */
const renderBrowser = async (
	element: React.ReactNode,
	viewport: { width: number; height: number },
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	initialValues?: Iterable<readonly [any, any]>,
) => {
	const isBrowserElement = React.isValidElement(element) && element.type === Browser
	const browserElement = isBrowserElement
		? (element as React.ReactElement<React.ComponentProps<typeof Browser>>)
		: null
	navigatorBecameIdle = !isBrowserElement
	const normalizedElement = browserElement
		? React.cloneElement(browserElement, {
				renderedPathDebounceMs: browserElement.props.renderedPathDebounceMs ?? 0,
				watch: browserElement.props.watch ?? false,
				// Headless fixtures keep tree order so first-file selection
				// does not depend on write-time mtimes.
				order: browserElement.props.order ?? "tree",
				onNavigatorIdle: () => {
					browserElement.props.onNavigatorIdle?.()
					navigatorBecameIdle = true
				},
			})
		: element
	const wrapped = React.createElement(
		RegistryProvider,
		{ initialValues } as Parameters<typeof RegistryProvider>[0],
		normalizedElement,
	)
	const setup = await testRender(wrapped, { ...viewport, exitOnCtrlC: false })
	// Test renderers own no terminal, so OpenTUI's suspend/resume throw on them.
	setup.renderer.suspend = async () => {}
	setup.renderer.resume = async () => {}
	return setup
}

const renderBrowserFast = (element: React.ReactNode) => {
	if (!React.isValidElement<React.ComponentProps<typeof Browser>>(element)) {
		throw new Error("renderBrowserFast expects a <Browser /> element")
	}

	return renderBrowser(
		React.cloneElement(element, {
			disableNoticeAutoClear: true,
			disableReaderEmptyStateRotation: true,
		}),
		VIEWPORT,
	)
}

describe("Browser — sidebar", () => {
	test("renders all file relative paths", async () => {
		const files = makeFiles(["README.md", "docs/intro.md", "docs/api.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({})} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Sidebar rows render basename-first with the parent path as a dim suffix
		// (e.g. "intro.md docs"). Match the full shape so a regression that
		// drops the parent suffix — or renders it without the separator — fails
		// here instead of silently passing on a basename-only frame.
		expect(frame).toContain("README.md")
		expect(frame).toContain("intro.md docs")
		expect(frame).toContain("api.md docs")
	})

	test("does not warn about missing act after the initial scan", async () => {
		const warnings: string[] = []
		const original = console.error
		console.error = (...args: unknown[]) => {
			warnings.push(args.map(String).join(" "))
			original.apply(console, args as Parameters<typeof console.error>)
		}
		try {
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={makeFiles(["a.md"])}
						readFile={makeReader({ "a.md": "x" })}
						onQuit={() => {}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
		} finally {
			console.error = original
		}
		expect(warnings.join("\n")).not.toContain("not wrapped in act")
	})

	test("recently-modified order lists newest files first", async () => {
		const root = makeFiles(["a.md", "z.md", "nested/mid.md"])
		const now = Math.floor(Date.now() / 1000)
		await utimes(join(root, "a.md"), now - 30, now - 30)
		await utimes(join(root, "nested/mid.md"), now - 20, now - 20)
		await utimes(join(root, "z.md"), now - 10, now - 10)
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					order="recently-modified"
					readFile={makeReader({})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		const frame = await waitForFrame((candidate) => {
			const rows = candidate.split("\n").map((line) => line.split("│")[0] ?? line)
			return (
				rows.some((line) => line.includes("z.md") && !line.includes("nested")) &&
				rows.some((line) => line.includes("mid.md nested")) &&
				rows.some((line) => line.includes("a.md") && !line.includes("nested"))
			)
		})
		const sidebarRows = frame.split("\n").map((line) => line.split("│")[0] ?? line)
		const zIndex = sidebarRows.findIndex(
			(line) => line.includes("z.md") && !line.includes("nested"),
		)
		const midIndex = sidebarRows.findIndex((line) => line.includes("mid.md nested"))
		const aIndex = sidebarRows.findIndex(
			(line) => line.includes("a.md") && !line.includes("nested"),
		)
		expect(zIndex).toBeGreaterThanOrEqual(0)
		expect(midIndex).toBeGreaterThan(zIndex)
		expect(aIndex).toBeGreaterThan(midIndex)
	})

	test("shows the discovery root when files are empty after discovery", async () => {
		resetReaderEmptyStateTipRotationForTests()
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={makeFiles([])} rootLabel="~" readFile={makeReader({})} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("No markdown files in")
		expect(frame).toContain('"~"')
		expectSidebarMessageCentered(frame, "No markdown files in", '"~"')
		expect(frame).toContain("Press / to start filtering files by path.")
		expect(frame).not.toContain(
			"Press Enter in the filter to open the selected match in the reader.",
		)
		expect(frame).not.toContain("Press tab to switch between the sidebar and reader.")
	})

	test("rotates empty-state tips each time the reader empty state appears", async () => {
		resetReaderEmptyStateTipRotationForTests()
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "# Read me" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("z")
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await waitForFrameContaining("No files match: z")
		expect(setup!.captureCharFrame()).toContain(
			"Press / to reopen the current filter and keep refining it.",
		)

		await act(async () => {
			setup!.mockInput.pressKey("\\", { ctrl: true })
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await waitForFrameContaining("Read me")

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("z")
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await waitForFrameContaining("No files match: z")
		expect(setup!.captureCharFrame()).toContain(
			"Press ctrl+\\ to clear the current filter and start over.",
		)

		await act(async () => {
			setup!.mockInput.pressKey("\\", { ctrl: true })
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await waitForFrameContaining("Read me")

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("z")
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await waitForFrameContaining("No files match: z")
		expect(setup!.captureCharFrame()).toContain(
			"Use [ and ] to move through files while the current filter stays applied.",
		)
	})
})

// "Which file is the reader showing?" — assert on the Header chrome row
// (first line) rather than the markdown body. The body goes through
// opentui's <markdown> + <scrollbox> stack, which doesn't render reliably
// on the first frame in the headless renderer (matches the spike's
// FIXME). The Header is plain <text>, rendered immediately.
//
// Header format: "⌂ house · <currentFile>           vX.Y.Z". The middle
// dot before the filename is the unique anchor — sidebar list rows render
// the path without that prefix.
const readerTitleContains = (frame: string, name: string): boolean => {
	const first = frame.split("\n")[0] ?? ""
	return first.includes(`· ${name}`)
}

/** Bg color at (row, col) in a captured frame. Used for focus assertions:
 *  the sidebar tints to colors.background.base when focused, colors.background.raised.base
 *  otherwise. */
const bgAt = (frame: CapturedFrame, row: number, col: number): RGBA | null => {
	const line = frame.lines[row]
	if (!line) return null
	let c = 0
	for (const span of line.spans) {
		if (col < c + span.width) return span.bg
		c += span.width
	}
	return null
}

const fgAt = (frame: CapturedFrame, row: number, col: number): RGBA | null => {
	const line = frame.lines[row]
	if (!line) return null
	let c = 0
	for (const span of line.spans) {
		if (col < c + span.width) return span.fg
		c += span.width
	}
	return null
}

const rowContaining = (charFrame: string, needle: string, after = -1): number => {
	return charFrame.split("\n").findIndex((line, idx) => idx > after && line.includes(needle))
}

/** True when the sidebar pane is rendered AND focused. Active panes
 *  stay on colors.background.base; inactive ones dim to colors.background.raised.base. We
 *  sample 3 rows from the bottom (past footer + bottom rule, into the
 *  pane area) at col 0 — that cell sits in the sidebar's paddingLeft
 *  and is reliably empty, so its bg reflects the pane bg rather than a
 *  selected-file or filter-row override. When the sidebar is hidden
 *  entirely, that cell belongs to the reader, so we gate on
 *  `sidebarIsVisible` first. */
const sidebarIsFocused = (frame: CapturedFrame, charFrame: string): boolean => {
	if (!sidebarIsVisible(charFrame)) return false
	const bg = bgAt(frame, frame.rows - 3, 0)
	if (!bg) return false
	return colors.background.base.equals(bg)
}

/** True when the sidebar pane is rendered. Two shapes:
 *   - Wide (inline two-pane): the right-edge divider rune `│` marks the
 *     sidebar's right edge.
 *   - Narrow (single-pane stack): no divider; the sidebar fills the area.
 *     Detected by counting how many entries from `files` appear in the
 *     frame — the Header surfaces the *one* selected file even in
 *     reader-only mode, but only the sidebar list shows multiple files.
 *
 *  Callers in narrow scenarios should pass `files`. Tests that open the
 *  command palette — which also renders `│` —
 *  should not use this helper while a modal is up. */
const sidebarIsVisible = (frame: string, files?: readonly string[]): boolean => {
	if (frame.includes("│")) return true
	if (!files || files.length < 2) return false
	let hits = 0
	for (const f of files) if (frame.includes(f)) hits++
	return hits >= 2
}

/** The inline sidebar's text: each row up to the divider `│`. The reader
 *  body can lag the sidebar by a frame, so row assertions read only this. */
const sidebarText = (frame: string): string =>
	frame
		.split("\n")
		.map((line) => line.split("│")[0] ?? "")
		.join("\n")

const settleBrowser = async (delay = 120) => {
	await drainNavigatorIdle()
	await act(async () => {
		await new Promise<void>((resolve) => setTimeout(resolve, delay))
		await setup!.renderer.idle()
		await setup!.renderOnce()
		await setup!.renderer.idle()
	})
	await stepFrame(setup!.renderOnce)
}

const waitForFrameContaining = async (text: string): Promise<string> => {
	for (let i = 0; i < 10; i++) {
		await settleBrowser()
		const frame = setup!.captureCharFrame()
		if (frame.includes(text)) return frame
	}
	return setup!.captureCharFrame()
}

const waitForFrame = async (predicate: (frame: string) => boolean): Promise<string> => {
	for (let i = 0; i < 10; i++) {
		await settleBrowser()
		const frame = setup!.captureCharFrame()
		if (predicate(frame)) return frame
	}
	return setup!.captureCharFrame()
}

const waitForCondition = async (predicate: () => boolean, label: string): Promise<void> => {
	for (let i = 0; i < 20; i++) {
		await frameLanded(setup!)
		if (predicate()) return
		await act(async () => {
			await new Promise<void>((resolve) => setTimeout(resolve, 25))
			await setup!.renderOnce()
		})
	}
	throw new Error(`timed out waiting for ${label}`)
}

/** Open the palette, search for `query` and run the first match. */
const runPaletteCommand = async (query: string): Promise<void> => {
	await act(async () => {
		setup!.mockInput.pressKey("p", { ctrl: true })
	})
	await stepFrame(setup!.renderOnce)
	await act(async () => {
		for (const character of query) setup!.mockInput.pressKey(character)
	})
	await stepFrame(setup!.renderOnce)
	await act(async () => {
		setup!.mockInput.pressEnter()
	})
	await stepFrame(setup!.renderOnce)
}

const footerText = (): string =>
	setup!
		.captureSpans()
		.lines.at(-1)!
		.spans.map((span) => span.text)
		.join("")
		.trim()

/** Every background colour used in a screen row. */
const rowBackgrounds = (frame: CapturedFrame, row: number): readonly string[] => [
	...new Set(frame.lines[row]!.spans.map((span) => span.bg.toString())),
]

const expectSidebarBlankLineBetween = (frame: string, before: string, after: string): void => {
	const lines = frame.split("\n")
	const beforeIndex = lines.findIndex((line) => line.includes(before))
	const afterIndex = lines.findIndex((line) => line.includes(after))
	expect(beforeIndex).toBeGreaterThanOrEqual(0)
	expect(afterIndex).toBe(beforeIndex + 2)
	const spacer = lines[beforeIndex + 1] ?? ""
	const sidebarCells = spacer.split("│")[0] ?? spacer
	expect(sidebarCells.trim()).toBe("")
}

const expectSidebarMessageCentered = (frame: string, label: string, value: string): void => {
	const line = frame
		.split("\n")
		.find((candidate) => candidate.includes(label) && candidate.includes(value))
	expect(line).toBeDefined()
	const sidebarCells = line!.split("│")[0] ?? line!
	const labelStart = sidebarCells.indexOf(label)
	const valueStart = sidebarCells.indexOf(value)
	const start = Math.min(labelStart, valueStart)
	expect(start).toBeGreaterThan(0)
	const end = Math.max(labelStart + label.length, valueStart + value.length)
	const left = sidebarCells.slice(0, start).length
	const right = sidebarCells.slice(end).length
	expect(Math.abs(left - right)).toBeLessThanOrEqual(1)
}

describe("Browser — selection", () => {
	test("preserves the selected file when a streamed match ranks ahead of it", async () => {
		let appendHigherRankedMatch: (() => void) | null = null
		const StreamedFiles = () => {
			const [root] = React.useState(() => makeFiles(["readme.md", "docs/readme.md"]))
			const [includeHigherRankedMatch, setIncludeHigherRankedMatch] = React.useState(false)
			appendHigherRankedMatch = () => {
				setIncludeHigherRankedMatch(true)
			}
			return (
				<Browser
					root={root}
					watch={false}
					policy={{
						revision: includeHigherRankedMatch ? 1 : 0,
						includeFile: (path) => includeHigherRankedMatch || path.endsWith("/docs/readme.md"),
					}}
					initialQuery="readme"
					readFile={makeReader({ "docs/readme.md": "docs", "readme.md": "root" })}
					onQuit={() => {}}
				/>
			)
		}

		await act(async () => {
			setup = await renderBrowser(<StreamedFiles />, VIEWPORT)
		})
		const initialFrame = await waitForFrame((frame) => readerTitleContains(frame, "docs/readme.md"))
		expect(readerTitleContains(initialFrame, "docs/readme.md")).toBe(true)

		await act(async () => appendHigherRankedMatch?.())
		const frame = await waitForFrame((candidate) => {
			const lines = candidate.split("\n").map((line) => line.split("│")[0] ?? line)
			return (
				lines.some((line) => line.includes("readme.md") && !line.includes("docs")) &&
				lines.some((line) => line.includes("readme.md docs"))
			)
		})
		const lines = frame.split("\n")
		const sidebarRows = lines.map((line) => line.split("│")[0] ?? line)
		const rootIndex = sidebarRows.findIndex(
			(line) => line.includes("readme.md") && !line.includes("docs"),
		)
		const docsIndex = sidebarRows.findIndex((line) => line.includes("readme.md docs"))
		expect(rootIndex).toBeGreaterThanOrEqual(0)
		expect(docsIndex).toBeGreaterThan(rootIndex)
		expect(readerTitleContains(frame, "docs/readme.md")).toBe(true)
	})

	test("selects and shows the first row of a large root once every batch is in", async () => {
		// 150 older notes in `a/` stream in several scanner batches before the newest file,
		// `z/latest.md`, which "recently modified" puts on the first row.
		const notes = Array.from(
			{ length: 150 },
			(_, index) => `a/note-${String(index).padStart(3, "0")}.md`,
		)
		const root = makeFiles([...notes, "z/latest.md"])
		await Promise.all(
			notes.map((note, index) => utimes(join(root, note), 1_000 + index, 1_000 + index)),
		)
		await utimes(join(root, "z", "latest.md"), 1_000_000, 1_000_000)
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					order="recently-modified"
					readFile={makeReader({ "z/latest.md": "latest" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		const frame = await waitForFrame(
			(candidate) =>
				readerTitleContains(candidate, "z/latest.md") && candidate.includes("note-149.md"),
		)
		expect(readerTitleContains(frame, "z/latest.md")).toBe(true)
		const lines = sidebarText(frame).split("\n")
		// The list is scrolled to the top: the selected first row sits right under the filter.
		const filterRow = lines.findIndex((line) => line.includes("type / to filter"))
		const firstRow = filterRow + 1
		const nextRow = firstRow + 1
		expect(filterRow).toBeGreaterThan(0)
		expect(lines[firstRow]).toContain("latest.md")
		expect(lines[nextRow]).toContain("note-149.md")
		const spans = setup!.captureSpans()
		expect(bgAt(spans, firstRow, 1)?.equals(bgAt(spans, nextRow, 1)!)).toBe(false)
	})

	test("header shows the selected file and discovery root", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					rootLabel="~"
					readFile={makeReader({ "README.md": "x" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})

		await stepFrame(setup!.renderOnce)
		const first = setup!.captureCharFrame().split("\n")[0] ?? ""
		expect(first).toContain("⌂ house · README.md · ~")
	})

	test("opens the initially selected file in the reader pane", async () => {
		const files = makeFiles(["a.md", "b.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "a.md")).toBe(true)
	})

	test("j moves selection down — reader title updates to next file", async () => {
		const files = makeFiles(["a.md", "b.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("j")
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "b.md")).toBe(true)
		expect(sidebarIsVisible(setup!.captureCharFrame(), ["a.md", "b.md"])).toBe(true)
	})

	test("k moves selection up", async () => {
		const files = makeFiles(["a.md", "b.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					initialIndex={1}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "b.md")).toBe(true)

		await act(async () => {
			setup!.mockInput.pressKey("k")
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "a.md")).toBe(true)
	})

	test("j clamps at the last file", async () => {
		const files = makeFiles(["a.md", "b.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					initialIndex={1}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("j")
			setup!.mockInput.pressKey("j")
			setup!.mockInput.pressKey("j")
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "b.md")).toBe(true)
	})

	test("g jumps to top, shift+g jumps to bottom", async () => {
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

		await act(async () => {
			setup!.mockInput.pressKey("g", { shift: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "c.md")).toBe(true)

		await act(async () => {
			setup!.mockInput.pressKey("g")
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "a.md")).toBe(true)
	})

	test("README fenced code blocks remain visible after navigating away and back", async () => {
		const files = makeFiles(["README.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={(path) =>
						Promise.resolve(
							path.endsWith("/README.md") ? README_FIXTURE : "# Notes\n\nNo code here.\n",
						)
					}
					onQuit={() => {}}
				/>,
				{ width: 160, height: 40 },
			)
		})
		await settleBrowser(500)
		// The headless scrollbox paints its markdown body when the reader has
		// focus; return to the sidebar before exercising j/k navigation.
		await act(async () => setup!.mockInput.pressTab())
		await settleBrowser()
		expect(setup!.captureCharFrame()).toContain("npm install -g @carlesandres/house")
		await act(async () => setup!.mockInput.pressTab())

		await act(async () => {
			setup!.mockInput.pressKey("j")
		})
		await settleBrowser()
		expect(readerTitleContains(setup!.captureCharFrame(), "notes.md")).toBe(true)

		await act(async () => {
			setup!.mockInput.pressKey("k")
		})
		await settleBrowser()

		const frame = setup!.captureCharFrame()
		expect(readerTitleContains(frame, "README.md")).toBe(true)
		expect(frame).toContain("npm install -g @carlesandres/house")
		expect(frame).toContain("bun add -g @carlesandres/house")
	})
})

describe("Browser — reader invalidation", () => {
	test("coalesces an equal-metadata selected-file burst into one fresh read", async () => {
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
		await waitForCondition(() => reads.length === 2, "coalesced reader reload")
		const frame = await waitForFrameContaining("VALUE NEW")
		expect(frame).not.toContain("VALUE OLD")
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

describe("Browser — focus", () => {
	test("pane borders stay neutral while focus moves", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		let spans = setup!.captureSpans()

		expect(fgAt(spans, 1, 1)?.equals(colors.border.base)).toBe(true)

		await act(async () => {
			setup!.mockInput.pressTab()
		})
		await stepFrame(setup!.renderOnce)
		spans = setup!.captureSpans()
		const topRule = setup!.captureCharFrame().split("\n")[1] ?? ""
		const readerBorderCol = topRule.indexOf("┬") + 1

		expect(fgAt(spans, 1, 1)?.equals(colors.border.base)).toBe(true)
		expect(readerBorderCol).toBeGreaterThan(0)
		expect(fgAt(spans, 1, readerBorderCol)?.equals(colors.border.base)).toBe(true)
	})

	test("selected sidebar row keeps its own text colour when sidebar is inactive", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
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

		const frame = setup!.captureCharFrame()
		const spans = setup!.captureSpans()
		const selectedRow = rowContaining(frame, "a.md", 1)
		expect(selectedRow).toBeGreaterThanOrEqual(0)
		// No longer the row the keyboard is on, but still the open file.
		const { focused, selected } = colors.text.action.primary
		expect(selected.equals(focused)).toBe(false)
		expect(bgAt(spans, selectedRow, 1)?.equals(bgAt(spans, selectedRow + 1, 1)!)).toBe(true)
		const selectedFg = fgAt(spans, selectedRow, 1)
		expect(selectedFg?.equals(fgAt(spans, selectedRow + 1, 1)!)).toBe(false)
	})

	test("starts with the sidebar focused", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(true)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(true)
	})

	test("tab toggles focus between sidebar and reader", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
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
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(false)
		expect(readerTitleContains(setup!.captureCharFrame(), "a.md")).toBe(true)

		await act(async () => {
			setup!.mockInput.pressTab()
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(true)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(true)
	})

	test("return / l / right focus the reader; escape / h / left focus the sidebar", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		// return → reader
		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(false)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(false)
		expect(readerTitleContains(setup!.captureCharFrame(), "a.md")).toBe(true)

		// escape → sidebar (escape needs extra time: \x1b is the lead of
		// escape sequences, so the parser waits to disambiguate before emitting).
		await act(async () => {
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(true)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(true)

		// l → reader
		await act(async () => {
			setup!.mockInput.pressKey("l")
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(false)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(false)
		expect(readerTitleContains(setup!.captureCharFrame(), "a.md")).toBe(true)

		// h → sidebar
		await act(async () => {
			setup!.mockInput.pressKey("h")
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(true)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(true)

		// right → reader
		await act(async () => {
			setup!.mockInput.pressArrow("right")
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(false)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(false)
		expect(readerTitleContains(setup!.captureCharFrame(), "a.md")).toBe(true)

		// left → sidebar
		await act(async () => {
			setup!.mockInput.pressArrow("left")
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(true)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(true)
	})

	test("resolved disabled policy keeps the sidebar visible after Open", async () => {
		const root = makeFiles(["a.md", "b.md"])
		await act(async () => {
			setup = await testRender(
				<RegistryProvider>
					<DiscoverShell
						target={root}
						initialQuery=""
						initialShow={[]}
						extensions={[]}
						wrapWidth={80}
						initialWrap={false}
						initialAlign="left"
						initialAutoHideSidebar={false}
						startupFocus="sidebar"
						order="tree"
					/>
				</RegistryProvider>,
				VIEWPORT,
			)
		})
		await waitForFrame((frame) => sidebarIsVisible(frame, ["a.md", "b.md"]))

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(sidebarIsFocused(setup!.captureSpans(), frame)).toBe(false)
		expect(sidebarIsVisible(frame, ["a.md", "b.md"])).toBe(true)
	})

	test("Open with no selected file preserves the visible sidebar", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={makeFiles([])} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(sidebarIsFocused(setup!.captureSpans(), frame)).toBe(false)
		expect(sidebarIsVisible(frame)).toBe(true)
	})

	test("Open stays hidden when the selected file read fails", async () => {
		const pendingRead = deferred<string>()
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={() => pendingRead.promise}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(false)

		await act(async () => {
			pendingRead.reject(new Error("unreadable"))
		})
		const frame = await waitForFrameContaining("Cannot read")
		expect(frame).toContain("unreadable")
		expect(sidebarIsVisible(frame)).toBe(false)
	})

	test("j/k do not move sidebar selection while reader is focused", async () => {
		const files = makeFiles(["a.md", "b.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		// Switch to reader, then press j a couple times. Selection must stay on a.md.
		await act(async () => {
			setup!.mockInput.pressTab()
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("j")
			setup!.mockInput.pressKey("j")
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "a.md")).toBe(true)
	})
})

describe("Browser — sidebar toggle", () => {
	test("s hides the sidebar and shifts focus to the reader", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(true)

		await act(async () => {
			setup!.mockInput.pressKey("s")
		})
		await stepFrame(setup!.renderOnce)

		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(false)
		// Reader becomes the active pane.
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(false)
		expect(readerTitleContains(setup!.captureCharFrame(), "a.md")).toBe(true)
	})

	test("s restores a sidebar hidden by Open and focuses it", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("s")
		})
		await stepFrame(setup!.renderOnce)

		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(true)
	})
})

describe("Browser — #22 layout v2", () => {
	test("shows the sidebar at startup even on a tight viewport", async () => {
		// 70 cols can't fit SIDEBAR_MIN+DIVIDER+READER_MIN=69+ inline given
		// 28-col sidebar+1-col divider+40-col reader. Border math means the
		// drawer takes over — but the sidebar still appears, since shown=true.
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
				/>,
				{ width: 60, height: 20 },
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(sidebarIsVisible(setup!.captureCharFrame(), ["a.md", "b.md"])).toBe(true)
		expect(frame).toContain("a.md")
	})

	test("Open switches a narrow viewport to Reader and s restores Sidebar", async () => {
		const visibleFiles = ["a.md", "b.md"] as const
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(visibleFiles)}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
				/>,
				{ width: 60, height: 20 },
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsVisible(setup!.captureCharFrame(), visibleFiles)).toBe(false)

		await act(async () => {
			setup!.mockInput.pressKey("s")
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsVisible(setup!.captureCharFrame(), visibleFiles)).toBe(true)
	})

	test("sidebar is visible at launch", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(true)
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(true)
		expect(readerTitleContains(setup!.captureCharFrame(), "a.md")).toBe(true)
	})

	test("startupFocus=filter opens the sidebar filter at launch", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
					startupFocus="filter"
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("> ")
		expect(sidebarIsFocused(setup!.captureSpans(), frame)).toBe(true)
	})

	test("tab from the startup filter returns to the filter on the next tab", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
					startupFocus="filter"
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressTab()
		})
		await stepFrame(setup!.renderOnce)

		const frame = setup!.captureCharFrame()
		expect(frame).toContain("type / to filter")
		expect(sidebarIsFocused(setup!.captureSpans(), frame)).toBe(false)
		expect(readerTitleContains(frame, "a.md")).toBe(true)

		await act(async () => {
			setup!.mockInput.pressTab()
		})
		await stepFrame(setup!.renderOnce)

		const returnedFrame = setup!.captureCharFrame()
		expect(returnedFrame).toContain("> ")
		expect(sidebarIsFocused(setup!.captureSpans(), returnedFrame)).toBe(true)
	})

	test("startupFocus=reader focuses reader while leaving the startup sidebar visible", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
					startupFocus="reader"
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(true)
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(false)
	})

	test("startupFocus=sidebar focuses sidebar without opening filter", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
					startupFocus="sidebar"
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(sidebarIsFocused(setup!.captureSpans(), frame)).toBe(true)
		expect(frame).toContain("type / to filter")
	})

	test("startup sidebar visibility does not depend on the viewport bucket", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
				{ width: 60, height: 20 },
			)
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("a.md")
	})

	test("focusing an interactively hidden sidebar opens it as a drawer; defocusing dismisses it", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("s")
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(false)
		// Tab focuses the sidebar → drawer appears.
		await act(async () => {
			setup!.mockInput.pressTab()
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(true)
		// Tab again moves focus to the reader → drawer dismisses.
		await act(async () => {
			setup!.mockInput.pressTab()
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(false)
	})

	test("footer keeps key hints when a filter is applied and the input is closed", async () => {
		await act(async () => {
			setup = await renderBrowserFast(
				<Browser
					root={makeFiles(["alpha.md", "beta.md"])}
					readFile={makeReader({ "alpha.md": "a", "beta.md": "b" })}
					onQuit={() => {}}
				/>,
			)
		})
		await stepFrame(setup!.renderOnce)
		// Commit an applied filter.
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("a")
			setup!.mockInput.pressKey("l")
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("q quit")
	})

	test("shows a spinner next to indexing status while discovery is active", async () => {
		let tick: (() => void) | null = null
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["alpha.md"])}
					readFile={makeReader({ "alpha.md": "a" })}
					discoveryStatus="indexing… 1"
					discoverySpinnerIntervalMs={5}
					discoverySpinnerRegisterTick={(next) => (tick = next)}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("⠋ indexing… 1")
		expect(typeof tick).toBe("function")
	})

	test("normalizes multi-line discovery status into a single footer line", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["alpha.md"])}
					readFile={makeReader({ "alpha.md": "a" })}
					discoveryStatus={"scan failed: boom\nsecond line\n  third line"}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("scan failed: boom second line third line")
	})

	test("renders fatal discovery failures without raw Effect diagnostics", async () => {
		await act(async () => {
			setup = await testRender(
				<RegistryProvider>
					<DiscoverShell
						target="/no/such/path/__house_missing__"
						initialQuery=""
						initialShow={[]}
						extensions={[]}
						wrapWidth={80}
						initialWrap={false}
						initialAlign="left"
						initialAutoHideSidebar={true}
						startupFocus="sidebar"
					/>
				</RegistryProvider>,
				VIEWPORT,
			)
		})
		const frame = await waitForFrameContaining("scan failed:")
		expect(frame).toContain("scan failed: ENOENT")
		expect(frame).not.toContain("Cause")
		expect(frame).not.toContain("DiscoveryError")
	})

	test("stops showing discovery as active when the file watcher fails to start", async () => {
		;(globalThis as Record<string, unknown>)[WATCHER_FACTORY_KEY] = () => ({
			subscribe: () => Promise.reject(new Error("Error starting FSEvents stream")),
		})
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["alpha.md"])}
					readFile={makeReader({ "alpha.md": "a" })}
					watch
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		const frame = await waitForFrameContaining("watch failed: Error starting FSEvents stream")
		expect(frame).toContain("watch failed: Error starting FSEvents stream")
		expect(frame).not.toContain("Scanning")
		expect(frame).not.toContain("unable to read discovery root")
		// No spinner frame anywhere: the footer spinner is gone once discovery has failed.
		expect(frame).not.toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/)
	})

	test("shows a watcher error mid-session as a warning, not a failure", async () => {
		const watcher = installFakeWatcher()
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["alpha.md"])}
					readFile={makeReader({ "alpha.md": "a" })}
					watch
					discoverySpinnerIntervalMs={1}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForFrame((frame) => frame.includes("alpha.md") && !/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/.test(frame))
		await act(async () => {
			watcher.fail(new Error("FSEvents stream dropped"))
		})
		const frame = await waitForFrame(
			(candidate) => candidate.includes("!") && candidate.includes("alpha.md"),
		)
		// The files are still listed, so this is not a failure: no red "watch failed" text.
		expect(frame).not.toContain("watch failed")
		expect(frame).not.toContain("Scanning")

		await runPaletteCommand("show scan warning")
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toMatch(/live updates stopped: FSEvents stream dr[\s\S]*opped/)
	})

	test("renders partial discovery warnings behind the footer mark and opens them from the palette", async () => {
		const warning = "scan incomplete: skipped 1 directory: locked"
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["readable.md"])}
					readFile={makeReader({ "readable.md": "# Readable" })}
					discoveryStatus={warning}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		const frame = await waitForFrame(
			(candidate) => candidate.includes("!") && candidate.includes("readable.md"),
		)
		expect(frame).not.toContain(warning)

		// The mark is plain text: clicking it does nothing.
		await act(async () => {
			await setup!.mockMouse.click(1, VIEWPORT.height - 1)
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).not.toContain("scan incomplete")

		await runPaletteCommand("show scan warning")
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toMatch(/scan incomplete: skipped 1 directory: lo[\s\S]*cked/)

		// Esc closes the details and nothing else: focus stays where it was.
		await act(async () => {
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(true)
		expect(setup!.captureCharFrame()).not.toMatch(
			/scan incomplete: skipped 1 directory: lo[\s\S]*cked/,
		)
	})

	test("command palette replaces an open discovery warning popover", async () => {
		const warning = "scan incomplete: skipped 1 directory: locked"
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["alpha.md"])}
					readFile={makeReader({ "alpha.md": "a" })}
					discoveryStatus={warning}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await runPaletteCommand("show scan warning")
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toMatch(/scan incomplete: skipped 1 directory: lo[\s\S]*cked/)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain(" Commands ")
		expect(frame).not.toMatch(/scan incomplete: skipped 1 directory: lo[\s\S]*cked/)
	})

	test("Notices close an open discovery warning popover", async () => {
		const warning = "scan incomplete: skipped 1 directory: locked"
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["alpha.md"])}
					readFile={makeReader({ "alpha.md": "a" })}
					discoveryStatus={warning}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await runPaletteCommand("show scan warning")
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toMatch(/scan incomplete: skipped 1 directory: lo[\s\S]*cked/)

		await act(async () => {
			setup!.mockInput.pressKey("t")
		})
		await stepFrame(setup!.renderOnce)
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("theme:")
		expect(frame).not.toMatch(/scan incomplete: skipped 1 directory: lo[\s\S]*cked/)
	})

	test("renders leading YAML frontmatter as metadata instead of raw markdown", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["alpha.md"])}
					readFile={makeReader({
						"alpha.md": [
							"---",
							'title: "Frontmatter title"',
							"published: 2026-02-17",
							"---",
							"# Hello",
						].join("\n"),
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		const frame = await waitForFrameContaining("published: 2026-02-17")
		expect(frame).toContain("title: Frontmatter title")
		expect(frame).toContain("published: 2026-02-17")
		expect(frame).not.toContain('title: "Frontmatter title"')
		expect(frame).not.toContain("tags: [")
	})

	test("falls back to raw markdown when frontmatter is malformed", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["alpha.md"])}
					readFile={makeReader({
						"alpha.md": ["---", "not valid", "---", "Body"].join("\n"),
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		const frame = await waitForFrameContaining("────────────────")
		expect(frame).toContain("────────────────")
	})

	test("footer does not show persistent filter state while the filter input is open", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["alpha.md"])}
					readFile={makeReader({ "alpha.md": "a" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("a")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).not.toContain("[filter:")
	})

	test("long applied filters do not render footer filter chips", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["alpha.md", "beta.md"])}
					readFile={makeReader({ "alpha.md": "a", "beta.md": "b" })}
					onQuit={() => {}}
				/>,
				{ width: 70, height: 30 },
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("/")
			for (const ch of "integration-test-helper") setup!.mockInput.pressKey(ch)
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("q quit")
		expect(frame).not.toContain("[filter:")
	})
})

describe("Browser — pane frame joints", () => {
	const HEADER_ROWS = 1
	const FOOTER_ROWS = 1

	/** The top and bottom frame lines. Everything between them is pane content. */
	const frameRules = (height: number) => {
		const rows = setup!.captureCharFrame().split("\n")
		return { top: rows[HEADER_ROWS] ?? "", bottom: rows[height - FOOTER_ROWS - 1] ?? "" }
	}

	const expectJoined = ({ width, height }: { width: number; height: number }) => {
		const sidebarWidth = resolveSidebarWidth(width, defaultPreferredWidth(width))
		const left = "─".repeat(sidebarWidth - 1)
		const right = "─".repeat(width - sidebarWidth)
		expect(frameRules(height)).toEqual({
			top: `${left}┬${right}`,
			bottom: `${left}┴${right}`,
		})
		// The joints share one colour with the lines on both sides of them.
		const spans = setup!.captureSpans()
		for (const row of [HEADER_ROWS, height - FOOTER_ROWS - 1]) {
			for (const col of [sidebarWidth - 2, sidebarWidth - 1, sidebarWidth]) {
				expect(fgAt(spans, row, col)?.equals(colors.border.base)).toBe(true)
			}
		}
	}

	const expectPlain = ({ width, height }: { width: number; height: number }) => {
		const rule = "─".repeat(width)
		expect(frameRules(height)).toEqual({ top: rule, bottom: rule })
	}

	const open = async (viewport: { width: number; height: number }) => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
				/>,
				viewport,
			)
		})
		await stepFrame(setup!.renderOnce)
	}

	const press = async (key: string) => {
		await act(async () => {
			if (key === "tab") setup!.mockInput.pressTab()
			else setup!.mockInput.pressKey(key)
		})
		await stepFrame(setup!.renderOnce)
	}

	const resize = async (viewport: { width: number; height: number }) => {
		await act(async () => {
			setup!.resize(viewport.width, viewport.height)
		})
		await stepFrame(setup!.renderOnce)
	}

	for (const viewport of [
		{ width: 69, height: 20 },
		{ width: 80, height: 24 },
		{ width: 200, height: 50 },
	]) {
		test(`the lines join at the divider at ${viewport.width}x${viewport.height}, whichever pane has focus`, async () => {
			await open(viewport)
			expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(true)
			expectJoined(viewport)
			await press("tab")
			expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(false)
			expectJoined(viewport)
		})
	}

	test("the lines stay whole when the sidebar is hidden and shown again", async () => {
		const viewport = { width: 80, height: 24 }
		await open(viewport)
		await press("s")
		expectPlain(viewport)
		await press("s")
		expectJoined(viewport)
	})

	test("the lines stay whole when a resize switches between two panes and one", async () => {
		const wide = { width: 80, height: 24 }
		const narrow = { width: 60, height: 20 }
		await open(wide)
		await resize(narrow)
		expectPlain(narrow)
		await press("tab")
		expectPlain(narrow)
		await resize(wide)
		expectJoined(wide)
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

describe("Browser — reader right edge", () => {
	type Viewport = { width: number; height: number }
	const WRAP_WIDTH = 80
	const SCROLLBAR = /[█▀▄]/

	const readerPaneWidth = (width: number, sidebar: boolean) =>
		sidebar ? width - resolveSidebarWidth(width, defaultPreferredWidth(width)) : width

	/** What is left for text after the padding on both sides and the scrollbar's column. */
	const readerTextWidth = (width: number, sidebar: boolean) => readerPaneWidth(width, sidebar) - 3

	/** The reader's rows, without the pane's borders and padding. */
	const readerRows = ({ width, height }: Viewport, sidebar: boolean): string[] => {
		const paneWidth = readerPaneWidth(width, sidebar)
		return setup!
			.captureCharFrame()
			.split("\n")
			.slice(3, height - 3)
			.map((row) => [...row].slice(width - paneWidth + 1, width - 1).join(""))
	}

	const hasScrollbar = (rows: readonly string[]) => rows.some((row) => SCROLLBAR.test(row))

	/** A paragraph that fills exactly `cells` columns and ends in `Z`. */
	const fullLine = (cells: number) =>
		"ab ".repeat(Math.floor((cells - 1) / 3)).padEnd(cells - 1, "c") + "Z"

	const paragraphs = (count: number, cells: number) =>
		Array.from({ length: count }, () => fullLine(cells)).join("\n\n")

	const count = (rows: readonly string[], char: string) => rows.join("").split(char).length - 1

	const open = async (
		content: string | (() => string),
		viewport: Viewport,
		props: Partial<React.ComponentProps<typeof Browser>> = {},
	) => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={async () => (typeof content === "string" ? content : content())}
					initialWrap
					wrapWidth={WRAP_WIDTH}
					onQuit={() => {}}
					{...props}
				/>,
				viewport,
			)
		})
		await waitForFrame((frame) => frame.includes("ab ab"))
	}

	/** The words on screen must be the document's first words, in order and whole. */
	const expectWhole = (rows: readonly string[], content: string) => {
		const shown = rows.flatMap((row) => row.replace(SCROLLBAR, " ").split(" ").filter(Boolean))
		expect(shown.length).toBeGreaterThan(0)
		expect(shown).toEqual(content.split(/\s+/).slice(0, shown.length))
	}

	const resize = async (viewport: Viewport) => {
		await act(async () => {
			setup!.resize(viewport.width, viewport.height)
		})
		await stepFrame(setup!.renderOnce)
	}

	const layouts = [
		{ name: "beside the sidebar at 80x24", viewport: { width: 80, height: 24 }, sidebar: true },
		{ name: "in the narrow one-pane view", viewport: { width: 50, height: 16 }, sidebar: false },
		{ name: "with the sidebar hidden", viewport: { width: 80, height: 24 }, sidebar: false },
	]

	for (const { name, viewport, sidebar } of layouts) {
		const textWidth = readerTextWidth(viewport.width, sidebar)

		const openLayout = async (content: string) => {
			const narrow = viewport.width < 69
			await open(content, viewport, narrow ? { startupFocus: "reader" } : {})
			if (!sidebar && !narrow) {
				await act(async () => {
					setup!.mockInput.pressKey("s")
				})
				await stepFrame(setup!.renderOnce)
			}
		}

		test(`a full line is whole next to the scrollbar ${name}`, async () => {
			await openLayout(paragraphs(30, textWidth))
			const rows = readerRows(viewport, sidebar)
			expect(rows[0]).toMatch(new RegExp(`^${fullLine(textWidth)}${SCROLLBAR.source}$`))
		})

		test(`a line one column too wide wraps ${name}, with and without a scrollbar`, async () => {
			for (const paragraphCount of [30, 1]) {
				const content = paragraphs(paragraphCount, textWidth + 1)
				await openLayout(content)
				const rows = readerRows(viewport, sidebar)
				expect(hasScrollbar(rows)).toBe(paragraphCount === 30)
				expectWhole(rows, content)
				expect(rows[0]).not.toContain("Z")
				expect(rows[1]).toContain("Z")
				await destroyTestRenderer(setup)
				setup = null
			}
		})

		test(`front matter is whole next to the scrollbar ${name}`, async () => {
			const value = fullLine(textWidth + 1)
			await openLayout(`---\ntitle: ${value}\n---\n${paragraphs(30, 10).replaceAll("Z", "c")}`)
			const rows = readerRows(viewport, sidebar)
			expect(hasScrollbar(rows)).toBe(true)
			expect(count(rows, "Z")).toBe(1)
		})
	}

	test("text stays whole at every width while the terminal is resized", async () => {
		const content = Array.from({ length: 40 }, (_, n) => fullLine(20 + n * 2)).join("\n\n")
		await open(content, { width: 60, height: 24 }, { startupFocus: "reader" })
		for (const width of [30, 31, 32, 47, 60, 68, 69, 70, 81, 100, 108, 109, 110, 111, 160, 50]) {
			const viewport = { width, height: 24 }
			await resize(viewport)
			const rows = readerRows(viewport, width >= 69)
			expect(hasScrollbar(rows)).toBe(true)
			expectWhole(rows, content)
		}
	}, 20_000)

	test("the scrollbar never changes where text wraps, so showing it can't make it needed", async () => {
		const width = 50
		const textWidth = readerTextWidth(width, false)
		// 5 one-row paragraphs, which would take 2 rows each in a narrower text area, and 4 blank rows.
		const content = paragraphs(5, textWidth)
		const fits = { width, height: 9 + 6 }
		const overflows = { width, height: fits.height - 1 }
		await open(content, fits, { startupFocus: "reader" })

		for (const viewport of [fits, overflows, fits]) {
			await resize(viewport)
			const first = readerRows(viewport, false)
			expect(hasScrollbar(first)).toBe(viewport === overflows)
			const visible = content.split("\n").slice(0, first.length)
			expect(first.map((row) => row.slice(0, textWidth).trimEnd())).toEqual(visible)
			for (let i = 0; i < 3; i++) {
				await stepFrame(setup!.renderOnce)
				expect(readerRows(viewport, false)).toEqual(first)
			}
		}
	})

	test("text stays whole when the document grows and shrinks past the scrollbar", async () => {
		const viewport = { width: 80, height: 24 }
		const lineWidth = readerTextWidth(viewport.width, true) + 1
		const short = paragraphs(2, lineWidth)
		const long = paragraphs(30, lineWidth)
		const watcher = installFakeWatcher()
		const root = makeFiles(["a.md"])
		let content = short
		await open(() => content, viewport, { root, watch: true })

		for (const next of [long, short]) {
			content = next
			await act(async () => {
				writeFileSync(join(root, "a.md"), next)
				watcher.emit([{ type: "update", path: join(root, "a.md") }])
			})
			const scrollbar = next === long
			await waitForFrame(() => hasScrollbar(readerRows(viewport, true)) === scrollbar)
			const rows = readerRows(viewport, true)
			expect(hasScrollbar(rows)).toBe(scrollbar)
			expectWhole(rows, next)
		}
	})

	test("wrapping still stops at the wrap width in a wide reader", async () => {
		const viewport = { width: 200, height: 24 }
		const content = `${"ab ".repeat(100)}Z`
		await open(content, viewport)
		const widest = () =>
			Math.max(
				...readerRows(viewport, true).map((row) => row.replace(SCROLLBAR, "").trimEnd().length),
			)
		expect(widest()).toBe(WRAP_WIDTH)

		for (const wrapped of [false, true]) {
			await act(async () => {
				setup!.mockInput.pressKey("w")
			})
			await waitForFrame(() => widest() <= WRAP_WIDTH === wrapped)
			expect(widest() <= WRAP_WIDTH).toBe(wrapped)
			expectWhole(readerRows(viewport, true), content)
		}
	})

	describe("column alignment", () => {
		const NOTICE = "centering shows when wrap is on"
		const WIDE = { width: 200, height: 24 }
		const body = paragraphs(30, WRAP_WIDTH)
		const withFrontmatter = `---\nstatus: draft\nsummary: ${"ab ".repeat(50)}Y\n---\n${body}`

		const press = async (key: string) => {
			await act(async () => {
				setup!.mockInput.pressKey(key)
			})
			await stepFrame(setup!.renderOnce)
		}

		/** Empty columns on each side of the pane's full-width body line. */
		const margins = (viewport: Viewport, sidebar: boolean) => {
			const row = readerRows(viewport, sidebar).find((candidate) => candidate.includes("Z"))!
			const left = 1 + row.search(/\S/)
			return { left, right: readerPaneWidth(viewport.width, sidebar) - left - WRAP_WIDTH }
		}

		const expectCentred = (viewport: Viewport, sidebar: boolean) => {
			const { left, right } = margins(viewport, sidebar)
			expect(Math.abs(left - right), `${left} and ${right} at ${viewport.width}`).toBeLessThan(2)
		}

		test("center gives equal margins in the pane as the sidebar and window change", async () => {
			await open(body, WIDE, { initialAlign: "center" })
			expectCentred(WIDE, true)
			expect(margins(WIDE, true).left).toBeGreaterThan(20)

			for (const width of [201, 202, 203, 150, 151]) {
				await resize({ width, height: 24 })
				expectCentred({ width, height: 24 }, true)
			}
			await press("s")
			for (const width of [151, 150, 87, 86, 85, 84, 83, 200]) {
				await resize({ width, height: 24 })
				expectCentred({ width, height: 24 }, false)
			}
			expect(margins(WIDE, false)).toEqual({ left: 60, right: 60 })
			await press("s")
			expectCentred(WIDE, true)
		}, 20_000)

		test("lines inside a centred column stay left-aligned", async () => {
			await open(`${fullLine(WRAP_WIDTH)}\n\nab ab short`, WIDE, { initialAlign: "center" })
			const rows = readerRows(WIDE, true)
			const short = rows.find((row) => row.includes("short"))!
			expect(short.search(/\S/)).toBe(rows[0]!.search(/\S/))
		})

		for (const initialAlign of ["left", "center"] as const) {
			test(`front matter shares the column's position and width with ${initialAlign}`, async () => {
				await open(withFrontmatter, WIDE, { initialAlign })
				const rows = readerRows(WIDE, true).map((row) => row.replace(SCROLLBAR, " "))
				const indent = rows.find((row) => row.includes("Z"))!.search(/\S/)
				expect(indent === 0).toBe(initialAlign === "left")
				const metadata = rows
					.slice(0, rows.findIndex((row) => row.includes("Y")) + 1)
					.filter((row) => row.trim() !== "")
				expect(metadata[0]).toContain("status: draft")
				expect(metadata.length).toBeGreaterThan(2)
				for (const row of metadata) {
					expect(row.search(/\S/)).toBe(indent)
					expect(row.trimEnd().length).toBeLessThanOrEqual(indent + WRAP_WIDTH)
				}
			})
		}

		test("a switches between center and left without a notice while wrap is on", async () => {
			await open(withFrontmatter, WIDE)
			const left = setup!.captureCharFrame()
			expect(margins(WIDE, true).left).toBe(1)
			await press("a")
			expectCentred(WIDE, true)
			expect(setup!.captureCharFrame()).not.toContain(NOTICE)
			await press("a")
			expect(setup!.captureCharFrame()).toBe(left)
		})

		test("with wrap off, center changes no text and says when it will show", async () => {
			const content = `---\nstatus: draft\n---\n${"ab ".repeat(100)}Z`
			await open(content, WIDE, { initialWrap: false, disableNoticeAutoClear: true })
			const before = readerRows(WIDE, true)
			await press("a")
			expect(setup!.captureCharFrame()).toContain(NOTICE)
			expect(readerRows(WIDE, true)).toEqual(before)

			// Centering was remembered, and shows once wrap is on.
			await press("w")
			const row = readerRows(WIDE, true).find((candidate) => candidate.includes("status: draft"))!
			expect(row.search(/\S/)).toBeGreaterThan(20)
		})

		test("with wrap off, going back to left shows no notice", async () => {
			await open("ab ab", WIDE, { initialWrap: false, initialAlign: "center" })
			await press("a")
			expect(setup!.captureCharFrame()).not.toContain(NOTICE)
		})

		test("a only changes the alignment, and shift+a only toggles the files", async () => {
			let toggles = 0
			await open(body, WIDE, { onToggleAll: () => (toggles += 1) })
			await press("a")
			expectCentred(WIDE, true)
			expect(toggles).toBe(0)
			await act(async () => {
				setup!.mockInput.pressKey("a", { shift: true })
			})
			await stepFrame(setup!.renderOnce)
			expect(toggles).toBe(1)
			expectCentred(WIDE, true)
		})

		for (const { name, key, modifiers } of [
			{ name: "filter", key: "/", modifiers: {} },
			{ name: "command palette", key: "p", modifiers: { ctrl: true } },
			{ name: "new file prompt", key: "n", modifiers: { shift: true } },
			{ name: "rename prompt", key: "r", modifiers: { shift: true } },
		]) {
			test(`a types the letter in the ${name} and leaves the alignment alone`, async () => {
				const editor = process.env.EDITOR
				process.env.EDITOR = "true"
				try {
					// The filter matches this name fuzzily, so "banana" on screen is the typed text.
					await open(body, WIDE, { root: makeFiles(["b-anana.md"]) })
					await act(async () => {
						setup!.mockInput.pressKey(key, modifiers)
					})
					await stepFrame(setup!.renderOnce)
					for (const letter of "banana") await press(letter)
					await waitForFrame((frame) => frame.includes("banana"))
					await act(async () => {
						setup!.mockInput.pressEscape()
					})
					await waitForFrame(
						(frame) => (name === "filter" || !frame.includes("banana")) && frame.includes("ab ab"),
					)
					expect(margins(WIDE, true).left).toBe(1)
				} finally {
					if (editor === undefined) delete process.env.EDITOR
					else process.env.EDITOR = editor
				}
			})
		}

		test("center neither clips nor shifts text in a pane no wider than the column", async () => {
			const content = `---\nsummary: ${"ab ".repeat(50)}Y\n---\n${paragraphs(30, 120)}`
			for (const [viewport, startupFocus] of [
				[{ width: 50, height: 24 }, "reader"],
				[{ width: 80, height: 24 }, "sidebar"],
				[{ width: 110, height: 24 }, "sidebar"],
			] as const) {
				const frames: string[] = []
				for (const initialAlign of ["left", "center"] as const) {
					await open(content, viewport, { initialAlign, startupFocus })
					frames.push(setup!.captureCharFrame())
					await destroyTestRenderer(setup)
					setup = null
				}
				expect(frames[1]).toBe(frames[0]!)
				expect(frames[1]).toContain("Y")
			}
		})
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

const withoutBrowserLauncher = async <T,>(body: () => Promise<T>): Promise<T> => {
	const savedPath = process.env.PATH
	process.env.PATH = mkdtempSync(join(tmpdir(), "house-no-launcher-"))
	fixtureRoots.push(process.env.PATH)
	try {
		return await body()
	} finally {
		process.env.PATH = savedPath
	}
}

const pressServeWithoutLauncher = <T,>(settled: () => Promise<T>): Promise<T> =>
	withoutBrowserLauncher(async () => {
		await act(async () => {
			setup!.mockInput.pressKey("o", { shift: true })
		})
		return settled()
	})

const fakePreviewLoader = (url: string, gate?: Promise<void>) => {
	const preview = {
		loads: 0,
		started: [] as string[],
		startedRoots: [] as (string | undefined)[],
		serving: null as string | null,
	}
	const load = async () => {
		preview.loads += 1
		await gate
		return ({ path, root }: { path: string; root?: string }) => {
			preview.started.push(path)
			preview.startedRoots.push(root)
			preview.serving = path
			return {
				url,
				setTarget: (next: string) => {
					preview.serving = next
				},
				currentTarget: () => preview.serving!,
				stop: async () => {},
			}
		}
	}
	return { preview, load }
}
describe("Browser — open in browser (shift+o)", () => {
	test("shift+o retargets the running preview to the selected file", async () => {
		const root = makeFiles(["a.md", "b.md"])
		const setTargets: string[] = []
		let current = join(root, "b.md")
		const preview = {
			url: "http://localhost:0",
			setTarget: (path: string) => {
				setTargets.push(path)
				current = path
			},
			currentTarget: () => current,
			stop: async () => {},
		}
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={makeReader({ "a.md": "# A", "b.md": "# B" })}
					order="tree"
					initialPreviewServer={preview}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForFrame((frame) => readerTitleContains(frame, "a.md"))
		const frame = await pressServeWithoutLauncher(() =>
			waitForFrameContaining("serving a.md at http://localhost:0"),
		)
		expect(setTargets).toEqual([join(root, "a.md")])
		expect(frame).toContain("serving a.md at http://localhost:0")
	})

	test("the first shift+o loads the preview server and starts it on the selected file", async () => {
		const root = makeFiles(["a.md", "b.md"])
		const { preview, load } = fakePreviewLoader("http://localhost:1")
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={makeReader({ "a.md": "# A", "b.md": "# B" })}
					loadPreviewServer={load}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForFrame((frame) => readerTitleContains(frame, "a.md"))
		expect(preview.loads).toBe(0)
		const frame = await pressServeWithoutLauncher(() =>
			waitForFrameContaining("serving at http://localhost:1"),
		)
		expect(frame).toContain("serving at http://localhost:1")
		expect(preview.loads).toBe(1)
		expect(preview.started).toEqual([join(root, "a.md")])
		expect(preview.startedRoots).toEqual([root])
	})

	test("a second shift+o while the server loads serves the newer selection once", async () => {
		const root = makeFiles(["a.md", "b.md"])
		const gate = deferred<void>()
		const { preview, load } = fakePreviewLoader("http://localhost:2", gate.promise)
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={makeReader({ "a.md": "# A", "b.md": "# B" })}
					loadPreviewServer={load}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForFrame((frame) => readerTitleContains(frame, "a.md"))
		await pressServeWithoutLauncher(() =>
			waitForCondition(() => preview.loads === 1, "the server load"),
		)
		await act(async () => {
			setup!.mockInput.pressKey("j")
		})
		await waitForFrame((frame) => readerTitleContains(frame, "b.md"))
		await pressServeWithoutLauncher(async () => {
			gate.resolve()
			await waitForCondition(() => preview.serving === join(root, "b.md"), "b.md being served")
		})
		expect(preview.loads).toBe(1)
		expect(preview.started).toEqual([join(root, "b.md")])
		expect(preview.startedRoots).toEqual([root])
	})

	test("a preview server that finishes loading after unmount is not started", async () => {
		const root = makeFiles(["a.md"])
		const gate = deferred<void>()
		const { preview, load } = fakePreviewLoader("http://localhost:3", gate.promise)
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={makeReader({ "a.md": "# A" })}
					loadPreviewServer={load}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForFrame((frame) => readerTitleContains(frame, "a.md"))
		await pressServeWithoutLauncher(() =>
			waitForCondition(() => preview.loads === 1, "the server load"),
		)
		await destroyTestRenderer(setup)
		setup = null
		gate.resolve()
		await yieldMacrotask()
		expect(preview.started).toEqual([])
	})

	test("a preview server that fails to load is reported and the next shift+o tries again", async () => {
		const root = makeFiles(["a.md"])
		const { load } = fakePreviewLoader("http://localhost:5")
		let attempts = 0
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={makeReader({ "a.md": "# A" })}
					loadPreviewServer={() =>
						++attempts === 1 ? Promise.reject(new Error("no preview module")) : load()
					}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForFrame((frame) => readerTitleContains(frame, "a.md"))
		const failed = await pressServeWithoutLauncher(() => waitForFrameContaining("serve failed"))
		expect(failed).toContain("serve failed: Error: no preview module")
		const frame = await pressServeWithoutLauncher(() =>
			waitForFrameContaining("serving at http://localhost:5"),
		)
		expect(frame).toContain("serving at http://localhost:5")
	})
})

describe("Browser — quit", () => {
	test("q invokes onQuit", async () => {
		let calls = 0
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {
						calls++
					}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("q")
		})
		expect(calls).toBe(1)
	})

	test("ctrl+c invokes onQuit", async () => {
		let calls = 0
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {
						calls++
					}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressCtrlC()
		})
		expect(calls).toBe(1)
	})
})

describe("Browser — editor", () => {
	const withEditor = async (fn: () => Promise<void>) => {
		const prevEditor = process.env.EDITOR
		process.env.EDITOR = "true"
		try {
			await fn()
		} finally {
			if (prevEditor === undefined) delete process.env.EDITOR
			else process.env.EDITOR = prevEditor
		}
	}

	const renderWithFile = async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
	}

	test("E while a terminal transition is pending shows an Error Notice and leaves the renderer alone", () =>
		withEditor(async () => {
			await renderWithFile()
			let resumes = 0
			setup!.renderer.suspend = () => {
				throw new Error("pending transition")
			}
			setup!.renderer.resume = async () => {
				resumes++
			}
			await act(async () => {
				setup!.mockInput.pressKey("e", { shift: true })
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("editor unavailable right now, try again")
			expect(resumes).toBe(0)
		}))

	test("E tries to resume the renderer when suspending fails part-way", () =>
		withEditor(async () => {
			await renderWithFile()
			let resumes = 0
			setup!.renderer.suspend = () => Promise.reject(new Error("boom"))
			setup!.renderer.resume = async () => {
				resumes++
			}
			await act(async () => {
				setup!.mockInput.pressKey("e", { shift: true })
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("could not open the editor")
			expect(resumes).toBe(1)
		}))

	const withoutEditorVars = async (fn: () => Promise<void>) => {
		const prevEditor = process.env.EDITOR
		const prevVisual = process.env.VISUAL
		delete process.env.EDITOR
		delete process.env.VISUAL
		try {
			await fn()
		} finally {
			if (prevEditor === undefined) delete process.env.EDITOR
			else process.env.EDITOR = prevEditor
			if (prevVisual === undefined) delete process.env.VISUAL
			else process.env.VISUAL = prevVisual
		}
	}

	const renderForEditor = async (opts: {
		readonly findExecutable: (name: string) => string | null
		readonly launched: OpenInEditorOptions[]
		readonly result?: EditorRunResult
		readonly editorStaysOpenUntil?: Promise<void>
	}) => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
					disableNoticeAutoClear
					findExecutable={opts.findExecutable}
					launchEditor={async (options) => {
						opts.launched.push(options)
						await opts.editorStaysOpenUntil
						return opts.result ?? { ok: true, exitCode: 0 }
					}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("e", { shift: true })
		})
	}

	test("E with no editor variables opens the first installed fallback and names it", () =>
		withoutEditorVars(async () => {
			const launched: OpenInEditorOptions[] = []
			await renderForEditor({
				findExecutable: (name) => (name === "nano" || name === "vi" ? `/usr/bin/${name}` : null),
				launched,
			})
			const frame = await waitForFrameContaining("opened in nano")
			expect(frame).toContain("opened in nano · set $EDITOR to choose your editor")
			expect(launched).toHaveLength(1)
			expect(launched[0]!.editor).toEqual({ cmd: "nano", args: [], source: "fallback" })
			expect(launched[0]!.filePath).toEndWith("a.md")
		}))

	test("the fallback Success Notice appears only once the editor closes", () =>
		withoutEditorVars(async () => {
			const launched: OpenInEditorOptions[] = []
			const closeEditor = deferred<void>()
			await renderForEditor({
				findExecutable: (name) => (name === "vim" ? "/usr/bin/vim" : null),
				launched,
				editorStaysOpenUntil: closeEditor.promise,
			})
			await waitForFrame(() => launched.length > 0)
			expect(launched).toHaveLength(1)
			expect(setup!.captureCharFrame()).not.toContain("opened in")
			await act(async () => {
				closeEditor.resolve()
			})
			const frame = await waitForFrameContaining("opened in vim")
			expect(frame).toContain("opened in vim · set $EDITOR to choose your editor")
		}))

	test("E with no editor variables and no fallback installed shows an Error Notice", () =>
		withoutEditorVars(async () => {
			const launched: OpenInEditorOptions[] = []
			await renderForEditor({ findExecutable: () => null, launched })
			const frame = await waitForFrameContaining("no editor found")
			expect(frame).toContain("no editor found · set $EDITOR or install vim or nano")
			expect(launched).toHaveLength(0)
		}))

	test("E with $EDITOR set uses it and its Success Notice has no fallback hint", () =>
		withoutEditorVars(async () => {
			process.env.EDITOR = "true"
			const launched: OpenInEditorOptions[] = []
			const looked: string[] = []
			await renderForEditor({
				findExecutable: (name) => {
					looked.push(name)
					return `/usr/bin/${name}`
				},
				launched,
			})
			const frame = await waitForFrameContaining("opened in true")
			expect(frame).toContain("opened in true")
			expect(launched).toHaveLength(1)
			expect(launched[0]!.editor).toEqual({ cmd: "true", args: [], source: "EDITOR" })
			expect(looked).toEqual([])
			expect(frame).not.toContain("set $EDITOR to choose your editor")
		}))

	test("E with $EDITOR set to no command names the variable instead of 'no editor found'", () =>
		withoutEditorVars(async () => {
			process.env.EDITOR = '""'
			const launched: OpenInEditorOptions[] = []
			await renderForEditor({ findExecutable: (name) => `/usr/bin/${name}`, launched })
			const frame = await waitForFrameContaining("$EDITOR has no command in it")
			expect(frame).toContain("$EDITOR has no command in it")
			expect(frame).not.toContain("no editor found")
			expect(launched).toHaveLength(0)
		}))

	test("E with a $EDITOR program that doesn't exist names it and the variable", () =>
		withoutEditorVars(async () => {
			process.env.EDITOR = "vimm"
			const launched: OpenInEditorOptions[] = []
			await renderForEditor({
				findExecutable: () => null,
				launched,
				result: { ok: false, reason: "not-found", detail: "ENOENT" },
			})
			expect(await waitForFrameContaining('$EDITOR "vimm" not found')).toContain('$EDITOR "vimm" not found')
		}))

	test("E whose $VISUAL editor exits non-zero names the program and the variable", () =>
		withoutEditorVars(async () => {
			process.env.VISUAL = "vim"
			const launched: OpenInEditorOptions[] = []
			await renderForEditor({
				findExecutable: () => null,
				launched,
				result: { ok: false, reason: "non-zero", detail: "1" },
			})
			expect(await waitForFrameContaining("vim (from $VISUAL) exited 1")).toContain("vim (from $VISUAL) exited 1")
		}))

	test("E whose fallback editor exits non-zero says it was the fallback", () =>
		withoutEditorVars(async () => {
			const launched: OpenInEditorOptions[] = []
			await renderForEditor({
				findExecutable: (name) => (name === "vim" ? "/usr/bin/vim" : null),
				launched,
				result: { ok: false, reason: "non-zero", detail: "1" },
			})
			const frame = await waitForFrameContaining("vim (fallback) exited 1")
			expect(frame).toContain("vim (fallback) exited 1")
			expect(frame).not.toContain("set $EDITOR to choose your editor")
		}))
})

describe("Browser — footer", () => {
	test("keeps the typed query live while applying the filter after debounce", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["alpha.md", "beta.md"])}
					readFile={makeReader({ "alpha.md": "a", "beta.md": "b" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("z")
		})
		await stepFrame(setup!.renderOnce)
		const immediate = setup!.captureCharFrame()
		expect(immediate).toContain("z")
		expect(immediate).not.toContain("No files match: z")

		await act(async () => {
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await waitForFrameContaining("No files match: z")
	})

	test("ctrl+\\ clears the applied filter immediately", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["alpha.md", "beta.md"])}
					readFile={makeReader({ "alpha.md": "a", "beta.md": "b" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("z")
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await waitForFrameContaining("No files match: z")

		await act(async () => {
			setup!.mockInput.pressKey("\\", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const cleared = setup!.captureCharFrame()
		expect(cleared).not.toContain("No files match: z")
		expect(cleared).toContain("")
		expect(cleared).not.toContain("z")
	})

	test("renders only essential footer hints when sidebar is focused", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		const frame = setup!.captureCharFrame()
		expect(footerText()).toBe("? help  q quit")
		// Other actions stay discoverable through the command palette, not the footer.
		expect(frame).not.toContain("↵ open")
		expect(frame).not.toContain("[ prev")
		expect(frame).not.toContain("] next")
		expect(frame).not.toContain("w wrap")
		expect(frame).not.toContain("N ")
		expect(frame).not.toMatch(/\bN\b/)
	})

	test("N with no editor at all shows an Error Notice even with no selected file", async () => {
		const prevEditor = process.env.EDITOR
		const prevVisual = process.env.VISUAL
		delete process.env.EDITOR
		delete process.env.VISUAL
		try {
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={makeFiles([])}
						readFile={makeReader({})}
						onQuit={() => {}}
						findExecutable={() => null}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)

			await act(async () => {
				setup!.mockInput.pressKey("n", { shift: true })
			})
			await stepFrame(setup!.renderOnce)

			const frame = setup!.captureCharFrame()
			expect(frame).toContain("no editor found · set $EDITOR or install vim or nano")
			expect(frame).not.toContain("New file")
		} finally {
			if (prevEditor === undefined) delete process.env.EDITOR
			else process.env.EDITOR = prevEditor
			if (prevVisual === undefined) delete process.env.VISUAL
			else process.env.VISUAL = prevVisual
		}
	})

	test("N opens its prompt when only a fallback editor is installed", async () => {
		const prevEditor = process.env.EDITOR
		const prevVisual = process.env.VISUAL
		delete process.env.EDITOR
		delete process.env.VISUAL
		try {
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={makeFiles([])}
						readFile={makeReader({})}
						onQuit={() => {}}
						findExecutable={(name) => (name === "vi" ? "/usr/bin/vi" : null)}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)

			await act(async () => {
				setup!.mockInput.pressKey("n", { shift: true })
			})
			await stepFrame(setup!.renderOnce)

			const frame = setup!.captureCharFrame()
			expect(frame).toContain("New file")
			expect(frame).not.toContain("no editor found")
		} finally {
			if (prevEditor === undefined) delete process.env.EDITOR
			else process.env.EDITOR = prevEditor
			if (prevVisual === undefined) delete process.env.VISUAL
			else process.env.VISUAL = prevVisual
		}
	})

	test("the palette changes file order and reorders the sidebar", async () => {
		const root = makeFiles(["a.md", "z.md", "nested/mid.md"])
		const now = Math.floor(Date.now() / 1000)
		await utimes(join(root, "a.md"), now - 30, now - 30)
		await utimes(join(root, "nested/mid.md"), now - 20, now - 20)
		await utimes(join(root, "z.md"), now - 10, now - 10)

		const sidebarIndexes = (frame: string) => {
			const rows = frame.split("\n").map((line) => line.split("│")[0] ?? line)
			return {
				z: rows.findIndex((line) => line.includes("z.md") && !line.includes("nested")),
				mid: rows.findIndex((line) => line.includes("mid.md nested")),
				a: rows.findIndex((line) => line.includes("a.md") && !line.includes("nested")),
			}
		}

		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					order="recently-modified"
					readFile={makeReader({})}
					onQuit={() => {}}
					disableNoticeAutoClear
				/>,
				VIEWPORT,
			)
		})

		await waitForFrame((candidate) => {
			const { z, mid, a } = sidebarIndexes(candidate)
			return z >= 0 && mid > z && a > mid
		})

		await runPaletteCommand("toggle file order")
		const treeFrame = await waitForFrame((candidate) => {
			const { a, z, mid } = sidebarIndexes(candidate)
			// Tree: root files before nested paths, then path order → a, z, nested/mid.
			return candidate.includes("order: tree") && a >= 0 && z > a && mid > z
		})
		expect(treeFrame).toContain("order: tree")

		await runPaletteCommand("toggle file order")
		const recentFrame = await waitForFrame((candidate) => {
			const { z, mid, a } = sidebarIndexes(candidate)
			return candidate.includes("order: recently-modified") && z >= 0 && mid > z && a > mid
		})
		expect(recentFrame).toContain("order: recently-modified")
	})

	test.each([
		["no warning", null],
		["a scan warning", "scan incomplete: skipped 1 directory: locked"],
		["scan progress", "indexing… 1"],
	])("every header and footer cell shares its row's background with %s", async (_, status) => {
		for (const width of [120, 80, 34, 12]) {
			await destroyTestRenderer(setup)
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={makeFiles(["a.md"])}
						readFile={makeReader({ "a.md": "x" })}
						discoveryStatus={status}
						disableNoticeAutoClear
						onQuit={() => {}}
					/>,
					{ width, height: 24 },
				)
			})
			await stepFrame(setup!.renderOnce)
			const panel = colors.background.raised.base.toString()
			expect(rowBackgrounds(setup!.captureSpans(), 0)).toEqual([panel])
			expect(rowBackgrounds(setup!.captureSpans(), 23)).toEqual([panel])

			// A Notice uses the same row.
			await act(async () => {
				setup!.mockInput.pressKey("l", { shift: true })
			})
			await stepFrame(setup!.renderOnce)
			const tonedPanel = colors.background.raised.base.toString()
			expect(tonedPanel).not.toBe(panel)
			expect(rowBackgrounds(setup!.captureSpans(), 0)).toEqual([tonedPanel])
			expect(rowBackgrounds(setup!.captureSpans(), 23)).toEqual([tonedPanel])
			Object.assign(colors, initialColors)
		}
	})

	test("footer promises `?` and `q` only where they work", async () => {
		await act(async () => {
			setup = await renderBrowserFast(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
			)
		})
		await stepFrame(setup!.renderOnce)
		expect(footerText()).toBe("? help  q quit")

		for (const open of ["?", "R"]) {
			await act(async () => {
				if (open === "R") setup!.mockInput.pressKey("r", { shift: true })
				else setup!.mockInput.pressKey(open)
			})
			await stepFrame(setup!.renderOnce)
			expect(footerText()).toBe("")
			await act(async () => {
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			expect(footerText()).toBe("? help  q quit")
		}
	})

	test("clamps enabled wrap width to the visible reader pane", async () => {
		const content =
			"This is a very long line with words that should wrap visibly within the pane if wrapping is constrained to available width."
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": content })}
					initialWrap
					wrapWidth={80}
					startupFocus="reader"
					onQuit={() => {}}
				/>,
				{ width: 50, height: 10 },
			)
		})
		const frame = await waitForFrameContaining("wrap visibly")
		// Regression guard: with an unclamped 80-col markdown node and scrollX=false,
		// the middle of this sentence is clipped off-screen instead of wrapping.
		expect(frame).toContain("wrap visibly")
		expect(frame).toContain("within the pane")
	})

	test("keeps the fixed footer hints when focus moves to the reader", async () => {
		// Reader navigation/actions remain available through the keymap and palette,
		// but the footer no longer switches into a contextual hint list.
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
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

		const frame = setup!.captureCharFrame()
		expect(footerText()).toBe("? help  q quit")
		expect(frame).not.toContain("[ prev")
		expect(frame).not.toContain("] next")
		expect(frame).not.toContain("↵ open")
	})

	test("does not surface reader-only footer hints in a single-file reader", async () => {
		// The fixed footer should stay compact even in reader focus; sibling-specific
		// commands are still gated by #115 in the keymap/palette.
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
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

		const frame = setup!.captureCharFrame()
		expect(footerText()).toBe("? help  q quit")
		expect(frame).not.toContain("esc back")
		expect(frame).not.toContain("[ prev")
		expect(frame).not.toContain("] next")
	})

	test("an Info Notice replaces hints after a theme cycle", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("q quit")

		await act(async () => {
			setup!.mockInput.pressKey("t")
		})
		await stepFrame(setup!.renderOnce)

		const frame = setup!.captureCharFrame()
		expect(frame).toContain("theme:")
		expect(frame).not.toContain("q quit")
	})
})

describe("Browser — theme cycling", () => {
	// t / T cycle through themeDefinitions; shift+L toggles tone.
	// We assert on colors.background and colors.border because they are
	// reliably distinct across most themes. We pick adjacent theme pairs
	// that are known to differ in at least one of those tokens.

	// Find two adjacent themes where resolved dark backgrounds differ so tests are stable.
	const startIdx = (() => {
		for (let i = 0; i < themeDefinitions.length; i++) {
			const a = themeDefinitions[i]
			const b = themeDefinitions[(i + 1) % themeDefinitions.length]
			if (a && b) {
				const bgA = resolveThemeDocument(a.document, "dark").background.base.toString()
				const bgB = resolveThemeDocument(b.document, "dark").background.base.toString()
				if (bgA !== bgB) return i
			}
		}
		return 0
	})()
	const startTheme = themeDefinitions[startIdx]!

	// Seed helper: initialise colors singleton AND atom state to a known theme.
	const seedTheme = (id: string, tone: "dark" | "light" = "dark") => {
		const def = themeDefinitions.find((d) => d.id === id)!
		setActiveTheme(def, tone)
		return [[themeAtom, { id, tone }]] as Iterable<readonly [any, any]>
	}

	test("t advances to the next theme (colors.background changes)", async () => {
		const iv = seedTheme(startTheme.id)
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
				iv,
			)
		})
		await stepFrame(setup!.renderOnce)

		const before = colors.background.base.toString()
		await act(async () => {
			setup!.mockInput.pressKey("t")
		})
		await stepFrame(setup!.renderOnce)

		expect(colors.background.base.toString()).not.toBe(before)
	})

	test("T steps backward (t then T returns to original)", async () => {
		const iv = seedTheme(startTheme.id)
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
				iv,
			)
		})
		await stepFrame(setup!.renderOnce)

		const start = colors.background.base.toString()

		// advance one step
		await act(async () => {
			setup!.mockInput.pressKey("t")
		})
		await stepFrame(setup!.renderOnce)
		expect(colors.background.base.toString()).not.toBe(start)

		// step back — should return to start
		await act(async () => {
			setup!.mockInput.pressKey("t", { shift: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(colors.background.base.toString()).toBe(start)
	})

	test("t wraps around — pressing t themeDefinitions.length times returns to start", async () => {
		const iv = seedTheme(startTheme.id)
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
				iv,
			)
		})
		await stepFrame(setup!.renderOnce)

		const start = colors.background.base.toString()

		for (let i = 0; i < themeDefinitions.length; i++) {
			await act(async () => {
				setup!.mockInput.pressKey("t")
			})
			await stepFrame(setup!.renderOnce)
		}

		expect(colors.background.base.toString()).toBe(start)
	})

	test("shift+L toggles tone (colors.background changes)", async () => {
		// Use the first theme that has a distinct light background to avoid false negatives.
		const toneTheme = themeDefinitions.find((d) => {
			const dark = resolveThemeDocument(d.document, "dark").background.base
			const light = resolveThemeDocument(d.document, "light").background.base
			return !dark.equals(light)
		})!
		const iv = seedTheme(toneTheme.id, "dark")
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
				iv,
			)
		})
		await stepFrame(setup!.renderOnce)

		const darkBg = colors.background.base.toString()
		await act(async () => {
			setup!.mockInput.pressKey("l", { shift: true })
		})
		await stepFrame(setup!.renderOnce)
		const lightBg = colors.background.base.toString()
		expect(lightBg).not.toBe(darkBg)

		// toggle back — should return to original dark background
		await act(async () => {
			setup!.mockInput.pressKey("l", { shift: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(colors.background.base.toString()).toBe(darkBg)
	})
})

// These tests pin down the current behaviour of the sidebar's virtualization
// math (scroll-clamp, visible window, selection-follows-scroll). They exist as
// a safety net for upcoming changes that perturb sidebarBodyHeight — most
// notably moving the filter input into the sidebar, which reserves one row
// above the file list and shrinks the body by one cell.
describe("Browser — sidebar virtualization", () => {
	// Viewport chosen to force a visible window strictly smaller than the
	// file list: height 11 → sidebarBodyHeight = 11 - 1 (footer) - 1 (header)
	// - 2 (pane borders) - 1 (filter row) = 6 rows. With 20 files, scrolling
	// is mandatory to see the tail.
	//
	// Width is wide enough (≥ SIDEBAR_MIN + DIVIDER + READER_MIN = 69) that
	// the inline two-pane layout is used; the drawer fallback at narrower
	// widths is exercised elsewhere.
	const TIGHT_VIEWPORT = { width: 90, height: 11 }
	// Filter-clamp test needs the Header to verify which file the reader
	// loaded after Esc. Body = 20 - 1 - 1 - 2 - 1 = 15 rows, still smaller
	// than 20 files so scrolling stays relevant.
	const TALL_VIEWPORT = { width: 90, height: 20 }
	const twentyPaths = Array.from({ length: 20 }, (_, i) => `f${String(i).padStart(2, "0")}.md`)
	const TWENTY_FILES = makeFiles(twentyPaths, true)
	const TWENTY_READER = makeReader(Object.fromEntries(twentyPaths.map((path) => [path, path])))

	test("initial frame shows only the first window of files", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={TWENTY_FILES} readFile={TWENTY_READER} onQuit={() => {}} />,
				TIGHT_VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("f00.md")
		expect(frame).toContain("f05.md")
		// Beyond the 6-row body, files are scrolled out.
		expect(frame).not.toContain("f06.md")
		expect(frame).not.toContain("f19.md")
	})

	test("shift+G scrolls to the bottom; last file visible, first not", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={TWENTY_FILES} readFile={TWENTY_READER} onQuit={() => {}} />,
				TIGHT_VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("g", { shift: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = sidebarText(setup!.captureCharFrame())
		expect(frame).toContain("f19.md")
		expect(frame).toContain("f14.md")
		// First files have scrolled off.
		expect(frame).not.toContain("f00.md")
		expect(frame).not.toContain("f13.md")
	})

	test("hiding and reopening preserves the retained bottom window", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={TWENTY_FILES} readFile={TWENTY_READER} onQuit={() => {}} />,
				TIGHT_VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("g", { shift: true })
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("k")
			setup!.mockInput.pressKey("k")
			setup!.mockInput.pressKey("k")
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("s")
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("s")
		})
		await stepFrame(setup!.renderOnce)

		const frame = setup!.captureCharFrame()
		expect(frame).toContain("f14.md")
		expect(frame).toContain("f19.md")
		expect(frame).not.toContain("f13.md")
	})

	test("shift+G then g returns to the top window", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={TWENTY_FILES} readFile={TWENTY_READER} onQuit={() => {}} />,
				TIGHT_VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("g", { shift: true })
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("g")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		const sidebar = frame
			.split("\n")
			.map((line) => line.split("│")[0] ?? line)
			.join("\n")
		expect(sidebar).toContain("f00.md")
		expect(sidebar).toContain("f05.md")
		expect(sidebar).not.toContain("f06.md")
		expect(sidebar).not.toContain("f19.md")
	})

	test("j past the bottom of the visible window scrolls one row at a time", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={TWENTY_FILES} readFile={TWENTY_READER} onQuit={() => {}} />,
				TIGHT_VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		// Press j 6 times: selectedIndex goes 0→6. Window was [0..5]; now must
		// shift down to keep index 6 in view → window becomes [1..6].
		await act(async () => {
			for (let i = 0; i < 6; i++) setup!.mockInput.pressKey("j")
		})
		await stepFrame(setup!.renderOnce)
		const frame = sidebarText(setup!.captureCharFrame())
		expect(frame).toContain("f06.md")
		expect(frame).toContain("f01.md")
		// The original top row has scrolled off.
		expect(frame).not.toContain("f00.md")
	})

	test("filter that shrinks the list past selectedIndex clamps without crashing", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={TWENTY_FILES} readFile={TWENTY_READER} onQuit={() => {}} />,
				TALL_VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		// Scroll to the bottom so selectedIndex is far past the post-filter length.
		await act(async () => {
			setup!.mockInput.pressKey("g", { shift: true })
		})
		await stepFrame(setup!.renderOnce)

		// Open filter and type a query that matches a single file early in the
		// list. selectedIndex was 19; displayedFiles.length collapses to 1.
		// The clamp effect must keep selection valid.
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("f")
			setup!.mockInput.pressKey("0")
			setup!.mockInput.pressKey("3")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		const sidebar = frame
			.split("\n")
			.map((line) => line.split("│")[0] ?? line)
			.join("\n")
		// Filtered list shows only f03.md.
		expect(sidebar).toContain("f03.md")
		expect(sidebar).not.toContain("f19.md")
		// On Esc the cursor should return to f03 (the highlighted match), not
		// f19, because closeFilter translates by path, not by numeric index.
		await act(async () => {
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "f03.md")).toBe(true)
	})

	test("user-driven selection is preserved when the filtered list expands", async () => {
		const reader = makeReader({ "readme-1.md": "1", "readme-2.md": "2", "readme-extra.md": "3" })
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["readme-1.md", "readme-2.md", "readme-extra.md"])}
					readFile={reader}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("r")
			setup!.mockInput.pressKey("e")
			setup!.mockInput.pressKey("a")
			setup!.mockInput.pressKey("d")
			setup!.mockInput.pressKey("m")
			setup!.mockInput.pressKey("e")
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await waitForFrameContaining("readme-1.md")
		expect(setup!.captureCharFrame()).toContain("readme-extra.md")

		await act(async () => {
			setup!.mockInput.pressArrow("down")
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "readme-2.md")).toBe(true)
	})
})

describe("Browser — sidebar filter row", () => {
	test("idle state shows 'type / to filter' placeholder when no query is set", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={makeReader({ "a.md": "x", "b.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Placeholder visible, modal is not open (no cursor).
		expect(frame).toContain("> type / to filter")
		expect(frame).toContain("type / to filter")
	})

	test("filter row is suppressed on an empty vault (no 'type / to filter')", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles([])}
					rootLabel="root"
					readFile={makeReader({})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("No markdown files in")
		expect(frame).toContain('"root"')
		expect(frame).not.toContain("> type / to filter")
	})

	test("editing state shows the live query with a cursor", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["README.md", "notes.md"])}
					readFile={makeReader({ "README.md": "x", "notes.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("r")
			setup!.mockInput.pressKey("e")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("> re")
		// Placeholder gone while editing.
		expect(frame).not.toContain("> type / to filter")
	})

	test("applied state persists query after Return; no cursor visible", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["README.md", "docs/intro.md", "notes.md"])}
					readFile={makeReader({
						"README.md": "x",
						"docs/intro.md": "y",
						"notes.md": "z",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("n")
			setup!.mockInput.pressKey("t")
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		// Open auto-hides the Sidebar; reveal it to inspect the applied row.
		await act(async () => {
			setup!.mockInput.pressKey("h")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Applied: prefix + query (native input unmounted, no caret).
		expect(frame).toContain("> int")
		// Filtered list stays narrowed — non-matching files remain hidden.
		expect(frame).not.toContain("README.md")
		expect(frame).not.toContain("notes.md")
		// Reader still shows the picked file after the Sidebar reveal.
		expect(readerTitleContains(frame, "docs/intro.md")).toBe(true)
	})

	test("re-opening / from applied state re-enters editing with the prior query intact", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["README.md", "docs/intro.md", "notes.md"])}
					readFile={makeReader({
						"README.md": "x",
						"docs/intro.md": "y",
						"notes.md": "z",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("n")
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		// Re-open from applied. Focus is on the reader after commit; `/`
		// auto-opens the filter regardless.
		await act(async () => {
			setup!.mockInput.pressKey("/")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Query carried into editing state with cursor.
		expect(frame).toContain("> int")
	})

	test("initialQuery seeds the applied filter on launch", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["README.md", "docs/intro.md", "notes.md"])}
					initialQuery="intro"
					readFile={makeReader({
						"README.md": "x",
						"docs/intro.md": "y",
						"notes.md": "z",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("> intro")
		expect(frame).not.toContain("README.md")
		expect(frame).not.toContain("notes.md")
		expect(readerTitleContains(frame, "docs/intro.md")).toBe(true)
	})

	test("zero-match sidebar copy names the applied query", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["README.md", "notes.md"])}
					initialQuery="zzz"
					readFile={makeReader({
						"README.md": "x",
						"notes.md": "y",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("No files match")
		expect(frame).toContain('"zzz"')
		expectSidebarMessageCentered(frame, "No files match", '"zzz"')
		expectSidebarBlankLineBetween(frame, "> zzz", "No files match")
		expect(frame).toContain("No files match: zzz")
		expect(frame).not.toContain("README.md")
		expect(frame).not.toContain("notes.md")
	})

	test("zero-match sidebar copy updates when the query changes", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["README.md", "notes.md"])}
					readFile={makeReader({
						"README.md": "x",
						"notes.md": "y",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("r")
		})
		await waitForFrameContaining("README.md")

		await act(async () => {
			setup!.mockInput.pressKey("z")
			setup!.mockInput.pressKey("z")
		})
		await waitForFrameContaining("No files match: rzz")
		const frame = setup!.captureCharFrame()
		expect(frame).not.toContain("No files match r ")
		expect(frame).toContain('"rzz"')
		expectSidebarBlankLineBetween(frame, "> rzz", "No files match")
		expect(frame).toContain("No files match: rzz")
	})

	test("Esc keeps the typed query applied (close-without-revert)", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["README.md", "docs/intro.md", "notes.md"])}
					readFile={makeReader({
						"README.md": "x",
						"docs/intro.md": "y",
						"notes.md": "z",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		// Commit "int" so we have an applied filter.
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("n")
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		// Re-open, type more, then Esc.
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("r")
			setup!.mockInput.pressKey("o")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("> intro")

		await act(async () => {
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		// The committed Open left shown=false, so reveal the Sidebar to inspect the applied query.
		await act(async () => {
			setup!.mockInput.pressKey("h")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Typed query is preserved as the applied filter (no revert). Match
		// with trailing space to avoid colliding with the "docs/intro.md" file
		// row underneath.
		expect(frame).toContain("> intro ")
		// Filtered list still narrowed.
		expect(frame).not.toContain("README.md")
		expect(frame).not.toContain("notes.md")
	})
})

describe("Browser — filter modal", () => {
	test("return opens a post-flush match before the production debounce elapses", async () => {
		const files = makeFiles(["README.md", "docs/intro.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					initialQuery="zzz"
					startupFocus="filter"
					filterDebounceMs={50}
					readFile={makeReader({ "README.md": "readme", "docs/intro.md": "intro" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("No files match")

		await act(async () => {
			setup!.mockInput.pressBackspace()
			setup!.mockInput.pressBackspace()
			setup!.mockInput.pressBackspace()
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("n")
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressKey("r")
			setup!.mockInput.pressKey("o")
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(readerTitleContains(frame, "docs/intro.md")).toBe(true)
		expect(sidebarIsFocused(setup!.captureSpans(), frame)).toBe(false)
		expect(sidebarIsVisible(frame)).toBe(false)
	})

	test("/ opens the filter; typed chars narrow the visible list", async () => {
		const files = makeFiles(["README.md", "docs/intro.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"README.md": "x",
						"docs/intro.md": "y",
						"notes.md": "z",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
		})
		await stepFrame(setup!.renderOnce)
		// Filter input row visible.
		expect(setup!.captureCharFrame()).toContain("> ")

		await act(async () => {
			setup!.mockInput.pressKey("r")
			setup!.mockInput.pressKey("e")
			setup!.mockInput.pressKey("a")
		})
		await stepFrame(setup!.renderOnce)
		let frame = setup!.captureCharFrame()
		expect(frame).toContain("> rea")
		expect(frame).toContain("README.md")
		await act(async () => {
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		frame = await waitForFrameContaining("README.md")
		// Non-matching paths are filtered out.
		expect(frame).not.toContain("notes.md")
		expect(frame).not.toContain("docs/intro.md")
	})

	test("escape closes the filter but keeps the query applied (no-revert)", async () => {
		const files = makeFiles(["README.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x", "notes.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("r")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("> r")

		await act(async () => {
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Query "r" still applied — list stays narrowed.
		expect(frame).toContain("> r ")
		expect(frame).toContain("README.md")
		expect(frame).not.toContain("notes.md")
	})

	test("enter closes the filter and focuses the reader on the match", async () => {
		const files = makeFiles(["README.md", "docs/intro.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"README.md": "x",
						"docs/intro.md": "y",
						"notes.md": "z",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("n")
			setup!.mockInput.pressKey("t")
		})
		await stepFrame(setup!.renderOnce)
		// Typed input is live immediately; applied filter catches up after debounce.
		expect(setup!.captureCharFrame()).toContain("> int")
		await act(async () => {
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		const narrowed = await waitForFrameContaining("intro.md docs")
		// Filter narrowed to the intro match; unrelated rows are gone once applied.
		expect(narrowed).not.toContain("notes.md")

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Reader is now focused on docs/intro.md; filter is closed (query may
		// still show as applied in the sidebar row).
		expect(readerTitleContains(frame, "docs/intro.md")).toBe(true)
	})

	test("backspace removes a query character and re-broadens the list", async () => {
		const files = makeFiles(["README.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x", "notes.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("r")
			setup!.mockInput.pressKey("e")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("> re")
		await act(async () => {
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await waitForFrameContaining("README.md")
		expect(setup!.captureCharFrame()).not.toContain("notes.md")

		await act(async () => {
			setup!.mockInput.pressBackspace()
			setup!.mockInput.pressBackspace()
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		const frame = await waitForFrameContaining("notes.md")
		// Query is empty; both files visible again.
		expect(frame).toContain("README.md")
		expect(frame).toContain("notes.md")
	})

	test("return translates the highlighted match back to its full-list index", async () => {
		// One match for "readme" — docs/readme.md, at full-list index 3.
		// The user does NOT arrow down, so the filtered cursor is at index 0.
		// Without translation, closing the filter would land selectedIndex=0
		// on alpha.md (the file at full-list index 0). With translation, the
		// reader opens docs/readme.md.
		const files = makeFiles(["alpha.md", "beta.md", "gamma.md", "docs/readme.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"alpha.md": "a",
						"beta.md": "b",
						"gamma.md": "g",
						"docs/readme.md": "d",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("r")
			setup!.mockInput.pressKey("e")
			setup!.mockInput.pressKey("a")
			setup!.mockInput.pressKey("d")
			setup!.mockInput.pressKey("m")
			setup!.mockInput.pressKey("e")
		})
		await stepFrame(setup!.renderOnce)
		// Typed query is live immediately; applied narrowing happens after debounce.
		expect(setup!.captureCharFrame()).toContain("> readme")
		await act(async () => {
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		const narrowed = await waitForFrameContaining("readme.md docs")
		// Sanity: filter narrowed to the docs/readme match.
		expect(narrowed).not.toContain("alpha.md")
		expect(narrowed).not.toContain("beta.md")
		expect(narrowed).not.toContain("gamma.md")

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(readerTitleContains(frame, "docs/readme.md")).toBe(true)
		// Specifically not alpha.md (full-list[0]) — the bug case.
		expect(readerTitleContains(frame, "alpha.md")).toBe(false)
	})

	test("escape keeps the cursor on the highlighted match", async () => {
		// With no-revert Esc, the filtered list shape doesn't change on
		// close — selectedIndex stays valid and the cursor stays on the
		// match it was on. Regression guard against any future logic that
		// might mutate selection on close.
		const files = makeFiles(["alpha.md", "beta.md", "gamma.md", "docs/readme.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"alpha.md": "a",
						"beta.md": "b",
						"gamma.md": "g",
						"docs/readme.md": "d",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("r")
			setup!.mockInput.pressKey("e")
			setup!.mockInput.pressKey("a")
			setup!.mockInput.pressKey("d")
			setup!.mockInput.pressKey("m")
			setup!.mockInput.pressKey("e")
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Filter closed; query "readme" still applied so only the match is
		// visible in the sidebar.
		expect(frame).toContain("> readme ")
		expect(frame).not.toContain("alpha.md")
		expect(frame).not.toContain("beta.md")
		expect(frame).not.toContain("gamma.md")
		expect(frame).toContain("docs/readme.md")
		// Reader title reflects docs/readme.md — the file under the cursor
		// when Esc fired.
		expect(readerTitleContains(frame, "docs/readme.md")).toBe(true)
		// Cancel keeps focus in the sidebar when the layout is inline so
		// j/k keeps walking the restored list. Drawer dismissal only
		// applies when the sidebar was up purely because of focus. See
		// DESIGN.md §7.1.
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(true)
	})

	test("up/down arrows navigate the filtered list", async () => {
		// 3 matches for "doc": docs/a.md, docs/b.md, docs/c.md. Down-arrow
		// twice → cursor on filtered[2]; Return opens that file.
		const files = makeFiles(["docs/a.md", "docs/b.md", "docs/c.md", "unrelated.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"docs/a.md": "1",
						"docs/b.md": "2",
						"docs/c.md": "3",
						"unrelated.md": "4",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("d")
			setup!.mockInput.pressKey("o")
			setup!.mockInput.pressKey("c")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("> doc")
		await act(async () => {
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await waitForFrameContaining("a.md docs")
		expect(setup!.captureCharFrame()).not.toContain("unrelated.md")

		await act(async () => {
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		// docs/c.md was filtered[2]; Return must open it, not docs/a.md.
		expect(readerTitleContains(setup!.captureCharFrame(), "docs/c.md")).toBe(true)
	})

	test("up clamps at the top; down clamps at the bottom of the filtered list", async () => {
		const files = makeFiles(["docs/a.md", "docs/b.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "docs/a.md": "1", "docs/b.md": "2" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		// Filter is wide-open (empty query) — exercise plain arrow clamping.
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressArrow("up")
			setup!.mockInput.pressArrow("up")
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		// Still on docs/a.md (clamped at top).
		expect(readerTitleContains(setup!.captureCharFrame(), "docs/a.md")).toBe(true)
	})

	test("/ from reader focus auto-opens the filter and moves focus to the sidebar", async () => {
		const files = makeFiles(["README.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x", "notes.md": "y" })}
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
			setup!.mockInput.pressKey("/")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Filter input is up.
		expect(frame).toContain("> ")
		// Sidebar is focused (the modal needs a home).
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(true)
	})

	test("/ restores a sidebar hidden by Open and focuses the filter", async () => {
		const files = makeFiles(["README.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x", "notes.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		// Open the selected file, which hides the sidebar by default.
		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(false)

		// `/` should bring the sidebar back with the filter open.
		await act(async () => {
			setup!.mockInput.pressKey("/")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("> ")
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(true)
	})

	test("Esc with no typing restores prior sidebar visibility", async () => {
		const files = makeFiles(["README.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x", "notes.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		// Hide → open filter (auto-reveals) → Esc with no input → sidebar hidden again.
		await act(async () => {
			setup!.mockInput.pressKey("s")
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("/")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("> ")

		await act(async () => {
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Restored to hidden.
		expect(sidebarIsVisible(frame)).toBe(false)
	})

	test("Esc after typing keeps the query applied and dismisses the drawer", async () => {
		// Under DESIGN.md §7.1, Esc always returns focus to the reader,
		// which dismisses any drawer-by-focus. The pre-#22 behavior of
		// "leave the sidebar open if the user typed" is gone — the
		// userTyped distinction does not exist anymore. Note: with the
		// no-revert Esc semantics, the typed query stays applied even
		// though the drawer goes away — the next `/` will resume editing
		// it.
		const files = makeFiles(["README.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x", "notes.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		// Hide sidebar (shown=false, focus=reader).
		await act(async () => {
			setup!.mockInput.pressKey("s")
		})
		await stepFrame(setup!.renderOnce)
		// `/` opens the filter as a drawer; type "r".
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("r")
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Filter input gone (no editing cursor); drawer dismissed (shown=false,
		// focus=reader). Query "r" is kept as the applied filter; reopening
		// with `/` would resume editing it.
		expect(frame).not.toContain("> r")
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(false)
	})

	test("backspace at empty query closes the modal (removes the slash)", async () => {
		const files = makeFiles(["README.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x", "notes.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
		})
		await stepFrame(setup!.renderOnce)
		// Sanity: modal is up.
		expect(setup!.captureCharFrame()).toContain("> ")

		await act(async () => {
			setup!.mockInput.pressBackspace()
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Editing cursor gone; idle placeholder back.
		expect(frame).toContain("type / to filter")
		expect(frame).toContain("> type / to filter")
		// Both files still visible (no committed filter).
		expect(frame).toContain("README.md")
		expect(frame).toContain("notes.md")
	})

	test("backspace past empty from applied state closes with the (now empty) query", async () => {
		const files = makeFiles(["README.md", "docs/intro.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"README.md": "x",
						"docs/intro.md": "y",
						"notes.md": "z",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		// Commit an applied filter "> int".
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("n")
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)

		// Re-open and delete all three chars; the fourth backspace closes the
		// modal. With no-revert semantics, the applied query is now empty —
		// the full list comes back.
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressBackspace()
			setup!.mockInput.pressBackspace()
			setup!.mockInput.pressBackspace()
			setup!.mockInput.pressBackspace()
		})
		await stepFrame(setup!.renderOnce)
		// The earlier matched Open left shown=false; reveal the applied empty query.
		await act(async () => {
			setup!.mockInput.pressKey("h")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Editing cursor gone; idle placeholder back.
		expect(frame).toContain("type / to filter")
		expect(frame).toContain("> type / to filter")
		// Filter cleared — full list visible.
		expect(frame).toContain("README.md")
		expect(frame).toContain("notes.md")
	})

	test("return with zero matches closes the filter and keeps focus in the inline sidebar", async () => {
		// On a zero-match list there's nothing to commit, so Return is treated
		// as Esc: closes the modal with the typed query still applied. With
		// the sidebar inline (shown && fits) focus stays in the sidebar so
		// j/k continues to walk the list. The "stranded with no visible
		// files" trade-off is tracked in the linked issue — recovery is
		// Ctrl+U (inside filter) or `/` then backspace.
		const files = makeFiles(["README.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x", "notes.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("z")
			setup!.mockInput.pressKey("z")
			setup!.mockInput.pressKey("z")
		})
		await stepFrame(setup!.renderOnce)
		// Typed input is live immediately; zero-match state appears after debounce.
		expect(setup!.captureCharFrame()).toContain("> zzz")
		await act(async () => {
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await waitForFrameContaining("No files match: zzz")

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Filter closed; zero-match query "zzz" stays applied, so the list
		// remains empty. Sidebar still focused.
		expect(frame).toContain("> zzz ")
		expect(frame).not.toContain("README.md")
		expect(frame).not.toContain("notes.md")
		expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(true)
	})

	test("zero-match empty state explains how to recover from an applied filter", async () => {
		setReaderEmptyStateTipRotationForTests(0)
		const files = makeFiles(["README.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x", "notes.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("z")
			setup!.mockInput.pressKey("z")
			setup!.mockInput.pressKey("z")
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})

		const frame = await waitForFrameContaining("No files match: zzz")

		expect(frame).toContain("No files match: zzz")
		expect(frame).toContain("Press / to reopen the current filter and keep refining it.")
		expect(frame).not.toContain("Press ctrl+\\ to clear the current filter and start over.")
		expect(frame).not.toContain(
			"Use [ and ] to move through files while the current filter stays applied.",
		)
	})

	test("ctrl+\\ inside the filter modal clears the input but stays in filter mode", async () => {
		const files = makeFiles(["README.md", "notes.md", "docs/intro.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"README.md": "x",
						"notes.md": "y",
						"docs/intro.md": "z",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		// Type "int" → list narrows to docs/intro.md.
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("n")
			setup!.mockInput.pressKey("t")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("> int")

		// Ctrl+\ clears the input but does NOT close filter mode.
		await act(async () => {
			setup!.mockInput.pressKey("\\", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Editing cursor still present on an empty query.
		expect(frame).toContain("> ")
		// Full list back.
		expect(frame).toContain("README.md")
		expect(frame).toContain("notes.md")
	})

	test("ctrl+u inside the filter modal does NOT clear (reserved for sidebar/reader page-up)", async () => {
		const files = makeFiles(["README.md", "notes.md", "docs/intro.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"README.md": "x",
						"notes.md": "y",
						"docs/intro.md": "z",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("n")
			setup!.mockInput.pressKey("t")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("> int")

		await act(async () => {
			setup!.mockInput.pressKey("u", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Query unchanged; modal still open. Ctrl+U is swallowed inside the
		// filter input — its sidebar page-up binding doesn't fire either,
		// since the keymap doesn't see keys while filter is open.
		expect(frame).toContain("> int")
	})

	test("ctrl+p opens the command palette while the filter modal is open", async () => {
		const files = makeFiles(["README.md", "notes.md", "docs/intro.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"README.md": "x",
						"notes.md": "y",
						"docs/intro.md": "z",
					})}
					onQuit={() => {}}
				/>,
				{ width: 160, height: 40 },
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("n")
			setup!.mockInput.pressKey("t")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("> int")

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("Commands (ctrl+p)")
		expect(frame).toContain("Navigation")
		expect(frame).not.toContain("> intp")
	})

	test("`?` types into the filter query and does not open the palette", async () => {
		const files = makeFiles(["README.md", "notes.md", "docs/intro.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"README.md": "x",
						"notes.md": "y",
						"docs/intro.md": "z",
					})}
					onQuit={() => {}}
				/>,
				{ width: 160, height: 40 },
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("n")
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressKey("?")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("> int?")
		expect(frame).not.toContain(" Commands ")
	})

	test("closing a palette opened from filter mode returns to the active filter", async () => {
		const files = makeFiles(["README.md", "notes.md", "docs/intro.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"README.md": "x",
						"notes.md": "y",
						"docs/intro.md": "z",
					})}
					onQuit={() => {}}
				/>,
				{ width: 160, height: 40 },
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("n")
			setup!.mockInput.pressKey("t")
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("Commands")

		await act(async () => {
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).not.toContain(" Commands ")
		expect(frame).toContain("> int")
	})

	test("footer shows no shortcuts while the filter is open, because `?` and `q` are typed there", async () => {
		const files = makeFiles(["README.md", "notes.md", "docs/intro.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"README.md": "x",
						"notes.md": "y",
						"docs/intro.md": "z",
					})}
					onQuit={() => {}}
				/>,
				{ width: 160, height: 40 },
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(footerText()).toBe("")
		expect(frame).not.toContain("↵ open")
		expect(frame).not.toContain("t theme")
		expect(frame).not.toContain("shift+o html")
		expect(frame).not.toContain("shift+e edit")
	})

	test("footer shows no shortcuts while the filter has no match", async () => {
		const files = makeFiles(["README.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x", "notes.md": "y" })}
					onQuit={() => {}}
				/>,
				{ width: 160, height: 40 },
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("z")
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await waitForFrameContaining("No files match: z")

		const frame = setup!.captureCharFrame()
		expect(footerText()).toBe("")
		expect(frame).not.toContain("↵ open")
	})

	test("ctrl+\\ from sidebar with an applied filter clears it and reopens the modal", async () => {
		const files = makeFiles(["README.md", "notes.md", "docs/intro.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"README.md": "x",
						"notes.md": "y",
						"docs/intro.md": "z",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		// Commit "int" then close filter mode by hitting Esc (no-revert: query
		// stays applied, sidebar narrowed to docs/intro.md).
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("n")
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		// Sanity: filter is closed and "> int " is applied.
		expect(setup!.captureCharFrame()).toContain("> int ")

		// Ctrl+\ from the sidebar: clear + reopen.
		await act(async () => {
			setup!.mockInput.pressKey("\\", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Editing cursor present on an empty query; full list back.
		expect(frame).toContain("> ")
		expect(frame).toContain("README.md")
		expect(frame).toContain("notes.md")
		expect(frame).toContain("intro.md")
	})

	test("ctrl+\\ from the reader with an applied filter clears, opens, and focuses the sidebar", async () => {
		const files = makeFiles(["README.md", "notes.md", "docs/intro.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"README.md": "x",
						"notes.md": "y",
						"docs/intro.md": "z",
					})}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		// Apply a filter and commit on the match (focus → reader).
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("n")
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressEnter()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)

		// Ctrl+\ from the reader: should move focus to sidebar, clear, open.
		await act(async () => {
			setup!.mockInput.pressKey("\\", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("> ")
		expect(frame).toContain("README.md")
		expect(frame).toContain("notes.md")
	})

	test("ctrl+\\ from idle (no filter applied) opens the filter fresh", async () => {
		const files = makeFiles(["README.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x", "notes.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		// No filter applied (idle).
		expect(setup!.captureCharFrame()).toContain("> type / to filter")

		await act(async () => {
			setup!.mockInput.pressKey("\\", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Editing cursor on empty query — equivalent to pressing `/`.
		expect(frame).toContain("> ")
	})

	test("ctrl+\\ with the command palette open is swallowed (palette stays, no filter open)", async () => {
		const files = makeFiles(["README.md", "notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x", "notes.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		// Open palette.
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("Commands")

		// Ctrl+\ while palette open: should be swallowed by the palette
		// modal (matches its general ctrl-modified-key swallow rule), not
		// tear it down to open the filter.
		await act(async () => {
			setup!.mockInput.pressKey("\\", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Palette still up.
		expect(frame).toContain("Commands")
		// Filter modal is NOT open — sidebar row shows the idle placeholder,
		// not the editing chevron. (Both palette and filter inputs use "> ▏",
		// so check the sidebar row text specifically.)
		expect(frame).toContain("> type / to filter")
	})

	test("footer does not show clear-filter; palette remains the discovery surface", async () => {
		const files = makeFiles(["README.md", "notes.md", "docs/intro.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({
						"README.md": "x",
						"notes.md": "y",
						"docs/intro.md": "z",
					})}
					onQuit={() => {}}
				/>,
				{ width: 160, height: 40 },
			)
		})
		await stepFrame(setup!.renderOnce)
		// Idle (no filter): footer hint absent.
		expect(setup!.captureCharFrame()).not.toContain("ctrl+\\ clear")

		// Apply a filter and close the modal (no-revert Esc keeps it applied).
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("n")
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		// Applied filters no longer add a contextual footer hint.
		expect(setup!.captureCharFrame()).not.toContain("ctrl+\\ clear")

		// Open the palette: the clear-filter command remains discoverable there.
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const paletteFrame = setup!.captureCharFrame()
		expect(paletteFrame).toContain("Clear filter")
		expect(paletteFrame).toContain("ctrl+\\")

		// Close palette: footer returns to the same fixed hint set.
		await act(async () => {
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).not.toContain("ctrl+\\ clear")
	})

	test("printable characters do not fire their normal bindings while filter is open", async () => {
		// `s` would normally toggle the sidebar. While filter is open it must
		// be treated as input.
		const files = makeFiles(["README.md", "scripts/build.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x", "scripts/build.md": "y" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("s")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Sidebar still visible; `s` went into the query.
		expect(frame).toContain("> s")
		expect(frame).toContain("build.md scripts")
		// The filter hasn't applied yet; this test only asserts that `s` was
		// captured as input and did not toggle the sidebar binding.
	})
})

describe("Browser — command palette", () => {
	test("ctrl+p opens the palette and shows the Commands title", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("Commands")
		expect(frame).toContain("Navigation")
		expect(frame).toContain("View")
		// Default-visible command titles from the annotation map are shown.
		expect(frame).toContain("Toggle sidebar")
		expect(frame).toContain("Filter files…")
	})

	test("`?` opens the palette from idle navigation", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("?")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("Commands")
		expect(frame).toContain("Toggle sidebar")
	})

	test("`?` types into the palette query and does not close it", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain(" Commands ")

		await act(async () => {
			setup!.mockInput.pressKey("?")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain(" Commands ")
		expect(frame).toContain("> ?")
	})

	test("palette body accounts for group headers and spacers when sizing", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				// Height must fit every empty-query row (commands + category
				// headers + spacers), including Rename… in the File group.
				{ width: 120, height: 43 },
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("App")
		expect(frame).toContain("Quit")
	})

	test("typing keeps headers only for categories with matching commands", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("Navigation")

		await act(async () => {
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressKey("h")
			setup!.mockInput.pressKey("e")
			setup!.mockInput.pressKey("m")
			setup!.mockInput.pressKey("e")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("Next theme")
		expect(frame).toContain("Appearance")
		expect(frame).not.toContain("Navigation")
	})

	test("Esc closes the palette", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("Commands")

		await act(async () => {
			setup!.mockInput.pressEscape()
			// Escape is `\x1b`, the lead of escape sequences. The parser waits
			// before emitting — see the existing filter tests.
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).not.toContain(" Commands ")
	})

	test("typing narrows the palette list by fuzzy match", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressKey("h")
			setup!.mockInput.pressKey("e")
			setup!.mockInput.pressKey("m")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("Next theme")
		expect(frame).toContain("Appearance")
		// Non-matching commands drop out.
		expect(frame).not.toContain("Quit")
		expect(frame).not.toContain("Toggle sidebar")
	})

	test("Return runs the selected command (quit fires onQuit)", async () => {
		let quitCalls = 0
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x" })}
					onQuit={() => {
						quitCalls++
					}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		// Filter to a single "Quit" match, then Return.
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			setup!.mockInput.pressKey("q")
			setup!.mockInput.pressKey("u")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("t")
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(quitCalls).toBe(1)
	})

	test("Return on Open file applies the sidebar auto-hide policy", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			for (const char of "open file") setup!.mockInput.pressKey(char)
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("Open file")

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(false)
	})

	test("Return runs Copy file contents and copies the selected file's raw contents", async () => {
		const copied: string[] = []
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "# Read me\n\nBody\n" })}
					copyToClipboard={async (text) => {
						copied.push(text)
					}}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			for (const key of "copy file contents") setup!.mockInput.pressKey(key)
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("Copy file contents")

		await act(async () => {
			setup!.mockInput.pressEnter()
			await new Promise<void>((resolve) => setTimeout(resolve, 1))
		})
		await stepFrame(setup!.renderOnce)

		expect(copied).toEqual(["# Read me\n\nBody\n"])
		expect(setup!.captureCharFrame()).toContain("copied README.md")
	})

	test("Copy file contents shows a specific clipboard Error Notice", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "# Read me\n" })}
					copyToClipboard={async () => {
						throw new Error("no clipboard tool found")
					}}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			for (const key of "copy file contents") setup!.mockInput.pressKey(key)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressEnter()
			await new Promise<void>((resolve) => setTimeout(resolve, 1))
		})
		const frame = await waitForFrameContaining("copy failed: no clipboard tool found")
		expect(frame).toContain("copy failed: no clipboard tool found")
	})

	test("Copy file contents shows a specific read Error Notice", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={async () => Promise.reject(new Error("ENOENT"))}
					copyToClipboard={async () => {
						throw new Error("should not reach clipboard")
					}}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			for (const key of "copy file contents") setup!.mockInput.pressKey(key)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressEnter()
			await new Promise<void>((resolve) => setTimeout(resolve, 1))
		})
		const frame = await waitForFrameContaining("copy failed: cannot read README.md")
		expect(frame).toContain("copy failed: cannot read README.md")
	})

	test("Return runs the highlighted grouped command", async () => {
		let quitCalls = 0
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x" })}
					onQuit={() => {
						quitCalls++
					}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("▸ Filter files…")

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)

		const frame = setup!.captureCharFrame()
		expect(quitCalls).toBe(0)
		expect(frame).not.toContain(" Commands ")
		expect(frame).toContain("> ")
	})

	test("filtered grouped selection highlights and runs the selected command", async () => {
		const startIdx = themeDefinitions.findIndex((theme, index) => {
			const previous =
				themeDefinitions[(index - 1 + themeDefinitions.length) % themeDefinitions.length]
			return (
				previous !== undefined &&
				resolveThemeDocument(theme.document, "dark").background.base.toString() !==
					resolveThemeDocument(previous.document, "dark").background.base.toString()
			)
		})
		const index = startIdx >= 0 ? startIdx : 0
		const startTheme = themeDefinitions[index]!
		const previousTheme =
			themeDefinitions[(index - 1 + themeDefinitions.length) % themeDefinitions.length]!
		setActiveTheme(startTheme, "dark")
		const initialValues = [[themeAtom, { id: startTheme.id, tone: "dark" }]] as Iterable<
			readonly [any, any]
		>
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
				initialValues,
			)
		})
		await stepFrame(setup!.renderOnce)
		const before = colors.background.base.toString()

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressKey("h")
			setup!.mockInput.pressKey("e")
			setup!.mockInput.pressKey("m")
			setup!.mockInput.pressKey("e")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("Appearance")

		await act(async () => {
			setup!.mockInput.pressArrow("down")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("▸ Previous theme")

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(colors.background.base.toString()).not.toBe(before)
		expect(colors.background.base.toString()).toBe(
			resolveThemeDocument(previousTheme.document, "dark").background.base.toString(),
		)
	})

	test("rapid Down then Return runs the highlighted command, not the previous command", async () => {
		const startIdx = themeDefinitions.findIndex((theme, index) => {
			const previous =
				themeDefinitions[(index - 1 + themeDefinitions.length) % themeDefinitions.length]
			return (
				previous !== undefined &&
				resolveThemeDocument(theme.document, "dark").background.base.toString() !==
					resolveThemeDocument(previous.document, "dark").background.base.toString()
			)
		})
		const index = startIdx >= 0 ? startIdx : 0
		const startTheme = themeDefinitions[index]!
		const previousTheme =
			themeDefinitions[(index - 1 + themeDefinitions.length) % themeDefinitions.length]!
		setActiveTheme(startTheme, "dark")
		const initialValues = [[themeAtom, { id: startTheme.id, tone: "dark" }]] as Iterable<
			readonly [any, any]
		>
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
				initialValues,
			)
		})
		await stepFrame(setup!.renderOnce)

		// These keys can arrive in one React batch in a real terminal. Palette
		// navigation must update the command index synchronously before Return
		// reads it, otherwise Return runs the previous row (`Next theme`).
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressKey("h")
			setup!.mockInput.pressKey("e")
			setup!.mockInput.pressKey("m")
			setup!.mockInput.pressKey("e")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("▸ Next theme")

		await act(async () => {
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)

		expect(colors.background.base.toString()).toBe(
			resolveThemeDocument(previousTheme.document, "dark").background.base.toString(),
		)
	})

	test("ctrl+p a second time closes the palette (toggle)", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain(" Commands ")

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).not.toContain(" Commands ")
	})

	test("regression: arrow keys in the palette do NOT scroll the reader", async () => {
		// Bug: opentui's <scrollbox focused> consumes arrow keys *before* React's
		// useKeyboard fires, so palette navigation also scrolled the reader.
		// Fix: the scrollbox unfocuses while the palette is open.
		// This test would fail with `focused={readerActive}` and passes with
		// `focused={readerActive && !paletteOpen}`.
		// Avoid `_` in the marker — markdown italicizes underscore-delimited
		// runs and our scrubber drops them from the rendered cells.
		const longContent = Array.from(
			{ length: 80 },
			(_, i) => `MARKER${String(i).padStart(2, "0")}`,
		).join("\n")
		const files = makeFiles(["doc.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "doc.md": longContent })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await waitForFrameContaining("MARKER00")

		// Move focus to the reader so the scrollbox is "focused" (the
		// preconditioned state that exhibits the bug). Right-arrow from the
		// sidebar moves focus to the reader.
		await act(async () => {
			setup!.mockInput.pressArrow("right")
		})
		await stepFrame(setup!.renderOnce)
		const beforeFrame = setup!.captureCharFrame()
		expect(beforeFrame).toContain("MARKER00")

		// Open the palette and arrow down a bunch.
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
		})
		await stepFrame(setup!.renderOnce)
		const duringFrame = setup!.captureCharFrame()
		// Palette is up.
		expect(duringFrame).toContain(" Commands ")

		// Close palette before asserting on the underlying reader surface; the
		// grouped palette can legitimately cover the top reader line.
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const afterFrame = await waitForFrameContaining("MARKER00")
		expect(afterFrame).not.toContain(" Commands ")
		// Reader has NOT scrolled. With the old `focused={readerActive}` code,
		// MARKER00 would have scrolled out of the visible viewport.
		expect(afterFrame).toContain("MARKER00")
	})

	test("regression: arrow keys with palette open do NOT scroll the reader", async () => {
		// Same root cause as the other palette regression: the scrollbox must
		// unfocus while the palette owns arrow-key handling.
		const longContent = Array.from(
			{ length: 80 },
			(_, i) => `MARKER${String(i).padStart(2, "0")}`,
		).join("\n")
		const files = makeFiles(["doc.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "doc.md": longContent })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await settleBrowser()

		await act(async () => {
			setup!.mockInput.pressArrow("right")
		})
		await stepFrame(setup!.renderOnce)
		expect(await waitForFrameContaining("MARKER00")).toContain("MARKER00")

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain(" Commands ")
		await act(async () => {
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
		})
		await stepFrame(setup!.renderOnce)

		// Close palette before asserting on the underlying reader surface.
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = await waitForFrameContaining("MARKER00")
		expect(frame).not.toContain(" Commands ")
		// Reader did not scroll — first line is still at the top.
		expect(frame).toContain("MARKER00")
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

describe("Browser — updateNotice", () => {
	const TEXT = "update available: 0.5.0 (current 0.4.0)"

	test("renders the update Info Notice in the footer when the prop is set", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
					updateNotice={TEXT}
				/>,
				VIEWPORT,
			)
		})
		await setup!.renderOnce()
		expect(setup!.captureCharFrame()).toContain(TEXT)
	})

	test("a theme Info Notice replaces an active update Info Notice", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
					updateNotice={TEXT}
				/>,
				VIEWPORT,
			)
		})
		await setup!.renderOnce()
		expect(setup!.captureCharFrame()).toContain(TEXT)

		await act(async () => {
			setup!.mockInput.pressKey("t")
		})
		await settleBrowser()
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("theme:")
		// The longer update text is gone; the slot now carries the theme Info Notice.
		expect(frame).not.toContain(TEXT)
	})

	test("after the update Info Notice's display time the hint row returns", async () => {
		// Use a tiny display time via the prop so this test doesn't wait out
		// the production 10s window.
		const displayMs = 30
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
					updateNotice={TEXT}
					updateNoticeDisplayMs={displayMs}
				/>,
				VIEWPORT,
			)
		})
		await setup!.renderOnce()
		expect(setup!.captureCharFrame()).toContain(TEXT)

		const frame = await waitForFrame((f) => !f.includes(TEXT))
		expect(frame).not.toContain(TEXT)
		expect(frame).toContain("q quit")
	})
	test("an update that arrives while another Notice shows waits until that Notice clears", async () => {
		// The probe resolves whenever the network answers, which can be after the user pressed a key.
		let deliverUpdate!: (text: string) => void
		let releaseNotices!: () => void
		const UpdateArrivesLater = () => {
			const [updateNotice, setUpdateNotice] = React.useState<string | null>(null)
			// Notices stay up until released, so a slow machine can't clear the theme Notice early.
			const [holdNotices, setHoldNotices] = React.useState(true)
			deliverUpdate = setUpdateNotice
			releaseNotices = () => setHoldNotices(false)
			return (
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
					watch={false}
					order="tree"
					renderedPathDebounceMs={0}
					disableNoticeAutoClear={holdNotices}
					updateNotice={updateNotice}
				/>
			)
		}
		await act(async () => {
			setup = await renderBrowser(<UpdateArrivesLater />, VIEWPORT)
		})
		await act(async () => {
			setup!.mockInput.pressKey("t")
		})
		expect(await waitForFrameContaining("theme:")).not.toContain(TEXT)

		await act(async () => {
			deliverUpdate(TEXT)
		})
		// A fixed wait only to show the update does not replace the theme Notice.
		await settleBrowser()
		const held = setup!.captureCharFrame()
		expect(held).toContain("theme:")
		expect(held).not.toContain(TEXT)

		// Released, the theme Notice clears on its own timer and the update then shows.
		await act(async () => {
			releaseNotices()
		})
		let frame = held
		for (let i = 0; i < 60 && !frame.includes(TEXT); i++) {
			await settleBrowser()
			frame = setup!.captureCharFrame()
		}
		expect(frame).toContain(TEXT)
		expect(frame).not.toContain("theme:")
	}, 15_000)
})

describe("Browser — discovery policy (DESIGN §6)", () => {
	const renderShell = async (root: string, initialShow: ("hidden" | "gitignored")[]) => {
		await act(async () => {
			setup = await testRender(
				<RegistryProvider>
					<DiscoverShell
						target={root}
						initialQuery=""
						initialShow={initialShow}
						extensions={[]}
						wrapWidth={80}
						initialWrap={false}
						initialAlign="left"
						initialAutoHideSidebar={false}
						startupFocus="sidebar"
						order="tree"
					/>
				</RegistryProvider>,
				VIEWPORT,
			)
		})
	}

	// The absence checks below rely on `sub/kept.md` being the last entry scanned: with
	// tree order, root files come first and `sub/` sorts after `.notes/`, `linked` and
	// `node_modules/`. Keep that true if the fixture changes.
	const makePolicyFixture = (): string => {
		const outside = makeFiles(["outside.md"])
		const root = makeFiles([
			"visible.md",
			".hidden.md",
			".notes/secret.md",
			"node_modules/pkg.md",
			"gitignored.md",
			"sub/kept.md",
			"sub/dropped.md",
		])
		writeFileSync(join(root, ".gitignore"), "gitignored.md\n")
		writeFileSync(join(root, "sub", ".gitignore"), "dropped.md\n")
		initRepo(root)
		symlinkSync(outside, join(root, "linked"), "dir")
		symlinkSync(join(outside, "outside.md"), join(root, "alias.md"))
		return root
	}

	test("skips hidden, gitignored, hard-skipped and symlinked entries by default", async () => {
		await renderShell(makePolicyFixture(), [])
		const frame = await waitForFrame((candidate) => candidate.includes("kept.md"))
		expect(frame).toContain("visible.md")
		expect(frame).toContain("kept.md")
		for (const skipped of [
			".hidden.md",
			"secret.md",
			"pkg.md",
			"gitignored.md",
			"dropped.md",
			"outside.md",
			"alias.md",
		]) {
			expect(frame).not.toContain(skipped)
		}
	})

	test("--show reveals hidden and gitignored files but never hard skips or symlinks", async () => {
		await renderShell(makePolicyFixture(), ["hidden", "gitignored"])
		const frame = await waitForFrame((candidate) => candidate.includes("kept.md"))
		for (const shown of [".hidden.md", "secret.md", "gitignored.md", "dropped.md"]) {
			expect(frame).toContain(shown)
		}
		for (const skipped of ["pkg.md", "outside.md", "alias.md"]) {
			expect(frame).not.toContain(skipped)
		}
	})
})

describe("Browser — discovery toggle (#145)", () => {
	// A small stateful wrapper that mirrors DiscoverShell's role: it owns the
	// `all` flag and switches between two file sets when Browser asks for a
	// toggle. We don't run the real walker here — the unit under test is the
	// Browser's selection-preservation behaviour, not the file stream.
	const VISIBLE = ["readme.md", "docs/intro.md"]
	const WITH_HIDDEN = [".hidden.md", "readme.md", "docs/intro.md"]

	const Wrapper = ({ initialAll = false }: { readonly initialAll?: boolean }) => {
		// Mirrors DiscoverShell's shift+a sugar: the toggle round-trips
		// between "no categories" and "every category". Everywhere else in
		// the system the categories are independent — this collapse only
		// exists because the UI keybind is the one place we treat them
		// as a single thing.
		const [showAll, setShowAll] = React.useState(initialAll)
		const [root] = React.useState(() => makeFiles(initialAll ? WITH_HIDDEN : VISIBLE))
		const hiddenPath = join(root, ".hidden.md")
		if (showAll && !existsSync(hiddenPath)) writeFileSync(hiddenPath, "")
		if (!showAll && existsSync(hiddenPath)) unlinkSync(hiddenPath)
		return (
			<Browser
				root={root}
				watch={false}
				order="tree"
				policy={{
					revision: showAll ? "all" : "visible",
					includeFile: (path) => showAll || !path.split(/[\\/]/).pop()?.startsWith("."),
				}}
				readFile={makeReader(
					Object.fromEntries([...VISIBLE, ...WITH_HIDDEN].map((f) => [f, `# ${f}`])),
				)}
				onQuit={() => {}}
				onToggleAll={() => setShowAll((v) => !v)}
				initialIndex={initialAll ? WITH_HIDDEN.indexOf(".hidden.md") : 0}
			/>
		)
	}

	test("toggle on: a non-hidden selection survives the re-walk", async () => {
		await act(async () => {
			setup = await renderBrowser(<Wrapper />, VIEWPORT)
		})
		await waitForFrame((frame) => readerTitleContains(frame, "readme.md"))

		// Start on readme.md (index 0). Move to docs/intro.md so we have a
		// non-trivial selection to preserve.
		await act(async () => {
			setup!.mockInput.pressKey("j")
		})
		await waitForFrame((frame) => readerTitleContains(frame, "docs/intro.md"))

		await act(async () => {
			setup!.mockInput.pressKey("a", { shift: true })
		})
		const frame = await waitForFrame(
			(candidate) =>
				candidate.includes(".hidden.md") && readerTitleContains(candidate, "docs/intro.md"),
		)
		// Hidden file is now in the sidebar.
		expect(frame).toContain(".hidden.md")
		// Selection sticks on docs/intro.md even though a new entry showed up first.
		expect(readerTitleContains(frame, "docs/intro.md")).toBe(true)
	})

	test("toggle off: selection on a hidden file restores when toggled back on", async () => {
		await act(async () => {
			setup = await renderBrowser(<Wrapper initialAll={true} />, VIEWPORT)
		})
		// .hidden.md is selected initially.
		await waitForFrame((frame) => readerTitleContains(frame, ".hidden.md"))

		// Toggle off: the hidden file disappears from the list. Pending ref
		// stays armed; visible selection falls to the first remaining entry.
		await act(async () => {
			setup!.mockInput.pressKey("a", { shift: true })
		})
		await waitForFrame((frame) => !frame.includes(".hidden.md"))

		// Toggle back on: hidden file returns, pending restores selection.
		await act(async () => {
			setup!.mockInput.pressKey("a", { shift: true })
		})
		const frame = await waitForFrame((candidate) => readerTitleContains(candidate, ".hidden.md"))
		expect(frame).toContain(".hidden.md")
		expect(readerTitleContains(frame, ".hidden.md")).toBe(true)
	})

	test("pressing j after a toggle-off clears pending: original selection is not restored", async () => {
		await act(async () => {
			setup = await renderBrowser(<Wrapper initialAll={true} />, VIEWPORT)
		})
		await waitForFrame((frame) => readerTitleContains(frame, ".hidden.md"))

		// Toggle off (pending = .hidden.md), then user-driven j clears pending.
		await act(async () => {
			setup!.mockInput.pressKey("a", { shift: true })
		})
		await waitForFrame((frame) => !frame.includes(".hidden.md"))
		await act(async () => {
			setup!.mockInput.pressKey("j")
		})
		await settleBrowser()

		// Toggle back on: hidden file is in the list again, but selection
		// should NOT snap back to it — pending was cleared by `j`.
		await act(async () => {
			setup!.mockInput.pressKey("a", { shift: true })
		})
		const frame = await waitForFrame(
			(candidate) =>
				candidate.includes(".hidden.md") && !readerTitleContains(candidate, ".hidden.md"),
		)
		expect(frame).toContain(".hidden.md")
		expect(readerTitleContains(frame, ".hidden.md")).toBe(false)
	})
})

describe("Browser — header", () => {
	test("renders brand mark and version on a tall viewport", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
				{ width: 120, height: 30 },
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		// Brand: ⌂ + " " + "house". Version: "v" + something with digits.
		expect(frame).toContain("⌂ house")
		expect(frame).toMatch(/v\d+\.\d+\.\d+/)
	})

	test("renders the header even on short viewports", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
				{ width: 120, height: 8 },
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("⌂ house")
	})
})

describe("Browser — new file prompt", () => {
	const withEditor = async (run: () => Promise<void>) => {
		const prevEditor = process.env.EDITOR
		const prevVisual = process.env.VISUAL
		process.env.EDITOR = "true"
		process.env.VISUAL = ""
		try {
			await run()
		} finally {
			if (prevEditor === undefined) delete process.env.EDITOR
			else process.env.EDITOR = prevEditor
			if (prevVisual === undefined) delete process.env.VISUAL
			else process.env.VISUAL = prevVisual
		}
	}

	const typeName = (name: string) => {
		for (const ch of name) {
			if (ch === " ") setup!.mockInput.pressKey(" ")
			else if (ch !== ch.toLowerCase()) setup!.mockInput.pressKey(ch.toLowerCase(), { shift: true })
			else setup!.mockInput.pressKey(ch)
		}
	}

	const openPrompt = async () => {
		await act(async () => {
			setup!.mockInput.pressKey("n", { shift: true })
		})
		await stepFrame(setup!.renderOnce)
	}

	const waitUntil = async (pred: () => boolean, label: string) => {
		for (let i = 0; i < 30; i++) {
			if (setup) await frameLanded(setup)
			if (pred()) return
			await act(async () => {
				await new Promise<void>((resolve) => setTimeout(resolve, 40))
			})
			if (setup) await stepFrame(setup.renderOnce)
		}
		throw new Error(`timed out waiting for ${label}\n${setup?.captureCharFrame() ?? ""}`)
	}

	test("prompt shows title, placeholder, and hints", async () => {
		await withEditor(async () => {
			await act(async () => {
				setup = await renderBrowser(
					<Browser root={makeFiles(["a.md"])} readFile={async () => ""} onQuit={() => {}} />,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			const frame = setup!.captureCharFrame()
			expect(frame).toContain("New file")
			expect(frame).toContain("File name")
			expect(frame).toContain("enter create  esc cancel")
		})
	})

	test("accepts and deletes non-BMP Unicode as complete code points", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			const launched: string[] = []
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				setup!.mockInput.pressKey("😀")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("😀")

			await act(async () => {
				setup!.mockInput.pressBackspace()
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("name required")
			expect(setup!.captureCharFrame()).not.toContain("�")

			await act(async () => {
				setup!.mockInput.pressKey("😀")
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => existsSync(join(root, "😀.md")), "Unicode file")
			await waitUntil(() => launched[0] === join(root, "😀.md"), "Unicode editor path")
		})
	})

	test("prompt swallows quit, palette, and movement keys while typing", async () => {
		await withEditor(async () => {
			let quit = 0
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={makeFiles(["a.md", "b.md"])}
						readFile={async () => ""}
						onQuit={() => {
							quit += 1
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			expect(readerTitleContains(setup!.captureCharFrame(), "a.md")).toBe(true)
			await openPrompt()
			await act(async () => {
				setup!.mockInput.pressKey("q")
				setup!.mockInput.pressKey("?")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("q?")
			await act(async () => {
				setup!.mockInput.pressKey("c", { ctrl: true })
				setup!.mockInput.pressKey("p", { ctrl: true })
				setup!.mockInput.pressArrow("down")
			})
			await stepFrame(setup!.renderOnce)
			const frame = setup!.captureCharFrame()
			expect(frame).toContain("q?")
			expect(frame).toContain("enter create  esc cancel")
			expect(frame).not.toContain(" Commands ")
			expect(quit).toBe(0)
			expect(readerTitleContains(frame, "a.md")).toBe(true)
			expect(readerTitleContains(frame, "b.md")).toBe(false)
		})
	})

	test("Esc closes, restores prior focus, and leaves query and selection unchanged", async () => {
		await withEditor(async () => {
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={makeFiles(["alpha.md", "beta.md"])}
						readFile={async () => ""}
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
			expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(false)
			expect(readerTitleContains(setup!.captureCharFrame(), "alpha.md")).toBe(true)

			await openPrompt()
			expect(setup!.captureCharFrame()).toContain("New file")
			await act(async () => {
				typeName("zzz")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("zzz")
			expect(setup!.captureCharFrame()).not.toContain("zzz.md")

			await act(async () => {
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			const frame = setup!.captureCharFrame()
			expect(frame).not.toContain("enter create  esc cancel")
			expect(readerTitleContains(frame, "alpha.md")).toBe(true)
			expect(sidebarIsFocused(setup!.captureSpans(), frame)).toBe(false)
		})
	})

	test("Enter on empty or whitespace stays open with name required", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			await act(async () => {
				setup = await renderBrowser(
					<Browser root={root} readFile={async () => ""} onQuit={() => {}} />,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("name required")
			expect(setup!.captureCharFrame()).toContain("enter create  esc cancel")
			expect(existsSync(join(root, ".md"))).toBe(false)

			await act(async () => {
				typeName("   ")
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("name required")
		})
	})

	test("path and hidden names stay in the prompt with errors", async () => {
		await withEditor(async () => {
			await act(async () => {
				setup = await renderBrowser(
					<Browser root={makeFiles(["a.md"])} readFile={async () => ""} onQuit={() => {}} />,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("notes/foo")
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain(
				"name must be a single file in the discovery root",
			)
			expect(setup!.captureCharFrame()).toContain("enter create  esc cancel")

			await act(async () => {
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName(".notes")
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("hidden names aren't supported yet")
			expect(setup!.captureCharFrame()).toContain("enter create  esc cancel")
		})
	})

	test("live extension warnings appear as they type", async () => {
		await withEditor(async () => {
			await act(async () => {
				setup = await renderBrowser(
					<Browser root={makeFiles(["a.md"])} readFile={async () => ""} onQuit={() => {}} />,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()

			await act(async () => {
				typeName("foo.txt")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("will be created as foo.txt.md")
			expect(setup!.captureCharFrame()).toContain("foo.txt")

			await act(async () => {
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo.MD")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("extension will be saved as .md")

			await act(async () => {
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo.md")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).not.toContain("extension will be saved as .md")
			expect(setup!.captureCharFrame()).not.toContain("will be created as")

			await act(async () => {
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo.")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("will be created as foo..md")
		})
	})

	test("existing file or directory reports already exists and is not truncated", async () => {
		await withEditor(async () => {
			const root = makeFiles(["keep.md"])
			writeFileSync(join(root, "keep.md"), "do not touch")
			mkdirSync(join(root, "folder.md"))
			await act(async () => {
				setup = await renderBrowser(
					<Browser root={root} readFile={async () => ""} onQuit={() => {}} />,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("keep")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("already exists")
			await act(async () => {
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("already exists")
			expect(setup!.captureCharFrame()).toContain("enter create  esc cancel")
			expect(await Bun.file(join(root, "keep.md")).text()).toBe("do not touch")

			await act(async () => {
				for (let i = 0; i < 4; i++) setup!.mockInput.pressBackspace()
				typeName("folder")
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("already exists")
		})
	})

	test("creates foo.md, selects it, and opens it in the editor", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			const launched: string[] = []
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						disableNoticeAutoClear
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo")
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => existsSync(join(root, "foo.md")), "foo.md on disk")
			expect((await stat(join(root, "foo.md"))).size).toBe(0)
			await waitUntil(() => launched[0] === join(root, "foo.md"), "editor path")
			expect(launched).toEqual([join(root, "foo.md")])
			await waitUntil(
				() => readerTitleContains(setup!.captureCharFrame(), "foo.md"),
				"selected foo.md",
			)
			await waitUntil(
				() => setup!.captureCharFrame().includes("opened in true"),
				"editor Success Notice",
			)
		})
	})

	test("foo.md does not double-append; foo.MD and foo.txt resolve as specified", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			const launched: string[] = []
			const launchEditor = async (options: { filePath?: string }) => {
				if (options.filePath) launched.push(options.filePath)
				return { ok: true as const, exitCode: 0 }
			}
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						launchEditor={launchEditor}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo.md")
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => existsSync(join(root, "foo.md")), "foo.md")
			await waitUntil(() => launched.length === 1, "editor for foo.md")
			expect(existsSync(join(root, "foo.md.md"))).toBe(false)

			await openPrompt()
			await act(async () => {
				typeName("bar.MD")
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => existsSync(join(root, "bar.md")), "bar.md from bar.MD")
			await waitUntil(() => launched.length === 2, "editor for bar.md")

			await openPrompt()
			await act(async () => {
				typeName("baz.txt")
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => existsSync(join(root, "baz.txt.md")), "baz.txt.md")
			await waitUntil(() => launched.length === 3, "editor for baz.txt.md")
			expect(launched).toEqual([
				join(root, "foo.md"),
				join(root, "bar.md"),
				join(root, "baz.txt.md"),
			])
		})
	})

	test("a hiding filter warns, then becomes the basename after create", async () => {
		await withEditor(async () => {
			const root = makeFiles(["readme.md"])
			const launched: string[] = []
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await act(async () => {
				setup!.mockInput.pressKey("/")
				typeName("readme")
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("notes")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("filter will change to notes.md")
			await act(async () => {
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => existsSync(join(root, "notes.md")), "notes.md")
			await waitUntil(() => launched.length === 1, "editor launched")
			// The file exists before house updates the filter and the title.
			await waitUntil(() => {
				const frame = setup!.captureCharFrame()
				return frame.includes("> notes.md") && readerTitleContains(frame, "notes.md")
			}, "the filter and title to follow the new file")
			const frame = setup!.captureCharFrame()
			expect(frame).toContain("> notes.md")
			expect(readerTitleContains(frame, "notes.md")).toBe(true)
		})
	})

	test("a query that already matches is left unchanged", async () => {
		await withEditor(async () => {
			const root = makeFiles(["food.md"])
			const launched: string[] = []
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await act(async () => {
				setup!.mockInput.pressKey("/")
				typeName("foo")
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("food-two")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).not.toContain("filter will change")
			await act(async () => {
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => launched.length === 1, "editor launched")
			expect(setup!.captureCharFrame()).toContain("> foo")
			expect(setup!.captureCharFrame()).not.toContain("> food-two.md")
		})
	})

	test("membership timeout keeps the file and does not edit", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			writeFileSync(join(root, ".gitignore"), "ghost.md\n")
			initRepo(root)
			const launched: string[] = []
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						disableNoticeAutoClear
						newFileMembershipTimeoutMs={120}
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("ghost")
				setup!.mockInput.pressEnter()
			})
			await waitUntil(
				() => setup!.captureCharFrame().includes("created ghost.md, but it isn't in the file list"),
				"timeout Error Notice",
			)
			expect(existsSync(join(root, "ghost.md"))).toBe(true)
			expect(launched).toEqual([])
		})
	})

	test("typing during create does not change the submitted name", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			const launched: string[] = []
			const gate = deferred<void>()
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						createEmptyFile={async (path) => {
							await gate.promise
							return createEmptyFileExclusive(path)
						}}
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo")
				setup!.mockInput.pressEnter()
				typeName("x")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("foo")
			expect(setup!.captureCharFrame()).not.toContain("foox")
			await act(async () => {
				gate.resolve()
			})
			await waitUntil(() => existsSync(join(root, "foo.md")), "foo.md")
			expect(existsSync(join(root, "foox.md"))).toBe(false)
			await waitUntil(() => launched.length === 1, "editor launched")
		})
	})

	test("Esc during create keeps the file and reports it on the footer", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			const launched: string[] = []
			const gate = deferred<void>()
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						disableNoticeAutoClear
						createEmptyFile={async (path) => {
							await gate.promise
							return createEmptyFileExclusive(path)
						}}
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo")
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			await act(async () => {
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).not.toContain("enter create  esc cancel")
			await act(async () => {
				gate.resolve()
			})
			await waitUntil(() => existsSync(join(root, "foo.md")), "foo.md")
			await waitUntil(
				() => setup!.captureCharFrame().includes("created foo.md"),
				"created Success Notice",
			)
			expect(setup!.captureCharFrame()).not.toContain("isn't in the file list")
			expect(launched).toEqual([])
		})
	})

	test("Esc during a create that then fails reports an Error Notice", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			const gate = deferred<void>()
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						disableNoticeAutoClear
						createEmptyFile={async () => {
							await gate.promise
							return { ok: false, reason: "io", message: "EACCES: permission denied" }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo")
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			await act(async () => {
				setup!.mockInput.pressEscape()
			})
			await waitUntil(
				() => !setup!.captureCharFrame().includes("enter create  esc cancel"),
				"prompt closed",
			)
			await act(async () => {
				gate.resolve()
			})
			await waitUntil(
				() => setup!.captureCharFrame().includes("create failed: EACCES: permission denied"),
				"create failed Error Notice",
			)
		})
	})

	test("moving selection during membership wait does not launch the editor", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md", "b.md"])
			writeFileSync(join(root, ".gitignore"), "ghost.md\n")
			initRepo(root)
			const launched: string[] = []
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						disableNoticeAutoClear
						newFileMembershipTimeoutMs={400}
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("ghost")
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => existsSync(join(root, "ghost.md")), "ghost.md")
			await waitUntil(() => {
				const frame = setup!.captureCharFrame()
				return (
					!frame.includes("enter create  esc cancel") &&
					frame.includes("a.md") &&
					frame.includes("b.md")
				)
			}, "prompt closed and files visible")
			await act(async () => {
				setup!.mockInput.pressKey("j")
			})
			await stepFrame(setup!.renderOnce)
			expect(readerTitleContains(setup!.captureCharFrame(), "b.md")).toBe(true)
			await act(async () => {
				await new Promise<void>((resolve) => setTimeout(resolve, 450))
			})
			await stepFrame(setup!.renderOnce)
			expect(launched).toEqual([])
			const frame = setup!.captureCharFrame()
			expect(frame).not.toContain("isn't in the file list")
			expect(frame).toContain("created ghost.md")
		})
	})

	test("palette lists New file…", async () => {
		await withEditor(async () => {
			await act(async () => {
				setup = await renderBrowser(
					<Browser root={makeFiles(["a.md"])} readFile={async () => ""} onQuit={() => {}} />,
					{ width: 120, height: 40 },
				)
			})
			await stepFrame(setup!.renderOnce)
			await act(async () => {
				setup!.mockInput.pressKey("p", { ctrl: true })
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("New file…")
		})
	})
})

describe("Browser — rename prompt", () => {
	const typeName = (name: string) => {
		for (const ch of name) {
			if (ch === " ") setup!.mockInput.pressKey(" ")
			else if (ch !== ch.toLowerCase()) setup!.mockInput.pressKey(ch.toLowerCase(), { shift: true })
			else setup!.mockInput.pressKey(ch)
		}
	}

	const clearInput = (count: number) => {
		for (let i = 0; i < count; i++) setup!.mockInput.pressBackspace()
	}

	const openRename = async () => {
		await act(async () => {
			setup!.mockInput.pressKey("r", { shift: true })
		})
		await stepFrame(setup!.renderOnce)
	}

	const waitUntil = async (pred: () => boolean, label: string) => {
		for (let i = 0; i < 30; i++) {
			if (setup) await frameLanded(setup)
			if (pred()) return
			await act(async () => {
				await new Promise<void>((resolve) => setTimeout(resolve, 40))
			})
			if (setup) await stepFrame(setup.renderOnce)
		}
		throw new Error(`timed out waiting for ${label}\n${setup?.captureCharFrame() ?? ""}`)
	}

	test("prompt shows title, context, prefilled basename, and hints", async () => {
		const root = makeFiles(["notes/foo.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={root} readFile={async () => ""} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("Rename")
		expect(frame).toContain("notes/foo.md")
		expect(frame).toContain("foo.md")
		expect(frame).toContain("enter rename  esc cancel")

		await act(async () => {
			clearInput(6)
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("File name")
	})

	test("Esc closes and leaves query and selection unchanged", async () => {
		const root = makeFiles(["alpha.md", "beta.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={root} readFile={async () => ""} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "alpha.md")).toBe(true)
		await openRename()
		await act(async () => {
			clearInput(8)
			typeName("zzz")
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).not.toContain("enter rename  esc cancel")
		expect(readerTitleContains(frame, "alpha.md")).toBe(true)
		expect(existsSync(join(root, "alpha.md"))).toBe(true)
		expect(existsSync(join(root, "zzz.md"))).toBe(false)
	})

	test("Enter on identical basename closes as a no-op", async () => {
		const root = makeFiles(["same.md"])
		writeFileSync(join(root, "same.md"), "keep")
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={root} readFile={async () => ""} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).not.toContain("enter rename  esc cancel")
		expect(await Bun.file(join(root, "same.md")).text()).toBe("keep")
	})

	test("path-shaped and hidden names stay open with errors", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={makeFiles(["a.md"])} readFile={async () => ""} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			clearInput(4)
			typeName("notes/foo")
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("name must be a single file name")
		expect(setup!.captureCharFrame()).toContain("enter rename  esc cancel")

		await act(async () => {
			clearInput(9)
			typeName(".hidden")
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("hidden names aren't supported yet")
	})

	test("renames a nested file in place and selects the new path", async () => {
		const root = makeFiles(["notes/foo.md"])
		writeFileSync(join(root, "notes/foo.md"), "body")
		const launched: string[] = []
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={async () => ""}
					onQuit={() => {}}
					disableNoticeAutoClear
					launchEditor={async (options) => {
						if (options.filePath) launched.push(options.filePath)
						return { ok: true, exitCode: 0 }
					}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			clearInput(6)
			typeName("bar")
			setup!.mockInput.pressEnter()
		})
		await waitUntil(() => existsSync(join(root, "notes/bar.md")), "notes/bar.md")
		expect(existsSync(join(root, "notes/foo.md"))).toBe(false)
		expect(await Bun.file(join(root, "notes/bar.md")).text()).toBe("body")
		await waitUntil(
			() => readerTitleContains(setup!.captureCharFrame(), "notes/bar.md"),
			"selected notes/bar.md",
		)
		expect(launched).toEqual([])
		expect(setup!.captureCharFrame()).toContain("renamed to bar.md")
	})

	test("destination collision stays open with already exists", async () => {
		const root = makeFiles(["a.md", "b.md"])
		writeFileSync(join(root, "a.md"), "A")
		writeFileSync(join(root, "b.md"), "B")
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={root} readFile={async () => ""} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			clearInput(4)
			typeName("b")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("already exists")
		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("already exists")
		expect(setup!.captureCharFrame()).toContain("enter rename  esc cancel")
		expect(await Bun.file(join(root, "a.md")).text()).toBe("A")
		expect(await Bun.file(join(root, "b.md")).text()).toBe("B")
	})

	test("a hiding filter warns, then becomes the new basename after rename", async () => {
		const root = makeFiles(["readme.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={root} readFile={async () => ""} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("/")
			typeName("readme")
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			clearInput(9)
			typeName("notes")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("filter will change to notes.md")
		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await waitUntil(() => existsSync(join(root, "notes.md")), "notes.md")
		// The file moves before house updates the filter and the title.
		await waitUntil(() => {
			const frame = setup!.captureCharFrame()
			return frame.includes("> notes.md") && readerTitleContains(frame, "notes.md")
		}, "the filter and title to follow the rename")
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("> notes.md")
		expect(readerTitleContains(frame, "notes.md")).toBe(true)
	})

	test("membership timeout keeps the rename and reports an Error Notice", async () => {
		const root = makeFiles(["visible.md"])
		writeFileSync(join(root, ".gitignore"), "ghost.md\n")
		initRepo(root)
		writeFileSync(join(root, "visible.md"), "x")
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={async () => ""}
					onQuit={() => {}}
					disableNoticeAutoClear
					newFileMembershipTimeoutMs={120}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			clearInput(10)
			typeName("ghost")
			setup!.mockInput.pressEnter()
		})
		await waitUntil(
			() =>
				setup!.captureCharFrame().includes("renamed to ghost.md, but it isn't in the file list"),
			"timeout Error Notice",
		)
		expect(existsSync(join(root, "ghost.md"))).toBe(true)
		expect(existsSync(join(root, "visible.md"))).toBe(false)
	})

	test("prompt swallows quit, palette, and movement keys while typing", async () => {
		let quit = 0
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={async () => ""}
					onQuit={() => {
						quit += 1
					}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			setup!.mockInput.pressKey("q")
			setup!.mockInput.pressKey("?")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("q?")
		await act(async () => {
			setup!.mockInput.pressKey("c", { ctrl: true })
			setup!.mockInput.pressKey("p", { ctrl: true })
			setup!.mockInput.pressArrow("down")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("q?")
		expect(frame).toContain("enter rename  esc cancel")
		expect(frame).not.toContain(" Commands ")
		expect(quit).toBe(0)
		expect(readerTitleContains(frame, "a.md")).toBe(true)
	})

	test("left/right arrows move the caret inside the name field", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={makeFiles(["ab.md"])} readFile={async () => ""} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			for (let i = 0; i < 5; i++) setup!.mockInput.pressArrow("left")
			setup!.mockInput.pressKey("x")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("xab.md")
	})

	test("renaming retargets HTML preview when it serves the Action Target", async () => {
		const root = makeFiles(["a.md", "other.md"])
		writeFileSync(join(root, "a.md"), "A")
		const source = join(root, "a.md")
		const dest = join(root, "renamed.md")
		const setTargets: string[] = []
		let current = source
		const preview = {
			url: "http://localhost:0",
			setTarget: (path: string) => {
				setTargets.push(path)
				current = path
			},
			currentTarget: () => current,
			stop: async () => {},
		}
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={async () => ""}
					onQuit={() => {}}
					initialPreviewServer={preview}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			clearInput(4)
			typeName("renamed")
			setup!.mockInput.pressEnter()
		})
		await waitUntil(() => existsSync(dest), "renamed.md")
		// The file moves before house retargets the preview.
		await waitUntil(() => setTargets.length > 0, "the preview to retarget")
		expect(setTargets).toEqual([dest])
	})

	test("renaming leaves HTML preview alone when it serves another file", async () => {
		const root = makeFiles(["a.md", "other.md"])
		writeFileSync(join(root, "a.md"), "A")
		const setTargets: string[] = []
		const other = join(root, "other.md")
		const preview = {
			url: "http://localhost:0",
			setTarget: (path: string) => setTargets.push(path),
			currentTarget: () => other,
			stop: async () => {},
		}
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={async () => ""}
					onQuit={() => {}}
					initialPreviewServer={preview}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			clearInput(4)
			typeName("renamed")
			setup!.mockInput.pressEnter()
		})
		await waitUntil(() => existsSync(join(root, "renamed.md")), "renamed.md")
		expect(setTargets).toEqual([])
	})

	test("renaming while the preview server loads starts it on the new name", async () => {
		const root = makeFiles(["a.md", "other.md"])
		writeFileSync(join(root, "a.md"), "A")
		const dest = join(root, "renamed.md")
		const gate = deferred<void>()
		const { preview, load } = fakePreviewLoader("http://localhost:4", gate.promise)
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={async () => ""}
					onQuit={() => {}}
					loadPreviewServer={load}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await pressServeWithoutLauncher(() =>
			waitForCondition(() => preview.loads === 1, "the server load"),
		)
		await openRename()
		await act(async () => {
			clearInput(4)
			typeName("renamed")
			setup!.mockInput.pressEnter()
		})
		const renamedFrame = await waitForFrame((frame) => readerTitleContains(frame, "renamed.md"))
		expect(readerTitleContains(renamedFrame, "renamed.md")).toBe(true)
		await withoutBrowserLauncher(async () => {
			gate.resolve()
			await waitForCondition(() => preview.started.length === 1, "the server start")
		})
		expect(preview.started).toEqual([dest])
	})

	test("a rename that finishes after its prompt was dismissed still moves the loading preview", async () => {
		const root = makeFiles(["a.md", "other.md"])
		const source = join(root, "a.md")
		const dest = join(root, "renamed.md")
		const gate = deferred<void>()
		const { preview, load } = fakePreviewLoader("http://localhost:6", gate.promise)
		const renameRequested = deferred<void>()
		const rename = deferred<void>()
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={async () => ""}
					onQuit={() => {}}
					disableNoticeAutoClear
					renameFile={async () => {
						renameRequested.resolve()
						await rename.promise
						return { ok: true, from: source, to: dest }
					}}
					loadPreviewServer={load}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await pressServeWithoutLauncher(() =>
			waitForCondition(() => preview.loads === 1, "the server load"),
		)
		await openRename()
		await act(async () => {
			clearInput(4)
			typeName("renamed")
			setup!.mockInput.pressEnter()
		})
		await act(async () => {
			await renameRequested.promise
		})
		await act(async () => {
			setup!.mockInput.pressEscape()
		})
		await waitForCondition(
			() => !setup!.captureCharFrame().includes("esc cancel"),
			"the rename prompt to close",
		)
		await act(async () => {
			rename.resolve()
		})
		const frame = await waitForFrameContaining("renamed to renamed.md")
		expect(frame).toContain("renamed to renamed.md")
		await withoutBrowserLauncher(async () => {
			gate.resolve()
			await waitForCondition(() => preview.started.length === 1, "the server start")
		})
		expect(preview.started).toEqual([dest])
	})

	test("palette lists Rename… when a file is selected", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={makeFiles(["a.md"])} readFile={async () => ""} onQuit={() => {}} />,
				{ width: 120, height: 40 },
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("Rename…")
	})
})
