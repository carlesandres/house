/**
 * CommandPalette — the window for searching and running commands, on tui-kit's `Dialog`.
 *
 * Render-only: state lives in Browser.tsx alongside filterOpen
 * (#70 design log §state location). Browser.tsx also owns the keys: the dialog hands each one to
 * `onKey`, and Esc to `onClose`.
 *
 * Commands are grouped by semantic category while preserving command order
 * inside each group. Browser.tsx owns the query and selected command index;
 * this component turns those commands into render rows and keeps the selected
 * row visible when the list is taller than the room the dialog leaves.
 */

import { Dialog, truncateText } from "@carlesandres/tui-kit"
import type { KeyEvent } from "@opentui/core"
import { dialogColors } from "./theme/colors.ts"
import { PromptRow } from "./PromptRow.tsx"
import type { AppCommand } from "./commands/types.ts"
import { DIALOG_CONTENT_INSET, dialogContentRows, dialogWidth, fitCells } from "./ui/dialog.ts"

export interface CommandPaletteProps {
	readonly commands: readonly AppCommand[]
	readonly query: string
	readonly selectedIndex: number
	readonly viewportWidth: number
	readonly viewportHeight: number
	readonly onQueryChange: (value: string) => void
	readonly onInputReady?: (ready: boolean) => void
	readonly onClose: () => void
	readonly onKey: (key: KeyEvent) => void
}

const FOOTER_HINT = "↑↓ select  enter run  esc close"
const CATEGORY_ORDER = ["Navigation", "View", "File", "Appearance", "App"] as const

type PaletteRow =
	| { readonly kind: "spacer"; readonly key: string }
	| { readonly kind: "header"; readonly key: string; readonly text: string }
	| {
			readonly kind: "command"
			readonly key: string
			readonly command: AppCommand
			readonly commandIndex: number
	  }

export const orderCommandsForPalette = (commands: readonly AppCommand[]): readonly AppCommand[] => {
	const grouped = new Map<string, AppCommand[]>()
	for (const command of commands) {
		const category = command.category ?? "Other"
		const list = grouped.get(category)
		if (list) list.push(command)
		else grouped.set(category, [command])
	}

	const orderedCategories = [
		...CATEGORY_ORDER.filter((category) => grouped.has(category)),
		...Array.from(grouped.keys()).filter((category) => !CATEGORY_ORDER.includes(category as never)),
	]

	return orderedCategories.flatMap((category) => grouped.get(category) ?? [])
}

const buildRows = (commands: readonly AppCommand[]): readonly PaletteRow[] => {
	const orderedCommands = orderCommandsForPalette(commands)
	const rows: PaletteRow[] = []
	let previousCategory: string | null = null
	let commandIndex = 0
	for (const command of orderedCommands) {
		const category = command.category ?? "Other"
		if (category !== previousCategory) {
			if (previousCategory !== null) rows.push({ kind: "spacer", key: `spacer-${category}` })
			rows.push({ kind: "header", key: `header-${category}`, text: category })
			previousCategory = category
		}
		rows.push({ kind: "command", key: command.id, command, commandIndex })
		commandIndex += 1
	}
	return rows
}

export const CommandPalette = ({
	commands,
	query,
	selectedIndex,
	viewportWidth,
	viewportHeight,
	onQueryChange,
	onInputReady,
	onClose,
	onKey,
}: CommandPaletteProps) => {
	const theme = dialogColors()
	const width = dialogWidth(viewportWidth)
	const rowWidth = width - DIALOG_CONTENT_INSET
	const rows = buildRows(commands)
	// The query row, a blank row, then the list. On a terminal too short for all three, the blank row
	// goes first, then the query row, whose text moves into the title, so the selected command stays.
	const room = dialogContentRows(viewportHeight)
	const showQuery = room >= 2
	const showSpacer = room >= 3
	const bodyHeight = Math.max(1, room - (showQuery ? 1 : 0) - (showSpacer ? 1 : 0))

	// Window the visible slice around the selected command row. Headers and
	// spacers are render-only rows, so selection still tracks command indexes.
	const scrollTop = (() => {
		if (rows.length <= bodyHeight) return 0
		const maxScroll = rows.length - bodyHeight
		let s = 0
		const selectedRowIndex = rows.findIndex(
			(row) => row.kind === "command" && row.commandIndex === selectedIndex,
		)
		if (selectedRowIndex >= bodyHeight) s = selectedRowIndex - bodyHeight + 1
		return Math.max(0, Math.min(s, maxScroll))
	})()
	const visible = rows.slice(scrollTop, scrollTop + bodyHeight)

	// Shortcut column width — long enough for `shift+t`-style chords but
	// trimmed to prevent the title from being squeezed below ~16 cells.
	const SHORTCUT_WIDTH = 10
	const titleWidth = Math.max(8, rowWidth - 2 /* selector */ - SHORTCUT_WIDTH - 1 /* gap */)

	const fitRight = (s: string, cells: number): string => {
		const fitted = truncateText(s, cells)
		return " ".repeat(Math.max(0, cells - Bun.stringWidth(fitted))) + fitted
	}

	return (
		<Dialog
			// Names `ctrl+p` because the footer only shows `?`.
			title="Commands (ctrl+p)"
			{...(showQuery ? {} : { detail: `> ${query}` })}
			titlePosition="border"
			width={width}
			hints={
				<text selectable={false} wrapMode="none" fg={theme.text.muted}>
					{truncateText(FOOTER_HINT, rowWidth)}
				</text>
			}
			onClose={onClose}
			onKey={onKey}
		>
			{showQuery && (
				<PromptRow
					theme={theme}
					query={query}
					editing={true}
					width={rowWidth}
					onInput={onQueryChange}
					{...(onInputReady === undefined ? {} : { onEditingReady: onInputReady })}
				/>
			)}
			{showSpacer && <text selectable={false} content=" " />}
			{commands.length === 0 ? (
				<text
					selectable={false}
					wrapMode="none"
					content={truncateText("  (no matches)", rowWidth)}
					style={{ fg: theme.text.muted }}
				/>
			) : (
				visible.map((row) => {
					if (row.kind === "spacer") {
						return <text selectable={false} key={row.key} content=" " />
					}
					if (row.kind === "header") {
						return (
							<text
								selectable={false}
								key={row.key}
								wrapMode="none"
								content={truncateText(row.text, rowWidth)}
								style={{ fg: theme.text.muted, attributes: 1 }}
							/>
						)
					}
					const cmd = row.command
					const isSelected = row.commandIndex === selectedIndex
					const selector = isSelected ? "▸ " : "  "
					const titleText = fitCells(cmd.title, titleWidth)
					const shortcutText = cmd.shortcut
						? fitRight(cmd.shortcut, SHORTCUT_WIDTH)
						: " ".repeat(SHORTCUT_WIDTH)
					// The highlighted row is filled, and only the focused text token is
					// made to be read on that fill, so the shortcut uses it there too.
					const titleFg = theme.text.action.primary[isSelected ? "focused" : "base"]
					const shortcutFg = isSelected ? titleFg : theme.text.muted
					return (
						<text
							selectable={false}
							key={cmd.id}
							wrapMode="none"
							style={isSelected ? { bg: theme.background.action.primary.focused } : {}}
						>
							<span style={{ fg: titleFg }}>{`${selector}${titleText} `}</span>
							<span style={{ fg: shortcutFg }}>{shortcutText}</span>
						</text>
					)
				})
			)}
		</Dialog>
	)
}
