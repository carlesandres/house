import { useTerminalDimensions } from "@opentui/react"
import { useMemo } from "react"
import { colors } from "./theme/colors.ts"

export type StatusPopoverVariant = "info" | "warning" | "error" | "success"

export interface StatusPopoverPanelProps {
	readonly content: string
	readonly variant?: StatusPopoverVariant
	readonly minWidth?: number
	readonly maxWidth?: number
	readonly maxHeight?: number
	readonly zIndex?: number
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))

const measureLine = (line: string): number => line.length

const wrapLine = (line: string, width: number): string[] => {
	if (width <= 0) return [line]
	if (line.length <= width) return [line]
	const out: string[] = []
	let i = 0
	while (i < line.length) {
		out.push(line.slice(i, i + width))
		i += width
	}
	return out
}

const variantColor = (variant: StatusPopoverVariant): string => {
	switch (variant) {
		case "info":
			return colors.info
		case "warning":
			return colors.warning
		case "error":
			return colors.error
		case "success":
			return colors.success
	}
}

export const StatusPopoverPanel = ({
	content,
	variant = "warning",
	minWidth = 14,
	maxWidth = 40,
	maxHeight = 12,
	zIndex = 30,
}: StatusPopoverPanelProps) => {
	const { width: viewportWidth, height: viewportHeight } = useTerminalDimensions()
	const lines = useMemo(() => content.split(/\r?\n/), [content])
	const textWidth = useMemo(() => {
		const widest = Math.max(1, ...lines.map(measureLine))
		return clamp(widest, minWidth, Math.min(maxWidth, Math.max(1, viewportWidth - 4)))
	}, [lines, maxWidth, minWidth, viewportWidth])
	const wrapped = useMemo(
		() => lines.flatMap((line) => wrapLine(line, textWidth)),
		[lines, textWidth],
	)
	const bodyHeight = Math.min(maxHeight, Math.max(1, wrapped.length))
	const popoverWidth = Math.min(textWidth + 2, Math.max(1, viewportWidth - 2))
	const popoverHeight = Math.min(bodyHeight + 2, Math.max(3, viewportHeight - 2))
	const linesToRender = wrapped.slice(0, Math.max(0, popoverHeight - 2))
	while (linesToRender.length < popoverHeight - 2) linesToRender.push("")

	const borderColor = variantColor(variant)

	return (
		<box
			position="absolute"
			left={1}
			top={Math.max(0, viewportHeight - popoverHeight - 2)}
			width={popoverWidth}
			height={popoverHeight}
			zIndex={zIndex}
			bottomTitle=" esc close "
			style={{
				border: true,
				borderColor,
				backgroundColor: colors.backgroundPanel,
				flexDirection: "column",
			}}
		>
			{linesToRender.map((line, i) => (
				<text key={i} content={line} wrapMode="none" style={{ fg: colors.text }} />
			))}
		</box>
	)
}
