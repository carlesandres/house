import type { BorderCharacters, BorderSides, ColorInput } from "@opentui/core"
import type { ReactNode } from "react"

/**
 * Visual styling of the sidebar frame and rows. The caller gives every colour, from its own theme;
 * the other fields have built-in defaults.
 */
export interface SidebarAppearance {
	readonly border?: boolean | readonly BorderSides[]
	readonly borderChars?: BorderCharacters
	readonly borderColor: ColorInput
	/** Behind the rows while the pane is active. */
	readonly backgroundColor: ColorInput
	/** Behind the frame, and behind the rows while the pane is inactive. */
	readonly panelColor: ColorInput
	readonly textColor: ColorInput
	readonly mutedTextColor: ColorInput
	readonly selectedColor: ColorInput
	readonly selectedTextColor: ColorInput
	readonly inactiveOpacity?: number
	readonly horizontalPadding?: number
}

/** Passed to `renderItem` for each visible row. */
export interface SidebarItemRenderContext<TItem> {
	readonly item: TItem
	readonly index: number
	readonly selected: boolean
	readonly width: number
	readonly appearance: SidebarAppearance
}

/** Props for `Sidebar`. The caller owns the items, selection and row rendering. */
export interface SidebarProps<TItem, TId extends string | number> {
	readonly items: readonly TItem[]
	readonly selectedId: TId | null
	readonly getId: (item: TItem) => TId
	readonly renderItem: (context: SidebarItemRenderContext<TItem>) => ReactNode
	readonly width: number
	readonly height: number
	readonly active: boolean
	readonly visible: boolean
	readonly header?: ReactNode
	readonly emptyState?: ReactNode
	readonly appearance: SidebarAppearance
	/**
	 * A muted heading row goes above each run of items with the same heading; `null` for none.
	 * Items under a heading are indented by two columns, and `renderItem` gets the narrower width.
	 */
	readonly getHeading?: (item: TItem) => string | null
}
