/**
 * Finds out which tool installed the running copy of house.
 *
 * A wrong answer would upgrade a different copy, so two things must agree: the path of the running
 * program, and the global folder that the tool on PATH says it uses. Anything else is "unknown",
 * which includes version managers (mise, Volta) that give every package its own npm folder.
 */

import { readFile, realpath } from "node:fs/promises"
import { delimiter, dirname, isAbsolute, join } from "node:path"
import pkg from "../../package.json" with { type: "json" }

const PROGRAM_PACKAGE = `${pkg.name}-${process.platform}-${process.arch}`
const TOOL_QUERY_LIMIT_MS = 10_000

export type Env = Readonly<Record<string, string | undefined>>

export interface ToolInstall {
	readonly kind: "npm" | "Bun"
	/** The tool's executable, and the environment and folder to run it with. */
	readonly tool: string
	readonly env: Env
	readonly cwd: string
	/** The tool's global `node_modules`. */
	readonly modules: string
	/** Folder of the main package, which holds the launcher. */
	readonly launcherPackage: string
	/** Folder of the platform package, which holds the program that is running. */
	readonly programPackage: string
	readonly program: string
	/** Files the tool rewrites during an upgrade, besides the two packages. */
	readonly records: readonly string[]
}

export type Install =
	| ToolInstall
	| { readonly kind: "standalone"; readonly program: string }
	| { readonly kind: "unknown"; readonly program: string }

/**
 * Without relative entries, a file called `npm` in the folder house was started from can't run
 * instead of the real one. Also applies to what npm itself starts, such as `node`.
 */
const withAbsolutePath = (env: Env): Env => ({
	...env,
	PATH: (env.PATH ?? "").split(delimiter).filter(isAbsolute).join(delimiter),
})

const query = async (
	tool: string,
	args: readonly string[],
	cwd: string,
	env: Env,
): Promise<string> => {
	const child = Bun.spawn([tool, ...args], {
		cwd,
		env,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "ignore",
		timeout: TOOL_QUERY_LIMIT_MS,
	})
	const output = await new Response(child.stdout).text()
	return (await child.exited) === 0 ? output : ""
}

const isSameFolder = async (reported: string | undefined, folder: string): Promise<boolean> =>
	reported !== undefined && isAbsolute(reported) && (await realpath(reported)) === folder

const detectNpm = async (program: string, env: Env): Promise<ToolInstall | null> => {
	const suffix = join("/lib/node_modules", pkg.name, "node_modules", PROGRAM_PACKAGE, "bin/house")
	if (!program.endsWith(suffix)) return null
	const prefix = program.slice(0, -suffix.length) || "/"
	const modules = join(prefix, "lib/node_modules")
	// npm ignores the project settings (.npmrc) of this folder for global commands.
	const cwd = join(prefix, "lib")
	const tool = Bun.which("npm", { PATH: env.PATH ?? "" })
	if (tool === null) return null
	const reported = (await query(tool, ["root", "-g", "--no-update-notifier"], cwd, env)).trim()
	if (!(await isSameFolder(reported, modules))) return null
	const launcherPackage = join(modules, pkg.name)
	return {
		kind: "npm",
		tool,
		env,
		cwd,
		modules,
		launcherPackage,
		programPackage: join(launcherPackage, "node_modules", PROGRAM_PACKAGE),
		program,
		records: [join(prefix, "bin/house")],
	}
}

const detectBun = async (program: string, env: Env): Promise<ToolInstall | null> => {
	const suffix = join("/node_modules", PROGRAM_PACKAGE, "bin/house")
	if (!program.endsWith(join("/install/global", suffix))) return null
	// Bun reads bunfig.toml and .npmrc from the folder it runs in. Running it here, and not where
	// house was started, keeps a downloaded project from choosing the registry.
	const cwd = program.slice(0, -suffix.length)
	const manifest = JSON.parse(await readFile(join(cwd, "package.json"), "utf8")) as {
		readonly dependencies?: Readonly<Record<string, string>>
	}
	if (manifest.dependencies?.[pkg.name] === undefined) return null
	const tool = Bun.which("bun", { PATH: env.PATH ?? "" })
	if (tool === null) return null
	// The first line is "<global folder> node_modules (<count>)".
	const listing = await query(tool, ["pm", "ls", "-g"], cwd, env)
	const reported = listing.match(/^(.+) node_modules \(/)?.[1]
	if (!(await isSameFolder(reported, cwd))) return null
	const modules = join(cwd, "node_modules")
	return {
		kind: "Bun",
		tool,
		env,
		cwd,
		modules,
		launcherPackage: join(modules, pkg.name),
		programPackage: join(modules, PROGRAM_PACKAGE),
		program,
		records: [
			join(cwd, "package.json"),
			join(cwd, "bun.lock"),
			join(cwd, "bun.lockb"),
			join(dirname(dirname(cwd)), "bin/house"),
		],
	}
}

/** Only reads, and never throws: a copy it can't explain is "unknown". */
export const detectInstall = async (
	execPath: string = process.execPath,
	env: Env = process.env,
	compiled: boolean = Bun.main.startsWith("/$bunfs/"),
): Promise<Install> => {
	try {
		const program = await realpath(execPath)
		const toolEnv = withAbsolutePath(env)
		const install = (await detectNpm(program, toolEnv)) ?? (await detectBun(program, toolEnv))
		if (install !== null) return install
		if (compiled && !program.includes("/node_modules/")) return { kind: "standalone", program }
	} catch {
		// Something about this copy is not as expected, so house must not touch it.
	}
	return { kind: "unknown", program: execPath }
}

export const installCommand = (kind: ToolInstall["kind"], version: string): string =>
	`${kind === "npm" ? "npm install" : "bun add"} -g ${pkg.name}@${version}`

/**
 * `installCommand` for the tool itself. No shell is involved, so nothing needs quoting. Both tools
 * trust the package list they downloaded for a few minutes, and a version published since then is
 * missing from it, so make them ask again.
 */
export const installArgs = (kind: ToolInstall["kind"], version: string): readonly string[] =>
	kind === "npm"
		? ["install", "-g", "--prefer-online", `${pkg.name}@${version}`]
		: ["add", "-g", "--no-cache", `${pkg.name}@${version}`]

/** How to upgrade a copy that `house upgrade` does not support, one command or address per line. */
export const manualSteps = (kind: "standalone" | "unknown"): readonly string[] =>
	kind === "standalone"
		? ["https://github.com/carlesandres/house/releases/latest"]
		: [installCommand("npm", "latest"), installCommand("Bun", "latest")]
