import type { ParsedArgs } from "./argv.ts"
import type { CommandInvocation } from "./commands.ts"

/** A command that is a program of its own. `open` starts the terminal interface, so `main` runs it. */
export type ProgramCommand = Exclude<CommandInvocation, { readonly name: "open" }>

export const isProgramCommand = (command: CommandInvocation): command is ProgramCommand =>
	command.name !== "open"

/** Runs a command until it ends, then exits. Each command loads its code only when it runs. */
export const runCommand = async (command: ProgramCommand, args: ParsedArgs): Promise<never> => {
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
				// `--root` with no value is refused, not ignored.
				root: args.flags.includes("--root") ? (args.root ?? "") : null,
				updateCheck: !args.noUpdateCheck,
			})
		}
	}
}
