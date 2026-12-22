import { realpath } from "node:fs/promises"
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path"
import { isIgnoredByGit } from "@house/ui/file-navigator"
import { allowedExtensions, fileExclusion, HARD_SKIPS } from "./policy.ts"
import type { ShowCategory } from "./show.ts"

const isInside = (folder: string, path: string): boolean => {
	const rel = relative(folder, path)
	return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)
}

/** `a, b and c`, or `a, b or c`. */
const listOf = (items: readonly string[], last: "and" | "or"): string =>
	items.length === 1 ? items[0]! : `${items.slice(0, -1).join(", ")} ${last} ${items.at(-1)!}`

/**
 * Where `house open <file>` starts: the folder to browse and the file to select (DESIGN.md §7.4).
 * A file inside the discovery root keeps that root; one outside it browses its own folder, unless
 * `--root` was given, which is an error. So is a file the scanner would not list. Links are
 * followed to the real file, as the scanner lists real files and never a link, and "inside" is
 * decided on real paths. `file` exists and is not a folder: fast-exit checked it. Errors have no
 * `house:` prefix. The discovery root exists: `main` checks a `--root` first.
 */
export const resolveOpenTarget = async ({
	file,
	cwd,
	cliRoot,
	discoveryRoot,
	show,
	extensions,
}: {
	readonly file: string
	readonly cwd: string
	/** `--root` as typed, or null. */
	readonly cliRoot: string | null
	/** The root `--root`, `defaultRoot` or the working directory gives. */
	readonly discoveryRoot: string
	readonly show: readonly ShowCategory[]
	readonly extensions: readonly string[]
}): Promise<{ readonly root: string; readonly path: string } | { readonly error: string }> => {
	const cannot = `cannot open "${file}"`
	const realFile = await realpath(resolve(cwd, file))
	const realDiscoveryRoot = await realpath(discoveryRoot)
	// `root` is what the navigator gets, and `path` the file as it lists it: below `root`.
	let root = discoveryRoot
	let physicalRoot = realDiscoveryRoot
	let path = join(discoveryRoot, relative(realDiscoveryRoot, realFile))
	if (!isInside(realDiscoveryRoot, realFile)) {
		if (cliRoot !== null) return { error: `${cannot}: it is outside --root "${cliRoot}"` }
		root = physicalRoot = dirname(realFile)
		path = realFile
	}
	switch (fileExclusion(path, { show, extensions })) {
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
	if (!show.includes("gitignored") && (await isIgnoredByGit(physicalRoot, realFile))) {
		return { error: `${cannot}: git ignores it; to show ignored files, use --show gitignored` }
	}
	return { root, path }
}
