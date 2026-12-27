/**
 * ModalFrame — the scrim and centred bordered box of ConfirmModal. The palette and the name prompt
 * use tui-kit's `Dialog` instead.
 */

import type { ReactNode } from "react"
import { dialogColors, scrimColor } from "./theme/colors.ts"

export interface ModalFrameProps {
	readonly title: string
	readonly width: number
	readonly height: number
	readonly viewportWidth: number
	readonly viewportHeight: number
	readonly children: ReactNode
}

export const ModalFrame = ({
	title,
	width,
	height,
	viewportWidth,
	viewportHeight,
	children,
}: ModalFrameProps) => {
	const theme = dialogColors()
	const left = Math.max(0, Math.floor((viewportWidth - width) / 2))
	const top = Math.max(0, Math.floor((viewportHeight - height) / 2))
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
				width={width}
				height={height}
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
				{children}
			</box>
		</box>
	)
}
