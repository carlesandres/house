import { RGBA, type StyleDefinitionInput } from "@opentui/core"
import { resolveThemeDocument, type ResolvedTheme } from "@opencode/theme/tui"
import { getThemeDefinition } from "./registry.ts"
import type { ThemeDefinition, Tone } from "./types.ts"

/**
 * The active theme, as opencode's V2 tokens. Components import `colors` and read tokens directly;
 * `setActiveTheme` mutates it in place so the reference stays stable (no Provider/context).
 *
 * Every colour on screen comes from here: house defines none of its own, and lint fails on a
 * hard-coded one. DESIGN.md §7.5 says which token to use for what. Until `index.tsx` sets the
 * user's theme at boot, this is the default theme.
 */
export const colors: ResolvedTheme = {
	...resolveThemeDocument(getThemeDefinition("opencode")!.document, "dark"),
}

export const setActiveTheme = (definition: ThemeDefinition, tone: Tone): void => {
	Object.assign(colors, resolveThemeDocument(definition.document, tone))
}

/** The active theme's tokens for anything that floats over the page. Its background is opaque. */
export const dialogColors = (): ResolvedTheme => colors.surface("dialog")

const SCRIM_OPACITY = 150 / 255

/**
 * The layer that dims the page behind a dialog. V2 has no token for it, so it is the page's own
 * background, partly see-through. Where a theme leaves the page to the terminal there is no colour
 * to dim with, and the dialog's background stands in.
 */
export const scrimColor = (): RGBA => {
	const page = colors.background.base
	const { r, g, b } = page.a > 0 ? page : dialogColors().background.base
	return RGBA.fromValues(r, g, b, SCRIM_OPACITY)
}

/** The active theme as opentui tree-sitter scopes, for `<markdown>` and fenced code. */
export const syntaxStyles = (): Record<string, StyleDefinitionInput> => {
	const { markdown, syntax, text } = colors
	const codeBg = colors.background.raised.base
	return {
		keyword: { fg: syntax.keyword, bold: true },
		string: { fg: syntax.string },
		comment: { fg: syntax.comment, italic: true },
		number: { fg: syntax.number },
		function: { fg: syntax.function },
		type: { fg: syntax.type },
		operator: { fg: syntax.operator },
		variable: { fg: syntax.variable },
		property: { fg: syntax.function },
		"punctuation.bracket": { fg: syntax.punctuation },
		"punctuation.delimiter": { fg: syntax.punctuation },
		"punctuation.special": { fg: syntax.punctuation },
		"markup.heading": { fg: markdown.heading, bold: true },
		"markup.heading.1": { fg: markdown.heading, bold: true, underline: true },
		"markup.heading.2": { fg: markdown.heading, bold: true },
		"markup.heading.3": { fg: markdown.heading },
		"markup.bold": { fg: markdown.strong, bold: true },
		"markup.strong": { fg: markdown.strong, bold: true },
		"markup.italic": { fg: markdown.emphasis, italic: true },
		// opentui's SyntaxStyle has no strikethrough attribute — best-effort:
		// dim + muted color so `~~strike~~` is at least visually distinguishable.
		"markup.strikethrough": { fg: text.muted, dim: true },
		"markup.list": { fg: markdown.listItem },
		"markup.quote": { fg: markdown.blockQuote, italic: true },
		"markup.raw": { fg: markdown.code, bg: codeBg },
		"markup.raw.block": { fg: markdown.codeBlock, bg: codeBg },
		"markup.raw.inline": { fg: markdown.code, bg: codeBg },
		"markup.link": { fg: markdown.link, underline: true },
		"markup.link.label": { fg: markdown.linkText, underline: true },
		"markup.link.url": { fg: markdown.link, underline: true },
		// The language tag on a fenced code block.
		label: { fg: text.muted },
		// opentui draws table lines, horizontal rules and the bar beside a quote with this style.
		conceal: { fg: colors.border.base },
		default: { fg: markdown.text },
	}
}
