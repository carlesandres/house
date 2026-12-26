import { themeDefinitions } from "@carlesandres/tui-kit"
import { defineOptions } from "@house/options"

export const FILE_NAVIGATOR_ORDERS = ["tree", "recently-modified"] as const
export type FileNavigatorOrder = (typeof FILE_NAVIGATOR_ORDERS)[number]

/** Where the reader column sits in its pane when wrapping is enabled. `a` steps through these. */
export const READER_ALIGNS = ["left", "center"] as const
export type ReaderAlign = (typeof READER_ALIGNS)[number]

const themeIds = themeDefinitions.map((theme) => theme.id)

/**
 * House options whose initial values come from CLI / env / config.
 * Browser holds a session for runtime wrap/align/theme/tone/order; theme/tone persist
 * through `persistHouseOption`, while wrap/align/order changes stay session-only.
 * Lists (`show`, `extensions`) stay on the Effect Config path until
 * `@house/options` has a list type.
 */
export const houseOptions = defineOptions({
	autoHideSidebar: {
		type: "boolean",
		default: true,
	},
	wrap: {
		type: "boolean",
		default: false,
		persist: "session",
	},
	width: {
		type: "number",
		default: 80,
		integer: true,
		min: 1,
	},
	align: {
		type: "string",
		default: "left",
		choices: READER_ALIGNS,
		persist: "session",
	},
	theme: {
		type: "string",
		default: "opencode",
		persist: "file",
		choices: themeIds,
	},
	tone: {
		type: "string",
		default: "dark",
		persist: "file",
		choices: ["dark", "light"],
	},
	focus: {
		type: "string",
		default: "sidebar",
		choices: ["sidebar", "reader", "filter"],
	},
	defaultRoot: {
		type: "string",
		default: "cwd",
		choices: ["cwd", "git"],
	},
	order: {
		type: "string",
		default: "recently-modified",
		choices: FILE_NAVIGATOR_ORDERS,
		// Session-only for now: startup still comes from CLI/env/file; changing it
		// mid-session does not write the config file.
		persist: "session",
	},
})
