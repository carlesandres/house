import { devNull } from "node:os"
import { delimiter, isAbsolute, join, relative, sep } from "node:path"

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

/**
 * Finds the user's git on `PATH` with `Bun.which`, from absolute `PATH` folders only. Any absolute
 * folder counts, including one inside the opened folder, such as `~/.local/bin` for `house ~`.
 * A relative entry (`.`, `bin`) names a folder relative to the working directory, which is often
 * the opened folder, so a cloned folder could supply its own `git`: those entries are dropped, and
 * so are empty ones, which a shell reads as `.`. `Bun.which` then sees only absolute folders: its
 * `PATH` option replaces the environment's, and it joins each entry with `git` as given, using
 * its `cwd` option only for names that contain `/` (Bun 1.3.14, `src/which/which.zig`).
 */
export const findGit = (): string | null => {
	const PATH = absolutePath()
	return PATH === "" ? null : Bun.which("git", { PATH })
}

/** `PATH` with only its absolute entries. Git gets it too, so nothing git starts by name, nor a
 * wrapper standing in for git, can come from a relative entry. */
const absolutePath = (): string =>
	(process.env.PATH ?? "").split(delimiter).filter(isAbsolute).join(delimiter)

/**
 * How long one git command may run before house stops it. It bounds a git that hangs, for example
 * on a stalled network file system; a listing that times out is treated like one that failed.
 * Git lists a 100,000-file tree in about 0.1 s, so this leaves room for very large or cold trees.
 */
export const GIT_TIMEOUT_MS = 30_000

// Variables that point git at a specific repository. House lists the opened folder, so git must
// find the repository from there, as it would in a shell started in that folder.
const REPOSITORY_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]

const gitEnvironment = (): Record<string, string | undefined> => {
	// A cloned folder is untrusted and git reads its `.git/config`, so git must not reach the
	// network or start a transport helper, either of which can run a program that config names
	// (`core.sshCommand`, `remote.<name>.vcs`). `GIT_NO_LAZY_FETCH` stops a partial clone from
	// fetching a missing object (git 2.44 and newer; `ls-files` doesn't read file contents, so
	// older versions are unlikely to fetch anyway), and an empty `GIT_ALLOW_PROTOCOL` allows no
	// transport at all. `LC_ALL=C` keeps git's warnings in English so house can parse them.
	const env: Record<string, string | undefined> = {
		...process.env,
		PATH: absolutePath(),
		LC_ALL: "C",
		GIT_NO_LAZY_FETCH: "1",
		GIT_ALLOW_PROTOCOL: "",
	}
	for (const name of REPOSITORY_VARIABLES) delete env[name]
	return env
}

/**
 * Options on every git call. A repo's own `.git/config` could otherwise make git run a program:
 * `core.fsmonitor` names one git runs to learn what changed, and hooks run from
 * `core.hooksPath`. `--no-optional-locks` stops git from rewriting the index while house only
 * reads it, which would also wake the file watcher.
 */
const LOCKED_DOWN = [
	"--no-pager",
	"--no-optional-locks",
	"-c",
	"core.fsmonitor=false",
	"-c",
	`core.hooksPath=${devNull}`,
]

interface Run {
	readonly done: Promise<{
		readonly code: number
		readonly stdout: string
		readonly stderr: string
	}>
	readonly kill: () => void
}

const run = (git: string, directory: string, args: readonly string[]): Run => {
	const child = Bun.spawn([git, ...LOCKED_DOWN, ...args], {
		cwd: directory,
		env: gitEnvironment(),
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
		timeout: GIT_TIMEOUT_MS,
	})
	const done = Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]).then(([stdout, stderr, code]) =>
		// Stopped by the timeout or by `kill`: never trust what it printed.
		child.signalCode === null
			? { code, stdout, stderr }
			: { code: -1, stdout: "", stderr: `git was stopped (${child.signalCode})` },
	)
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

// Clean and smudge filters are programs that a repo's config names and its `.gitattributes`
// applies to files. `ls-files` lists paths without reading file contents, so it runs neither;
// overriding them anyway keeps that true if the listing ever compares contents. Git has no
// option that turns off every filter, so house asks git which ones are configured.
const FILTER_KEYS = "^filter\\..*\\.(clean|smudge|process|required)$"
// A name holding `=` or a line break can't be overridden with `-c name=value`.
const FILTER_NAME = /^filter\.[^=\r\n]*\.(clean|smudge|process|required)$/

/** `-c` options that empty every configured filter, or `null` if that isn't possible. */
const filterOverrides = (query: { code: number; stdout: string }): string[] | null => {
	// `git config --get-regexp` exits 1 when nothing matches.
	if (query.code === 1 && query.stdout === "") return []
	if (query.code !== 0) return null
	const names = fields(query.stdout)
	if (!names.every((name) => FILTER_NAME.test(name))) return null
	return names.flatMap((name) => ["-c", `${name}=${name.endsWith(".required") ? "false" : ""}`])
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
 * Starts listing `physicalDirectory` with git. It runs
 * `ls-files --cached --stage` for tracked files and
 * `ls-files --others --exclude-standard` for untracked ones that no `.gitignore`, `.git/info/exclude`
 * or global ignore file excludes. Both run at once, so tracked files can be shown before git has
 * walked the folder for untracked ones. They start once git has said which filters to turn off.
 *
 * Resolves to `null`, and the caller walks the folder instead, when git is missing or can't be
 * started, the folder is not in a repo, git refuses the repo (for example its `safe.directory`
 * ownership check), a configured filter can't be turned off, `signal` aborts, any command but the
 * untracked listing fails or times out, or the folder
 * sits below the repo's top and is itself ignored: inside an ignored folder git lists only tracked
 * files, so a folder ignored by a parent's `*` would look empty. A repo's top folder is never
 * ignored, even when a `*` rule matches `.` there.
 */
export const startGitListing = async (
	physicalDirectory: string,
	signal?: AbortSignal,
): Promise<GitListing | null> => {
	const git = findGit()
	if (!git || signal?.aborted) return null
	const started: Run[] = []
	const cancel = (): void => {
		for (const child of started) child.kill()
	}
	// Until the listing is returned and the caller takes over, an abort stops git here.
	signal?.addEventListener("abort", cancel)
	try {
		return await listWith(git, physicalDirectory, started, cancel, signal)
	} finally {
		signal?.removeEventListener("abort", cancel)
	}
}

const listWith = async (
	git: string,
	physicalDirectory: string,
	started: Run[],
	cancel: () => void,
	signal: AbortSignal | undefined,
): Promise<GitListing | null> => {
	const start = (args: readonly string[]): Run | null => {
		try {
			const child = run(git, physicalDirectory, args)
			started.push(child)
			return child
		} catch {
			// Git vanished after the lookup, or the folder can't be entered: walk instead.
			cancel()
			return null
		}
	}
	const prefix = start(["rev-parse", "--show-prefix"])
	const ignored = prefix && start(["check-ignore", "-q", "--", "."])
	const filters = ignored && start(["config", "--null", "--name-only", "--get-regexp", FILTER_KEYS])
	if (!prefix || !ignored || !filters) return null
	const query = await filters.done
	// An abort after the first three calls ended finds nothing to stop: don't start the listings.
	const overrides = signal?.aborted ? null : filterOverrides(query)
	const tracked = overrides && start([...overrides, "ls-files", "-z", "--cached", "--stage"])
	const untracked =
		tracked && start([...overrides, "ls-files", "-z", "--others", "--exclude-standard"])
	if (!untracked) {
		cancel()
		return null
	}
	const [top, check, list] = await Promise.all([prefix.done, ignored.done, tracked.done])
	// `check-ignore` exits 0 when the path is ignored, 1 when it is not, 128 on errors; a stopped
	// command reports -1.
	const checked = check.code === 0 || check.code === 1
	const ignoredBelowTop = check.code === 0 && top.stdout.trim() !== ""
	if (top.code !== 0 || !checked || ignoredBelowTop || list.code !== 0) {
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

/**
 * Whether the scanner, listing `physicalRoot` with git, would leave out the file at `physicalFile`
 * because git ignores it. Both are real paths, without links. It asks git the way the scanner
 * does: from the root, then again inside each nested repository on the way to the file. Where git
 * can't list a folder, the scanner walks it with no ignore rules, so nothing there is ignored.
 */
export const isIgnoredByGit = async (
	physicalRoot: string,
	physicalFile: string,
): Promise<boolean> => {
	const listing = await startGitListing(physicalRoot)
	if (!listing) return false
	try {
		const relativePath = relative(physicalRoot, physicalFile).split(sep).join("/")
		const tracked = await listing.tracked
		const untracked = await listing.untracked.then(
			({ entries }) => entries,
			() => null,
		)
		// Without the untracked list, git can't say; leave it to the scan.
		if (untracked === null) return false
		for (const entry of [...tracked, ...untracked]) {
			if (entry.kind !== "repository" && entry.path === relativePath) return false
			if (entry.kind === "repository" && relativePath.startsWith(`${entry.path}/`)) {
				return isIgnoredByGit(join(physicalRoot, entry.path), physicalFile)
			}
		}
		return true
	} finally {
		listing.cancel()
	}
}
