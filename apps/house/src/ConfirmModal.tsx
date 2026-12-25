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

/** The path is the one thing the user confirms, so it wraps instead of being shortened. */
export const wrapToWidth = (text: string, width: number): string[] => {
	const lines: string[] = []
	let line = ""
	for (const character of text) {
		if (line !== "" && stringWidth(line + character) > width) {
			lines.push(line)
			line = ""
		}
		line += character
	}
	lines.push(line)
	return lines
}

/** Wrap at spaces where it can, so the hints stay readable in a narrow terminal. */
const wrapWords = (text: string, width: number): string[] =>
	stringWidth(text) <= width
		? [text]
		: text
				.split(/ +/)
				.reduce<string[]>((lines, word) => {
					const last = lines.at(-1)
					if (last !== undefined && stringWidth(`${last} ${word}`) <= width)
						lines[lines.length - 1] = `${last} ${word}`
					else lines.push(word)
					return lines
				}, [])
				.flatMap((line) => wrapToWidth(line, width))

export const ConfirmModal = ({
	title,
	context,
	message,
	hints,
	viewportWidth,
	viewportHeight,
}: ConfirmModalProps) => {
	const theme = dialogColors()
	const width = Math.min(viewportWidth - 4, 64)
	const rowWidth = Math.max(4, width - 4)
	const hintLines = wrapWords(hints, rowWidth)
	const allPathLines = wrapToWidth(visible(context), rowWidth)
	// The keys and the end of the path, which holds the file name, always show. When rows run
	// short, the message goes first, then the start of the path, which then begins with `…`.
	const rows = viewportHeight - 2
	const wrappedMessage = wrapWords(message, rowWidth)
	const messageLines =
		rows >= hintLines.length + 1 + wrappedMessage.length + 1 ? wrappedMessage : []
	const room = Math.max(
		1,
		rows - hintLines.length - (messageLines.length > 0 ? messageLines.length + 1 : 0),
	)
	const pathLines =
		allPathLines.length <= room
			? allPathLines
			: allPathLines
					.slice(-room)
					.map((line, i) => (i === 0 ? `…${Array.from(line).slice(1).join("")}` : line))
	const height = Math.min(
		viewportHeight,
		2 +
			pathLines.length +
			(messageLines.length > 0 ? messageLines.length + 1 : 0) +
			hintLines.length,
	)
	return (
		<ModalFrame
			title={title}
			width={width}
			height={height}
			viewportWidth={viewportWidth}
			viewportHeight={viewportHeight}
		>
			{pathLines.map((line, i) => (
				<text key={`p${i}`} wrapMode="none" content={line} style={{ fg: theme.text.base }} />
			))}
			{messageLines.map((line, i) => (
				<text key={`m${i}`} wrapMode="none" content={line} style={{ fg: theme.text.muted }} />
			))}
			{messageLines.length > 0 && <text content=" " />}
			{hintLines.map((line, i) => (
				<text key={`h${i}`} wrapMode="none" content={line} style={{ fg: theme.text.muted }} />
			))}
		</ModalFrame>
	)
}
