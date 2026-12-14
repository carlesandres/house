/**
 * Notice formatting for the update check. Kept separate from the probe so
 * the surfaces (in-app footer, quit-time stderr print) can be reshaped
 * without touching the network or cache code.
 *
 * Both point to `house upgrade` when it supports the running copy, and to the steps by hand when it
 * doesn't. See `install.ts` for how the copy is recognised.
 */

import { manualSteps, type Install } from "./install.ts"
import type { UpdateInfo } from "./check.ts"

export interface UpdateNotice extends UpdateInfo {
	readonly installKind: Install["kind"]
}

/** Text of the update Info Notice in the footer — must fit a tight viewport. */
export const formatInfoNotice = (info: UpdateNotice): string =>
	info.installKind === "npm" || info.installKind === "Bun"
		? `update available: ${info.latestVersion} (run house upgrade)`
		: `update available: ${info.latestVersion} (current ${info.currentVersion})`

/** Multi-line block printed to stderr after the renderer tears down. The
 *  user keeps this in scrollback and can copy the command directly. */
export const formatQuitNotice = (info: UpdateNotice): string =>
	[
		"",
		`house ${info.latestVersion} is available (you have ${info.currentVersion}).`,
		...(info.installKind === "npm" || info.installKind === "Bun"
			? ["house upgrade"]
			: manualSteps(info.installKind)
		).map((step) => `  ${step}`),
		"",
	].join("\n")
