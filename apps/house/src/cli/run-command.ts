import type { ParsedArgs } from "./argv.ts"
import type { CommandInvocation } from "./commands.ts"

/** Runs a command until it ends, then exits. Each command loads its code only when it runs. */
export const runCommand = async (command: CommandInvocation, args: ParsedArgs): Promise<never> => {
	switch (command.name) {
		case "upgrade": {
			const { upgradeHouse } = await import("../update/upgrade.ts")
			process.exit(await upgradeHouse())
		}
		case "serve": {
			const { serveFile } = await import("../serve/command.ts")
			return serveFile({
				file: command.file!,
				port: args.port,
				root: args.root,
				updateCheck: !args.noUpdateCheck,
			})
		}
	}
}
