import { describe, expect, test } from "bun:test"
import { inlineReferenceLinks } from "../src/markdown/reference-links.ts"

const DEF = "\n\n[ref]: https://example.com/ref\n"

describe("inlineReferenceLinks", () => {
	test("rewrites full, collapsed and shortcut reference links to inline links", () => {
		expect(inlineReferenceLinks(`A [full text][ref], [ref][] and [ref].${DEF}`)).toBe(
			`A [full text](https://example.com/ref), [ref](https://example.com/ref) and [ref](https://example.com/ref).${DEF}`,
		)
	})

	test("matches labels case-insensitively and keeps inline formatting in the text", () => {
		expect(inlineReferenceLinks(`See [**bold** text][REF].${DEF}`)).toBe(
			`See [**bold** text](https://example.com/ref).${DEF}`,
		)
	})

	test("rewrites links inside headings, lists and blockquotes", () => {
		const source = `# Title [h][ref]\n\n- item [l][ref]\n\n> quote [q][ref]${DEF}`
		expect(inlineReferenceLinks(source)).toBe(
			`# Title [h](https://example.com/ref)\n\n- item [l](https://example.com/ref)\n\n> quote [q](https://example.com/ref)${DEF}`,
		)
	})

	test("leaves code, code spans, inline links, autolinks and images alone", () => {
		const source = [
			"`[a][ref]` then [a][ref]",
			"",
			"```",
			"[a][ref]",
			"```",
			"",
			"[inline](https://example.com/inline) <https://example.com/auto> ![img][ref]",
			DEF,
		].join("\n")
		expect(inlineReferenceLinks(source)).toBe(
			source.replace("then [a][ref]", "then [a](https://example.com/ref)"),
		)
	})

	test("leaves undefined labels and destinations that would need escaping", () => {
		const source = "[missing][nope] and [spaced][sp]\n\n[sp]: <https://example.com/a b>\n"
		expect(inlineReferenceLinks(source)).toBe(source)
	})

	test("never rewrites inside an earlier inline link, image or code span", () => {
		expect(
			inlineReferenceLinks("See [foo](https://a.com) and [foo].\n\n[foo]: https://b.com\n"),
		).toBe("See [foo](https://a.com) and [foo](https://b.com).\n\n[foo]: https://b.com\n")
		expect(inlineReferenceLinks(`![x][ref] and [x][ref]${DEF}`)).toBe(
			`![x][ref] and [x](https://example.com/ref)${DEF}`,
		)
		expect(inlineReferenceLinks(`[a](https://e.com/[x][ref]) [x][ref]${DEF}`)).toBe(
			`[a](https://e.com/[x][ref]) [x](https://example.com/ref)${DEF}`,
		)
		expect(inlineReferenceLinks(`[\`x\`][ref] [b][ref] \`x\`${DEF}`)).toBe(
			`[\`x\`](https://example.com/ref) [b](https://example.com/ref) \`x\`${DEF}`,
		)
	})

	test("rewrites links inside table cells", () => {
		expect(inlineReferenceLinks(`| a |\n| - |\n| [t][ref] |${DEF}`)).toBe(
			`| a |\n| - |\n| [t](https://example.com/ref) |${DEF}`,
		)
	})

	test("leaves destinations with backslashes and GFM footnotes alone", () => {
		const backslash = "[t][r]\n\n[r]: https://x.y/a\\\\\n"
		expect(inlineReferenceLinks(backslash)).toBe(backslash)
		const footnote = "Text[^1].\n\n[^1]: Ibid.\n"
		expect(inlineReferenceLinks(footnote)).toBe(footnote)
	})

	test("rewrites links in CRLF documents", () => {
		expect(inlineReferenceLinks("# T\r\n\r\nSee [a][r].\r\n\r\n[r]: https://x.com/r\r\n")).toBe(
			"# T\n\nSee [a](https://x.com/r).\n\n[r]: https://x.com/r\n",
		)
	})

	test("returns documents without definitions unchanged", () => {
		const source = "# Plain\n\n[not a link] and [inline](https://example.com)\n"
		expect(inlineReferenceLinks(source)).toBe(source)
	})
})
