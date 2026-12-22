import pkg from "../../package.json" with { type: "json" }
import { defaultConfigPath } from "../config/load.ts"
import { parseArgv, type ParsedArgs, usage } from "./argv.ts"
import { type CommandInvocation, findCommand, isExistingFile } from "./commands.ts"

/** Parse argv and handle CLI exits that do not need to import the TUI app graph. Returns the
 *  command the command line names, or null to open the TUI. */
export const parseAndHandleFastExit = (
	argv: readonly string[],
): { readonly args: ParsedArgs; readonly command: CommandInvocation | null } => {
	const args = parseArgv(argv)

	// First, before --help too, so a script that still uses the removed flag always fails.
	if (args.flags.includes("--serve")) {
		const file = args.serve === null || args.serve === "" ? "<file>" : `"${args.serve}"`
		console.error(`house: --serve is now a command: house serve ${file}`)
		process.exit(2)
	}

	// Before --help and --version: in `--filter -hidden`, the parser reads -hidden as -h.
	if (args.dashFilter !== null) {
		console.error(
			`house: to filter by text that starts with a dash, use --filter="${args.dashFilter}"`,
		)
		process.exit(2)
	}
	if (args.help) {
		console.log(usage)
		process.exit(0)
	}
	const command = findCommand(args)
	if (command !== null && "error" in command) {
		console.error(`house: ${command.error}`)
		process.exit(2)
	}
	if (command !== null) return { args, command }
	const [word] = args.words
	if (word !== undefined) {
		const hint = isExistingFile(word)
			? `to open that file, use house open "${word}"`
			: `to filter files, use --filter="${word}"`
		console.error(`house: unknown command "${word}"; ${hint}`)
		process.exit(2)
	}
	if (argv.includes("--filter") && args.filter === null) {
		console.error("house: --filter requires text to filter by")
		process.exit(2)
	}
	if (args.wrapConflict) {
		console.error("house: --wrap and --no-wrap cannot be used together")
		process.exit(2)
	}
	if (args.autoHideSidebarConflict) {
		console.error("house: --auto-hide-sidebar and --no-auto-hide-sidebar cannot be used together")
		process.exit(2)
	}
	if (argv.includes("--width") && args.width === null) {
		console.error("house: --width requires a positive integer")
		process.exit(2)
	}
	if (args.version) {
		console.log(pkg.version)
		process.exit(0)
	}
	if (args.configPath) {
		console.log(defaultConfigPath())
		process.exit(0)
	}

	return { args, command: null }
}
