import pkg from "../../package.json" with { type: "json" }
import { defaultConfigPath } from "../config/load.ts"
import { parseArgv, type ParsedArgs, usage } from "./argv.ts"

/** Parse argv and handle CLI exits that do not need to import the TUI app graph. */
export const parseAndHandleFastExit = (argv: readonly string[]): ParsedArgs => {
	const args = parseArgv(argv)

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
	if (args.bareWord === "upgrade") {
		if (argv.length === 1) return args
		console.error('house: run "house upgrade" on its own, without options or other words')
		process.exit(2)
	}
	const serveLacksFile = args.serve === "" || (argv.includes("--serve") && args.serve === null)
	if (args.bareWord !== null && serveLacksFile) {
		console.error(`house: --serve needs the file right after it: house --serve "${args.bareWord}"`)
		process.exit(2)
	}
	if (args.bareWord !== null) {
		console.error(
			`house: unknown command "${args.bareWord}"; to filter files, use --filter="${args.bareWord}"`,
		)
		process.exit(2)
	}
	if (argv.includes("--filter") && args.filter === null) {
		console.error("house: --filter requires text to filter by")
		process.exit(2)
	}
	if (serveLacksFile) {
		console.error("house: --serve requires a file path")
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

	return args
}
