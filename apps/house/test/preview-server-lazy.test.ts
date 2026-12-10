import { describe, expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

/**
 * The preview server and its markdown-to-HTML pipeline load only when a
 * preview is opened (HOU-299). Each case imports entry points in a fresh
 * process and reads back the modules that process loaded. This covers the
 * import graph from source; the standalone binary bundles every module into
 * one file and defers the same dynamic import.
 */

const path = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url))
const probe = path("./helpers/loaded-modules-probe.ts")
/** Evaluating `index.tsx` evaluates everything a TUI launch imports
 *  statically, `Browser.tsx` included; `main()` only runs for the entry file. */
const tuiEntry = path("../src/index.tsx")
const previewLoader = path("./helpers/load-preview-server.ts")

/** Everything under `src/serve/` except the two modules the TUI needs at
 *  startup, plus the renderer and the packages only the preview uses. */
const PREVIEW_ONLY =
	/\/src\/serve\/(?!openBrowser\.ts$|load\.ts$)|\/src\/markdown-html\/|\/node_modules\/(?:marked|sanitize-html|github-slugger|@shikijs)\//

const loadedModules = async (...entries: string[]): Promise<string[]> => {
	const child = Bun.spawn([process.execPath, probe, ...entries], {
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	})
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	])
	if (code !== 0) throw new Error(`probe exited ${code}: ${stderr}`)
	return stdout.split("\n").filter(Boolean)
}

/** Each case starts a real process; bun's 5 s default is tight on a cold runner. */
const TEST_TIMEOUT_MS = 30_000

describe("preview server loading", () => {
	test(
		"the TUI's startup imports don't load the preview server",
		async () => {
			const modules = await loadedModules(tuiEntry)
			// The probe sees the TUI's own modules, so an empty match below is real.
			expect(modules.some((module) => module.endsWith("/src/Browser.tsx"))).toBe(true)
			expect(modules.some((module) => module.endsWith("/src/serve/load.ts"))).toBe(true)
			expect(modules.filter((module) => PREVIEW_ONLY.test(module))).toEqual([])
		},
		TEST_TIMEOUT_MS,
	)

	test(
		"opening a preview loads it",
		async () => {
			const modules = await loadedModules(tuiEntry, previewLoader)
			const previewOnly = modules.filter((module) => PREVIEW_ONLY.test(module))
			for (const expected of [
				"/src/serve/server.ts",
				"/src/serve/render.ts",
				"/src/markdown-html/index.ts",
				"/node_modules/marked/",
				"/node_modules/sanitize-html/",
				"/node_modules/@shikijs/core/",
			]) {
				expect(previewOnly.some((module) => module.includes(expected))).toBe(true)
			}
		},
		TEST_TIMEOUT_MS,
	)
})
