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

	test("returns documents without definitions unchanged", () => {
		const source = "# Plain\n\n[not a link] and [inline](https://example.com)\n"
		expect(inlineReferenceLinks(source)).toBe(source)
	})
})
