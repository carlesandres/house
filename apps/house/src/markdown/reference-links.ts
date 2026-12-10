/**
 * Rewrites reference-style links (`[text][label]`, `[text][]`, `[text]`) into inline links
 * (`[text](url)`) before the reader hands the body to OpenTUI's `<markdown>`.
 *
 * OpenTUI 0.6.6 highlights paragraphs and headings from the raw source and only links inline
 * `](url)` destinations, so a reference link renders as plain text: no OSC 8 hyperlink and no
 * `(url)` fallback. Inline links get both from OpenTUI. `marked` resolves the references, and
 * this module only swaps each resolved link's source text, so OpenTUI still writes every escape
 * code. Definition lines are left in place.
 */

import { Lexer, walkTokens, type Token, type Tokens, type TokensList } from "marked"

// A destination with whitespace, parentheses or angle brackets would need escaping inside
// `(…)`. Leave those links as they are rather than risk rewriting them wrongly.
const UNSAFE_HREF = /[\s()<>]/

export function inlineReferenceLinks(markdown: string): string {
	// Skip the lexer for the common document that cannot hold a reference definition.
	if (!markdown.includes("]:")) return markdown

	let tokens: TokensList
	try {
		tokens = Lexer.lex(markdown, { gfm: true })
	} catch {
		return markdown
	}
	if (Object.keys(tokens.links).length === 0) return markdown

	let out = ""
	let cursor = 0
	for (const block of tokens) {
		const start = markdown.indexOf(block.raw, cursor)
		if (start === -1 || block.raw.length === 0) continue
		out += markdown.slice(cursor, start) + rewriteBlock(block)
		cursor = start + block.raw.length
	}
	return out + markdown.slice(cursor)
}

function rewriteBlock(block: Token): string {
	let raw = block.raw
	let searchFrom = 0
	walkTokens([block], (token) => {
		// Step over code spans and inline HTML so a link-shaped string inside them, earlier in
		// the block, is not mistaken for the link that follows.
		if (token.type === "codespan" || token.type === "html") {
			const at = raw.indexOf(token.raw, searchFrom)
			if (at !== -1) searchFrom = at + token.raw.length
			return
		}
		if (token.type !== "link") return
		const link = token as Tokens.Link
		const replacement = inlineFormOf(link)
		if (replacement === null) return
		const at = raw.indexOf(link.raw, searchFrom)
		if (at === -1) return
		raw = raw.slice(0, at) + replacement + raw.slice(at + link.raw.length)
		searchFrom = at + replacement.length
	})
	return raw
}

function inlineFormOf(link: Tokens.Link): string | null {
	// Inline links end with `)`, autolinks start with `<`, and bare URLs start with neither
	// bracket. Only reference links (full, collapsed or shortcut) start with `[` and end with `]`.
	if (!link.raw.startsWith("[") || !link.raw.endsWith("]")) return null
	if (link.href === "" || UNSAFE_HREF.test(link.href)) return null
	// A label cannot contain brackets, so the last `][` splits `[text][label]` and `[text][]`.
	const split = link.raw.lastIndexOf("][")
	const label = split > 0 ? link.raw.slice(1, split) : link.raw.slice(1, -1)
	return `[${label}](${link.href})`
}
