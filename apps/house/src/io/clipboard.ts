import {
	createClipboard,
	createHostClipboard,
	createRendererClipboardAdapter,
	type ClipboardService,
	type HostClipboardService,
	type RendererClipboardBoundary,
} from "@opentui/core"

/** `copied`: the clipboard of this machine took the text. `sent`: only the terminal got it, as
 *  OSC 52, and it never says whether it copied. `failed`: neither could be used. */
export type CopyOutcome = "copied" | "sent" | "failed"

export type CopyText = (text: string) => Promise<CopyOutcome>

/**
 * Every copy in house goes through here. `best-available` writes to the clipboard of this machine
 * when the terminal is local and falls back to OSC 52 when that clipboard is missing or fails (not
 * when it times out); on a remote session (ssh) it sends only OSC 52, so the text reaches the
 * computer the user sits at.
 * The service starts on the first copy and is never disposed: on Linux it serves the copied text
 * to other apps until house exits.
 */
export const createCopyText = (
	renderer: RendererClipboardBoundary,
	createHost: () => HostClipboardService = createHostClipboard,
): CopyText => {
	let clipboard: ClipboardService | null = null
	return async (text) => {
		try {
			clipboard ??= createClipboard({
				host: createHost(),
				terminal: createRendererClipboardAdapter(renderer),
			})
			const result = await clipboard.writeText(text, { destination: "best-available" })
			if (result.host.status === "written") return "copied"
			if (result.terminal.status === "attempted") return "sent"
		} catch {
			// Text the clipboard refuses (too large, a NUL) or a native failure: nothing was copied.
		}
		return "failed"
	}
}
