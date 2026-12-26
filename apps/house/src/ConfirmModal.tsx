/**
 * ConfirmModal — centred overlay that asks before a file action. Render-only: Browser owns the
 * keyboard and the Action Target, whose path is `context`.
 */

import stringWidth from "string-width"
import { ModalFrame } from "./ModalFrame.tsx"
import { dialogColors } from "./theme/colors.ts"

export interface ConfirmModalProps {
	readonly title: string
	readonly context: string
	readonly message: string
	readonly hints: string
	readonly viewportWidth: number
	readonly viewportHeight: number
}

/** Control characters in a file name would move the cursor; show them as escapes instead. */
const visible = (text: string): string =>
	Array.from(text, (character) => {
		const code = character.codePointAt(0)!
		return code < 0x20 || (code >= 0x7f && code < 0xa0)
			? `\\x${code.toString(16).padStart(2, "0")}`
			: character
	}).join("")

const graphemes = (text: string): string[] =>
	Array.from(new Intl.Segmenter().segment(text), (part) => part.segment)

/** The path is the one thing the user confirms, so it wraps instead of being shortened. */
export const wrapToWidth = (text: string, width: number): string[] => {
	const lines: string[] = []
	let line = ""
	for (const character of graphemes(text)) {
		if (line !== "" && stringWidth(line + character) > width) {
			lines.push(line)
			line = ""
		}
		line += character
	}
	lines.push(line)
	return lines
}

/** Wrap at spaces where it can; a double space separates hints, so it is the first place to wrap. */
const wrapWords = (text: string, width: number): string[] =>
	(stringWidth(text) <= width ? [text] : text.split("  ")).flatMap((part) =>
		stringWidth(part) <= width
			? [part]
			: part
					.split(" ")
					.reduce<string[]>((lines, word) => {
						const last = lines.at(-1)
						if (last !== undefined && stringWidth(`${last} ${word}`) <= width)
							lines[lines.length - 1] = `${last} ${word}`
						else lines.push(word)
						return lines
					}, [])
					.flatMap((line) => wrapToWidth(line, width)),
	)

/** The end of `text`, after `…`, in at most `rows` wrapped lines: the end of a path is its name. */
const wrapTail = (text: string, width: number, rows: number): string[] => {
	const lines = wrapToWidth(text, width)
	if (lines.length <= rows) return lines
	const characters = graphemes(text)
	for (let start = 1; start < characters.length; start++) {
		const tail = wrapToWidth(`…${characters.slice(start).join("")}`, width)
		if (tail.length <= rows) return tail
	}
	return ["…"]
}

export const ConfirmModal = ({
	title,
	context,
	message,
	hints,
	viewportWidth,
	viewportHeight,
}: ConfirmModalProps) => {
	const theme = dialogColors()
	const width = Math.max(8, Math.min(viewportWidth - 4, 64))
	const rowWidth = width - 4
	// Rows go to the keys first, then the path, then the message with its blank row. A path that
	// doesn't fit keeps its end, the file name.
	const rows = Math.max(2, viewportHeight - 2)
	const hintLines = wrapWords(hints, rowWidth).slice(0, rows - 1)
	const pathRows = rows - hintLines.length
	const fullPath = wrapToWidth(visible(context), rowWidth)
	const wrappedMessage = wrapWords(message, rowWidth)
	const messageLines = fullPath.length + wrappedMessage.length + 1 <= pathRows ? wrappedMessage : []
	const pathLines =
		messageLines.length > 0 ? fullPath : wrapTail(visible(context), rowWidth, pathRows)
	const height =
		2 +
		pathLines.length +
		(messageLines.length > 0 ? messageLines.length + 1 : 0) +
		hintLines.length
	return (
		<ModalFrame
			title={title}
			width={width}
			height={height}
			viewportWidth={viewportWidth}
			viewportHeight={viewportHeight}
		>
			{pathLines.map((line, i) => (
				<text
					selectable={false}
					key={`p${i}`}
					wrapMode="none"
					content={line}
					style={{ fg: theme.text.base }}
				/>
			))}
			{messageLines.map((line, i) => (
				<text
					selectable={false}
					key={`m${i}`}
					wrapMode="none"
					content={line}
					style={{ fg: theme.text.muted }}
				/>
			))}
			{messageLines.length > 0 && <text selectable={false} content=" " />}
			{hintLines.map((line, i) => (
				<text
					selectable={false}
					key={`h${i}`}
					wrapMode="none"
					content={line}
					style={{ fg: theme.text.muted }}
				/>
			))}
		</ModalFrame>
	)
}
