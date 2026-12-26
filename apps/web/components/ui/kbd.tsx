// shadcn/ui's Kbd, copied by hand.
import type { ComponentProps } from "react"

import { cn } from "@/lib/utils"

function Kbd({ className, ...props }: ComponentProps<"kbd">) {
	return (
		<kbd
			data-slot="kbd"
			// Key names, so browser translation leaves them alone.
			translate="no"
			className={cn(
				"inline-flex h-6 min-w-6 w-fit items-center justify-center rounded-sm border border-border bg-muted px-1.5 font-mono text-[0.9em] text-foreground",
				className,
			)}
			{...props}
		/>
	)
}

function KbdGroup({ className, ...props }: ComponentProps<"span">) {
	return (
		<span
			data-slot="kbd-group"
			className={cn("inline-flex items-center gap-1", className)}
			{...props}
		/>
	)
}

export { Kbd, KbdGroup }
