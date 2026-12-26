import { BorderChars } from "@opentui/core"
import { FileNavigator } from "@house/ui/file-navigator"
import type {
	BrowseOrder,
	DiscoveryPolicy,
	FileNavigatorHandle,
	FileNavigatorProps,
	FileNavigatorSnapshot,
} from "@house/ui/file-navigator"
import type { Ref } from "react"
import { FOOTER_HEIGHT } from "./Footer.tsx"
import { HEADER_HEIGHT } from "./Header.tsx"
import { PromptRow } from "./PromptRow.tsx"
import { colors } from "./theme/colors.ts"

/** Inputs for the House-specific file navigator adapter. */
export interface SidebarProps {
	readonly root: string
	readonly initialSelectedPath: string | null
	readonly policy: DiscoveryPolicy
	readonly watch: boolean
	readonly debounceMs: number
	readonly navigatorRef: Ref<FileNavigatorHandle>
	readonly snapshot: FileNavigatorSnapshot
	readonly filterInput: string
	readonly filterOpen: boolean
	readonly discoveryActive: boolean
	readonly rootLabel: string
	readonly viewportHeight: number
	readonly paneWidth: number
	readonly narrow: boolean
	readonly active: boolean
	readonly visible: boolean
	readonly onSelectionChange: NonNullable<FileNavigatorProps["onSelectionChange"]>
	readonly onSnapshot: NonNullable<FileNavigatorProps["onSnapshot"]>
	readonly onSelectedFileInvalidated: NonNullable<FileNavigatorProps["onSelectedFileInvalidated"]>
	readonly onDiagnostic: NonNullable<FileNavigatorProps["onDiagnostic"]>
	readonly order?: BrowseOrder
	readonly onFilterInput?: (value: string) => void
	readonly onFilterEditingReady?: (ready: boolean) => void
}

const HORIZONTAL_PADDING = 1

// The right border is the divider, drawn only when the reader is beside the sidebar. A corner would
// stop in the middle of its cell and leave a gap before the reader's lines, so draw a joint instead.
const DIVIDER_BORDER_CHARS = {
	...BorderChars.single,
	topRight: BorderChars.single.topT,
	bottomRight: BorderChars.single.bottomT,
}

/**
 * The active theme as the navigator's colours. The open file's row is "focused" while the keyboard
 * moves it, and only "selected" while another pane has the keyboard.
 */
export const navigatorColors = (active: boolean) => {
	const { background, border, text } = colors
	const state = active ? "focused" : "selected"
	return {
		borderColor: border.base,
		backgroundColor: background.base,
		panelColor: background.raised.base,
		textColor: text.action.primary.base,
		mutedTextColor: text.muted,
		selectedColor: background.action.primary[state],
		selectedTextColor: text.action.primary[state],
	}
}

/** Maps House product copy, dimensions, and theme tokens into the shared navigator. */
export const Sidebar = ({
	root,
	initialSelectedPath,
	policy,
	watch,
	debounceMs,
	navigatorRef,
	snapshot,
	filterInput,
	filterOpen,
	discoveryActive,
	rootLabel,
	viewportHeight,
	paneWidth,
	narrow,
	active,
	visible,
	onSelectionChange,
	onSnapshot,
	onSelectedFileInvalidated,
	onDiagnostic,
	order = "recently-modified",
	onFilterInput,
	onFilterEditingReady,
}: SidebarProps) => {
	const headerVisible = snapshot.files.length > 0 || discoveryActive
	const emptyState =
		snapshot.filteredFiles.length > 0
			? undefined
			: snapshot.files.length === 0
				? discoveryActive
					? { label: "Scanning", value: "…" }
					: { label: "No markdown files in", value: rootLabel }
				: { label: "No files match", value: snapshot.appliedQuery }
	const rowWidth = Math.max(4, paneWidth - (narrow ? 1 : 2))

	return (
		<FileNavigator
			root={root}
			initialSelectedPath={initialSelectedPath}
			query={filterInput}
			policy={policy}
			watch={watch}
			order={order}
			debounceMs={debounceMs}
			ref={navigatorRef}
			width={paneWidth}
			height={Math.max(1, viewportHeight - HEADER_HEIGHT - FOOTER_HEIGHT)}
			active={active}
			visible={visible}
			onSelectionChange={onSelectionChange}
			onSnapshot={onSnapshot}
			onSelectedFileInvalidated={onSelectedFileInvalidated}
			onDiagnostic={onDiagnostic}
			{...(headerVisible
				? {
						header: (
							<PromptRow
								query={filterInput}
								editing={filterOpen}
								placeholder="type / to filter"
								width={rowWidth}
								{...(onFilterInput === undefined ? {} : { onInput: onFilterInput })}
								{...(onFilterEditingReady === undefined
									? {}
									: { onEditingReady: onFilterEditingReady })}
							/>
						),
					}
				: {})}
			{...(emptyState === undefined
				? {}
				: {
						renderEmpty: () => (
							// The navigator pads only the left edge, so pad the right edge too to centre the
							// message in the pane instead of leaving an odd cell to layout rounding.
							<box
								style={{
									width: "100%",
									alignItems: "center",
									paddingTop: 1,
									paddingRight: HORIZONTAL_PADDING,
								}}
							>
								<text
									selectable={false}
									content={`${emptyState.label}: "${emptyState.value}"`}
									style={{ fg: colors.text.muted }}
								/>
							</box>
						),
					})}
			appearance={{
				border: narrow ? (["top", "bottom"] as const) : (["top", "bottom", "right"] as const),
				borderChars: DIVIDER_BORDER_CHARS,
				...navigatorColors(active),
				horizontalPadding: HORIZONTAL_PADDING,
			}}
		/>
	)
}
