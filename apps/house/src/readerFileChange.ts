import type { Notify } from "./notice.ts"

/**
 * How the Reader File on disk differs from the text the Reader shows, after a change made outside
 * house. The Reader keeps its text; a Notice tells the user (DESIGN.md §7.7, Invariant 8).
 */
export type ReaderFileChange = {
	readonly path: string
	/** `changed`: new text on disk. `missing`: deleted or moved. `unreadable`: can't be read. */
	readonly kind: "changed" | "missing" | "unreadable"
}

/**
 * The Notice's text for `name` (the path shown in the header). The name and what happened come
 * first, so a narrow footer that cuts the end still says them.
 */
export const readerFileChangeText = (name: string, kind: ReaderFileChange["kind"]): string => {
	switch (kind) {
		case "changed":
			return `${name} changed on disk · open it again for the new text`
		case "missing":
			return `${name} was deleted or moved · showing the text it had`
		case "unreadable":
			return `${name} changed on disk and can't be read`
	}
}

/** Show the Notice for a change: an Error Notice if the file can't be read, else an Info Notice. */
export const notifyReaderFileChange = (
	notify: Notify,
	name: string,
	kind: ReaderFileChange["kind"],
	displayMs: number,
): void => {
	const text = readerFileChangeText(name, kind)
	if (kind === "unreadable") notify.error(text, { displayMs })
	else notify.info(text, { displayMs })
}
