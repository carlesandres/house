import { dlopen } from "bun:ffi"
import { closeSync, openSync } from "node:fs"

const LOCK_EX = 2
const LOCK_NB = 4

/**
 * Locks an existing folder for this process, or returns null when another process has it.
 *
 * The system releases the lock when the process ends, however it ends. So there is no lock file to
 * clean up, to mistake for a live one after a crash, or for another user to plant.
 */
export const lockFolder = (folder: string): (() => void) | null => {
	const libc = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
		flock: { args: ["i32", "i32"], returns: "i32" },
	})
	const descriptor = openSync(folder, "r")
	if (libc.symbols.flock(descriptor, LOCK_EX | LOCK_NB) !== 0) {
		closeSync(descriptor)
		return null
	}
	return () => closeSync(descriptor)
}
