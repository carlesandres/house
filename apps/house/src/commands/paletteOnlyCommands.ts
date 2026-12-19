/**
 * Commands that exist *only* in the palette — no `browserBindings` entry,
 * so they show no shortcut. A command that later gets a key moves to
 * `browserBindings`.
 *
 * Commands here follow the same shape as keymap-derived ones: they take
 * the per-render `BrowserCtx` so they can read selection state, mutate
 * focus, show Notices, etc.
 */

import type { BrowserCtx } from "../keymap/browser.ts"
import type { AppCommand } from "./types.ts"

export const paletteOnlyCommands = (ctx: BrowserCtx): readonly AppCommand[] => [
	{
		id: "order.cycle",
		title: "Toggle file order (recent / tree)",
		category: "View",
		keywords: ["sort", "modified"],
		run: () => ctx.cycleOrder(),
	},
	...(ctx.hasScanWarning
		? [
				{
					id: "scanWarning.show",
					title: "Show scan warning",
					category: "View",
					keywords: ["details", "skipped", "incomplete", "live updates"],
					run: () => ctx.showScanWarning(),
				},
			]
		: []),
	...(ctx.hasSelected
		? [
				{
					id: "file.copyContents",
					title: "Copy file contents",
					category: "File",
					keywords: ["copy", "clipboard", "contents", "markdown"],
					run: () => ctx.copyCurrentContents(),
				},
			]
		: []),
]
