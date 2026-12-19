import { defineOptions } from "@house/options"
import { themeDefinitions } from "../theme/registry.ts"

export const FILE_NAVIGATOR_ORDERS = ["tree", "recently-modified"] as const
export type FileNavigatorOrder = (typeof FILE_NAVIGATOR_ORDERS)[number]

const themeIds = themeDefinitions.map((theme) => theme.id)

/**
 * House options whose initial values come from CLI / env / config.
 * Browser holds a session for runtime wrap/theme/tone/order; theme/tone persist
 * through `persistHouseOption`, while order changes stay session-only.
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
