import { watch } from "node:fs"
import { dirname } from "node:path"

/** Calls `onChange` after something may have changed the file at `path`, and `onError` when
 *  watching stops working. Returns a function that stops watching. */
export type WatchFile = (
	path: string,
	onChange: () => void,
	onError: (error: Error) => void,
) => () => void

/** Events closer together than this make one call, as an editor's save makes several. */
const COALESCE_MS = 50

/**
 * Watches one file for single-file mode, which scans nothing (DESIGN.md §7.4). It watches the
 * file's folder, not the file, because an editor that saves by renaming a new file over the old
 * one replaces what a watch on the file follows. The watch is not recursive, so a file in a huge
 * folder, such as the home folder or `node_modules`, costs one watch. Every event in the folder
 * counts, since the name an event carries can't be trusted: on Linux, Bun 1.3.14 reports a save
 * that renames `.a.md.swp` over `a.md` with the name `.a.md.swp` only. The caller compares the
 * file's text, so an event about another file costs one read and shows nothing.
 */
export const watchFile: WatchFile = (path, onChange, onError) => {
	let timer: ReturnType<typeof setTimeout> | null = null
	try {
		const watcher = watch(dirname(path), { persistent: false }, () => {
			if (timer !== null) return
			timer = setTimeout(() => {
				timer = null
				onChange()
			}, COALESCE_MS)
		})
		watcher.on("error", (error) => onError(error))
		return () => {
			if (timer !== null) clearTimeout(timer)
			watcher.close()
		}
	} catch (error) {
		onError(error instanceof Error ? error : new Error(String(error)))
		return () => {}
	}
}
