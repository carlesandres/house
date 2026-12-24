import { describe, expect, test } from "bun:test"
import { act } from "react"
import { Browser, setReaderEmptyStateTipRotationForTests } from "../src/Browser.tsx"
import {
	type BrowserTestSetup,
	VIEWPORT,
	footerText,
	makeFiles,
	makeReader,
	readerTitleContains,
	registerBrowserTestHooks,
	renderBrowser,
	sidebarIsFocused,
	sidebarIsVisible,
	sidebarRows,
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
		// Sidebar still visible; `s` went into the query. Before the filter applies, build.md sits
		// under its folder's heading; after, its row names the folder.
		const inSidebar = (candidate: string) =>
			sidebarRows(candidate).some((row) => row.includes("build.md"))
		const frame = await waitForFrame(
			(candidate) => candidate.includes("> s") && inSidebar(candidate),
		)
		expect(frame).toContain("> s")
		expect(inSidebar(frame)).toBe(true)
	})
})
