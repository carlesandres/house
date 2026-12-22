/**
 * The disk status line: what the reader says when its file changes on disk outside house. The
 * reader keeps the text it shows; this line tells the user that the file on disk no longer matches
 * it. It is not a Notice (see CONTEXT.md).
 */
export type ReaderDiskStatus = {
	readonly path: string
	/** `changed`: new text on disk. `missing`: deleted or moved. `unreadable`: can't be read. */
	readonly kind: "changed" | "missing" | "unreadable"
}

/** The disk status line for `name` (the path shown in the header). */
export const readerDiskStatusText = (name: string, kind: ReaderDiskStatus["kind"]): string => {
	switch (kind) {
		case "changed":
			return `${name} changed on disk · open it again to see the new text`
		case "missing":
			return `${name} was deleted or moved · showing the text it had`
		case "unreadable":
			return `${name} changed on disk and can't be read`
	}
}
