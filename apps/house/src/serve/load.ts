/**
 * Loads the preview server the first time a preview is opened.
 *
 * `server.ts` pulls in the markdown-to-HTML pipeline (marked, Shiki,
 * sanitize-html), which the TUI never uses. Keep it behind this dynamic import
 * so a launch that opens no preview doesn't pay for it: import `server.ts` for
 * types only everywhere on the TUI's startup path.
 * `test/preview-server-lazy.test.ts` fails if it gets loaded at startup again.
 */

import type { ServerHandle, StartOptions } from "./server.ts"

export type StartPreviewServer = (options: StartOptions) => ServerHandle

export const loadPreviewServer = async (): Promise<StartPreviewServer> =>
	(await import("./server.ts")).startServer
