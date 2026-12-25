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
	const fit = (s: string): string => (s.length <= rowWidth ? s : s.slice(0, rowWidth - 1) + "…")
	const pathLines = wrapToWidth(visible(context), rowWidth)
	return (
		<ModalFrame
			title={title}
			width={width}
			height={pathLines.length + 5}
			viewportWidth={viewportWidth}
			viewportHeight={viewportHeight}
		>
			{pathLines.map((line, i) => (
				<text key={i} wrapMode="none" content={line} style={{ fg: theme.text.base }} />
			))}
			<text wrapMode="none" content={fit(message)} style={{ fg: theme.text.muted }} />
			<text content=" " />
			<text wrapMode="none" content={fit(hints)} style={{ fg: theme.text.muted }} />
		</ModalFrame>
	)
}
