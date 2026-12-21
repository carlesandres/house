import { describe, expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { act } from "react"
import React from "react"
import { Browser } from "../src/Browser.tsx"
import { defaultPreferredWidth, resolveSidebarWidth } from "../src/layout/resolve.ts"
import { destroyTestRenderer } from "./helpers/opentui-test-cleanup.ts"
import {
	type BrowserTestSetup,
	installFakeWatcher,
	makeFiles,
	registerBrowserTestHooks,
	renderBrowser,
	stepFrame,
	waitForFrame,
} from "./helpers/browser.ts"

let setup: BrowserTestSetup | null = null
registerBrowserTestHooks(
	() => setup,
	() => {
		setup = null
	},
)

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
