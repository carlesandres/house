/**
 * PromptModal — centered overlay for a single-line prompt.
 *
 * Render-only: Browser owns the value, status messages, and keyboard.
 * Overlay grammar matches CommandPalette (scrim + bordered box).
 * Optional `context` shows an Action Target path (Rename) under the title.
 *
 * ADR: Basename Rename via reused PromptModal
 * See: docs/adr/0003-rename-basename-prompt.md
 */

import { dialogColors, scrimColor } from "./theme/colors.ts"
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
}

const PromptStatusLine = ({
	kind,
	text,
	width,
}: {
	readonly kind: PromptStatusKind
	readonly text: string
	readonly width: number
}) => {
	const content = text.length <= width ? text : text.slice(0, Math.max(0, width - 1)) + "…"
	return (
		<text
			wrapMode="none"
			content={content}
			style={{ fg: dialogColors().text.feedback[kind].base }}
		/>
	)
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
}: PromptModalProps) => {
	const theme = dialogColors()
	const overlayWidth = Math.min(viewportWidth - 4, 64)
	const statusLines = status?.lines ?? []
	const statusHeight = Math.max(1, statusLines.length)
	const contextHeight = context !== undefined && context.length > 0 ? 1 : 0
	const overlayHeight = 2 + contextHeight + 1 + statusHeight + 1
	const left = Math.max(0, Math.floor((viewportWidth - overlayWidth) / 2))
	const top = Math.max(0, Math.floor((viewportHeight - overlayHeight) / 2))
	const rowWidth = Math.max(4, overlayWidth - 4)

	const fit = (s: string, width: number): string =>
		s.length === width
			? s
			: s.length > width
				? s.slice(0, Math.max(0, width - 1)) + "…"
				: s + " ".repeat(width - s.length)

	return (
		<box
			position="absolute"
			left={0}
			top={0}
			width={viewportWidth}
			height={viewportHeight}
			zIndex={20}
			style={{ backgroundColor: scrimColor() }}
		>
			<box
				position="absolute"
				left={left}
				top={top}
				width={overlayWidth}
				height={overlayHeight}
				title={` ${title} `}
				titleAlignment="left"
				titleColor={theme.text.base}
				paddingLeft={1}
				paddingRight={1}
				style={{
					border: true,
					borderColor: theme.border.base,
					flexDirection: "column",
					backgroundColor: theme.background.base,
				}}
			>
				{context !== undefined && context.length > 0 && (
					<text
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
					<text content=" " />
				) : (
					statusLines.map((line, i) => (
						<PromptStatusLine key={i} kind={status.kind} text={line} width={rowWidth} />
					))
				)}
				<text wrapMode="none" content={fit(hints, rowWidth)} style={{ fg: theme.text.muted }} />
			</box>
		</box>
	)
}
