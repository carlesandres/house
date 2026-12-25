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
	text
		.split(" ")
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
	const messageLines = wrapWords(message, rowWidth)
	const hintLines = wrapWords(hints, rowWidth)
	// Borders, the blank row and the hints always fit, so the keys stay on screen; a path too long
	// for the rest ends in `…`.
	const room = Math.max(1, viewportHeight - 3 - messageLines.length - hintLines.length)
	const allPathLines = wrapToWidth(visible(context), rowWidth)
	const pathLines =
		allPathLines.length <= room
			? allPathLines
			: [
					...allPathLines.slice(0, room - 1),
					`${Array.from(allPathLines[room - 1]!)
						.slice(0, -1)
						.join("")}…`,
				]
	return (
		<ModalFrame
			title={title}
			width={width}
			height={pathLines.length + messageLines.length + hintLines.length + 3}
			viewportWidth={viewportWidth}
			viewportHeight={viewportHeight}
		>
			{pathLines.map((line, i) => (
				<text key={`p${i}`} wrapMode="none" content={line} style={{ fg: theme.text.base }} />
			))}
			{messageLines.map((line, i) => (
				<text key={`m${i}`} wrapMode="none" content={line} style={{ fg: theme.text.muted }} />
			))}
			<text content=" " />
			{hintLines.map((line, i) => (
				<text key={`h${i}`} wrapMode="none" content={line} style={{ fg: theme.text.muted }} />
			))}
		</ModalFrame>
	)
}
