import { themeDefinitions } from "@carlesandres/tui-kit"
import { Command } from "commander"
import {
	type CommandName,
	commandSummaryLines,
	commandUsageLines,
	flagsOfCommand,
	openOptionGroups,
	usageOf,
} from "./commands.ts"
import { paneCommands } from "./terminal.ts"

export interface ParsedArgs {
	/** Words that are neither a flag nor a flag's value, in order. The first names a command, and
	 *  the rest are its arguments. Every word after `--` counts, even one that starts with a dash. */
	readonly words: readonly string[]
	/** Every flag given before any `--`, known or not, without its `=value`, in order. */
	readonly flags: readonly string[]
	/** Value of `--filter <text>`, or null. */
	readonly filter: string | null
	/** Text starting with a dash that followed `--filter` as a separate word, or null. */
	readonly dashFilter: string | null
	/** Value of `--root <dir>`, which only `house serve` takes, or null. */
	readonly root: string | null
	/** Value of `--theme <id>`, or null. Validated by the boot layer against the registry. */
	readonly theme: string | null
	/** Value of `--tone dark|light`, or null. Validated by the boot layer. */
	readonly tone: string | null
	/** Value of `--width <N>`, or null. Validated by the boot layer (must be a positive integer). */
	readonly width: string | null
	/** Startup reader wrap override. Null means config/default decides. */
	readonly wrap: boolean | null
	/** True when both `--wrap` and `--no-wrap` were passed. */
	readonly wrapConflict: boolean
	/** Value of `--align <mode>` (`left`, `center`), or null. Validated by the boot layer. */
	readonly align: string | null
	/** Startup Open-file sidebar auto-hide override. Null means config/default decides. */
	readonly autoHideSidebar: boolean | null
	/** True when both auto-hide sidebar flags were passed. */
	readonly autoHideSidebarConflict: boolean
	/** True when `--sidebar` was passed: `house open <file>` starts in folder mode. */
	readonly sidebar: boolean
	/** Value of the removed `--serve <path>` flag, or null, so fast-exit can point to `house serve`. */
	readonly serve: string | null
	/** Value of `--port <N>`, or null. `house serve` validates it. */
	readonly port: string | null
	/** True when `--help` was passed. */
	readonly help: boolean
	/** True when `--version` was passed. */
	readonly version: boolean
	/** True when `--config-path` was passed: print resolved config path and exit. */
	readonly configPath: boolean
	/** True when `--no-update-check` was passed: suppress the npm-registry
	 *  probe and the "update available" notice. Mirrors the
	 *  `NO_UPDATE_NOTIFIER` env var so opt-out is reachable without env state. */
	readonly noUpdateCheck: boolean
	/** Raw value of `--ext [list]`, or null if absent. Comma-separated list. */
	readonly extensions: string | null
	/** Value of `--focus <mode>` (`sidebar`, `reader`, `filter`), or null.
	 *  Validated by the boot layer. */
	readonly focus: string | null
	/** Value of `--order <mode>` (`tree`, `recent`), or null.
	 *  Validated by the boot layer. */
	readonly order: string | null
	/** Raw value of `--show <list>`, or null if the flag wasn't passed.
	 *  Comma-separated list of category names; the boot layer validates
	 *  tokens against the known vocabulary (see `discovery/show.ts`).
	 *  `--show ""` is a meaningful value: clears the set. */
	readonly show: string | null
}

const createProgram = () =>
	new Command()
		.allowUnknownOption(true)
		.allowExcessArguments(true)
		.exitOverride()
		.helpOption(false)
		.option("--theme [id]")
		.option("--tone [mode]")
		.option("--width [N]")
		.option("--wrap")
		.option("--no-wrap")
		.option("--align [mode]")
		.option("--auto-hide-sidebar")
		.option("--no-auto-hide-sidebar")
		.option("--sidebar")
		.option("--filter [text]")
		// Removed: kept so its value is not read as a command.
		.option("--serve [path]")
		.option("--port [N]")
		.option("--config-path")
		.option("--no-update-check")
		.option("--ext [list]")
		.option("--focus [mode]")
		.option("--order [mode]")
		.option("--show [list]")
		.option("--root [dir]")
		.option("-h, --help")
		.option("-v, --version")

export const VALUE_FLAGS: ReadonlySet<string> = new Set([
	"--filter",
	"--serve",
	"--theme",
	"--tone",
	"--width",
	"--align",
	"--port",
	"--focus",
	"--order",
	"--show",
	"--root",
	"--ext",
])

export const BOOLEAN_FLAGS: ReadonlySet<string> = new Set([
	"--config-path",
	"--no-update-check",
	"--wrap",
	"--no-wrap",
	"--auto-hide-sidebar",
	"--no-auto-hide-sidebar",
	"--sidebar",
	"--help",
	"-h",
	"--version",
	"-v",
])

const looksLikeFlag = (arg: string): boolean => arg.length > 1 && arg.startsWith("-")

const findWordsAndFlags = (
	argv: readonly string[],
): { readonly words: string[]; readonly flags: string[] } => {
	const words: string[] = []
	const flags: string[] = []
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!
		if (arg === "--") {
			words.push(...argv.slice(i + 1))
			break
		}
		if (!looksLikeFlag(arg)) {
			words.push(arg)
			continue
		}
		flags.push(arg.split("=", 1)[0]!)
		if (VALUE_FLAGS.has(arg)) {
			const next = argv[i + 1]
			if (next !== undefined && !looksLikeFlag(next)) i++
		}
	}
	return { words, flags }
}

/** Without `=`, text that starts with a dash is read as a flag and never reaches `--filter`. */
const findDashFilter = (argv: readonly string[]): string | null => {
	const next = argv[argv.indexOf("--filter") + 1]
	if (!argv.includes("--filter") || next === undefined || next === "--") return null
	const flag = next.split("=", 1)[0]!
	const isFlag = VALUE_FLAGS.has(flag) || BOOLEAN_FLAGS.has(flag)
	return looksLikeFlag(next) && !isFlag ? next : null
}

/**
 * Minimal argv parser.
 *
 * Does not validate flag values — boot layers do, so error messages can
 * reference domain knowledge (registered themes, valid integer ranges)
 * without coupling the parser to it.
 */
export const parseArgv = (argv: readonly string[]): ParsedArgs => {
	const program = createProgram()
	program.parse([...argv], { from: "user" })
	const opts = program.opts<Record<string, unknown>>()
	const stringOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null)
	const hasWrap = argv.includes("--wrap")
	const hasNoWrap = argv.includes("--no-wrap")
	const hasAutoHideSidebar = argv.includes("--auto-hide-sidebar")
	const hasNoAutoHideSidebar = argv.includes("--no-auto-hide-sidebar")

	return {
		...findWordsAndFlags(argv),
		filter: stringOrNull(opts["filter"]),
		dashFilter: findDashFilter(argv),
		root: stringOrNull(opts["root"]),
		theme: stringOrNull(opts["theme"]),
		tone: stringOrNull(opts["tone"]),
		width: stringOrNull(opts["width"]),
		wrap: hasWrap ? true : hasNoWrap ? false : null,
		wrapConflict: hasWrap && hasNoWrap,
		align: stringOrNull(opts["align"]),
		autoHideSidebar: hasAutoHideSidebar ? true : hasNoAutoHideSidebar ? false : null,
		autoHideSidebarConflict: hasAutoHideSidebar && hasNoAutoHideSidebar,
		sidebar: opts["sidebar"] === true,
		serve: stringOrNull(opts["serve"]),
		port: stringOrNull(opts["port"]),
		help: opts["help"] === true,
		version: opts["version"] === true,
		configPath: opts["configPath"] === true,
		// Commander stores a `--no-<name>` flag as `<name>: false`.
		noUpdateCheck: opts["updateCheck"] === false,
		extensions: stringOrNull(opts["ext"]),
		show: stringOrNull(opts["show"]),
		focus: stringOrNull(opts["focus"]),
		order: stringOrNull(opts["order"]),
	}
}

const themeList = themeDefinitions.map((t) => t.id).join(", ")

/** `--help`'s options, each with the long flag it is found by and its lines. Every command's own
 *  help takes the lines of its options from here, so the helps can't disagree. */
export const optionEntries: readonly { readonly flag: string; readonly lines: string }[] = [
	{
		flag: "--filter",
		lines: "  --filter <text> start with the sidebar filtered by a file name, path, or part of one",
	},
	{
		flag: "--sidebar",
		lines: "  --sidebar      house open <file> only: show the sidebar too, with the file selected",
	},
	{ flag: "--theme", lines: `  --theme <id>   color theme: ${themeList} (default: opencode)` },
	{ flag: "--tone", lines: "  --tone <mode>  dark or light (default: dark)" },
	{
		flag: "--width",
		lines: "  --width <N>    reader wrap width used when wrapping is enabled (default: 80)",
	},
	{ flag: "--wrap", lines: "  --wrap         start with reader wrapping enabled" },
	{ flag: "--no-wrap", lines: "  --no-wrap      start with reader wrapping disabled" },
	{
		flag: "--align",
		lines:
			"  --align <mode> reader column position when wrapping is enabled: left or center (default: left)",
	},
	{
		flag: "--auto-hide-sidebar",
		lines: "  --auto-hide-sidebar     hide the sidebar after opening a file (default)",
	},
	{
		flag: "--no-auto-hide-sidebar",
		lines: "  --no-auto-hide-sidebar  keep the sidebar visible after opening a file",
	},
	{
		flag: "--show",
		lines: `  --show <list>  reveal normally-skipped entries; comma-separated subset of:
                   hidden, gitignored. Use --show "" to clear.`,
	},
	{
		flag: "--focus",
		lines: "  --focus <m>    startup focus: sidebar, reader, or filter (default: sidebar)",
	},
	{ flag: "--order", lines: "  --order <mode> browse order: tree or recent (default: recent)" },
	{ flag: "--port", lines: "  --port <N>     port for house serve (default: OS-assigned)" },
	{
		flag: "--root",
		lines: `  --root <dir>   house serve only: folder the preview may load images and videos from;
                   it must contain the file (default: the file's folder)`,
	},
	{ flag: "--help", lines: "  -h, --help     show this help and exit" },
	{ flag: "--version", lines: "  -v, --version  print version and exit" },
	{ flag: "--config-path", lines: "  --config-path  print path to the config file and exit" },
	{
		flag: "--no-update-check",
		lines:
			'  --no-update-check  suppress the "newer version available" check (also via NO_UPDATE_NOTIFIER=1)',
	},
	{ flag: "--ext", lines: "  --ext <list>   include extra file extensions (comma-separated)" },
]

/** The lines of `flags`, in `--help`'s order. */
const optionLines = (flags: readonly string[]): string => {
	const missing = flags.find((flag) => !optionEntries.some((entry) => entry.flag === flag))
	if (missing !== undefined) throw new Error(`--help has no line for ${missing}`)
	return optionEntries
		.filter(({ flag }) => flags.includes(flag))
		.map(({ lines }) => lines)
		.join("\n")
}

export const usage = `usage:
  house [options]
${commandUsageLines.map((line) => `  ${line}`).join("\n")}

commands:
${commandSummaryLines.map((line) => `  ${line}`).join("\n")}
  (every command has its own help: house <command> --help;
   house open --help shows how to open a file or a folder, also in a new pane)

options:
${optionEntries.map(({ lines }) => lines).join("\n")}

examples:
  house --filter README.md
  house open plan.md
  house open plan.md --sidebar
  house open docs
  house open docs --filter guide
  house serve README.md
  house upgrade

configuration:
  file: $XDG_CONFIG_HOME/house/config.toml  (default ~/.config/house/config.toml)
	  keys: theme, tone, width, wrap, align, autoHideSidebar, extensions, show, focus, defaultRoot, order
  precedence (high → low): flags → file → defaults`

/** `house open --help`: enough on its own for a person or a coding agent to open a file. */
export const openUsage = `usage:
  house open <file> [options]            read the file on its own
  house open <file> --sidebar [options]  read it with the sidebar, the file selected
  house open <folder> [options]          browse the folder's files

house needs a terminal, and runs until you press q. From a script or a coding agent,
open the file in a new pane beside the current one:
${paneCommands("house open README.md")
	.map((line) => `  ${line}`)
	.join("\n")}

examples:
  house open README.md
  house open README.md --sidebar
  house open docs
  house open docs --filter guide

options:
${optionLines(openOptionGroups.always)}
${optionLines(["--help"])}

with a folder, or with a file and --sidebar:
${optionLines(openOptionGroups.sidebar)}

with a folder only:
${optionLines(openOptionGroups.folder)}

house --help lists the other commands, all options and the config file.`

/** `house serve --help`. */
const serveUsage = `usage:
  ${usageOf("serve")}

house serve shows a Markdown file as a web page in your browser, without the terminal
interface, so it needs no terminal. It prints the page's address, on this computer only,
opens it in your default browser if it can, and reloads the page when the file changes.
It runs until you press ctrl+c.

examples:
  house serve README.md
  house serve docs/guide.md --port 8080 --root .

options:
${optionLines(flagsOfCommand("serve"))}
${optionLines(["--help"])}

house --help lists the other commands, all options and the config file.`

/** `house upgrade --help`. */
const upgradeUsage = `usage:
  ${usageOf("upgrade")}

house upgrade checks npm for the newest version of house and installs it with the tool that
installed this copy, npm or Bun. It needs no terminal, and changes nothing if this copy is
already the newest. If the upgrade fails, house puts this copy back if it can, prints how
to upgrade by hand and exits with code 1. It does the same, changing nothing, when it can't
upgrade itself, as with a standalone download.

example:
  house upgrade

options:
${optionLines([...flagsOfCommand("upgrade"), "--help"])}

house --help lists the other commands, all options and the config file.`

/** Each command's own help, printed by `house <command> --help`. Only `house --help` prints
 *  `usage`, the full help. */
export const commandHelp = {
	open: openUsage,
	serve: serveUsage,
	upgrade: upgradeUsage,
} as const satisfies Record<CommandName, string>
