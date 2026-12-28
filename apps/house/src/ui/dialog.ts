/**
 * Sizes for house's windows on tui-kit's `Dialog` (the command palette and the name prompt), with
 * the title in the top border.
 */

import { truncateText } from "@carlesandres/tui-kit"

/** The frame's width, border included: 64 cells, or the terminal less 2 on each side. */
export const dialogWidth = (terminalWidth: number): number =>
	Math.max(12, Math.min(64, terminalWidth - 4))

/** The kit's content is this many cells narrower than the frame: a border and 2 of padding a side. */
export const DIALOG_CONTENT_INSET = 6

/**
 * The rows the kit's dialog leaves for content with the title in the border: the terminal less its
 * 2-row margin above and below, less the border, the rule and the hints row. On a short terminal
 * the margin gives way first, down to one row of content. Content taller than this is cut, so a
 * list that must keep its selected row on screen shows at most this many rows.
 *
 * TODO(revisit: dialog scrolling): the kit doesn't say how much room it leaves, so this repeats its
 * rule. Drop it when the dialog scrolls its own content (DESIGN.md §12).
 */
export const dialogContentRows = (terminalHeight: number): number => {
	const marginRows = 2 * 2
	const chromeRows = 4
	return Math.max(chromeRows + 1, terminalHeight - marginRows) - chromeRows
}

/** `text` shortened or padded with spaces to exactly `width` cells. */
export const fitCells = (text: string, width: number): string => {
	const fitted = truncateText(text, width)
	return fitted + " ".repeat(Math.max(0, width - Bun.stringWidth(fitted)))
}
