/**
 * Notice — a short message in the footer that clears itself after a
 * default display time (see CONTEXT.md). Every Notice states its kind:
 *
 * - **Success Notice**: an action finished (`created notes.md`).
 * - **Error Notice**: an action failed; it says what failed and, where it
 *   isn't obvious, what the user can do. The footer shows it in the theme's
 *   `error` colour.
 * - **Info Notice**: a state change (`theme: vesper`, update available).
 *
 * The footer holds one Notice at a time; a new Notice replaces the current
 * one and gets its own full display time. All Notices share
 * {@link NOTICE_DISPLAY_MS}. The one exception is the update Info Notice,
 * which the owner set to 10 seconds when it was added (#100), so `info`
 * alone accepts a `displayMs` override.
 */

export type NoticeKind = "success" | "error" | "info"

export interface Notice {
	readonly kind: NoticeKind
	readonly text: string
	readonly displayMs: number
}

/** How long a Notice stays in the footer before it clears itself. */
export const NOTICE_DISPLAY_MS = 2000

/** The update Info Notice's display time, the one exception (#100). */
export const UPDATE_NOTICE_DISPLAY_MS = 10_000

export interface Notify {
	readonly success: (text: string) => void
	readonly error: (text: string) => void
	/** `displayMs` exists only for the update Info Notice
	 *  ({@link UPDATE_NOTICE_DISPLAY_MS}); every other call uses the default. */
	readonly info: (text: string, options?: { readonly displayMs?: number }) => void
}

/** Build the `notify` API over whatever holds the current Notice. */
export const createNotify = (show: (notice: Notice) => void): Notify => ({
	success: (text) => show({ kind: "success", text, displayMs: NOTICE_DISPLAY_MS }),
	error: (text) => show({ kind: "error", text, displayMs: NOTICE_DISPLAY_MS }),
	info: (text, options) =>
		show({ kind: "info", text, displayMs: options?.displayMs ?? NOTICE_DISPLAY_MS }),
})
