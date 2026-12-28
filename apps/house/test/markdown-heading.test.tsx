/**
 * Heading rendering in the reader.
 *
 * Since OpenTUI 0.9 the `<markdown>` renderer parses natively and, with `conceal` on as the reader
 * sets it, always draws a heading's text without its `#` marker (on 0.6 the marker showed in some
 * terminals). House's look comes from the theme's `markup.heading.*` styles: heading colour, bold,
 * and an underline on level 1.
 */
import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { act, useMemo } from "react"
import {
	parseColor,
	SyntaxStyle,
	TextAttributes,
	type CapturedSpan,
	type ColorInput,
	type RGBA,
} from "@opentui/core"
import { useRenderer } from "@opentui/react"
import { testRender } from "@opentui/react/test-utils"
import { colors, syntaxStyles } from "../src/theme/colors.ts"
import { destroyTestRenderer } from "./helpers/opentui-test-cleanup.ts"

beforeAll(() => {
	// @ts-expect-error — globalThis.IS_REACT_ACT_ENVIRONMENT is a React internal
	globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

let setup: Awaited<ReturnType<typeof testRender>> | null = null

afterEach(() => {
	destroyTestRenderer(setup)
	setup = null
})

const ReaderMarkdown = ({ content }: { readonly content: string }) => {
	const renderer = useRenderer()
	const syntaxStyle = useMemo(
		() => SyntaxStyle.fromStyles(syntaxStyles(), renderer.nativeScene),
		[renderer],
	)
	return (
		<markdown
			content={content}
			syntaxStyle={syntaxStyle}
			fg={colors.markdown.text}
			bg={colors.background.base}
			conceal
			style={{ width: "100%" }}
		/>
	)
}

const spanOf = (text: string): CapturedSpan => {
	const spans = setup!.captureSpans().lines.flatMap((line) => line.spans)
	const span = spans.find((candidate) => candidate.text.trim() === text)
	if (!span) throw new Error(`no span ${JSON.stringify(text)} in:\n${setup!.captureCharFrame()}`)
	return span
}

const rgb = (color: RGBA): string =>
	[color.r, color.g, color.b].map((channel) => Math.round(channel * 255)).join(",")

describe("reader headings", () => {
	test("draw the heading text in the heading style, without the # marker", async () => {
		await act(async () => {
			setup = await testRender(
				<ReaderMarkdown content={"# Title One\n\n## Title Two\n\nbody text\n"} />,
				{ width: 40, height: 10 },
			)
		})
		await setup!.renderer.idle()

		const frame = setup!.captureCharFrame()
		expect(frame).not.toContain("#")
		const heading = rgb(parseColor(syntaxStyles()["markup.heading"]!.fg as ColorInput))
		const one = spanOf("Title One")
		const two = spanOf("Title Two")
		expect(rgb(one.fg)).toBe(heading)
		expect(rgb(two.fg)).toBe(heading)
		expect(one.attributes & TextAttributes.BOLD).toBeTruthy()
		expect(one.attributes & TextAttributes.UNDERLINE).toBeTruthy()
		expect(two.attributes & TextAttributes.BOLD).toBeTruthy()
		expect(two.attributes & TextAttributes.UNDERLINE).toBeFalsy()
		expect(rgb(spanOf("body text").fg)).not.toBe(heading)
	})
})
