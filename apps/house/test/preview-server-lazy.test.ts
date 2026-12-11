import { describe, expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

/**
 * HOU-299: starting the TUI without opening a preview must not load the
 * preview server. `Browser.tsx` and `index.tsx` load `src/serve/server.ts`
 * with a dynamic import on the first `shift+o` (or `--serve`), so a top-level
 * import of it anywhere in the startup graph breaks the rule.
 *
 * Covered: the modules evaluated by importing `src/index.tsx`, i.e. its static
 * import graph, `Browser.tsx` included. `main()` only runs for the entry file,
 * so nothing is rendered and runtime loads after startup are not covered. How
 * fast startup is belongs to a startup budget (HOU-298), not to this test.
 */

const path = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url))
const probe = path("./helpers/loaded-modules-probe.ts")
const tuiEntry = path("../src/index.tsx")
const previewServer = path("../src/serve/server.ts")
const PREVIEW_SERVER_SUFFIX = "/src/serve/server.ts"

/** Imports `entries` in a fresh process and returns the modules it evaluated. */
const loadedModules = (...entries: string[]): string[] => {
	const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, probe, ...entries])
	if (exitCode !== 0) throw new Error(`probe exited ${exitCode}: ${stderr}`)
	return stdout.toString().split("\n").filter(Boolean)
}

const loadsPreviewServer = (modules: string[]): boolean =>
	modules.some((module) => module.endsWith(PREVIEW_SERVER_SUFFIX))

/** Each case starts a real process; bun's 5 s default is tight on a cold runner. */
const TEST_TIMEOUT_MS = 30_000

describe("preview server loading", () => {
	test(
		"src/index.tsx's static imports don't load src/serve/server.ts",
		() => {
			expect(loadsPreviewServer(loadedModules(tuiEntry))).toBe(false)
		},
		TEST_TIMEOUT_MS,
	)

	// Positive control: if server.ts is renamed or the probe stops listing
	// modules, this fails instead of the case above passing silently.
	test(
		"the probe sees src/serve/server.ts once it is imported",
		() => {
			expect(loadsPreviewServer(loadedModules(tuiEntry, previewServer))).toBe(true)
		},
		TEST_TIMEOUT_MS,
	)
})
