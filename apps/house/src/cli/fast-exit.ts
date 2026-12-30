import pkg from "../../package.json" with { type: "json" }
import { defaultConfigPath } from "../config/load.ts"
import { commandHelp, parseArgv, type ParsedArgs, usage } from "./argv.ts"
import { type CommandInvocation, existingKind, findCommand, isCommandName } from "./commands.ts"
import { isProgramCommand } from "./run-command.ts"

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
	// The reader's --root was removed: house open <folder> replaces it. That applies to the command
	// lines that start the reader: no command (a bare word fails later), or open. Other commands
	// check their own options from the table, so serve keeps its --root and upgrade words its error.
	const [first] = args.words
	const startsReader = first === "open" || !isCommandName(first)
	if (args.flags.includes("--root") && startsReader) {
		const folder = args.root === null || args.root === "" ? "<folder>" : `"${args.root}"`
		console.error(`house: --root was removed; to browse a folder, use house open ${folder}`)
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
		// A command's own help, and the full help without one or after a word that names none.
		console.log(isCommandName(first) ? commandHelp[first] : usage)
		process.exit(0)
	}
	const command = findCommand(args)
	if (command !== null && "error" in command) {
		console.error(`house: ${command.error}`)
		process.exit(2)
	}
	// Other commands are programs of their own; open starts the terminal interface, as house does.
	if (command !== null && isProgramCommand(command)) return { args, command }
	const [word] = args.words
	if (command === null && word !== undefined) {
		const hints = {
			file: `to open that file, use house open "${word}"`,
			folder: `to browse that folder, use house open "${word}"`,
		}
		const kind = existingKind(word)
		const hint = kind === null ? `to filter files, use --filter="${word}"` : hints[kind]
		console.error(`house: unknown command "${word}"; ${hint}`)
		process.exit(2)
	}
	if (argv.includes("--filter") && args.filter === null) {
		console.error("house: --filter requires text to filter by")
		process.exit(2)
	}
	// The parser would read `--sidebar=off` as `--sidebar`, the opposite of what it says.
	const options = argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv
	const sidebarValue = options.find((arg) => arg.startsWith("--sidebar="))
	if (sidebarValue !== undefined) {
		console.error(
			`house: --sidebar takes no value (got "${sidebarValue}"); without it, house open <file> shows the file on its own`,
		)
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

	return { args, command }
}
