/**
 * Footer — single-row chrome under the two-pane area.
 *
 * Renders either a Notice (when one is active) or a compact hint row
 * derived from the small set of keymap bindings that opt into footer hints.
 * Most actions stay discoverable through the command palette; the footer is
 * reserved for essential chrome. Overflow is handled by truncating from the
 * right (later-in-array bindings drop off first).
 *
 * Empty vault: the footer renders normally even when no markdown files
 * were discovered. Intentional — `q quit` and `ctrl+p palette` are exactly
 * what an empty-vault user needs as an exit and discoverability anchor.
 *
 * The filter input does not live here — it renders as a row inside the
 * sidebar (see Browser.tsx). The pattern mirrors ghui's PR list, where the
 * filter is part of the list it filters.
 *
 * Width math uses terminal-style string width instead of raw string length so
 * ambiguous glyphs such as `↵` don't steal spacing from the label beside them.
 */

import stringWidth from "string-width"
import type React from "react"
import type { KeyBinding } from "./keymap/keymap.ts"
import { displayKey } from "./keymap/displayKey.ts"
import { Spinner } from "./Spinner.tsx"
import {
	StatusIndicator,
	statusIndicatorWidth,
	type StatusIndicatorProps,
} from "./StatusIndicator.tsx"
import type { Notice } from "./notice.ts"
import { colors } from "./theme/colors.ts"

/** Rows the Footer occupies. Importers use it for layout math so a future
 *  taller footer doesn't require touching two files. */
export const FOOTER_HEIGHT = 1

export interface FooterProps<C> {
	readonly bindings: readonly KeyBinding<C>[]
	readonly ctx: C
	readonly width: number
	/** The active Notice. An Error Notice renders in the `error` colour, the
	 *  other kinds in `primary`. */
	readonly notice?: Pick<Notice, "kind" | "text"> | null
	/** Persistent status line (e.g. "indexing… 42"). Distinct from `notice`:
	 *  it never clears itself; the caller clears it when the underlying
	 *  activity finishes. Loses to `notice` when both are set so Notices still
	 *  surface. */
	readonly discoveryStatus?: string | null
	/** The status reports a failure: discovery has stopped, so it shows no spinner. */
	readonly discoveryFailed?: boolean
	/** The status is a warning: it shows behind the "!" indicator instead of as text. A status
	 *  starting with "scan incomplete:" is treated as a warning without this flag. */
	readonly discoveryWarning?: boolean
	/** Persistent compact state/status indicators, rendered after built-in warning indicators. */
	readonly indicators?: readonly (StatusIndicatorProps & { readonly id: string })[]
	/** Test seam: override spinner tick speed so tests don't sleep on the full
	 *  production interval. Ignored when discoveryStatus is null. */
	readonly discoverySpinnerIntervalMs?: number
	readonly discoverySpinnerInitialFrameIndex?: number
	/** Test seam: deterministic footer spinner driver. */
	readonly discoverySpinnerRegisterTick?: ((tick: () => void) => void) | null
	/** Optional toggle callback for the discovery-warning popover. */
	readonly onDiscoveryWarningToggle?: () => void
}

const normalizeStatusLine = (status: string): string => status.replace(/\s+/g, " ").trim()

const HINT_SEPARATOR = "  "

interface Hint {
	readonly key: string
	readonly label: string
}

const hintWidth = (h: Hint): number => stringWidth(h.key) + 1 + stringWidth(h.label) // key + " " + label

const formatHint = <C,>(b: KeyBinding<C>): Hint | null => {
	if (!b.hint) return null
	const first = b.keys[0]
	if (!first) return null
	return { key: displayKey(first), label: b.hint }
}

/** Drop hints from the end until they fit within `width`. If not even the
 *  first hint fits, fall back to the bare key truncated to width, so the row
 *  is never silently blank on tight viewports. */
const fitHints = (hints: readonly Hint[], width: number): Hint[] => {
	if (width <= 0 || hints.length === 0) return []
	const acc: Hint[] = []
	let used = 0
	for (const h of hints) {
		const add = acc.length === 0 ? hintWidth(h) : HINT_SEPARATOR.length + hintWidth(h)
		if (used + add > width) break
		acc.push(h)
		used += add
	}
	if (acc.length > 0) return acc
	const first = hints[0]!
	return [{ key: first.key.slice(0, width), label: "" }]
}

const STATUS_SEPARATOR = " · "
const INDICATOR_SEPARATOR = " "
const INDICATOR_SEPARATOR_WIDTH = 1
const SPINNER_PREFIX_WIDTH = 2 // 1-cell spinner + 1-cell spacer

const isPartialDiscoveryWarning = (status: string | null): boolean =>
	status?.startsWith("scan incomplete:") ?? false

export const Footer = <C,>({
	bindings,
	ctx,
	width,
	notice,
	discoveryStatus,
	discoveryFailed = false,
	discoveryWarning = false,
	indicators = [],
	discoverySpinnerIntervalMs,
	discoverySpinnerInitialFrameIndex,
	discoverySpinnerRegisterTick,
	onDiscoveryWarningToggle,
}: FooterProps<C>) => {
	const usableWidth = Math.max(0, width - 2) // 1-cell horizontal padding each side

	const rowStyle = {
		width,
		height: FOOTER_HEIGHT,
		flexShrink: 0,
		flexDirection: "row",
		paddingLeft: 1,
		paddingRight: 1,
		backgroundColor: colors.backgroundPanel,
	} as const

	const hints: Hint[] = []
	for (const b of bindings) {
		// Hint visibility prefers `hintWhen` (binding-specific) over `when`
		// (dispatch gate). Falling back to `when` keeps the original
		// "hint shows when binding is enabled" behavior for the common case.
		const visibleGate = b.hintWhen ?? b.when
		if (visibleGate && !visibleGate(ctx)) continue
		const h = formatHint(b)
		if (h !== null) hints.push(h)
	}

	// Discovery status sits left of the hints, separated by " · ". On tight
	// viewports it claims its budget first; hints fit into the remainder so
	// the indicator stays visible while less-essential hints drop off.
	const status =
		discoveryStatus && discoveryStatus.length > 0 ? normalizeStatusLine(discoveryStatus) : null
	const isWarning = status !== null && (discoveryWarning || isPartialDiscoveryWarning(status))
	const renderedIndicators = [
		...(isWarning
			? [
					{
						id: "discovery-warning",
						icon: "!",
						variant: "warning" as const,
						active: true,
						...(onDiscoveryWarningToggle === undefined
							? {}
							: { onMouseUp: onDiscoveryWarningToggle }),
					},
				]
			: []),
		...indicators,
	]
	const indicatorWidths = renderedIndicators.map((indicator) =>
		statusIndicatorWidth(indicator.icon),
	)
	const indicatorSeparatorBudget =
		renderedIndicators.length > 1 ? (renderedIndicators.length - 1) * INDICATOR_SEPARATOR_WIDTH : 0
	const indicatorBudget = Math.min(
		usableWidth,
		indicatorWidths.reduce((sum, width) => sum + width, 0) + indicatorSeparatorBudget,
	)
	const hasContentAfterIndicators = notice !== null || status !== null || hints.length > 0
	const indicatorContentGapBudget =
		renderedIndicators.length > 0 && hasContentAfterIndicators && indicatorBudget < usableWidth
			? 1
			: 0
	const contentBudget = Math.max(0, usableWidth - indicatorBudget - indicatorContentGapBudget)
	const statusPrefixWidth = status && !isWarning && !discoveryFailed ? SPINNER_PREFIX_WIDTH : 0
	const statusChromeWidth = status ? statusPrefixWidth + STATUS_SEPARATOR.length : 0
	const statusBudget = status
		? Math.min((isWarning ? 0 : status.length) + statusChromeWidth, contentBudget)
		: 0
	const hintsWidth = Math.max(0, contentBudget - statusBudget)
	const visibleHints = fitHints(hints, hintsWidth)
	const statusPrefixBudget = Math.min(statusPrefixWidth, statusBudget)
	const statusContent = status ? status.slice(0, Math.max(0, statusBudget - statusChromeWidth)) : ""
	const statusSeparatorContent = status
		? STATUS_SEPARATOR.slice(
				0,
				Math.max(0, statusBudget - statusPrefixBudget - statusContent.length),
			)
		: ""
	const noticeText = notice?.text ?? ""
	const noticeContent =
		noticeText.length > 0
			? noticeText.length > contentBudget
				? noticeText.slice(0, contentBudget)
				: noticeText
			: null
	const renderIndicators = () =>
		renderedIndicators.flatMap(({ id, ...props }, index) => {
			const chip = <StatusIndicator key={id} {...props} />
			if (index === 0) return [chip]
			return [
				<text
					key={`indicator-sep-${id}`}
					content={INDICATOR_SEPARATOR}
					wrapMode="none"
					style={{ fg: colors.textMuted }}
				/>,
				chip,
			]
		})
	const renderIndicatorContentGap = () =>
		indicatorContentGapBudget > 0 ? (
			<text content=" " wrapMode="none" style={{ fg: colors.textMuted }} />
		) : null

	// Two-tone hint row: keys render in `text` (foreground-strength), the
	// `:label` portion in `textMuted`. Matches ghui's footer treatment so
	// the key — the actionable token — visually leads each hint.
	const renderHints = () =>
		visibleHints.flatMap((h, i) => {
			const sep =
				i > 0
					? [
							<text
								key={`s${i}`}
								content={HINT_SEPARATOR}
								wrapMode="none"
								style={{ fg: colors.textMuted }}
							/>,
						]
					: []
			return [
				...sep,
				<text key={`k${i}`} content={h.key} wrapMode="none" style={{ fg: colors.text }} />,
				<text
					key={`l${i}`}
					content={` ${h.label}`}
					wrapMode="none"
					style={{ fg: colors.textMuted }}
				/>,
			]
		})

	// Priority: Notice > (status + hints). Discovery status uses the secondary
	// token (active metadata), or the error token once discovery has failed.
	if (noticeContent !== null) {
		return (
			<box style={rowStyle}>
				{renderIndicators()}
				{renderIndicatorContentGap()}
				<text
					content={noticeContent}
					wrapMode="none"
					style={{ fg: notice?.kind === "error" ? colors.error : colors.primary }}
				/>
			</box>
		)
	}

	if (status !== null) {
		const spinnerProps = {
			fg: colors.secondary,
			...(discoverySpinnerIntervalMs === undefined
				? {}
				: { intervalMs: discoverySpinnerIntervalMs }),
			...(discoverySpinnerInitialFrameIndex === undefined
				? {}
				: { initialFrameIndex: discoverySpinnerInitialFrameIndex }),
			...(discoverySpinnerRegisterTick === undefined
				? {}
				: { registerTick: discoverySpinnerRegisterTick }),
		} satisfies React.ComponentProps<typeof Spinner>

		return (
			<box style={rowStyle}>
				{renderIndicators()}
				{renderIndicatorContentGap()}
				{statusPrefixBudget >= 1 ? <Spinner {...spinnerProps} /> : null}
				{statusPrefixBudget >= 2 ? (
					<text content=" " wrapMode="none" style={{ fg: colors.textMuted }} />
				) : null}
				{isWarning ? null : (
					<text
						content={statusContent}
						wrapMode="none"
						style={{ fg: discoveryFailed ? colors.error : colors.secondary }}
					/>
				)}
				{statusSeparatorContent.length > 0 && (
					<text content={statusSeparatorContent} wrapMode="none" style={{ fg: colors.textMuted }} />
				)}
				{renderHints()}
			</box>
		)
	}

	return (
		<box style={rowStyle}>
			{renderIndicators()}
			{renderIndicatorContentGap()}
			{renderHints()}
		</box>
	)
}
