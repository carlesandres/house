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
			/** Present when the command takes a folder instead of a file too, with the flags it
			 *  accepts only then. */
			readonly folder?: { readonly options: readonly { readonly flag: string }[] }
			/** Present when a flag makes the command show the folder around its file, with the flags
			 *  it accepts with a file only together with that flag. With a folder, the flag changes
			 *  nothing. */
			readonly sidebar?: {
				readonly flag: string
				readonly options: readonly { readonly flag: string }[]
			}
	  }
)

const openSpec = {
	name: "open",
	summary: "read this file on its own (with --sidebar, in its folder), or browse this folder",
	file: true,
	// Every option of the terminal interface. --filter only with a folder: a file is shown exactly.
	// With a file, the options about the sidebar only with --sidebar (single-file mode has none).
	options: [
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
		{ flag: "--sidebar" },
		{ flag: "--no-update-check" },
	],
	optionsUsage: "[options]",
	folder: { options: [{ flag: "--filter" }] },
	sidebar: {
		flag: "--sidebar",
		options: [
			{ flag: "--order" },
			{ flag: "--focus" },
			{ flag: "--show" },
			{ flag: "--auto-hide-sidebar" },
			{ flag: "--no-auto-hide-sidebar" },
		],
	},
} as const satisfies CommandSpec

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
			// Not the reader's removed --root: here it sets which folder the preview may load from.
			{ flag: "--root", value: "dir" },
			{ flag: "--no-update-check" },
		],
	},
	openSpec,
] as const satisfies readonly CommandSpec[]

type InvocationOf<S> = S extends { readonly name: infer N; readonly folder: object }
	? | { readonly name: N; readonly file: string; readonly sidebar: boolean }
		| { readonly name: N; readonly folder: string }
	: S extends { readonly name: infer N; readonly file: true }
		? { readonly name: N; readonly file: string }
		: S extends { readonly name: infer N }
			? { readonly name: N }
			: never

/** The name of a command house defines. */
export type CommandName = (typeof commandSpecs)[number]["name"]

/** Every command house defines, in `--help`'s order. */
export const commandNames: readonly CommandName[] = commandSpecs.map(({ name }) => name)

/** A command line that names a command and gives it what it takes: its file or folder, as typed,
 *  if any. `sidebar` says whether `house open <file>` shows the folder around it. */
export type CommandInvocation = InvocationOf<(typeof commandSpecs)[number]>

const optionUsage = ({ flag, value }: { readonly flag: string; readonly value?: string }) =>
	`[${value === undefined ? flag : `${flag} ${value}`}]`

/** What a command takes, as usage lines show it: `<file>`, or `<file|folder>`. */
const pathUsage = (spec: CommandSpec): string =>
	!spec.file ? "" : spec.folder === undefined ? "<file>" : "<file|folder>"

/** A command without a file takes nothing else. */
const commandUsage = (spec: CommandSpec): string => {
	if (!spec.file) return `house ${spec.name}`
	const options = spec.optionsUsage ?? spec.options.map(optionUsage).join(" ")
	return `house ${spec.name} ${pathUsage(spec)} ${options}`
}

/** `--help`'s usage lines for the commands. */
export const commandUsageLines = commandSpecs.map(commandUsage)

/** The usage line of one command, as `--help` shows it. */
export const usageOf = (name: CommandName): string => commandUsage(findSpec(name)!)

/** `--help`'s list of commands, one per line, with what each does. */
export const commandSummaryLines = commandSpecs.map(
	(spec) => `${spec.name} ${pathUsage(spec)}`.trimEnd().padEnd(20) + spec.summary,
)

const flagsOf = (options: readonly { readonly flag: string }[]): string[] =>
	options.map(({ flag }) => flag)

/** The flags `house open` takes, grouped as its help shows them: with a file or a folder, also
 *  with a file and --sidebar or with a folder, and with a folder only. */
export const openOptionGroups = {
	always: flagsOf(openSpec.options).filter(
		(flag) => !flagsOf(openSpec.sidebar.options).includes(flag),
	),
	sidebar: flagsOf(openSpec.sidebar.options),
	folder: flagsOf(openSpec.folder.options),
}

/** What is at `path`, or the error that stopped house from looking. */
const pathKind = (path: string): "file" | "folder" | "nothing" | Error => {
	try {
		return statSync(path).isDirectory() ? "folder" : "file"
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code
		return code === "ENOENT" || code === "ENOTDIR" ? "nothing" : (err as Error)
	}
}

const findSpec = (name: string | undefined): CommandSpec | undefined =>
	commandSpecs.find((command) => command.name === name)

/** Every flag a command takes, with a file or with a folder. */
const acceptedFlags = (spec: CommandSpec): Set<string> =>
	spec.file
		? new Set([...spec.options, ...(spec.folder?.options ?? [])].map(({ flag }) => flag))
		: new Set()

/** True when `name` names a command house defines. */
export const isCommandName = (name: string | undefined): name is CommandName =>
	findSpec(name) !== undefined

/** Every flag `name` takes, with a file or with a folder, in the table's order. */
export const flagsOfCommand = (name: CommandName): string[] => [...acceptedFlags(findSpec(name)!)]

/** What `path` names, for hints that suggest `house open`: a file, a folder, or neither. */
export const existingKind = (path: string): "file" | "folder" | null => {
	const kind = pathKind(path)
	return kind === "file" || kind === "folder" ? kind : null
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
	const spec = findSpec(name)
	if (spec === undefined) return null
	const usage = commandUsage(spec)
	if (!spec.file) {
		if (rest.length === 0 && args.flags.length === 0) {
			return { name: spec.name } as CommandInvocation
		}
		return { error: `run "${usage}" on its own, without options or other words` }
	}
	const folderOnly = new Set((spec.folder?.options ?? []).map(({ flag }) => flag))
	const accepted = acceptedFlags(spec)
	const refused = args.flags.find((flag) => !accepted.has(flag))
	if (refused !== undefined) return { error: `${spec.name} does not take ${refused}: ${usage}` }
	const what = spec.folder === undefined ? "file" : "file or folder"
	const [path, extra] = rest
	if (path === undefined || path === "") return { error: `${spec.name} needs a ${what}: ${usage}` }
	if (extra !== undefined) {
		return { error: `${spec.name} takes one ${what}, not also "${extra}": ${usage}` }
	}
	const kind = pathKind(path)
	const cannot = `cannot ${spec.name} "${path}"`
	if (kind === "nothing") return { error: `${cannot}: there is no such ${what}` }
	if (kind instanceof Error) return { error: `${cannot}: ${String(kind)}` }
	if (kind === "folder") {
		if (spec.folder === undefined) return { error: `${cannot}: it is a folder, not a file` }
		return { name: spec.name, folder: path } as CommandInvocation
	}
	const folderFlag = args.flags.find((flag) => folderOnly.has(flag))
	if (folderFlag !== undefined) {
		return { error: `${spec.name} takes ${folderFlag} only with a folder, and "${path}" is a file` }
	}
	if (spec.sidebar === undefined) return { name: spec.name, file: path } as CommandInvocation
	const sidebar = args.flags.includes(spec.sidebar.flag)
	const needsSidebar = new Set(spec.sidebar.options.map(({ flag }) => flag))
	const sidebarFlag = sidebar ? undefined : args.flags.find((flag) => needsSidebar.has(flag))
	if (sidebarFlag !== undefined) {
		return {
			error: `${spec.name} "${path}" shows the file on its own, with no sidebar; to use ${sidebarFlag}, add ${spec.sidebar.flag}`,
		}
	}
	return { name: spec.name, file: path, sidebar } as CommandInvocation
}
