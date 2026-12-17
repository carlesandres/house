import { delimiter, isAbsolute, relative, sep } from "node:path"
import { realpath } from "node:fs/promises"

/**
 * What git says about a listed path:
 * - `file`: a tracked regular file.
 * - `symlink`: a tracked symbolic link.
 * - `repository`: a submodule or an untracked repository inside this one. Git does not list
 *   its files, so the scanner asks git again inside it.
 * - `untracked`: an untracked path that git does not ignore. Git does not say whether it is a
 *   symbolic link, so the scanner checks when it needs to know.
 */
export type GitEntryKind = "file" | "symlink" | "repository" | "untracked"

export interface GitEntry {
	/** Path relative to the listed directory, with `/` separators and no trailing slash. */
	readonly path: string
	readonly kind: GitEntryKind
}

/** A started listing. `null` from `startGitListing` means "not in a usable repo": walk instead. */
export interface GitListing {
	/** Tracked files. Ready first: git reads them from its index without walking the folder. */
	readonly tracked: Promise<readonly GitEntry[]>
	/** Untracked files that no ignore rule matches, and folders git could not read. */
	readonly untracked: Promise<{
		readonly entries: readonly GitEntry[]
		readonly unreadable: readonly string[]
	}>
	readonly cancel: () => void
}

const inside = (root: string, path: string): boolean => {
	const candidate = relative(root, path)
	return (
		candidate === "" ||
		(!candidate.startsWith(`..${sep}`) && candidate !== ".." && !isAbsolute(candidate))
	)
}

/**
 * Finds the user's git on `PATH`, never inside the opened folder, so a cloned folder can't supply
 * its own `git`. Relative `PATH` entries (`.`, an empty entry, `bin`) resolve against the working
 * directory, which is often the opened folder, so they are dropped, as are entries inside the
 * opened folder. A git that resolves, through symbolic links, into the opened folder is skipped
 * and the search goes on along `PATH`.
 */
export const findGit = async (opened: readonly string[]): Promise<string | null> => {
	const within = (path: string): boolean => opened.some((root) => inside(root, path))
	const entries = (process.env.PATH ?? "")
		.split(delimiter)
		.filter((entry) => isAbsolute(entry) && !within(entry))
	for (const entry of entries) {
		const found = Bun.which("git", { PATH: entry })
		if (!found || within(found)) continue
		try {
			if (!within(await realpath(found))) return found
		} catch {
			// A dangling link: keep looking.
		}
	}
	return null
}

// Variables that point git at a specific repository. House lists the opened folder, so git must
// find the repository from there, as it would in a shell started in that folder.
const REPOSITORY_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]

const gitEnvironment = (): Record<string, string | undefined> => {
	// `GIT_NO_LAZY_FETCH` stops a partial clone from fetching a missing object, which could run
	// a program the repo's config names (`core.sshCommand`). Git before 2.44 ignores it; `ls-files`
	// doesn't read file contents, so those versions are unlikely to fetch anyway.
	const env: Record<string, string | undefined> = {
		...process.env,
		LC_ALL: "C",
		GIT_NO_LAZY_FETCH: "1",
	}
	for (const name of REPOSITORY_VARIABLES) delete env[name]
	return env
}

interface Run {
	readonly done: Promise<{
		readonly code: number
		readonly stdout: string
		readonly stderr: string
	}>
	readonly kill: () => void
}

const run = (git: string, directory: string, args: readonly string[]): Run => {
	// `core.fsmonitor` names a program git runs to learn what changed. A repo's own `.git/config`
	// can set it, so a cloned folder could make git run anything; `-c` overrides it on every call.
	// `--no-optional-locks` stops git from rewriting the index while house only reads it.
	const child = Bun.spawn(
		[git, "--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
		{ cwd: directory, env: gitEnvironment(), stdin: "ignore", stdout: "pipe", stderr: "pipe" },
	)
	const done = Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]).then(([stdout, stderr, code]) => ({ code, stdout, stderr }))
	const kill = (): void => {
		if (child.exitCode === null && child.signalCode === null) child.kill()
	}
	return { done, kill }
}

const fields = (stdout: string): string[] => {
	const values = stdout.split("\0")
	if (values.at(-1) === "") values.pop()
	return values
}

// `--stage` lines are `<mode> <object> <stage>\t<path>`. A file with a merge conflict has one line
// per stage, next to each other.
const parseTracked = (stdout: string): GitEntry[] => {
	const entries: GitEntry[] = []
	let previous = ""
	for (const line of fields(stdout)) {
		const tab = line.indexOf("\t")
		const path = line.slice(tab + 1)
		if (tab < 0 || path === previous) continue
		previous = path
		const mode = line.slice(0, line.indexOf(" "))
		entries.push({
			path,
			kind: mode === "160000" ? "repository" : mode === "120000" ? "symlink" : "file",
		})
	}
	return entries
}

const parseUntracked = (stdout: string): GitEntry[] =>
	fields(stdout).map((path) =>
		path.endsWith("/")
			? { path: path.slice(0, -1), kind: "repository" as const }
			: { path, kind: "untracked" as const },
	)

const UNREADABLE = /^warning: could not open directory '(.*)': /gm

/**
 * Starts listing `physicalDirectory` with git. `opened` holds the opened folder's lexical and
 * physical paths, where git must never be looked up. It runs
 * `ls-files --cached --stage` for tracked files and
 * `ls-files --others --exclude-standard` for untracked ones that no `.gitignore`, `.git/info/exclude`
 * or global ignore file excludes. Both run at once, so tracked files can be shown before git has
 * walked the folder for untracked ones.
 *
 * Resolves to `null`, and the caller walks the folder instead, when git is missing or can't be
 * started, the folder is not in a repo, git refuses the repo (for example its `safe.directory`
 * ownership check), or the folder sits below the repo's top and is itself ignored: inside an
 * ignored folder git lists only tracked files, so a folder ignored by a parent's `*` would look
 * empty. A repo's top folder is never ignored, even when a `*` rule matches `.` there.
 */
export const startGitListing = async (
	physicalDirectory: string,
	opened: readonly string[],
): Promise<GitListing | null> => {
	const git = await findGit(opened)
	if (!git) return null
	const started: Run[] = []
	const cancel = (): void => {
		for (const child of started) child.kill()
	}
	let prefix: Run, ignored: Run, tracked: Run, untracked: Run
	try {
		const start = (args: readonly string[]): Run => {
			const child = run(git, physicalDirectory, args)
			started.push(child)
			return child
		}
		prefix = start(["rev-parse", "--show-prefix"])
		ignored = start(["check-ignore", "-q", "--", "."])
		tracked = start(["ls-files", "-z", "--cached", "--stage"])
		untracked = start(["ls-files", "-z", "--others", "--exclude-standard"])
	} catch {
		// Git vanished after the lookup, or the folder can't be entered: walk instead.
		cancel()
		return null
	}
	const [top, check, list] = await Promise.all([prefix.done, ignored.done, tracked.done])
	// `check-ignore` exits 0 when the path is ignored, 1 when it is not, 128 on errors.
	const ignoredBelowTop = check.code === 0 && top.stdout.trim() !== ""
	if (top.code !== 0 || check.code > 1 || ignoredBelowTop || list.code !== 0) {
		cancel()
		await untracked.done.catch(() => {})
		return null
	}
	const others = untracked.done.then(({ code, stdout, stderr }) => {
		if (code !== 0)
			throw new Error(`git could not list untracked files: ${stderr.trim() || `exit ${code}`}`)
		return {
			entries: parseUntracked(stdout),
			unreadable: [...stderr.matchAll(UNREADABLE)].map((match) => match[1]!.replace(/\/$/, "")),
		}
	})
	// A scan that stops early never reads this result; don't let its failure go unhandled.
	others.catch(() => {})
	return { tracked: Promise.resolve(parseTracked(list.stdout)), untracked: others, cancel }
}
