import type { ParsedArgs } from "./argv.ts"
import type { CommandInvocation } from "./commands.ts"

/**
 * Runs a command that is a program of its own until it ends, then exits. Each loads its code
 * only when it runs. Returns for `open`, which starts the terminal interface like a plain `house`.
 */
export const runCommand = async (command: CommandInvocation, args: ParsedArgs): Promise<void> => {
	switch (command.name) {
		case "upgrade": {
			const { upgradeHouse } = await import("../update/upgrade.ts")
			process.exit(await upgradeHouse())
		}
		case "serve": {
			const { serveFile } = await import("../serve/command.ts")
			return serveFile({
				file: command.file,
				port: args.port,
				root: args.root,
				updateCheck: !args.noUpdateCheck,
			})
		}
		case "open":
			return
	}
}
