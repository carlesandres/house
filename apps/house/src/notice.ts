export type NoticeKind = "success" | "error" | "info"

export interface Notice {
	readonly kind: NoticeKind
	readonly text: string
	readonly displayMs: number
}

export const NOTICE_DISPLAY_MS = 2000

export const UPDATE_NOTICE_DISPLAY_MS = 10_000

/** A change to the Reader File on disk can come while the user looks away (DESIGN.md §7.7). */
export const READER_FILE_NOTICE_DISPLAY_MS = 10_000

export interface NoticeOptions {
	readonly displayMs?: number
}

export interface Notify {
	readonly success: (text: string) => void
	readonly error: (text: string, options?: NoticeOptions) => void
	readonly info: (text: string, options?: NoticeOptions) => void
}

export const createNotify = (show: (notice: Notice) => void): Notify => ({
	success: (text) => show({ kind: "success", text, displayMs: NOTICE_DISPLAY_MS }),
	error: (text, options) =>
		show({ kind: "error", text, displayMs: options?.displayMs ?? NOTICE_DISPLAY_MS }),
	info: (text, options) =>
		show({ kind: "info", text, displayMs: options?.displayMs ?? NOTICE_DISPLAY_MS }),
})
