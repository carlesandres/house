import { basename, extname, join, relative, resolve, sep } from "node:path"
import { lstat, readdir, realpath, stat } from "node:fs/promises"
import { startGitListing, type GitEntry } from "./git.ts"
import type { DiscoveryPolicy, FileMetadata, FileRecord, ScanOptions, ScanResult } from "./types.ts"

interface Topology {
	readonly files: Map<string, FileRecord>
	readonly directories: Map<string, Set<string>>
}

const DEFAULT_BATCH_SIZE = 64
const slash = (value: string): string => value.split(sep).join("/")
const compare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)
const missing = (error: unknown): boolean =>
	typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"
const skipMissing = (error: unknown): void => {
	if (!missing(error)) throw error
}
const inside = (root: string, path: string): boolean => {
	const candidate = relative(root, path)
	return candidate === "" || (!candidate.startsWith(`..${sep}`) && candidate !== "..")
}
const thenable = <T>(value: T | Promise<T>): value is Promise<T> =>
	typeof value === "object" && value !== null && typeof (value as Promise<T>).then === "function"
const readStat = async (path: string): Promise<FileMetadata> => {
	const value = await stat(path)
	return { size: value.size, mtimeMs: value.mtimeMs }
}

const frozenRecord = (path: string, root: string, metadata: FileMetadata): FileRecord =>
	Object.freeze({
		absolutePath: path,
		relativePath: slash(relative(root, path)),
		basename: basename(path),
		extension: extname(path).toLowerCase(),
		size: metadata.size,
		mtimeMs: metadata.mtimeMs,
	})

const abort = (signal?: AbortSignal): void => {
	if (signal?.aborted) throw new DOMException("scan aborted", "AbortError")
}

export const normalizeRoot = (input: string): string => resolve(input)

export const physicalWatchRoot = async (input: string): Promise<string> => {
	const root = normalizeRoot(input)
	const rootStat = await stat(root)
	if (!rootStat.isDirectory()) throw new Error(`root is not a directory: ${root}`)
	return realpath(root)
}

/**
 * Lists the files under `input` that the policy includes.
 *
 * With `respectGitignore`, a folder inside a git repo is listed by asking git, so the list holds
 * exactly the files git shows: tracked files, plus untracked files that no ignore rule excludes.
 * Folders outside any repo, and repos git can't or won't list, are walked with no ignore rules,
 * and the walk asks git again for any repo it finds inside them. See `git.ts`.
 */
export const scanFiles = async (
	input: string,
	policyInput: DiscoveryPolicy,
	options: ScanOptions = {},
): Promise<ScanResult> => {
	const root = normalizeRoot(input)
	const policy = {
		recursive: policyInput.recursive ?? true,
		followSymlinks: policyInput.followSymlinks ?? false,
		respectGitignore: policyInput.respectGitignore ?? false,
		includeFile: policyInput.includeFile ?? (() => true),
		includeDirectory: policyInput.includeDirectory ?? (() => true),
	}
	const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
	const physicalRoot = await physicalWatchRoot(input)
	const topology: Topology = { files: new Map(), directories: new Map() }
	const extraRoots: string[] = []
	const metadata = options.metadata ?? readStat
	const batches: FileRecord[] = []
	const publish = (complete: boolean, withdrawn = false): void | Promise<void> => {
		if (batches.length === 0 && !complete && !withdrawn) return
		const next = batches.splice(0, batches.length)
		return options.onBatch?.(Object.freeze(next), complete, withdrawn)
	}
	const skipped = (lexicalPath: string): void =>
		options.onDiagnostic?.(new Error(`skipped directory: ${basename(lexicalPath)}`))
	const register = (physical: string, lexical: string): void => {
		const known = topology.directories.get(physical)
		if (known) known.add(lexical)
		else topology.directories.set(physical, new Set([lexical]))
	}
	const record = async (path: string, lexical: string): Promise<FileRecord | null> => {
		abort(options.signal)
		const allowed = policy.includeFile(lexical)
		if (thenable(allowed) ? !(await allowed) : !allowed) return null
		const value = metadata(path)
		const next = frozenRecord(lexical, root, thenable(value) ? await value : value)
		return inside(root, next.absolutePath) ? next : null
	}
	const add = (next: FileRecord | null): void | Promise<void> => {
		if (!next) return
		topology.files.set(next.relativePath, next)
		batches.push(next)
		if (batches.length >= batchSize) return publish(false)
	}
	// `verify`: the path came from git, whose index may be out of date (a tracked file replaced by
	// a symbolic link or a folder), so check on disk that it is still a regular file.
	const eligible: { path: string; lexical: string; verify: boolean }[] = []
	const flushEligible = async (): Promise<void> => {
		const pending = eligible.splice(0)
		if (pending.length === 0) return
		const records: (FileRecord | null)[] = Array.from({ length: pending.length }, () => null)
		const pendingMetadata: Promise<void>[] = []
		for (let index = 0; index < pending.length; index++) {
			const { path, lexical, verify } = pending[index]!
			const apply = (value: FileMetadata): void => {
				const next = frozenRecord(lexical, root, value)
				records[index] = inside(root, next.absolutePath) ? next : null
			}
			if (verify) {
				pendingMetadata.push(
					lstat(path)
						.then(async (entry) => {
							if (!entry.isFile()) return
							const value = metadata(path)
							apply(thenable(value) ? await value : value)
						})
						.catch(skipMissing),
				)
				continue
			}
			let value: FileMetadata | Promise<FileMetadata>
			try {
				value = metadata(path)
			} catch (error) {
				skipMissing(error)
				continue
			}
			if (thenable(value)) pendingMetadata.push(value.then(apply, skipMissing))
			else apply(value)
		}
		if (pendingMetadata.length) await Promise.all(pendingMetadata)
		for (const next of records) {
			const value = add(next)
			if (thenable(value)) await value
		}
	}
	/** Queues a regular file if the policy includes it, publishing a batch when one is full. */
	const offerFile = async (path: string, lexical: string, verify = false): Promise<void> => {
		try {
			const allowed = policy.includeFile(lexical)
			if (thenable(allowed) ? await allowed : allowed) eligible.push({ path, lexical, verify })
		} catch (error) {
			await flushEligible()
			throw error
		}
		if (eligible.length >= batchSize) await flushEligible()
	}
	const watchExternal = async (target: string): Promise<void> => {
		if (inside(physicalRoot, target) || extraRoots.some((path) => inside(path, target))) return
		extraRoots.push(target)
		const notified = options.onWatchRoot?.(target)
		if (thenable(notified)) await notified
	}
	/** Handles a directory, or a symbolic link to anything, found inside the root. */
	const enter = async (
		physicalPath: string,
		lexicalPath: string,
		isSymlink: boolean,
		ancestry: Set<string>,
	): Promise<void> => {
		try {
			if (isSymlink && !policy.followSymlinks) return
			const target = isSymlink ? await realpath(physicalPath) : physicalPath
			const targetStat = await stat(target)
			if (targetStat.isDirectory()) {
				if (ancestry.has(target)) return
				if ((targetStat.mode & 0o777) === 0) {
					skipped(lexicalPath)
					return
				}
				try {
					if (isSymlink) await watchExternal(target)
					ancestry.add(target)
					try {
						await walk(target, lexicalPath, ancestry)
					} finally {
						ancestry.delete(target)
					}
				} catch (error) {
					if (missing(error)) return
					skipped(lexicalPath)
				}
			} else if (targetStat.isFile() && isSymlink) {
				const value = add(await record(target, lexicalPath))
				if (thenable(value)) await value
			}
		} catch (error) {
			if (missing(error)) return
			skipped(lexicalPath)
		}
	}
	/**
	 * Lists a folder that is inside a git repo by asking git. Returns `false`, having listed
	 * nothing, when git can't list it; the caller then walks the folder.
	 */
	const listWithGit = async (
		physical: string,
		lexical: string,
		ancestry: Set<string>,
	): Promise<boolean> => {
		abort(options.signal)
		const listing = await startGitListing(physical, options.signal)
		if (!listing) return false
		const cancel = (): void => listing.cancel()
		options.signal?.addEventListener("abort", cancel)
		try {
			abort(options.signal)
			register(physical, lexical)
			// Relative folder path -> whether it is a real folder on disk, not a link. Checked for every
			// listed folder at once, before the entries are processed, so the checks overlap.
			const realFolders = new Map<string, Promise<boolean>>()
			const realFolder = (folder: string): Promise<boolean> => {
				let known = realFolders.get(folder)
				if (!known) {
					known = lstat(join(physical, folder)).then(
						(entry) => entry.isDirectory(),
						() => false,
					)
					realFolders.set(folder, known)
				}
				return known
			}
			const checkFolders = (entries: readonly GitEntry[]): void => {
				for (const entry of entries) {
					let folder = entry.path
					for (;;) {
						const slashAt = folder.lastIndexOf("/")
						if (slashAt < 0) break
						folder = folder.slice(0, slashAt)
						if (realFolders.has(folder)) break
						void realFolder(folder)
					}
				}
			}
			// Relative folder path -> whether the policy includes it and every folder above it.
			const folders = new Map<string, boolean | Promise<boolean>>([["", true]])
			const folderIncluded = (folder: string): boolean | Promise<boolean> => {
				const known = folders.get(folder)
				if (known !== undefined) return known
				const slashAt = folder.lastIndexOf("/")
				const decide = (parentIncluded: boolean): boolean | Promise<boolean> => {
					if (!parentIncluded) return false
					const settle = (value: boolean): boolean => {
						if (value) register(join(physical, folder), join(lexical, folder))
						folders.set(folder, value)
						return value
					}
					// Git's index can be out of date: a tracked folder may now be a symbolic link,
					// possibly out of the opened folder. Its files are then not git's to list; git
					// lists the link itself as untracked, and it is followed only if the policy says so.
					return realFolder(folder).then((real) => {
						if (!real) return settle(false)
						const own = policy.includeDirectory(join(lexical, folder))
						return thenable(own) ? own.then(settle) : settle(own)
					})
				}
				const parent = folderIncluded(slashAt < 0 ? "" : folder.slice(0, slashAt))
				const result = thenable(parent) ? parent.then(decide) : decide(parent)
				folders.set(folder, result)
				return result
			}
			const included = async (folder: string): Promise<boolean> => {
				const value = folderIncluded(folder)
				return thenable(value) ? await value : value
			}
			const list = async (entries: readonly GitEntry[]): Promise<void> => {
				if (policy.recursive) checkFolders(entries)
				for (const entry of entries) {
					abort(options.signal)
					const slashAt = entry.path.lastIndexOf("/")
					if (!policy.recursive && (slashAt >= 0 || entry.kind === "repository")) continue
					if (!(await included(slashAt < 0 ? "" : entry.path.slice(0, slashAt)))) continue
					const physicalPath = join(physical, entry.path)
					const lexicalPath = join(lexical, entry.path)
					if (entry.kind === "file") await offerFile(physicalPath, lexicalPath, true)
					else if (entry.kind === "symlink") await enter(physicalPath, lexicalPath, true, ancestry)
					// A submodule or a repo inside this one: the walk finds its `.git` and asks git there.
					else if (entry.kind === "repository")
						// A submodule replaced by a symbolic link is handled as the link it now is.
						await enter(physicalPath, lexicalPath, !(await realFolder(entry.path)), ancestry)
					// Untracked: git doesn't say which paths are symbolic links. Unfollowed links are left
					// out by the on-disk check; followed ones need it now, to route them.
					else if (!policy.followSymlinks) await offerFile(physicalPath, lexicalPath, true)
					else {
						let isSymlink: boolean
						try {
							isSymlink = (await lstat(physicalPath)).isSymbolicLink()
						} catch (error) {
							skipMissing(error)
							continue
						}
						if (isSymlink) await enter(physicalPath, lexicalPath, true, ancestry)
						else await offerFile(physicalPath, lexicalPath)
					}
				}
			}
			await list(await listing.tracked)
			let untracked: Awaited<typeof listing.untracked>
			try {
				untracked = await listing.untracked
			} catch (error) {
				// Tracked files are already listed, so keep them and say what's missing, for example
				// when git timed out on a `.gitignore` that is a named pipe.
				abort(options.signal)
				options.onDiagnostic?.(error instanceof Error ? error : new Error(String(error)))
				return true
			}
			await list(untracked.entries)
			for (const folder of untracked.unreadable)
				if (await included(folder)) skipped(join(lexical, folder))
			return true
		} finally {
			// Stops git if the listing ended early: an abort, or a policy callback that threw.
			cancel()
			options.signal?.removeEventListener("abort", cancel)
		}
	}
	/**
	 * Lists a folder by reading it. With `respectGitignore`, a folder holding `.git` is a repo:
	 * git lists it instead, unless git already refused it (`gitRefused`).
	 */
	const walk = async (
		physical: string,
		lexical: string,
		ancestry: Set<string>,
		isRoot = false,
		gitRefused = false,
	): Promise<void> => {
		abort(options.signal)
		if (!isRoot) {
			const allowed = policy.includeDirectory(lexical)
			if (thenable(allowed) ? !(await allowed) : !allowed) return
		}
		register(physical, lexical)
		const beforeRead = options.barrier?.("before-read", lexical)
		if (thenable(beforeRead)) await beforeRead
		const entries = (await readdir(physical, { withFileTypes: true })).sort((a, b) =>
			compare(a.name, b.name),
		)
		const afterRead = options.barrier?.("after-read", lexical)
		if (thenable(afterRead)) await afterRead
		if (
			policy.respectGitignore &&
			!gitRefused &&
			entries.some((entry) => entry.name === ".git") &&
			(await listWithGit(physical, lexical, ancestry))
		)
			return
		const files = [] as typeof entries
		const directories = [] as typeof entries
		for (const entry of entries)
			(entry.isDirectory() || entry.isSymbolicLink() ? directories : files).push(entry)
		for (const entry of files)
			await offerFile(join(physical, entry.name), join(lexical, entry.name))
		if (!policy.recursive) return
		for (const entry of directories) {
			abort(options.signal)
			await enter(
				join(physical, entry.name),
				join(lexical, entry.name),
				entry.isSymbolicLink(),
				ancestry,
			)
		}
	}
	try {
		const includeRoot = policy.includeDirectory(root)
		if (thenable(includeRoot) ? await includeRoot : includeRoot) {
			const ancestry = new Set([physicalRoot])
			// The root may sit anywhere inside a repo, so ask git before looking for `.git`.
			const listed = policy.respectGitignore && (await listWithGit(physicalRoot, root, ancestry))
			if (!listed) await walk(physicalRoot, root, ancestry, true, policy.respectGitignore)
		}
		await flushEligible()
		const complete = publish(true)
		if (thenable(complete)) await complete
	} catch (error) {
		if (batches.length) batches.splice(0, batches.length)
		throw error
	}
	return {
		root,
		files: Object.freeze(
			[...topology.files.values()].sort((a, b) => compare(a.relativePath, b.relativePath)),
		),
		watchDirectories: Object.freeze(
			[...topology.directories.entries()].map(([physicalPath, lexicalPaths]) => ({
				physicalPath,
				lexicalPaths: Object.freeze([...lexicalPaths].sort(compare)),
			})),
		),
		watchRoots: Object.freeze([
			physicalRoot,
			...[...topology.directories.keys()]
				.filter((path) => path !== physicalRoot && !inside(physicalRoot, path))
				.filter(
					(path, index, paths) => !paths.slice(0, index).some((parent) => inside(parent, path)),
				)
				.sort(compare),
		]),
	}
}
