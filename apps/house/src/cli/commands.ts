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
			/** How usage lines show the options, when listing each one would be too long. */
			readonly optionsUsage?: string
			/** Added to the error for a folder, to say what to do instead. */
			readonly folderHint?: (folder: string) => string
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
	{
		name: "open",
		summary: "open house with exactly this file shown in the reader",
		file: true,
		// Every option of the terminal interface except --filter: open shows one exact file.
		options: [
			{ flag: "--root", value: "dir" },
			{ flag: "--theme", value: "id" },
			{ flag: "--tone", value: "mode" },
			{ flag: "--width", value: "N" },
			{ flag: "--wrap" },
			{ flag: "--no-wrap" },
			{ flag: "--align", value: "mode" },
			{ flag: "--auto-hide-sidebar" },
			{ flag: "--no-auto-hide-sidebar" },
			{ flag: "--show", value: "list" },
			{ flag: "--focus", value: "mode" },
			{ flag: "--order", value: "mode" },
			{ flag: "--ext", value: "list" },
			{ flag: "--no-update-check" },
		],
		optionsUsage: "[options]",
		folderHint: (folder: string) => `to browse it, use --root "${folder}"`,
	},
] as const satisfies readonly CommandSpec[]

type InvocationOf<S> = S extends { readonly name: infer N; readonly file: true }
	? { readonly name: N; readonly file: string }
	: S extends { readonly name: infer N }
		? { readonly name: N }
		: never

/** A command line that names a command and gives it what it takes: its file, as typed, if any. */
export type CommandInvocation = InvocationOf<(typeof commandSpecs)[number]>

const optionUsage = ({ flag, value }: { readonly flag: string; readonly value?: string }) =>
	`[${value === undefined ? flag : `${flag} ${value}`}]`

/** A command without a file takes nothing else. */
const commandUsage = (spec: CommandSpec): string => {
	if (!spec.file) return `house ${spec.name}`
	const options = spec.optionsUsage ?? spec.options.map(optionUsage).join(" ")
	return `house ${spec.name} <file> ${options}`
}

/** `--help`'s usage lines for the commands. */
export const commandUsageLines = commandSpecs.map(commandUsage)

/** `--help`'s list of commands, one per line, with what each does. */
export const commandSummaryLines = commandSpecs.map(
	(spec) => `${spec.name}${spec.file ? " <file>" : ""}`.padEnd(15) + spec.summary,
)

/** What is at `path`, or the error that stopped house from looking. */
const pathKind = (path: string): "file" | "folder" | "nothing" | Error => {
	try {
		return statSync(path).isDirectory() ? "folder" : "file"
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code
		return code === "ENOENT" || code === "ENOTDIR" ? "nothing" : (err as Error)
	}
}

/** True when `path` names an existing file, for hints that suggest `house open`. */
export const isExistingFile = (path: string): boolean => pathKind(path) === "file"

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
		if (rest.length === 0 && args.flags.length === 0) {
			return { name: spec.name } as CommandInvocation
		}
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
	const kind = pathKind(file)
	const cannot = `cannot ${spec.name} "${file}"`
	if (kind === "folder") {
		const hint = spec.folderHint === undefined ? "" : `; ${spec.folderHint(file)}`
		return { error: `${cannot}: it is a folder, not a file${hint}` }
	}
	if (kind === "nothing") return { error: `${cannot}: there is no such file` }
	if (kind instanceof Error) return { error: `${cannot}: ${String(kind)}` }
	return { name: spec.name, file } as CommandInvocation
}
