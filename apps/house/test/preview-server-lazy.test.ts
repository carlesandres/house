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
const previewServer = path("../src/serve/server.ts")

/** Everything under `src/serve/` except `openBrowser.ts`, which the TUI needs
 *  at startup, plus the renderer and the packages only the preview uses.
 *  marked is not listed: the reader parses reference-style links with its
 *  lexer before drawing (`src/markdown/reference-links.ts`), so the TUI loads
 *  it at startup too. */
const PREVIEW_ONLY =
	/\/src\/serve\/(?!openBrowser\.ts$)|\/src\/markdown-html\/|\/node_modules\/(?:sanitize-html|github-slugger|@shikijs)\//

const loadedModules = (...entries: string[]): string[] => {
	const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, probe, ...entries])
	if (exitCode !== 0) throw new Error(`probe exited ${exitCode}: ${stderr}`)
	return stdout.toString().split("\n").filter(Boolean)
}

/** Each case starts a real process; bun's 5 s default is tight on a cold runner. */
const TEST_TIMEOUT_MS = 30_000

describe("preview server loading", () => {
	test(
		"the TUI's startup imports don't load the preview server",
		() => {
			const modules = loadedModules(tuiEntry)
			// The probe sees the TUI's own modules, so an empty match below is real.
			expect(modules.some((module) => module.endsWith("/src/Browser.tsx"))).toBe(true)
			expect(modules.filter((module) => PREVIEW_ONLY.test(module))).toEqual([])
		},
		TEST_TIMEOUT_MS,
	)

	test(
		"the probe sees the preview server once it is imported",
		() => {
			const modules = loadedModules(tuiEntry, previewServer)
			const previewOnly = modules.filter((module) => PREVIEW_ONLY.test(module))
			for (const expected of [
				"/src/serve/server.ts",
				"/src/serve/render.ts",
				"/src/markdown-html/index.ts",
				"/node_modules/sanitize-html/",
				"/node_modules/@shikijs/core/",
			]) {
				expect(previewOnly.some((module) => module.includes(expected))).toBe(true)
			}
		},
		TEST_TIMEOUT_MS,
	)
})
