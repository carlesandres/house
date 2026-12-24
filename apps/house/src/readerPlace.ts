import type { MarkdownRenderable, Renderable, ScrollBoxRenderable } from "@opentui/core"

/**
 * Where the reader is in its document: the block of text at the top of the view, and how many of
 * its rows are above the view (negative when the view starts in the gap above it). DESIGN.md §7.7.
 */
export type ReaderPlace = {
	readonly text: string
	readonly index: number
	readonly rowsAbove: number
}

/** The text a block shows: its own, or its children's for a block that holds others. */
const shownText = (node: Renderable): string => {
	if ("plainText" in node && typeof node.plainText === "string") return node.plainText
	return node
		.getChildren()
		.map((child) => shownText(child as Renderable))
		.join("\n")
}

/** Each block with text, and its top row counted from the top of the view. */
const blocksInView = (
	scrollbox: ScrollBoxRenderable,
	markdown: MarkdownRenderable,
): { text: string; index: number; top: number; height: number }[] => {
	const viewTop = scrollbox.viewport.screenY
	const out: { text: string; index: number; top: number; height: number }[] = []
	markdown.blocks.forEach((block, index) => {
		const node = block.renderable
		if (node === undefined || node.isDestroyed) return
		const text = shownText(node).trim()
		if (text === "") return
		out.push({ text, index, top: node.screenY - viewTop, height: node.height })
	})
	return out
}

/**
 * The innermost block that spans the top row of the view, or else the first block below it. `null`
 * when the document shows no text.
 */
export const readerPlace = (
	scrollbox: ScrollBoxRenderable,
	markdown: MarkdownRenderable,
): ReaderPlace | null => {
	let place: ReaderPlace | null = null
	for (const block of blocksInView(scrollbox, markdown)) {
		if (block.top + block.height <= 0) continue
		// A block nested in one that spans the top comes after it, so the innermost wins.
		if (block.top <= 0) place = { text: block.text, index: block.index, rowsAbove: -block.top }
		else {
			place ??= { text: block.text, index: block.index, rowsAbove: -block.top }
			break
		}
	}
	return place
}

/**
 * Scroll so the block of `place` is where it was in the view, after the document's text changed.
 * Of the blocks with the same text, the one nearest its old place in the document wins. Does
 * nothing when no block has that text: the scrollbox then keeps its offset from the top, clamped
 * to the new end.
 */
export const restoreReaderPlace = (
	scrollbox: ScrollBoxRenderable,
	markdown: MarkdownRenderable,
	place: ReaderPlace,
): void => {
	let match: { index: number; top: number } | null = null
	for (const block of blocksInView(scrollbox, markdown)) {
		if (block.text !== place.text) continue
		if (match === null || Math.abs(block.index - place.index) < Math.abs(match.index - place.index))
			match = block
	}
	if (match === null) return
	scrollbox.scrollTo(scrollbox.scrollTop + match.top + place.rowsAbove)
}
