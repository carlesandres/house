/**
 * PromptModal — the window for a single-line prompt, on tui-kit's `Dialog`.
 *
 * Render-only: Browser owns the value, status messages, and keys: the dialog hands each key to
 * `onKey`, and Esc to `onClose`.
 * Optional `context` shows an Action Target path (Rename) under the title.
 *
 * ADR: Basename Rename via reused PromptModal
 * See: docs/adr/0003-rename-basename-prompt.md
 */

import { Dialog, truncateText } from "@carlesandres/tui-kit"
import type { KeyEvent } from "@opentui/core"
import { dialogColors } from "./theme/colors.ts"
import { DIALOG_CONTENT_INSET, dialogContentRows, dialogWidth } from "./ui/dialog.ts"
import { middleTruncate } from "./ui/middleTruncate.ts"
import { PromptRow } from "./PromptRow.tsx"

export type PromptStatusKind = "error" | "warning"

export interface PromptStatus {
	readonly kind: PromptStatusKind
	readonly lines: readonly string[]
}

export interface PromptModalProps {
	readonly title: string
	readonly query: string
	readonly placeholder: string
	readonly hints: string
	readonly status: PromptStatus | null
	/** Optional Action Target / path line shown above the input. */
	readonly context?: string
	readonly viewportWidth: number
	readonly viewportHeight: number
	readonly onQueryChange: (value: string) => void
	readonly onInputReady?: (ready: boolean) => void
	readonly inputEnabled?: boolean
	readonly onClose: () => void
	readonly onKey: (key: KeyEvent) => void
}

export const PromptModal = ({
	title,
	query,
	placeholder,
	hints,
	status,
	context,
	viewportWidth,
	viewportHeight,
	onQueryChange,
	onInputReady,
	inputEnabled = true,
	onClose,
	onKey,
}: PromptModalProps) => {
	const theme = dialogColors()
	const width = dialogWidth(viewportWidth)
	const rowWidth = width - DIALOG_CONTENT_INSET
	const statusLines = status?.lines ?? []
	// The dialog cuts what doesn't fit at the bottom: the blank row kept for the status first. When a
	// status would be cut, the path goes instead, so that the name field and its message stay.
	const showContext =
		context !== undefined &&
		context.length > 0 &&
		dialogContentRows(viewportHeight) >= 2 + statusLines.length

	return (
		<Dialog
			title={title}
			titlePosition="border"
			width={width}
			hints={
				<text selectable={false} wrapMode="none" fg={theme.text.muted}>
					{truncateText(hints, rowWidth)}
				</text>
			}
			onClose={onClose}
			onKey={onKey}
		>
			{showContext && (
				// The end of a path is the file's name, so it is shortened in the middle.
				<text
					selectable={false}
					wrapMode="none"
					content={middleTruncate(context, rowWidth)}
					style={{ fg: theme.text.muted }}
				/>
			)}
			<PromptRow
				theme={theme}
				query={query}
				editing={inputEnabled}
				placeholder={placeholder}
				showPlaceholderWhileEditing
				width={rowWidth}
				onInput={onQueryChange}
				{...(onInputReady === undefined ? {} : { onEditingReady: onInputReady })}
			/>
			{status === null || statusLines.length === 0 ? (
				<text selectable={false} content=" " />
			) : (
				statusLines.map((line, i) => (
					<text
						selectable={false}
						key={i}
						wrapMode="none"
						content={truncateText(line, rowWidth)}
						style={{ fg: theme.text.feedback[status.kind].base }}
					/>
				))
			)}
		</Dialog>
	)
}
