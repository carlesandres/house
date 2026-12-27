import { describe, expect, test } from "bun:test"
import { act } from "react"
import { Browser } from "../src/Browser.tsx"
import type { CopyOutcome } from "../src/io/clipboard.ts"
import { colors } from "../src/theme/colors.ts"
import {
	type BrowserTestSetup,
	VIEWPORT,
	footerText,
	makeFiles,
	makeReader,
	registerBrowserTestHooks,
	renderBrowser,
	settleBrowser,
	stepFrame,
	waitForFrameContaining,
} from "./helpers/browser.ts"

let setup: BrowserTestSetup | null = null
registerBrowserTestHooks(
	() => setup,
	() => {
		setup = null
	},
)

const DOCUMENT = "# Copy me\n\nAlpha bravo charlie.\n\nDelta echo.\n"

/** Opens a.md (and b.md, so the sidebar lists two files) with a fake clipboard. */
const open = async (outcome: CopyOutcome = "copied"): Promise<string[]> => {
	const copied: string[] = []
	await act(async () => {
		setup = await renderBrowser(
			<Browser
				root={makeFiles(["a.md", "b.md"])}
				startupFocus="reader"
				disableNoticeAutoClear
				readFile={makeReader({ "a.md": DOCUMENT, "b.md": "# B\n" })}
				copyText={async (text) => {
					copied.push(text)
					return outcome
				}}
				onQuit={() => {}}
			/>,
			VIEWPORT,
		)
	})
	await waitForFrameContaining("Delta echo.")
	return copied
}

/** Column and row of the first cell of `needle` on screen. */
const at = (needle: string, nth = 0): [number, number] => {
	const rows = setup!.captureCharFrame().split("\n")
	let seen = 0
	for (let y = 0; y < rows.length; y++) {
		const x = rows[y]!.indexOf(needle)
		if (x >= 0 && seen++ === nth) return [x, y]
	}
	throw new Error(`not on screen: ${needle}`)
}

const drag = async ([x0, y0]: [number, number], [x1, y1]: [number, number]) => {
	await act(async () => {
		await setup!.mockMouse.drag(x0, y0, x1, y1)
	})
	await settleBrowser()
}

const highlighted = (): string[] =>
	setup!
		.captureSpans()
		.lines.flatMap(({ spans }) =>
			spans.filter((s) => s.bg.equals(colors.background.selection)).map((s) => s.text),
		)

describe("copying text selected with the mouse", () => {
	test("a drag in the reader copies the selected text and keeps the highlight", async () => {
		const copied = await open()
		const [x, y] = at("Alpha")
		await drag([x, y], [x + "Alpha bravo".length - 1, y])

		expect(copied).toEqual(["Alpha bravo"])
		expect(await waitForFrameContaining("copied the selection")).toContain("copied the selection")
		expect(highlighted().join("")).toBe("Alpha bravo")
	})

	test("a drag from the reader into the sidebar copies only the reader's text", async () => {
		const copied = await open()
		await drag(at("Delta"), [1, at("b.md")[1]])

		expect(copied).toHaveLength(1)
		expect(copied[0]).toContain("Alpha bravo charlie.")
		expect(copied[0]).not.toContain("b.md")
		expect(highlighted().join("")).not.toContain("b.md")
	})

	test("a click copies nothing and shows nothing", async () => {
		const copied = await open()
		await act(async () => {
			await setup!.mockMouse.click(...at("Alpha"))
		})
		await settleBrowser()

		expect(copied).toEqual([])
		expect(footerText()).toBe("? help  q quit")
	})

	test("a drag over the sidebar, header, footer or palette highlights and copies nothing", async () => {
		const copied = await open()
		const [x, y] = at("b.md")
		await drag([x, y], [x + 3, y])
		await drag([1, 0], [10, 0])
		await drag(at("? help"), [at("q quit")[0] + 5, VIEWPORT.height - 1])
		expect(highlighted()).toEqual([])
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		// The palette marks its current command with the selection colours too.
		const paletteRow = highlighted()
		const [px, py] = at("Filter files")
		await drag([px, py], [px + 8, py])

		expect(highlighted()).toEqual(paletteRow)
		expect(copied).toEqual([])
		expect(setup!.captureCharFrame()).not.toContain("the selection")
	})

	// tui-kit 0.2.0's Dialog draws its title as selectable text, so this drag copies `Command` and
	// the copy's Notice closes the palette. The kit has to set `selectable={false}` on it; when a kit
	// release does, this starts to fail: make it a plain `test` then.
	test.failing("a drag over the palette's title highlights and copies nothing", async () => {
		const copied = await open()
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const [x, y] = at("Commands")
		await drag([x, y], [x + 6, y])

		expect(copied).toEqual([])
		expect(setup!.captureCharFrame()).toContain("Commands")
	})

	test.each([
		["sent", "asked the terminal to copy the selection"],
		["failed", "copy failed: no clipboard available"],
	] as const)("when the copy is %s, the Notice says %p", async (outcome, notice) => {
		await open(outcome)
		const [x, y] = at("Delta")
		await drag([x, y], [x + 4, y])

		expect(await waitForFrameContaining(notice)).toContain(notice)
	})
})
