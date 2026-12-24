import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { utimes } from "node:fs/promises"
import { join } from "node:path"
import { act } from "react"
import React from "react"
import type { CapturedFrame } from "@opentui/core"
import { Browser } from "../src/Browser.tsx"
import { resolveThemeDocument } from "@opencode/theme/tui"
import { colors, setActiveTheme } from "../src/theme/colors.ts"
import { themeAtom } from "../src/theme/atom.ts"
import { themeDefinitions } from "../src/theme/registry.ts"
import { destroyTestRenderer } from "./helpers/opentui-test-cleanup.ts"
import {
	type BrowserTestSetup,
	VIEWPORT,
	footerText,
	initialColors,
	makeFiles,
	makeReader,
	readerTitleContains,
	registerBrowserTestHooks,
	renderBrowser,
	renderBrowserFast,
	runPaletteCommand,
	settleBrowser,
	sidebarIsFocused,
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

/** Every background colour used in a screen row. */
const rowBackgrounds = (frame: CapturedFrame, row: number): readonly string[] => [
	...new Set(frame.lines[row]!.spans.map((span) => span.bg.toString())),
]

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

	test("o toggles the file order from the sidebar and the reader, keeps the selection and leaves the config file alone", async () => {
		const root = makeFiles(["a.md", "b.md", "c.md"])
		const now = Math.floor(Date.now() / 1000)
		await utimes(join(root, "b.md"), now - 30, now - 30)
		await utimes(join(root, "a.md"), now - 20, now - 20)
		await utimes(join(root, "c.md"), now - 10, now - 10)
		// Sidebar row of each file, skipping the header, which names the selected file.
		const inOrder = (frame: string, ...names: readonly string[]) => {
			const rows = frame.split("\n").map((line, i) => (i === 0 ? "" : (line.split("│")[0] ?? "")))
			const at = names.map((name) => rows.findIndex((line) => line.includes(name)))
			return at.every((row, i) => row > (i === 0 ? 0 : at[i - 1]!))
		}

		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					order="tree"
					readFile={makeReader({})}
					onQuit={() => {}}
					disableNoticeAutoClear
				/>,
				VIEWPORT,
			)
		})
		const start = await waitForFrame(
			(frame) => inOrder(frame, "a.md", "b.md", "c.md") && readerTitleContains(frame, "a.md"),
		)
		expect(inOrder(start, "a.md", "b.md", "c.md")).toBe(true)
		await act(async () => {
			setup!.mockInput.pressKey("j")
		})
		const selected = await waitForFrame((frame) => readerTitleContains(frame, "b.md"))
		expect(readerTitleContains(selected, "b.md")).toBe(true)
		// Theme tests in this file may already have written it.
		const configPath = join(process.env["XDG_CONFIG_HOME"]!, "house", "config.toml")
		const readConfig = () => (existsSync(configPath) ? readFileSync(configPath, "utf8") : null)
		const configBefore = readConfig()

		// From the sidebar: tree (a, b, c) → recently modified (c, a, b).
		await act(async () => {
			setup!.mockInput.pressKey("o")
		})
		const recent = await waitForFrame(
			(frame) =>
				frame.includes("order: recently-modified") && inOrder(frame, "c.md", "a.md", "b.md"),
		)
		expect(inOrder(recent, "c.md", "a.md", "b.md")).toBe(true)
		expect(readerTitleContains(recent, "b.md")).toBe(true)

		// From the reader: back to tree.
		await act(async () => {
			setup!.mockInput.pressTab()
		})
		await waitForCondition(
			() => !sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame()),
			"reader focus",
		)
		await act(async () => {
			setup!.mockInput.pressKey("o")
		})
		const tree = await waitForFrame(
			(frame) => frame.includes("order: tree") && inOrder(frame, "a.md", "b.md", "c.md"),
		)
		expect(inOrder(tree, "a.md", "b.md", "c.md")).toBe(true)
		expect(readerTitleContains(tree, "b.md")).toBe(true)
		expect(readConfig()).toBe(configBefore)
	})

	test("o is typed into the filter instead of switching the file order", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["one.md", "two.md"])}
					readFile={makeReader({})}
					onQuit={() => {}}
					disableNoticeAutoClear
				/>,
				VIEWPORT,
			)
		})
		await waitForFrameContaining("two.md")
		await act(async () => {
			setup!.mockInput.pressKey("/")
			setup!.mockInput.pressKey("o")
		})
		const frame = await waitForFrameContaining("> o")
		expect(frame).toContain("> o")
		expect(frame).not.toContain("order:")
	})

	test("the palette shows o next to the file order command", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={makeFiles(["one.md"])} readFile={makeReader({})} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await waitForFrameContaining("one.md")
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await waitForFrameContaining(" Commands ")
		await act(async () => {
			for (const character of "file order") setup!.mockInput.pressKey(character)
		})
		const frame = await waitForFrameContaining("> file order")
		// The query's own `o`s are typed, not run.
		expect(frame).not.toContain("order:")
		const row = frame.split("\n").find((line) => line.includes("Toggle file order"))
		expect(row).toMatch(/Toggle file order \(recent \/ tree\)\s+o\s/)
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

		// Wait for each press's notice, not a fixed delay per press; the last lands back on the start.
		for (let i = 1; i <= themeDefinitions.length; i++) {
			const notice = `theme: ${themeDefinitions[(startIdx + i) % themeDefinitions.length]!.name}`
			await act(async () => {
				setup!.mockInput.pressKey("t")
				await setup!.renderOnce()
			})
			await waitForCondition(() => footerText() === notice, notice)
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
