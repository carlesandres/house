/**
 * Footer — single-row chrome under the two-pane area.
 *
 * Renders either a Notice (when one is active) or discovery status followed by
 * the shortcuts from the keymap bindings that opt into a hint: `? help` and
 * `q quit`. Every other action is listed in the command palette, which `?` opens.
 *
 * Every cell keeps the row's own background, and state shows only through text
 * colour or weight: some terminals extend the colour of the edge cells into the
 * window margin, so a coloured cell here would spill out of its line. Nothing in
 * the row is clickable, because nothing in it looks clickable.
 *
 * Empty vault: the footer renders normally even when no markdown files
 * were discovered. Intentional — `? help` and `q quit` are exactly what an
 * empty-vault user needs as a discoverability anchor and an exit.
 *
 * The filter input does not live here — it renders as a row inside the
 * sidebar (see Browser.tsx). The pattern mirrors ghui's PR list, where the
 * filter is part of the list it filters.
 *
 * Width math uses terminal-style string width instead of raw string length so
 * wide characters in an error message don't push the shortcuts off the row.
 */

import stringWidth from "string-width"
import type React from "react"
import type { KeyBinding } from "./keymap/keymap.ts"
import { displayKey } from "./keymap/displayKey.ts"
import { Spinner } from "./Spinner.tsx"
import type { Notice } from "./notice.ts"
import { colors } from "./theme/colors.ts"

/** Rows the Footer occupies. Importers use it for layout math so a future
 *  taller footer doesn't require touching two files. */
export const FOOTER_HEIGHT = 1

export interface FooterProps<C> {
	readonly bindings: readonly KeyBinding<C>[]
	readonly ctx: C
	readonly width: number
	/** False while a text input owns the keyboard: the shortcuts would be typed, not run. */
	readonly showHints?: boolean
	readonly notice?: Pick<Notice, "kind" | "text"> | null
	/** Persistent status line (e.g. "indexing… 42"). Distinct from `notice`:
	 *  it never clears itself; the caller clears it when the underlying
	 *  activity finishes. Loses to `notice` when both are set so Notices still
	 *  surface. */
	readonly discoveryStatus?: string | null
	/** The status reports a failure: discovery has stopped, so it shows no spinner. */
	readonly discoveryFailed?: boolean
	/** The status is a warning: it shows as a "!" instead of as text. A status
	 *  starting with "scan incomplete:" is treated as a warning without this flag. */
	readonly discoveryWarning?: boolean
	/** Test seam: override spinner tick speed so tests don't sleep on the full
	 *  production interval. Ignored when discoveryStatus is null. */
	readonly discoverySpinnerIntervalMs?: number
	readonly discoverySpinnerInitialFrameIndex?: number
	/** Test seam: deterministic footer spinner driver. */
	readonly discoverySpinnerRegisterTick?: ((tick: () => void) => void) | null
}

const normalizeStatusLine = (status: string): string => status.replace(/\s+/g, " ").trim()

const HINT_SEPARATOR = "  "
const STATUS_SEPARATOR = " · "
const WARNING_MARK = "!"
const SPINNER_PREFIX_WIDTH = 2 // 1-cell spinner + 1-cell spacer

interface Hint {
	readonly key: string
	readonly label: string
}

const hintWidth = (h: Hint): number => stringWidth(h.key) + 1 + stringWidth(h.label) // key + " " + label

const hintsWidth = (hints: readonly Hint[]): number =>
	hints.reduce((sum, h) => sum + hintWidth(h), 0) +
	Math.max(0, hints.length - 1) * HINT_SEPARATOR.length

const formatHint = <C,>(b: KeyBinding<C>): Hint | null => {
	if (!b.hint) return null
	const first = b.keys[0]
	if (!first) return null
	return { key: displayKey(first), label: b.hint }
}

/** Drop hints from the end until they fit within `width`. If not even the
 *  first hint fits, fall back to the bare key truncated to width, so the row
 *  is never silently blank on tight viewports. */
const fitHints = (hints: readonly Hint[], width: number): readonly Hint[] => {
	if (width <= 0 || hints.length === 0) return []
	for (let count = hints.length; count > 0; count--) {
		const candidate = hints.slice(0, count)
		if (hintsWidth(candidate) <= width) return candidate
	}
	return [{ key: hints[0]!.key.slice(0, width), label: "" }]
}

/** Cut `text` to `width` cells, ending in "…" when anything was cut. */
const truncate = (text: string, width: number): string => {
	if (width <= 0) return ""
	if (stringWidth(text) <= width) return text
	let out = ""
	for (const character of text) {
		if (stringWidth(out + character) > width - 1) break
		out += character
	}
	return `${out.trimEnd()}…`
}

const isPartialDiscoveryWarning = (status: string | null): boolean =>
	status?.startsWith("scan incomplete:") ?? false

export const Footer = <C,>({
	bindings,
	ctx,
	width,
	showHints = true,
	notice,
	discoveryStatus,
	discoveryFailed = false,
	discoveryWarning = false,
	discoverySpinnerIntervalMs,
	discoverySpinnerInitialFrameIndex,
	discoverySpinnerRegisterTick,
}: FooterProps<C>) => {
	const usableWidth = Math.max(0, width - 2) // 1-cell horizontal padding each side

	const rowStyle = {
		width,
		height: FOOTER_HEIGHT,
		flexShrink: 0,
		flexDirection: "row",
		paddingLeft: 1,
		paddingRight: 1,
		backgroundColor: colors.background.raised.base,
	} as const

	const status =
		discoveryStatus && discoveryStatus.length > 0 ? normalizeStatusLine(discoveryStatus) : null
	const isWarning = status !== null && (discoveryWarning || isPartialDiscoveryWarning(status))
	const warningMark = (
		<text
			selectable={false}
			content={WARNING_MARK}
			wrapMode="none"
			style={{ fg: colors.text.feedback.warning.base, attributes: 1 /* bold */ }}
		/>
	)

	// Priority: Notice > (status + hints). A warning mark stays beside a Notice.
	if (notice && notice.text.length > 0) {
		const noticeWidth = Math.max(0, usableWidth - (isWarning ? WARNING_MARK.length + 1 : 0))
		return (
			<box style={rowStyle}>
				{isWarning ? warningMark : null}
				{isWarning ? <text selectable={false} content=" " wrapMode="none" /> : null}
				<text
					selectable={false}
					content={notice.text.slice(0, noticeWidth)}
					wrapMode="none"
					style={{ fg: colors.text.feedback[notice.kind].base }}
				/>
			</box>
		)
	}

	const hints = showHints
		? bindings
				.filter((b) => !b.when || b.when(ctx))
				.map(formatHint)
				.filter((h): h is Hint => h !== null)
		: []

	// When space runs out: status text shortens first, then the last hint drops,
	// then the warning mark, and the first hint goes last.
	const separatorWidth = hints.length > 0 ? STATUS_SEPARATOR.length : 0
	const warningWidth = WARNING_MARK.length + separatorWidth
	const showWarning =
		isWarning && warningWidth + (hints[0] ? hintWidth(hints[0]) : 0) <= usableWidth
	const visibleHints = fitHints(hints, usableWidth - (showWarning ? warningWidth : 0))

	const statusWidth =
		status === null || isWarning ? 0 : usableWidth - hintsWidth(visibleHints) - separatorWidth
	const showSpinner = !discoveryFailed && statusWidth > 0
	const statusText =
		status === null
			? ""
			: truncate(status, statusWidth - (discoveryFailed ? 0 : SPINNER_PREFIX_WIDTH))
	const showSeparator =
		visibleHints.length > 0 && (showWarning || showSpinner || statusText.length > 0)

	const spinnerProps = {
		fg: colors.text.feedback.info.base,
		...(discoverySpinnerIntervalMs === undefined ? {} : { intervalMs: discoverySpinnerIntervalMs }),
		...(discoverySpinnerInitialFrameIndex === undefined
			? {}
			: { initialFrameIndex: discoverySpinnerInitialFrameIndex }),
		...(discoverySpinnerRegisterTick === undefined
			? {}
			: { registerTick: discoverySpinnerRegisterTick }),
	} satisfies React.ComponentProps<typeof Spinner>

	return (
		<box style={rowStyle}>
			{showWarning ? warningMark : null}
			{showSpinner ? <Spinner {...spinnerProps} /> : null}
			{statusText.length > 0 ? (
				<text
					selectable={false}
					content={showSpinner ? ` ${statusText}` : statusText}
					wrapMode="none"
					style={{ fg: colors.text.feedback[discoveryFailed ? "error" : "info"].base }}
				/>
			) : null}
			{showSeparator ? (
				<text
					selectable={false}
					content={STATUS_SEPARATOR}
					wrapMode="none"
					style={{ fg: colors.text.muted }}
				/>
			) : null}
			{/* Keys render in `text.base`, labels in `text.muted`, so the key leads each hint. */}
			{visibleHints.flatMap((h, i) => [
				<text
					selectable={false}
					key={`k${i}`}
					content={i > 0 ? `${HINT_SEPARATOR}${h.key}` : h.key}
					wrapMode="none"
					style={{ fg: colors.text.base }}
				/>,
				<text
					selectable={false}
					key={`l${i}`}
					content={h.label.length > 0 ? ` ${h.label}` : ""}
					wrapMode="none"
					style={{ fg: colors.text.muted }}
				/>,
			])}
		</box>
	)
}
