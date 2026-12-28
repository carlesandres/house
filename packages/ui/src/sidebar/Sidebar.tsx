import type { BorderSides } from "@opentui/core"
import { useEffect, useState } from "react"
import type { SidebarProps } from "./types.ts"

const DEFAULT_APPEARANCE = {
	border: ["top", "right", "bottom", "left"] as const,
	inactiveOpacity: 0.62,
	horizontalPadding: 1,
}

const HEADING_INDENT = 2

/** Shortens `value` to `width` by replacing its middle with an ellipsis. */
export const middleTruncate = (value: string, width: number): string => {
	if (width <= 0) return ""
	if (value.length <= width) return value
	if (width <= 1) return value.slice(0, width)
	const available = width - 1
	const left = Math.ceil(available / 2)
	const right = Math.floor(available / 2)
	return value.slice(0, left) + "…" + value.slice(value.length - right)
}

const borderCount = (border: boolean | readonly BorderSides[]): number => {
	if (border === true) return 2
	if (border === false) return 0
	return Number(border.includes("left")) + Number(border.includes("right"))
}

/** Generic scrolling list pane that keeps the selected item in view. Knows nothing about files. */
export const Sidebar = <TItem, TId extends string | number>({
	items,
	selectedId,
	getId,
	renderItem,
	width,
	height,
	active,
	visible,
	header,
	emptyState,
	appearance,
	getHeading,
}: SidebarProps<TItem, TId>) => {
	const [scroll, setScroll] = useState(0)
	const resolved = { ...DEFAULT_APPEARANCE, ...appearance }
	const hasHeader = header !== undefined && header !== null && header !== false
	const visibleRows = Math.max(1, height - 2 - (hasHeader ? 1 : 0))
	const selectedIndex =
		selectedId === null ? null : items.findIndex((item) => getId(item) === selectedId)
	const rows: (
		| { readonly heading: string; readonly key: string }
		| { readonly item: TItem; readonly index: number; readonly indent: number }
	)[] = []
	let previousHeading: string | null = null
	items.forEach((item, index) => {
		const heading = getHeading?.(item) ?? null
		// Keyed by the item below it, because the same heading can appear more than once.
		if (heading !== null && heading !== previousHeading)
			rows.push({ heading, key: `heading:${getId(item)}` })
		previousHeading = heading
		rows.push({ item, index, indent: heading === null ? 0 : HEADING_INDENT })
	})
	const selectedRow = rows.findIndex((row) => "index" in row && row.index === selectedIndex)
	const maxScroll = Math.max(0, rows.length - visibleRows)
	const desiredScroll = (() => {
		let next = scroll
		if (selectedRow >= 0) {
			const above = rows[selectedRow - 1]
			const top = visibleRows > 1 && above && "heading" in above ? selectedRow - 1 : selectedRow
			if (top < next) next = top
			else if (selectedRow >= next + visibleRows) next = selectedRow - visibleRows + 1
		}
		return Math.max(0, Math.min(maxScroll, next))
	})()

	useEffect(() => {
		if (desiredScroll !== scroll) setScroll(desiredScroll)
	}, [desiredScroll, scroll])

	if (!visible) return null

	const border: boolean | BorderSides[] =
		resolved.border === true || resolved.border === false ? resolved.border : [...resolved.border]
	const rowWidth = Math.max(0, width - borderCount(resolved.border) - resolved.horizontalPadding)
	const visibleRowList = rows.slice(desiredScroll, desiredScroll + visibleRows)

	return (
		<box
			style={{
				border,
				borderColor: resolved.borderColor,
				width,
				height,
				flexDirection: "column",
				backgroundColor: resolved.panelColor,
			}}
			{...(resolved.borderChars === undefined ? {} : { customBorderChars: resolved.borderChars })}
		>
			<box
				style={{
					flexGrow: 1,
					flexShrink: 1,
					flexDirection: "column",
					paddingLeft: resolved.horizontalPadding,
					backgroundColor: active ? resolved.backgroundColor : resolved.panelColor,
					opacity: active ? 1 : resolved.inactiveOpacity,
				}}
			>
				{header}
				{items.length === 0 ? (
					emptyState === undefined ? (
						<text
							selectable={false}
							content="No results found."
							style={{ fg: resolved.mutedTextColor }}
						/>
					) : (
						emptyState
					)
				) : (
					visibleRowList.map((row) => {
						if ("heading" in row)
							return (
								<text
									selectable={false}
									key={row.key}
									wrapMode="none"
									content={middleTruncate(row.heading, rowWidth)}
									style={{ height: 1, fg: resolved.mutedTextColor }}
								/>
							)
						const { item, index, indent } = row
						const selected = selectedIndex === index
						return (
							<box
								key={`item:${getId(item)}`}
								style={{
									width: rowWidth,
									height: 1,
									flexDirection: "row",
									paddingLeft: indent,
									...(selected ? { backgroundColor: resolved.selectedColor } : {}),
								}}
							>
								{renderItem({
									item,
									index,
									selected,
									width: rowWidth - indent,
									appearance: resolved,
								})}
							</box>
						)
					})
				)}
			</box>
		</box>
	)
}
