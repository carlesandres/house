import { closeSync, constants, fstatSync, openSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { flock, LOCK_EX } from "./flock.ts"

const uid = process.getuid?.() ?? 0

export const nativeLibraryLockPath = (folder: string): string =>
	resolve(folder, `.house-${uid}.lock`)

/**
 * Makes this user's launches of house load the embedded native libraries one at a time (HOU-362).
 *
 * Bun copies each embedded library to one shared file in the temp folder, by way of a private file
 * whose name comes from the clock. Two launches that read the clock at the same moment pick the
 * same private name, and Bun 1.4.5 then loads the file watcher's library from inside the binary,
 * which fails. Behind this lock, a later launch finds the shared copy and writes nothing.
 *
 * The lock file is empty, is never written or loaded, and stays for the next launch. House only
 * locks a regular file it owns that has no other name, opened without following a link. So another
 * user can't point house at another file, or make it wait by linking the name to one of this
 * user's files and locking that file. One case remains where hard links aren't protected (Linux
 * with fs.protected_hardlinks=0, or a temp folder shared with other users on macOS): if such a
 * link's other name is later deleted, the file passes these checks. When it can't lock, house
 * loads without the lock.
 * The system releases the lock if the process ends while holding it.
 */
export const lockNativeLibraries = (folder = process.env.BUN_TMPDIR || tmpdir()): (() => void) => {
	let descriptor: number | undefined
	try {
		descriptor = openSync(
			nativeLibraryLockPath(folder),
			constants.O_RDONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
			0o600,
		)
		const stat = fstatSync(descriptor)
		if (stat.isFile() && stat.uid === uid && stat.nlink === 1 && flock(descriptor, LOCK_EX) === 0) {
			const locked = descriptor
			return () => closeSync(locked)
		}
	} catch {
		// Can't lock: load without it.
	}
	if (descriptor !== undefined) closeSync(descriptor)
	return () => {}
}
