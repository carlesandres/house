import type { SidebarAppearance } from "../sidebar/index.ts"
import { middleTruncate } from "../sidebar/Sidebar.tsx"
import type { BrowseOrder, FileRecord } from "./core/types.ts"

const SEPARATOR = " "
const MIN_PARENT_BUDGET = 3

const fitTail = (value: string, width: number): string => {
	if (value.length <= width) return value
	if (width <= 1) return value.slice(0, 1)
	return value.slice(0, width - 1) + "…"
}

/** Splits and truncates a path for the internal basename-first row. */
export const formatFileRow = (
	path: string,
	width: number,
): { readonly basename: string; readonly parent: string; readonly separator: string } => {
	const slash = path.lastIndexOf("/")
	if (slash < 0) return { basename: fitTail(path, width), parent: "", separator: "" }

	const basename = path.slice(slash + 1)
	const parent = path.slice(0, slash)
	if (basename.length >= width) {
		return { basename: fitTail(basename, width), parent: "", separator: "" }
	}
	const remaining = width - basename.length - SEPARATOR.length
	if (remaining < MIN_PARENT_BUDGET || parent.length === 0) {
		return { basename, parent: "", separator: "" }
	}
	return {
		basename,
		parent: middleTruncate(parent, remaining),
		separator: SEPARATOR,
	}
}

/**
 * The heading of each file in a list sorted by `order`, or `undefined` when that order has none:
 * the folder path in tree order (none for the root), and the local calendar day of the last change
 * in recently-modified order.
 */
export const fileHeadings = (
	order: BrowseOrder,
	now: Date,
): ((file: FileRecord) => string | null) | undefined => {
	if (order === "tree")
		return (file) => {
			const slash = file.relativePath.lastIndexOf("/")
			return slash < 0 ? null : file.relativePath.slice(0, slash)
		}
	if (order !== "recently-modified") return undefined
	const daysAgo = (days: number) =>
		new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).getTime()
	const today = daysAgo(0)
	const yesterday = daysAgo(1)
	const thisWeek = daysAgo(6)
	return ({ mtimeMs }) =>
		mtimeMs >= today
			? "Today"
			: mtimeMs >= yesterday
				? "Yesterday"
				: mtimeMs >= thisWeek
					? "This week"
					: "Older"
}

/** Renders the navigator's basename-first default row. */
export const DefaultFileRow = ({
	path,
	selected,
	width,
	appearance,
}: {
	readonly path: string
	readonly selected: boolean
	readonly width: number
	readonly appearance: SidebarAppearance
}) => {
	const { basename, parent, separator } = formatFileRow(path, width)
	const { textColor, mutedTextColor, selectedTextColor } = appearance
	return (
		<text selectable={false} wrapMode="none">
			<span style={{ fg: selected ? selectedTextColor : textColor }}>{basename}</span>
			{parent !== "" && (
				<span
					style={{ fg: selected ? selectedTextColor : mutedTextColor }}
				>{`${separator}${parent}`}</span>
			)}
		</text>
	)
}
