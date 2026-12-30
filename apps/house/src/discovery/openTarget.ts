import type { Stats } from "node:fs"
import { lstat, readdir, realpath, stat } from "node:fs/promises"
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path"
import { isIgnoredByGit } from "@house/ui/file-navigator"
import { allowedExtensions, fileExclusion, HARD_SKIPS, hasAllowedExtension } from "./policy.ts"
import type { ShowCategory } from "./show.ts"

/** True when two entries are the same file or folder on disk. */
const sameEntry = (a: Stats | null, b: Stats): boolean => a?.dev === b.dev && a.ino === b.ino

/**
 * `realFile`'s path below `folder`, or null when it is not below it. Folders are compared as the
 * same folder on disk, not by name, so on a disk that ignores case a path typed in another case is
 * still inside. A name such as `..notes.md` is below it too.
 */
const pathBelow = async (folder: string, realFile: string): Promise<string | null> => {
	const target = await stat(folder)
	for (let current = dirname(realFile); ; current = dirname(current)) {
		const entry = await stat(current).catch(() => null)
		if (sameEntry(entry, target)) return relative(current, realFile)
		if (dirname(current) === current) return null
	}
}

/** How a disk that ignores case and Unicode normalization (macOS by default) compares names. */
const folded = (name: string): string => name.normalize("NFC").toLowerCase()

/**
 * The name `folder` holds for `name`, which is what the scanner lists. On a disk that ignores case,
 * `TODO.md` can name `todo.md`; the entry that is the same file is the one meant. A name the folder
 * holds as typed, or one house can't check, stays as typed.
 */
const listedName = async (folder: string, name: string): Promise<string> => {
	const names = await readdir(folder).catch((): string[] => [])
	if (names.includes(name)) return name
	const target = await lstat(join(folder, name))
	for (const other of names.filter((other) => folded(other) === folded(name))) {
		const entry = await lstat(join(folder, other)).catch(() => null)
		if (sameEntry(entry, target)) return other
	}
	return name
}

/** `rel`, a path of real folders below `folder`, with each name as the scanner lists it. */
const listedRelative = async (folder: string, rel: string): Promise<string> => {
	let listed = ""
	for (const name of rel.split(sep)) {
		listed = join(listed, await listedName(join(folder, listed), name))
	}
	return listed
}

/** `a, b and c`, or `a, b or c`. */
const listOf = (items: readonly string[], last: "and" | "or"): string =>
	items.length === 1 ? items[0]! : `${items.slice(0, -1).join(", ")} ${last} ${items.at(-1)!}`

/** The error for a file whose extension house doesn't take, worded for what it does with it. */
const extensionError = (
	cannot: string,
	path: string,
	extensions: readonly string[],
	verb: "lists" | "opens",
): string => {
	const extension = extname(basename(path)).slice(1)
	const add = extension === "" ? "" : `; to add .${extension} files, use --ext ${extension}`
	const listed = listOf([...allowedExtensions(extensions)], "and")
	return `${cannot}: house ${verb} only ${listed} files${add}`
}

/** The file as `house open` opens it: as typed, except that a link to a file is followed. */
const openedPath = async (typedPath: string, realFile: string): Promise<string> =>
	(await lstat(typedPath)).isSymbolicLink() ? realFile : typedPath

/**
 * The file single-file mode shows (`house open <file>`, DESIGN.md §7.4): the file as typed, or the
 * file a link to it points to, and its folder. Nothing around it is scanned, so a hidden file, one
 * git ignores, or one in a folder the sidebar never lists opens too; only the extension must be
 * one house reads. `file` exists and is not a folder: fast-exit checked it. Errors have no
 * `house:` prefix.
 */
export const resolveSingleFile = async ({
	file,
	cwd,
	extensions,
}: {
	readonly file: string
	readonly cwd: string
	readonly extensions: readonly string[]
}): Promise<{ readonly root: string; readonly path: string } | { readonly error: string }> => {
	const typedPath = resolve(cwd, file)
	const path = await openedPath(typedPath, await realpath(typedPath))
	if (!hasAllowedExtension(extensions)(path))
		return { error: extensionError(`cannot open "${file}"`, path, extensions, "opens") }
	return { root: dirname(path), path }
}

/**
 * Where `house open <file> --sidebar` starts: the folder to browse and the file to select
 * (DESIGN.md §7.4). A file inside the discovery root keeps that root; one outside it browses its own
 * folder. `unlisted` names the kinds of file the sidebar must show for the session to list this
 * one: hidden, ignored by git, or both. A file in a folder the scanner never enters, or with an
 * extension it doesn't list, is an error. Links are followed to the real file, as the scanner lists
 * real files and never a link, and "inside" is decided on real folders. Names below the root are
 * the ones the folders hold, so `notes/TODO.md` selects `Notes/todo.md` on a disk that ignores case.
 * `file` exists and is not a folder: fast-exit checked it. Errors have no `house:` prefix.
 */
export const resolveOpenTarget = async ({
	file,
	cwd,
	discoveryRoot,
	extensions,
}: {
	readonly file: string
	readonly cwd: string
	/** The root `defaultRoot` or the working directory gives. */
	readonly discoveryRoot: string
	readonly extensions: readonly string[]
}): Promise<
	| { readonly root: string; readonly path: string; readonly unlisted: readonly ShowCategory[] }
	| { readonly error: string }
> => {
	const cannot = `cannot open "${file}" with --sidebar`
	const typedPath = resolve(cwd, file)
	const realFile = await realpath(typedPath)
	// `root` is what the navigator gets, and `path` the file as the scanner lists it: the root as
	// given, then real folders below it, since the scanner follows no links.
	let root = discoveryRoot
	let path: string
	const below = await pathBelow(discoveryRoot, realFile)
	if (below !== null) {
		path = join(discoveryRoot, await listedRelative(await realpath(discoveryRoot), below))
	} else {
		// Browse the file's folder as typed, as `house open <folder>` would. Only a linked file
		// itself, which the scanner never lists, is followed to the file it points to.
		const opened = await openedPath(typedPath, realFile)
		root = dirname(opened)
		path = join(root, await listedName(root, basename(opened)))
	}
	if (!hasAllowedExtension(extensions)(path))
		return { error: extensionError(`cannot open "${file}"`, path, extensions, "lists") }
	const unlisted: ShowCategory[] = []
	switch (fileExclusion({ show: [], extensions })(path)) {
		case "skipped-folder":
			return {
				error: `${cannot}: the sidebar never lists files in ${listOf(HARD_SKIPS, "or")}; to read it, open it without --sidebar`,
			}
		case "hidden-file":
		case "hidden-folder":
			unlisted.push("hidden")
			break
		case "extension":
		case null:
			break
	}
	if (await isIgnoredByGit(await realpath(root), realFile)) unlisted.push("gitignored")
	return { root, path, unlisted }
}

const KIND: Record<ShowCategory, string> = { hidden: "hidden", gitignored: "ignored by git" }
const OTHERS: Record<ShowCategory, string> = { hidden: "hidden", gitignored: "git-ignored" }

/** The dialog shown once at the start, over the open file: its title, the file's path, and what
 *  it says. */
export interface LaunchWarning {
	readonly title: string
	readonly context: string
	readonly message: string
}

/**
 * What the warning over `house open <file> --sidebar` says when the file is of a kind the sidebar
 * doesn't list (DESIGN.md §7.4), or null when there is nothing to say. The title says that the
 * sidebar lists more only when it does. `unlisted` are its kinds,
 * `cliShow` the kinds `--show` on the command line asked for, which need no warning, and
 * `settingsShow` those the config file or the environment already show.
 */
export const unlistedFileWarning = ({
	unlisted,
	cliShow,
	settingsShow,
}: {
	readonly unlisted: readonly ShowCategory[]
	readonly cliShow: readonly ShowCategory[]
	readonly settingsShow: readonly ShowCategory[]
}): Omit<LaunchWarning, "context"> | null => {
	const warned = unlisted.filter((kind) => !cliShow.includes(kind))
	if (warned.length === 0) return null
	const added = warned.filter((kind) => !settingsShow.includes(kind))
	const already = warned.filter((kind) => settingsShow.includes(kind))
	const others = (kinds: readonly ShowCategory[]) =>
		`${listOf(
			kinds.map((kind) => OTHERS[kind]),
			"and",
		)} files`
	const message = [
		`It is ${listOf(
			warned.map((kind) => KIND[kind]),
			"and",
		)}.`,
		...(added.length > 0
			? [`To list it, the sidebar will also show other ${others(added)} until you quit.`]
			: []),
		...(already.length > 0
			? [`Your settings already make the sidebar show ${others(already)}.`]
			: []),
	].join(" ")
	return {
		title: added.length > 0 ? "More files in the sidebar" : "Listed by your settings",
		message,
	}
}
