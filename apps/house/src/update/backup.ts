import { cp, lstat, mkdtemp, readdir, readlink, rename, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

/** Changes whenever a file below `path` is replaced or edited, without reading large programs. */
const fingerprint = async (path: string): Promise<string> => {
	const stats = await lstat(path).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return null
		throw error
	})
	if (stats === null) return "absent"
	if (stats.isSymbolicLink()) return `link ${await readlink(path)}`
	if (!stats.isDirectory()) {
		return `file ${stats.ino} ${stats.size} ${stats.mtimeMs} ${stats.mode}`
	}
	const names = (await readdir(path)).sort()
	const children = await Promise.all(names.map((name) => fingerprint(join(path, name))))
	return `folder ${names.map((name, index) => `${name} (${children[index]})`).join(", ")}`
}

/**
 * While npm replaces `house`, it keeps the old folder next to it as `.house-<random>`. One that is
 * left behind by an interrupted npm makes later installs fail.
 */
const leftovers = async (path: string): Promise<readonly string[]> =>
	(await readdir(dirname(path)).catch(() => []))
		.filter((name) => name.startsWith(`.${basename(path)}-`))
		.map((name) => join(dirname(path), name))

const copy = (from: string, to: string): Promise<void> =>
	cp(from, to, { recursive: true, verbatimSymlinks: true })

export interface Backup {
	/** Where the copies are. Tell the user if `restore` fails. */
	readonly directory: string
	/** Puts back every path that changed. Returns false when nothing had changed. */
	readonly restore: () => Promise<boolean>
	readonly remove: () => Promise<void>
}

/** Copies files and folders, including the fact that one does not exist, to a private folder. */
export const backUp = async (paths: readonly string[]): Promise<Backup> => {
	// Readable by this user only, with an unpredictable name.
	const directory = await mkdtemp(join(tmpdir(), "house-upgrade-"))
	const remove = (): Promise<void> => rm(directory, { recursive: true, force: true })
	const saved: { path: string; copied: string; before: string; hidden: readonly string[] }[] = []
	try {
		for (const [index, path] of paths.entries()) {
			const before = await fingerprint(path)
			const copied = join(directory, String(index))
			if (before !== "absent") await copy(path, copied)
			saved.push({ path, copied, before, hidden: await leftovers(path) })
		}
	} catch (error) {
		await remove()
		throw error
	}
	return {
		directory,
		remove,
		restore: async () => {
			let changed = false
			for (const { path, copied, before, hidden } of saved) {
				for (const leftover of await leftovers(path)) {
					if (!hidden.includes(leftover)) await rm(leftover, { recursive: true, force: true })
				}
				if ((await fingerprint(path)) === before) continue
				changed = true
				if (before === "absent") {
					await rm(path, { recursive: true, force: true })
					continue
				}
				// Copy next to the original first, so that running out of space can't lose both. npm
				// ignores names that start with a dot.
				const incoming = join(dirname(path), `.${basename(path)}-restore-${process.pid}`)
				try {
					await copy(copied, incoming)
					await rm(path, { recursive: true, force: true })
					await rename(incoming, path)
				} finally {
					await rm(incoming, { recursive: true, force: true })
				}
			}
			return changed
		},
	}
}
