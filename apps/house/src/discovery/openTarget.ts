import type { Stats } from "node:fs"
import { lstat, readdir, realpath, stat } from "node:fs/promises"
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path"
import { isIgnoredByGit } from "@house/ui/file-navigator"
import { allowedExtensions, fileExclusion, HARD_SKIPS } from "./policy.ts"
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

/**
 * Where `house open <file>` starts: the folder to browse and the file to select (DESIGN.md §7.4).
 * A file inside the discovery root keeps that root; one outside it browses its own folder. A file
 * the scanner would not list is an error. Links are followed to the real file, as the scanner lists
 * real files and never a link, and "inside" is decided on real folders. Names below the root are
 * the ones the folders hold, so `notes/TODO.md` selects `Notes/todo.md` on a disk that ignores case.
 * `file` exists and is not a folder: fast-exit checked it. Errors have no `house:` prefix.
 */
export const resolveOpenTarget = async ({
	file,
	cwd,
	discoveryRoot,
	show,
	extensions,
}: {
	readonly file: string
	readonly cwd: string
	/** The root `defaultRoot` or the working directory gives. */
	readonly discoveryRoot: string
	readonly show: readonly ShowCategory[]
	readonly extensions: readonly string[]
}): Promise<{ readonly root: string; readonly path: string } | { readonly error: string }> => {
	const cannot = `cannot open "${file}"`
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
		const opened = (await lstat(typedPath)).isSymbolicLink() ? realFile : typedPath
		root = dirname(opened)
		path = join(root, await listedName(root, basename(opened)))
	}
	switch (fileExclusion({ show, extensions })(path)) {
		case "skipped-folder":
			return { error: `${cannot}: house never lists files in ${listOf(HARD_SKIPS, "or")}` }
		case "hidden-file":
			return { error: `${cannot}: it is hidden; to show hidden files, use --show hidden` }
		case "hidden-folder":
			return {
				error: `${cannot}: it is in a hidden folder; to show hidden files, use --show hidden`,
			}
		case "extension": {
			const extension = extname(basename(path)).slice(1)
			const add = extension === "" ? "" : `; to add .${extension} files, use --ext ${extension}`
			const listed = listOf([...allowedExtensions(extensions)], "and")
			return { error: `${cannot}: house lists only ${listed} files${add}` }
		}
		case null:
			break
	}
	if (!show.includes("gitignored") && (await isIgnoredByGit(await realpath(root), realFile))) {
		return { error: `${cannot}: git ignores it; to show ignored files, use --show gitignored` }
	}
	return { root, path }
}
