import { afterAll, afterEach, beforeAll } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { act } from "react"
import React from "react"
import { testRender } from "@opentui/react/test-utils"
import { RegistryProvider } from "@effect/atom-react"
import { RGBA } from "@opentui/core"
import type { CapturedFrame } from "@opentui/core"
import { Browser } from "../../src/Browser.tsx"
import { colors } from "../../src/theme/colors.ts"
import { frameLanded } from "../../../../packages/ui/test/helpers/frame-landed.ts"
import { destroyTestRenderer } from "./opentui-test-cleanup.ts"

export type BrowserTestSetup = Awaited<ReturnType<typeof testRender>>

// The calling file's `setup`, which the helpers below read. Set by `registerBrowserTestHooks`.
let currentSetup: () => BrowserTestSetup | null = () => null
const fixtureRoots: string[] = []
const sharedFixtureRoots: string[] = []
export const WATCHER_FACTORY_KEY = "__house_file_navigator_watcher_factory__"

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

export const installFakeWatcher = (): FakeBrowserWatcher => {
	const watcher = new FakeBrowserWatcher()
	;(globalThis as Record<string, unknown>)[WATCHER_FACTORY_KEY] = () => watcher
	return watcher
}

export const deferred = <T,>() => {
	let resolve!: (value: T | PromiseLike<T>) => void
	let reject!: (reason?: unknown) => void
	const promise = new Promise<T>((resolvePromise, rejectPromise) => {
		resolve = resolvePromise
		reject = rejectPromise
	})
	return { promise, reject, resolve }
}

// `colors` is a process-wide singleton and theme tests mutate it.
export let initialColors = { ...colors }

export const VIEWPORT = { width: 120, height: 30 }
// Keep the fixture focused on the fenced install examples. Rendering the full
// repository README makes the headless markdown pipeline slower than the test
// settle window without adding coverage for this navigation regression.
export const README_FIXTURE = [
	"## Install",
	"",
	"```bash",
	"npm install -g @carlesandres/house",
	"bun add -g @carlesandres/house",
	"```",
	"",
].join("\n")

export const makeFiles = (relativePaths: readonly string[], shared = false): string => {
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
export const initRepo = (root: string): void => {
	const result = Bun.spawnSync(["git", "init", "-q"], { cwd: root, stderr: "pipe" })
	if (result.exitCode !== 0) throw new Error(`git init failed: ${result.stderr.toString()}`)
}

export const makeReader =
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

export const yieldMacrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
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
			await currentSetup()?.renderOnce()
		})
	}
	await act(async () => {
		await yieldMacrotask()
		await currentSetup()?.renderOnce()
	})
}

/** Re-render and tick the event loop, in act(). */
export const stepFrame = async (renderOnce: () => Promise<void>) => {
	await drainNavigatorIdle()
	await act(async () => {
		await renderOnce()
		await new Promise<void>((resolve) => setTimeout(resolve, 100))
		await renderOnce()
	})
	await frameLanded(currentSetup()!)
}

/** Wrap a <Browser> element in RegistryProvider so atom hooks resolve.
 *  Pass initialValues to seed atom state (e.g. active theme). */
export const renderBrowser = async (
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

export const renderBrowserFast = (element: React.ReactNode) => {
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

// "Which file is the reader showing?" — assert on the Header chrome row
// (first line) rather than the markdown body. The body goes through
// opentui's <markdown> + <scrollbox> stack, which doesn't render reliably
// on the first frame in the headless renderer (matches the spike's
// FIXME). The Header is plain <text>, rendered immediately.
//
// Header format: "⌂ house · <currentFile>           vX.Y.Z". The middle
// dot before the filename is the unique anchor — sidebar list rows render
// the path without that prefix.
export const readerTitleContains = (frame: string, name: string): boolean => {
	const first = frame.split("\n")[0] ?? ""
	return first.includes(`· ${name}`)
}

/** Bg color at (row, col) in a captured frame. Used for focus assertions:
 *  the sidebar tints to colors.background.base when focused, colors.background.raised.base
 *  otherwise. */
export const bgAt = (frame: CapturedFrame, row: number, col: number): RGBA | null => {
	const line = frame.lines[row]
	if (!line) return null
	let c = 0
	for (const span of line.spans) {
		if (col < c + span.width) return span.bg
		c += span.width
	}
	return null
}

/** True when the sidebar pane is rendered AND focused. Active panes
 *  stay on colors.background.base; inactive ones dim to colors.background.raised.base. We
 *  sample 3 rows from the bottom (past footer + bottom rule, into the
 *  pane area) at col 0 — that cell sits in the sidebar's paddingLeft
 *  and is reliably empty, so its bg reflects the pane bg rather than a
 *  selected-file or filter-row override. When the sidebar is hidden
 *  entirely, that cell belongs to the reader, so we gate on
 *  `sidebarIsVisible` first. */
export const sidebarIsFocused = (frame: CapturedFrame, charFrame: string): boolean => {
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
export const sidebarIsVisible = (frame: string, files?: readonly string[]): boolean => {
	if (frame.includes("│")) return true
	if (!files || files.length < 2) return false
	let hits = 0
	for (const f of files) if (frame.includes(f)) hits++
	return hits >= 2
}

/** The list rows of a wide Browser's Sidebar, below its filter row, without trailing blank rows. */
export const sidebarRows = (frame: string): string[] => {
	const lines = frame.split("\n")
	const top = lines.findIndex((line) => line.includes("┬"))
	const bottom = lines.findIndex((line) => line.includes("┴"))
	const rows = lines
		.slice(top + 2, bottom)
		.map((line) => (line.split("│")[0] ?? "").slice(1).trimEnd())
	while (rows.at(-1) === "") rows.pop()
	return rows
}

export const settleBrowser = async (delay = 120) => {
	await drainNavigatorIdle()
	await act(async () => {
		await new Promise<void>((resolve) => setTimeout(resolve, delay))
		await currentSetup()!.renderer.idle()
		await currentSetup()!.renderOnce()
		await currentSetup()!.renderer.idle()
	})
	await stepFrame(currentSetup()!.renderOnce)
}

export const waitForFrameContaining = async (text: string): Promise<string> => {
	for (let i = 0; i < 10; i++) {
		await settleBrowser()
		const frame = currentSetup()!.captureCharFrame()
		if (frame.includes(text)) return frame
	}
	return currentSetup()!.captureCharFrame()
}

export const waitForFrame = async (predicate: (frame: string) => boolean): Promise<string> => {
	for (let i = 0; i < 10; i++) {
		await settleBrowser()
		const frame = currentSetup()!.captureCharFrame()
		if (predicate(frame)) return frame
	}
	return currentSetup()!.captureCharFrame()
}

export const waitForCondition = async (predicate: () => boolean, label: string): Promise<void> => {
	for (let i = 0; i < 20; i++) {
		await frameLanded(currentSetup()!)
		if (predicate()) return
		await act(async () => {
			await new Promise<void>((resolve) => setTimeout(resolve, 25))
			await currentSetup()!.renderOnce()
		})
	}
	throw new Error(`timed out waiting for ${label}`)
}

/** Open the palette, search for `query` and run the first match. */
export const runPaletteCommand = async (query: string): Promise<void> => {
	await act(async () => {
		currentSetup()!.mockInput.pressKey("p", { ctrl: true })
	})
	await stepFrame(currentSetup()!.renderOnce)
	await act(async () => {
		for (const character of query) currentSetup()!.mockInput.pressKey(character)
	})
	await stepFrame(currentSetup()!.renderOnce)
	await act(async () => {
		currentSetup()!.mockInput.pressEnter()
	})
	await stepFrame(currentSetup()!.renderOnce)
}

export const footerText = (): string =>
	currentSetup()!
		.captureSpans()
		.lines.at(-1)!
		.spans.map((span) => span.text)
		.join("")
		.trim()

export const withoutBrowserLauncher = async <T,>(body: () => Promise<T>): Promise<T> => {
	const savedPath = process.env.PATH
	process.env.PATH = mkdtempSync(join(tmpdir(), "house-no-launcher-"))
	fixtureRoots.push(process.env.PATH)
	try {
		return await body()
	} finally {
		process.env.PATH = savedPath
	}
}

export const pressServeWithoutLauncher = <T,>(settled: () => Promise<T>): Promise<T> =>
	withoutBrowserLauncher(async () => {
		await act(async () => {
			currentSetup()!.mockInput.pressKey("o", { shift: true })
		})
		return settled()
	})

export const fakePreviewLoader = (url: string, gate?: Promise<void>) => {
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

/** Registers the hooks every Browser test file shares. Call it once, at the top level of each
 *  file, with that file's `setup`: a serial `bun test` loads this module only once, so hooks
 *  declared here at the top level would apply to the first file only. */
export const registerBrowserTestHooks = (
	getSetup: () => BrowserTestSetup | null,
	clearSetup: () => void,
): void => {
	currentSetup = getSetup
	initialColors = { ...colors }

	beforeAll(() => {
		// @ts-expect-error — globalThis.IS_REACT_ACT_ENVIRONMENT is a React internal
		globalThis.IS_REACT_ACT_ENVIRONMENT = true
	})

	afterEach(async () => {
		delete (globalThis as Record<string, unknown>)[WATCHER_FACTORY_KEY]
		Object.assign(colors, initialColors)
		navigatorBecameIdle = true
		await destroyTestRenderer(getSetup())
		clearSetup()
		await Promise.all(
			fixtureRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
		)
	})

	afterAll(async () => {
		await Promise.all(
			sharedFixtureRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
		)
	})
}
