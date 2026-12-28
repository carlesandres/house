import { describe, expect, test } from "bun:test"
import { act } from "react"
import { testRender } from "@opentui/react/test-utils"
import { RegistryProvider } from "@effect/atom-react"
import { RGBA } from "@opentui/core"
import type { CapturedFrame } from "@opentui/core"
import { Browser } from "../src/Browser.tsx"
import { defaultPreferredWidth, resolveSidebarWidth } from "../src/layout/resolve.ts"
import { DiscoverShell } from "../src/index.tsx"
import { colors } from "../src/theme/colors.ts"
import {
	type BrowserTestSetup,
	VIEWPORT,
	WATCHER_FACTORY_KEY,
	bgAt,
	deferred,
	installFakeWatcher,
	makeFiles,
	makeReader,
	readerTitleContains,
	registerBrowserTestHooks,
	renderBrowser,
	renderBrowserFast,
	runPaletteCommand,
	sidebarIsFocused,
	sidebarIsVisible,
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
