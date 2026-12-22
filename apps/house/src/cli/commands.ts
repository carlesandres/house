import { statSync } from "node:fs"

/**
 * The commands house defines (DESIGN.md §7.4, invariant 3). Each one says what it takes, and the
 * same code checks every command line against that and words the errors.
 */
type CommandSpec = {
	readonly name: string
	/** One line for `--help`. */
	readonly summary: string
} & (
	| { readonly file: false }
	| {
			/** The command takes exactly one file, which must exist. */
			readonly file: true
			/** The flags it accepts beside its file, each with the name of its value if any. */
			readonly options: readonly { readonly flag: string; readonly value?: string }[]
	  }
)

const commandSpecs = [
	{
		name: "upgrade",
		summary: "install the newest version with the tool that installed this copy (npm or Bun)",
		file: false,
	},
	{
		name: "serve",
		summary: "preview a file as HTML in the browser, without the terminal interface",
		file: true,
		options: [
			{ flag: "--port", value: "N" },
			{ flag: "--root", value: "dir" },
			{ flag: "--no-update-check" },
		],
	},
] as const satisfies readonly CommandSpec[]

export type CommandName = (typeof commandSpecs)[number]["name"]

/** A command line that names a command and gives it what it takes. */
export interface CommandInvocation {
	readonly name: CommandName
	/** The command's file, as typed, or null when it takes none. */
	readonly file: string | null
}

const optionUsage = ({ flag, value }: { readonly flag: string; readonly value?: string }) =>
	`[${value === undefined ? flag : `${flag} ${value}`}]`

/** A command without a file takes nothing else. */
const commandUsage = (spec: CommandSpec): string =>
	[`house ${spec.name}`, ...(spec.file ? ["<file>", ...spec.options.map(optionUsage)] : [])].join(
		" ",
	)

/** `--help`'s usage lines for the commands. */
export const commandUsageLines = commandSpecs.map(commandUsage)

/** `--help`'s list of commands, one per line, with what each does. */
export const commandSummaryLines = commandSpecs.map(
	(spec) => `${spec.name}${spec.file ? " <file>" : ""}`.padEnd(15) + spec.summary,
)

const fileProblem = (file: string): string | null => {
	try {
		return statSync(file).isDirectory() ? "it is a folder, not a file" : null
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code
		return code === "ENOENT" || code === "ENOTDIR" ? "there is no such file" : String(err)
	}
}

/**
 * Finds the command that `args` names and checks that the command line gives it exactly what it
 * takes. Returns null when the first word names no command, and an error message (without the
 * `house:` prefix) when the command line doesn't fit the command.
 */
export const findCommand = (args: {
	readonly words: readonly string[]
	readonly flags: readonly string[]
}): CommandInvocation | { readonly error: string } | null => {
	const [name, ...rest] = args.words
	const spec: CommandSpec | undefined = commandSpecs.find((command) => command.name === name)
	if (spec === undefined) return null
	const usage = commandUsage(spec)
	if (!spec.file) {
		if (rest.length === 0 && args.flags.length === 0)
			return { name: spec.name as CommandName, file: null }
		return { error: `run "${usage}" on its own, without options or other words` }
	}
	const accepted = new Set(spec.options.map(({ flag }) => flag))
	const refused = args.flags.find((flag) => !accepted.has(flag))
	if (refused !== undefined) return { error: `${spec.name} does not take ${refused}: ${usage}` }
	const [file, extra] = rest
	if (file === undefined || file === "") return { error: `${spec.name} needs a file: ${usage}` }
	if (extra !== undefined) {
		return { error: `${spec.name} takes one file, not also "${extra}": ${usage}` }
	}
	const problem = fileProblem(file)
	if (problem !== null) return { error: `cannot ${spec.name} "${file}": ${problem}` }
	return { name: spec.name as CommandName, file }
}
