import { closeSync, openSync } from "node:fs"
import { flock, LOCK_EX, LOCK_NB } from "../flock.ts"

/**
 * Locks an existing folder for this process, or returns null when another process has it.
 *
 * The system releases the lock when the process ends, however it ends. So there is no lock file to
 * clean up, to mistake for a live one after a crash, or for another user to plant.
 */
export const lockFolder = (folder: string): (() => void) | null => {
	const descriptor = openSync(folder, "r")
	if (flock(descriptor, LOCK_EX | LOCK_NB) !== 0) {
		closeSync(descriptor)
		return null
	}
	return () => closeSync(descriptor)
}
