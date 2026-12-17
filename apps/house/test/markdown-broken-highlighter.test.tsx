/**
 * What the reader shows when Tree-sitter is broken. Since OpenTUI 0.9.0, `<markdown>` parses
 * Markdown natively and sends only fenced code blocks to Tree-sitter, so a broken Tree-sitter
 * should cost code-block colours and nothing else. House relies on that to start without
 * checking the highlighter first (HOU-300).
 *
 * The broken case uses OpenTUI's real `TreeSitterClient` with a worker that fails to initialize,
 * so the client's own failure path runs. The control case uses `MockTreeSitterClient` with a
 * keyword highlight, to show the code-block assertion can tell highlighted from plain.
 */
import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { act, useMemo } from "react"
import {
	SyntaxStyle,
	TextAttributes,
	TreeSitterClient,
	type CapturedFrame,
	type CapturedSpan,
	type RGBA,
} from "@opentui/core"
import { MockTreeSitterClient } from "@opentui/core/testing"
import { useRenderer } from "@opentui/react"
import { testRender } from "@opentui/react/test-utils"
import { colors } from "../src/theme/colors.ts"
import { destroyTestRenderer } from "./helpers/opentui-test-cleanup.ts"

beforeAll(() => {
	// @ts-expect-error — globalThis.IS_REACT_ACT_ENVIRONMENT is a React internal
	globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

const BROKEN_WORKER = new URL("./fixtures/broken-tree-sitter-worker.ts", import.meta.url).pathname

const DOCUMENT = [
	"# Broken Highlighter Title",
	"",
	"Some **bold words** and `inline code`.",
	"",
	"- first item",
	"- second item",
	"",
	"```typescript",
	"const answer = 42",
	"```",
	"",
].join("\n")

const CODE_LINE = "const answer = 42"

type TreeSitter = TreeSitterClient | MockTreeSitterClient

/** The reader's `<markdown>` as `Browser.tsx` mounts it: house's syntax map, conceal on. */
const Reader = ({ client }: { readonly client: TreeSitter }) => {
	const renderer = useRenderer()
	const syntaxStyle = useMemo(
		() => SyntaxStyle.fromStyles(colors.syntax, renderer.nativeScene),
		[renderer],
	)
	return (
		<markdown
			content={DOCUMENT}
			syntaxStyle={syntaxStyle}
			fg={colors.text}
			bg={colors.background}
			conceal
			treeSitterClient={client as TreeSitterClient}
			style={{ width: "100%" }}
		/>
	)
}

let setup: Awaited<ReturnType<typeof testRender>> | null = null
const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
	await destroyTestRenderer(setup)
	setup = null
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const mount = async (client: TreeSitter) => {
	await act(async () => {
		setup = await testRender(<Reader client={client} />, { width: 60, height: 16 })
	})
	await setup!.renderer.idle()
}

const waitFor = async (predicate: () => boolean, label: string, timeoutMs = 10_000) => {
	const deadline = Date.now() + timeoutMs
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
		await new Promise((resolve) => setTimeout(resolve, 10))
	}
}

const lineSpans = (frame: CapturedFrame, needle: string): readonly CapturedSpan[] => {
	const line = frame.lines.find((candidate) =>
		candidate.spans
			.map((span) => span.text)
			.join("")
			.includes(needle),
	)
	if (!line) throw new Error(`no line contains ${JSON.stringify(needle)}`)
	return line.spans.filter((span) => span.text.trim().length > 0)
}

const spanWith = (frame: CapturedFrame, needle: string): CapturedSpan => {
	const span = lineSpans(frame, needle).find((candidate) => candidate.text.includes(needle))
	if (!span) throw new Error(`no span contains ${JSON.stringify(needle)}`)
	return span
}

const colorKey = (color: RGBA): string => `${color.r},${color.g},${color.b},${color.a}`

/** Distinct foreground colours across the visible text of the code block's line. */
const codeLineColors = (frame: CapturedFrame): ReadonlySet<string> =>
	new Set(lineSpans(frame, CODE_LINE).map((span) => colorKey(span.fg)))

/** A real OpenTUI client whose worker fails to initialize, recording each highlight result. */
const brokenTreeSitter = () => {
	const dataPath = mkdtempSync(join(tmpdir(), "house-broken-tree-sitter-"))
	const client = new TreeSitterClient({ dataPath, workerPath: BROKEN_WORKER })
	const results: { readonly error?: string }[] = []
	const highlightOnce = client.highlightOnce.bind(client)
	client.highlightOnce = async (content, filetype) => {
		const result = await highlightOnce(content, filetype)
		results.push(result)
		return result
	}
	cleanups.push(async () => {
		await client.destroy()
		rmSync(dataPath, { recursive: true, force: true })
	})
	return { client, results }
}

/** Renders the document with a highlighter that works: the mock colours `const` as a keyword. */
const renderHighlighted = async (): Promise<CapturedFrame> => {
	const mock = new MockTreeSitterClient()
	mock.setMockResult({ highlights: [[0, 5, "keyword"]] })
	await mount(mock)
	await waitFor(() => mock.isHighlighting(), "the code block to ask for a highlight")
	mock.resolveAllHighlightOnce()
	await waitFor(
		() => codeLineColors(setup!.captureSpans()).size > 1,
		"the code block to show its highlight",
	)
	return setup!.captureSpans()
}

/** Renders the document with a real client whose worker fails to initialize. */
const renderBroken = async (): Promise<{ frame: CapturedFrame; text: string }> => {
	const { client, results } = brokenTreeSitter()
	await mount(client)
	await waitFor(() => results.length > 0, "the code block's highlight to fail")
	await setup!.renderer.idle()
	// Tree-sitter really failed: the code block's highlight came back with an error.
	expect(results[0]?.error).toBeDefined()
	expect(client.isInitialized()).toBe(false)
	return { frame: setup!.captureSpans(), text: setup!.captureCharFrame() }
}

const unmount = async () => {
	await destroyTestRenderer(setup)
	setup = null
}

const lineText = (line: CapturedFrame["lines"][number]): string =>
	line.spans.map((span) => span.text).join("")

const describeLine = (line: CapturedFrame["lines"][number]) =>
	line.spans.map((span) => ({
		text: span.text,
		fg: colorKey(span.fg),
		bg: colorKey(span.bg),
		attributes: span.attributes,
	}))

describe("reader with a broken Tree-sitter", () => {
	test("renders the document as formatted Markdown", async () => {
		const { frame, text } = await renderBroken()

		// Formatted, not raw: Markdown syntax is concealed and styled.
		expect(text).toContain("Broken Highlighter Title")
		expect(text).not.toContain("# Broken Highlighter Title")
		expect(text).toContain("Some bold words and inline code.")
		expect(text).not.toContain("```")
		expect(spanWith(frame, "Broken Highlighter Title").attributes & TextAttributes.BOLD).toBe(
			TextAttributes.BOLD,
		)
		expect(spanWith(frame, "bold words").attributes & TextAttributes.BOLD).toBe(
			TextAttributes.BOLD,
		)

		// The code block still shows its text, in one plain colour.
		expect(text).toContain(CODE_LINE)
		expect(codeLineColors(frame).size).toBe(1)
	})

	test("only the code block differs from a working highlighter", async () => {
		const broken = (await renderBroken()).frame
		await unmount()
		const highlighted = await renderHighlighted()

		expect(broken.lines.map(lineText)).toEqual(highlighted.lines.map(lineText))
		const codeRow = broken.lines.findIndex((line) => lineText(line).includes(CODE_LINE))
		expect(codeRow).toBeGreaterThanOrEqual(0)
		broken.lines.forEach((line, row) => {
			if (row === codeRow) return
			expect({ row, spans: describeLine(line) }).toEqual({
				row,
				spans: describeLine(highlighted.lines[row]!),
			})
		})
		expect(codeLineColors(broken).size).toBe(1)
		expect(codeLineColors(highlighted).size).toBeGreaterThan(1)
	})
})
