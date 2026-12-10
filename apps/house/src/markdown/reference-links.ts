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

import { Lexer, type Token, type Tokens, type TokensList } from "marked"

// A destination with whitespace, parentheses, angle brackets or backslashes would need escaping
// inside `(…)`. Leave those links as they are rather than risk rewriting them wrongly.
const UNSAFE_HREF = /[\s()<>\\]/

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

interface Edit {
	readonly at: number
	readonly length: number
	readonly text: string
}

function rewriteBlock(block: Token): string {
	const raw = block.raw
	const edits: Edit[] = []
	collectEdits([block], raw, 0, edits)
	if (edits.length === 0) return raw
	let out = ""
	let cursor = 0
	for (const edit of edits) {
		out += raw.slice(cursor, edit.at) + edit.text
		cursor = edit.at + edit.length
	}
	return out + raw.slice(cursor)
}

/**
 * Walks `tokens` in source order, locating each token's `raw` from `cursor` and always moving
 * past it, so a reference link is never matched inside an earlier link, image or code span.
 * Returns the cursor after the last token it found. If a token's source cannot be found (marked
 * strips list indentation, for example), the rest of that token list is left alone.
 */
function collectEdits(
	tokens: readonly Token[],
	raw: string,
	cursor: number,
	edits: Edit[],
): number {
	for (const token of tokens) {
		if (token.raw.length === 0) continue
		const at = raw.indexOf(token.raw, cursor)
		if (at === -1) return cursor
		const end = at + token.raw.length
		if (token.type === "link") {
			const replacement = inlineFormOf(token as Tokens.Link)
			if (replacement !== null) edits.push({ at, length: token.raw.length, text: replacement })
		} else if (token.type !== "image" && token.type !== "code" && token.type !== "codespan") {
			collectEdits(childTokens(token), raw, at, edits)
		}
		cursor = end
	}
	return cursor
}

function childTokens(token: Token): Token[] {
	if (token.type === "list") return (token as Tokens.List).items
	if (token.type === "table") {
		const table = token as Tokens.Table
		return [...table.header, ...table.rows.flat()].flatMap((cell) => cell.tokens)
	}
	return "tokens" in token && Array.isArray(token.tokens) ? token.tokens : []
}

function inlineFormOf(link: Tokens.Link): string | null {
	// Inline links end with `)`, autolinks start with `<`, and bare URLs start with neither
	// bracket. Only reference links (full, collapsed or shortcut) start with `[` and end with `]`.
	if (!link.raw.startsWith("[") || !link.raw.endsWith("]")) return null
	if (link.href === "" || UNSAFE_HREF.test(link.href)) return null
	// A label cannot contain brackets, so the last `][` splits `[text][label]` and `[text][]`.
	const split = link.raw.lastIndexOf("][")
	const text = split > 0 ? link.raw.slice(1, split) : link.raw.slice(1, -1)
	const label = split > 0 && split < link.raw.length - 3 ? link.raw.slice(split + 2, -1) : text
	// marked has no footnote support and reads `[^1]: note` as a definition. Leave footnotes be.
	if (label.startsWith("^")) return null
	return `[${text}](${link.href})`
}
