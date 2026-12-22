/**
 * What the reader says when its file changes on disk outside house. The reader keeps the text it
 * shows; this line tells the user that the file on disk no longer matches it.
 */
export type ReaderDiskNotice = {
	readonly path: string
	/** `changed`: new text on disk. `missing`: deleted or moved. `unreadable`: changed, can't be read. */
	readonly kind: "changed" | "missing" | "unreadable"
}

/** The reader's line for a notice about `name` (the path shown in the header). */
export const readerDiskNoticeText = (name: string, kind: ReaderDiskNotice["kind"]): string => {
	switch (kind) {
		case "changed":
			return `${name} changed on disk · open it again to see the new text`
		case "missing":
			return `${name} was deleted or moved · showing the text it had`
		case "unreadable":
			return `${name} changed on disk and can't be read`
	}
}
