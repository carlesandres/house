/**
 * Draws house's screens and checks that every colour on them is a token of the active theme. The
 * lint rule reads only house's code; this also catches a colour OpenTUI falls back to when house
 * gives none, such as its grey scrollbar and white borders.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { RGBA, type CapturedFrame } from "@opentui/core"
import { testRender } from "@opentui/react/test-utils"
import { RegistryProvider } from "@effect/atom-react"
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { act } from "react"
import { Browser } from "../src/Browser.tsx"
import { StatusPopoverPanel } from "../src/StatusPopover.tsx"
import { themeAtom } from "../src/theme/atom.ts"
import { colors, dialogColors, setActiveTheme } from "../src/theme/colors.ts"
import { getThemeDefinition } from "../src/theme/registry.ts"
import { frameLanded } from "../../../packages/ui/test/helpers/frame-landed.ts"

// Longer than `waitUntil` waits, so that a failure shows the screen.
setDefaultTimeout(30_000)

const DOCUMENT = `---
author: someone
---

# Heading

Text with **strong**, *emphasis*, ~~strike~~, \`code\` and a [link](https://example.com).

- item

1. numbered

> quote

| Left | Right |
| ---- | ----- |
| a    | b     |

---

\`\`\`ts
const answer: number = 42 // comment
\`\`\`

${"more text\n\n".repeat(60)}`

// No token of this theme has the same value as one of OpenTUI's default colours.
const THEME = "nord"
const WIDTH = 100
const HEIGHT = 50

const initialColors = { ...colors }
let setup: Awaited<ReturnType<typeof testRender>> | null = null
let root = ""

beforeEach(() => {
	setActiveTheme(getThemeDefinition(THEME)!, "dark")
	root = mkdtempSync(join(tmpdir(), "house-theme-coverage-"))
	for (const name of ["a.md", "b.md"]) writeFileSync(join(root, name), DOCUMENT)
})

afterEach(async () => {
	await act(async () => setup?.renderer.destroy())
	setup = null
	rmSync(root, { recursive: true, force: true })
	Object.assign(colors, initialColors)
})

/** Every named token, but no raw palette step: those have no meaning to choose them by. */
const themeColors = (): ReadonlySet<string> => {
	const found = new Set<string>()
	const collect = (value: unknown): void => {
		if (value instanceof RGBA) found.add(value.toString())
		else if (typeof value === "object" && value !== null) Object.values(value).forEach(collect)
	}
	for (const { hue: _hue, categorical: _categorical, ...tokens } of [colors, dialogColors()])
		collect(tokens)
	return found
}

interface Region {
	readonly left: number
	readonly right: number
	readonly top: number
	readonly bottom: number
}

/** Cells in `region` drawn in a colour the theme does not have. */
const foreignCells = (frame: CapturedFrame, region: Region): readonly string[] => {
	const allowed = themeColors()
	const foreign = new Set<string>()
	for (let row = region.top; row <= region.bottom; row++) {
		let col = 0
		for (const span of frame.lines[row]!.spans) {
			const visible = col + span.width > region.left && col <= region.right
			col += span.width
			if (!visible) continue
			if (span.bg.a > 0 && !allowed.has(span.bg.toString()))
				foreign.add(`background ${span.bg.toString()} of "${span.text}" in row ${row}`)
			if (span.text.trim() !== "" && !allowed.has(span.fg.toString()))
				foreign.add(`text ${span.fg.toString()} of "${span.text}" in row ${row}`)
		}
	}
	return [...foreign]
}

const waitUntil = async (isReady: (frame: string) => boolean, what: string): Promise<string> => {
	const deadline = Date.now() + 10_000
	let frame = ""
	while (Date.now() < deadline) {
		await act(async () => {
			await new Promise<void>((done) => setTimeout(done, 20))
			await setup!.renderOnce()
		})
		await frameLanded(setup!)
		frame = setup!.captureCharFrame()
		if (isReady(frame)) return frame
	}
	throw new Error(`timed out waiting for ${what} in:\n${frame}`)
}

const waitForText = (text: string): Promise<string> =>
	waitUntil((frame) => frame.includes(text), `"${text}"`)

/**
 * Code is first drawn plain, or in the last tone's colours, and gets the active theme's later. Of
 * the code colours, nord changes only comments and punctuation between tones, so wait for a comment.
 */
const waitForHighlightedCode = (): Promise<string> =>
	waitUntil(
		() =>
			setup!
				.captureSpans()
				.lines.some(({ spans }) =>
					spans.some((s) => s.text.includes("comment") && s.fg.equals(colors.syntax.comment)),
				),
		"highlighted code",
	)

const openBrowser = async (focus: "sidebar" | "reader"): Promise<string> => {
	await act(async () => {
		setup = await testRender(
			<RegistryProvider initialValues={[[themeAtom, { id: THEME, tone: "dark" }]]}>
				<Browser
					root={root}
					watch={false}
					order="tree"
					startupFocus={focus}
					renderedPathDebounceMs={0}
					readFile={() => Promise.resolve(DOCUMENT)}
					copyText={() => Promise.resolve("copied")}
					onQuit={() => {}}
				/>
			</RegistryProvider>,
			{ width: WIDTH, height: HEIGHT, exitOnCtrlC: false },
		)
	})
	return waitForText("numbered")
}

const dividerColumn = (frame: string): number => frame.split("\n")[1]!.indexOf("┬")

describe("every colour on screen is a token of the active theme", () => {
	test("header, sidebar and footer", async () => {
		const divider = dividerColumn(await openBrowser("sidebar"))
		const frame = setup!.captureSpans()
		for (const region of [
			{ left: 0, right: divider, top: 0, bottom: HEIGHT - 1 },
			{ left: 0, right: WIDTH - 1, top: 0, bottom: 1 },
			{ left: 0, right: WIDTH - 1, top: HEIGHT - 2, bottom: HEIGHT - 1 },
		])
			expect(foreignCells(frame, region)).toEqual([])
	})

	test("reader, with a table, a rule, a quote, code and the scrollbar, in both tones", async () => {
		const region = { left: dividerColumn(await openBrowser("reader")), right: WIDTH - 1 }
		const rows = { top: 1, bottom: HEIGHT - 2 }
		await waitForHighlightedCode()
		// The thumb starts at the top, in the column before the pane's padding.
		const scrollbar = () => setup!.captureSpans().lines[3]!.spans.find((s) => s.text.includes("█"))
		expect(foreignCells(setup!.captureSpans(), { ...region, ...rows })).toEqual([])
		expect(String(scrollbar()?.fg)).toBe(String(colors.scrollbar.base))

		const dark = colors.background.base
		await act(async () => setup!.mockInput.pressKey("l", { shift: true }))
		await waitUntil(() => !colors.background.base.equals(dark), "the light tone")
		await waitForHighlightedCode()
		expect(foreignCells(setup!.captureSpans(), { ...region, ...rows })).toEqual([])
		expect(String(scrollbar()?.fg)).toBe(String(colors.scrollbar.base))
	})

	test("text selected with the mouse", async () => {
		const frame = await openBrowser("reader")
		const row = frame.split("\n").findIndex((line) => line.includes("Text with"))
		const col = frame.split("\n")[row]!.indexOf("Text with")
		await act(async () => {
			await setup!.mockMouse.drag(col, row, col + 8, row)
			await setup!.renderOnce()
		})
		await frameLanded(setup!)
		const selected = setup!.captureSpans().lines[row]!.spans.find((s) => s.text.startsWith("Text"))!
		expect(selected.bg.toString()).toBe(colors.background.selection.toString())
		expect(selected.fg.toString()).toBe(colors.text.selection.toString())
	})

	test.each([
		["command palette", "Commands (ctrl+p)"],
		["file name prompt", " New file "],
	] as const)("%s", async (name, title) => {
		await openBrowser("sidebar")
		await act(async () => {
			if (name === "command palette") setup!.mockInput.pressKey("p", { ctrl: true })
			else setup!.mockInput.pressKey("n", { shift: true })
		})
		const lines = (await waitForText(title)).split("\n")
		const top = lines.findIndex((line) => line.includes(title))
		const left = lines[top]!.lastIndexOf("┌", lines[top]!.indexOf(title))
		const right = lines[top]!.indexOf("┐", left)
		const bottom = lines.findIndex((line, i) => i > top && line[left] === "└")
		expect(foreignCells(setup!.captureSpans(), { left, right, top, bottom })).toEqual([])
	})

	test("scan warning popover", async () => {
		await act(async () => {
			setup = await testRender(<StatusPopoverPanel content="scan incomplete" />, {
				width: 40,
				height: 10,
			})
		})
		await waitForText("scan incomplete")
		const all = { left: 0, right: 39, top: 0, bottom: 9 }
		expect(foreignCells(setup!.captureSpans(), all)).toEqual([])
	})
})
