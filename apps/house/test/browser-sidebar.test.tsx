import { describe, expect, test } from "bun:test"
import { existsSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { utimes } from "node:fs/promises"
import { join } from "node:path"
import { act } from "react"
import React from "react"
import { testRender } from "@opentui/react/test-utils"
import { RegistryProvider } from "@effect/atom-react"
import { Browser, resetReaderEmptyStateTipRotationForTests } from "../src/Browser.tsx"
import { DiscoverShell } from "../src/index.tsx"
import {
	type BrowserTestSetup,
	README_FIXTURE,
	VIEWPORT,
	bgAt,
	initRepo,
	makeFiles,
	makeReader,
	readerTitleContains,
	registerBrowserTestHooks,
	renderBrowser,
	settleBrowser,
	sidebarIsFocused,
	sidebarRows,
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

describe("Browser — sidebar", () => {
	test("tree order shows each file under its folder's path, root files first", async () => {
		const files = makeFiles(["README.md", "docs/intro.md", "docs/api.md", "docs/api/ref.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} order="tree" readFile={makeReader({})} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		const expected = ["README.md", "docs", "  api.md", "  intro.md", "docs/api", "  ref.md"]
		const frame = await waitForFrame(
			(candidate) => JSON.stringify(sidebarRows(candidate)) === JSON.stringify(expected),
		)
		expect(sidebarRows(frame)).toEqual(expected)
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

	test("recently-modified order lists newest files first under a day heading", async () => {
		const root = makeFiles(["a.md", "z.md", "nested/mid.md"])
		// In the future, so the files stay under Today even when the test runs at midnight.
		const now = Math.floor(Date.now() / 1000)
		await utimes(join(root, "a.md"), now + 10, now + 10)
		await utimes(join(root, "nested/mid.md"), now + 20, now + 20)
		await utimes(join(root, "z.md"), now + 30, now + 30)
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
		const expected = ["Today", "  z.md", "  mid.md", "  a.md"]
		const frame = await waitForFrame(
			(candidate) => JSON.stringify(sidebarRows(candidate)) === JSON.stringify(expected),
		)
		expect(sidebarRows(frame)).toEqual(expected)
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

/** The inline sidebar's text: each row up to the divider `│`. The reader
 *  body can lag the sidebar by a frame, so row assertions read only this. */
const sidebarText = (frame: string): string =>
	frame
		.split("\n")
		.map((line) => line.split("│")[0] ?? "")
		.join("\n")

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
	test("movement and paging skip headings and keep the selection and its heading in view", async () => {
		const folders = ["one", "two", "three", "four"]
		const root = makeFiles(
			folders.flatMap((folder) => [0, 1, 2, 3, 4].map((n) => `${folder}/${folder}-${n}.md`)),
		)
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={root} order="tree" readFile={makeReader({})} onQuit={() => {}} />,
				// Seven list rows.
				{ width: 120, height: 12 },
			)
		})
		const press = async (key: string, modifiers?: { shift: boolean }) => {
			await act(async () => {
				setup!.mockInput.pressKey(key, modifiers)
			})
		}
		const expectView = async (selected: string, rows: readonly string[]) => {
			const frame = await waitForFrame(
				(candidate) =>
					readerTitleContains(candidate, selected) &&
					JSON.stringify(sidebarRows(candidate)) === JSON.stringify(rows),
			)
			expect(sidebarRows(frame)).toEqual([...rows])
		}
		// Tree order sorts folders by name: four, one, three, two.
		await expectView("four/four-0.md", [
			"four",
			"  four-0.md",
			"  four-1.md",
			"  four-2.md",
			"  four-3.md",
			"  four-4.md",
			"one",
		])
		for (let step = 0; step < 5; step++) await press("j")
		await expectView("one/one-0.md", [
			"  four-0.md",
			"  four-1.md",
			"  four-2.md",
			"  four-3.md",
			"  four-4.md",
			"one",
			"  one-0.md",
		])
		await press("k")
		await expectView("four/four-4.md", [
			"  four-0.md",
			"  four-1.md",
			"  four-2.md",
			"  four-3.md",
			"  four-4.md",
			"one",
			"  one-0.md",
		])
		// A page is eight files, not counting headings: from the fifth file to the thirteenth.
		await press(" ")
		await expectView("three/three-2.md", [
			"  one-2.md",
			"  one-3.md",
			"  one-4.md",
			"three",
			"  three-0.md",
			"  three-1.md",
			"  three-2.md",
		])
		await press("b")
		await expectView("four/four-4.md", [
			"  four-4.md",
			"one",
			"  one-0.md",
			"  one-1.md",
			"  one-2.md",
			"  one-3.md",
			"  one-4.md",
		])
		await press("g", { shift: true })
		await expectView("two/two-4.md", [
			"  three-4.md",
			"two",
			"  two-0.md",
			"  two-1.md",
			"  two-2.md",
			"  two-3.md",
			"  two-4.md",
		])
		await press("g")
		await expectView("four/four-0.md", [
			"four",
			"  four-0.md",
			"  four-1.md",
			"  four-2.md",
			"  four-3.md",
			"  four-4.md",
			"one",
		])
	})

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
		// The list is scrolled to the top: the selected first row sits under the filter and its heading.
		const filterRow = lines.findIndex((line) => line.includes("type / to filter"))
		const firstRow = filterRow + 2
		const nextRow = firstRow + 1
		expect(filterRow).toBeGreaterThan(0)
		expect(lines[filterRow + 1]?.trim()).toBe("Older")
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

	test("initialSelectedPath selects and shows that file, and every file stays listed", async () => {
		const root = makeFiles(["a.md", "readme.md", "docs/readme.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					initialSelectedPath={join(root, "readme.md")}
					readFile={makeReader({ "a.md": "a", "readme.md": "root", "docs/readme.md": "docs" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await settleBrowser()
		// Not the first row in either order: "a.md" or "docs/" comes before it.
		const expected = ["a.md", "readme.md", "docs", "  readme.md"]
		const frame = await waitForFrame(
			(candidate) =>
				readerTitleContains(candidate, "readme.md") &&
				JSON.stringify(sidebarRows(candidate)) === JSON.stringify(expected),
		)
		expect(readerTitleContains(frame, "readme.md")).toBe(true)
		expect(sidebarRows(frame)).toEqual(expected)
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
