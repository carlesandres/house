export type NoticeKind = "success" | "error" | "info"

export interface Notice {
	readonly kind: NoticeKind
	readonly text: string
	readonly displayMs: number
}

export const NOTICE_DISPLAY_MS = 2000

/** For Notices that arrive at startup, while the user is still taking in the screen. */
export const STARTUP_NOTICE_DISPLAY_MS = 10_000

export const UPDATE_NOTICE_DISPLAY_MS = STARTUP_NOTICE_DISPLAY_MS

export interface Notify {
	readonly success: (text: string) => void
	readonly error: (text: string, options?: { readonly displayMs?: number }) => void
	readonly info: (text: string, options?: { readonly displayMs?: number }) => void
}

export const createNotify = (show: (notice: Notice) => void): Notify => ({
	success: (text) => show({ kind: "success", text, displayMs: NOTICE_DISPLAY_MS }),
	error: (text, options) =>
		show({ kind: "error", text, displayMs: options?.displayMs ?? NOTICE_DISPLAY_MS }),
	info: (text, options) =>
		show({ kind: "info", text, displayMs: options?.displayMs ?? NOTICE_DISPLAY_MS }),
})
