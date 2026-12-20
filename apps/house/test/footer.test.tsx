import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import type { RGBA } from "@opentui/core"
import { testRender } from "@opentui/react/test-utils"
import { act, type ComponentProps } from "react"
import { Footer } from "../src/Footer.tsx"
import type { KeyBinding } from "../src/keymap/keymap.ts"
import type { NoticeKind } from "../src/notice.ts"
import { colors } from "../src/theme/colors.ts"
import { frameLanded } from "../../../packages/ui/test/helpers/frame-landed.ts"
import { destroyTestRenderer } from "./helpers/opentui-test-cleanup.ts"

beforeAll(() => {
	// @ts-expect-error — globalThis.IS_REACT_ACT_ENVIRONMENT is a React internal
	globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

let setup: Awaited<ReturnType<typeof testRender>> | null = null

afterEach(async () => {
	await destroyTestRenderer(setup)
	setup = null
})

const VIEWPORT = { width: 80, height: 20 }

const stepFrame = async (renderOnce: () => Promise<void>) => {
	await act(async () => {
		await renderOnce()
		await new Promise<void>((resolve) => setTimeout(resolve, 1))
	})
	await frameLanded(setup!)
}

type FooterOverrides = Partial<ComponentProps<typeof Footer<null>>>

const hintBindings: readonly KeyBinding<null>[] = [
	{ id: "help", description: "Help", hint: "help", keys: ["?"], run: () => {} },
	{ id: "quit", description: "Quit", hint: "quit", keys: ["q"], run: () => {} },
]

const renderFooter = async (width: number, props: FooterOverrides = {}): Promise<string> => {
	await destroyTestRenderer(setup)
	await act(async () => {
		setup = await testRender(
			<Footer
				bindings={hintBindings}
				ctx={null}
				width={width}
				discoverySpinnerInitialFrameIndex={0}
				{...props}
			/>,
			{ width, height: 1 },
		)
	})
	await stepFrame(setup!.renderOnce)
	return setup!.captureCharFrame().split("\n")[0]!.trim()
}

const WARNING = "scan incomplete: skipped 1 directory: locked"

describe("Footer", () => {
	test("keeps non-warning discovery statuses textual", async () => {
		expect(await renderFooter(80, { discoveryStatus: "indexing… 1" })).toBe(
			"⠋ indexing… 1 · ? help  q quit",
		)
	})

	test("shows a scan warning as bold text in the warning colour, without its details", async () => {
		expect(await renderFooter(80, { discoveryStatus: WARNING })).toBe("! · ? help  q quit")
		const mark = setup!.captureSpans().lines[0]!.spans.find((span) => span.text.includes("!"))
		expect(mark?.fg.equals(colors.text.feedback.warning.base)).toBe(true)
		expect(mark?.attributes).toBe(1)
	})

	test.each([
		[16, "? help  q quit"],
		[15, "? help"],
		[8, "? help"],
		[7, "?"],
		[3, "?"],
	])("at %i columns the shortcuts are %p", async (width, expected) => {
		expect(await renderFooter(width)).toBe(expected)
	})

	test.each([
		[20, "! · ? help  q quit"],
		[19, "! · ? help"],
		[12, "! · ? help"],
		[11, "? help"],
	])("at %i columns a scan warning gives %p", async (width, expected) => {
		expect(await renderFooter(width, { discoveryStatus: WARNING })).toBe(expected)
	})

	test.each([
		[32, "⠋ indexing… 1 · ? help  q quit"],
		[30, "⠋ indexing… · ? help  q quit"],
		[20, "⠋ · ? help  q quit"],
		[19, "? help  q quit"],
	])("at %i columns scan progress shortens before the shortcuts", async (width, expected) => {
		expect(await renderFooter(width, { discoveryStatus: "indexing… 1" })).toBe(expected)
	})

	test("a long failure leaves room for both shortcuts, whatever its characters' width", async () => {
		for (const character of ["x", "漢"]) {
			const row = await renderFooter(60, {
				discoveryStatus: `scan failed: ${character.repeat(80)}`,
				discoveryFailed: true,
			})
			expect(row).toMatch(/^scan failed: .+… · \? help {2}q quit$/)
		}
	})

	test("shows no shortcuts, and no dangling separator, when they are hidden", async () => {
		expect(await renderFooter(80, { showHints: false })).toBe("")
		expect(await renderFooter(80, { showHints: false, discoveryStatus: WARNING })).toBe("!")
		expect(await renderFooter(80, { showHints: false, discoveryStatus: "indexing… 1" })).toBe(
			"⠋ indexing… 1",
		)
	})

	const noticeColor = async (kind: NoticeKind, text: string): Promise<RGBA | undefined> => {
		const bindings: readonly KeyBinding<{ readonly ok: boolean }>[] = []
		await act(async () => {
			setup = await testRender(
				<Footer
					bindings={bindings}
					ctx={{ ok: true }}
					width={VIEWPORT.width}
					notice={{ kind, text }}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		for (const line of setup!.captureSpans().lines) {
			const span = line.spans.find((s) => s.text.includes(text))
			if (span) return span.fg
		}
		return undefined
	}

	test("an Error Notice uses the theme's error colour", async () => {
		const fg = await noticeColor("error", "copy failed: no clipboard tool found")
		expect(fg?.equals(colors.text.feedback.error.base)).toBe(true)
	})

	test.each(["success", "info"] as const)(
		"a %s Notice uses the theme's colour for it",
		async (kind) => {
			const fg = await noticeColor(kind, "created notes.md")
			expect(fg?.equals(colors.text.feedback[kind].base)).toBe(true)
		},
	)
})
