import { lstat, realpath } from "node:fs/promises"
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { isIgnoredByGit } from "@house/ui/file-navigator"
import { allowedExtensions, fileExclusion, HARD_SKIPS } from "./policy.ts"
import type { ShowCategory } from "./show.ts"

const isInside = (folder: string, path: string): boolean => {
	const rel = relative(folder, path)
	return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)
}

/** Where a link sits on the way from `root` to the file at `path`, the file included. The
 *  scanner follows no links, so it lists neither a linked file nor anything in a linked folder. */
const linkOnTheWay = async (root: string, path: string): Promise<"file" | "folder" | null> => {
	const parts = relative(root, path).split(sep)
	for (let i = 1; i <= parts.length; i++) {
		if ((await lstat(join(root, ...parts.slice(0, i)))).isSymbolicLink()) {
			return i === parts.length ? "file" : "folder"
		}
	}
	return null
}

/** `a, b and c`, or `a, b or c`. */
const listOf = (items: readonly string[], last: "and" | "or"): string =>
	items.length === 1 ? items[0]! : `${items.slice(0, -1).join(", ")} ${last} ${items.at(-1)!}`

/**
 * Where `house open <file>` starts: the folder to browse and the file to select (DESIGN.md §7.4).
 * A file inside the discovery root keeps that root; one outside it browses its own folder, unless
 * `--root` was given, which is an error. So is a file the scanner would not list. `file` exists
 * and is not a folder: fast-exit checked it. Errors have no `house:` prefix.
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
	const path = resolve(cwd, file)
	const cannot = `cannot open "${file}"`
	let root = discoveryRoot
	if (!isInside(discoveryRoot, path)) {
		if (cliRoot !== null) return { error: `${cannot}: it is outside --root "${cliRoot}"` }
		root = dirname(path)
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
	const link = await linkOnTheWay(root, path)
	if (link !== null) {
		const what = link === "file" ? "it is a link" : "it is in a linked folder"
		const real = await realpath(path)
		return { error: `${cannot}: ${what}, which house doesn't follow; open ${real} instead` }
	}
	// The scanner lists the real root; below it, no link is on the way.
	const physicalRoot = await realpath(root)
	const physicalPath = join(physicalRoot, relative(root, path))
	if (!show.includes("gitignored") && (await isIgnoredByGit(physicalRoot, physicalPath))) {
		return { error: `${cannot}: git ignores it; to show ignored files, use --show gitignored` }
	}
	return { root, path }
}
