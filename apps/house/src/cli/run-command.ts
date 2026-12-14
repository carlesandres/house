import type { ParsedArgs } from "./argv.ts"

/** Runs the command in `args` and exits. Returns without one, to open the TUI or the preview. */
export const runCommand = async ({ bareWord }: ParsedArgs): Promise<void> => {
	if (bareWord !== "upgrade") return
	const { upgradeHouse } = await import("../update/upgrade.ts")
	process.exit(await upgradeHouse())
}
