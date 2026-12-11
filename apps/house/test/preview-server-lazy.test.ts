import { describe, expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

const path = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url))
const probe = path("./helpers/loaded-modules-probe.ts")
const tuiEntry = path("../src/index.tsx")
const previewServer = path("../src/serve/server.ts")
const PREVIEW_SERVER_SUFFIX = "/src/serve/server.ts"

const modulesLoadedInFreshProcess = (...entries: string[]): string[] => {
	const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, probe, ...entries])
	if (exitCode !== 0) throw new Error(`probe exited ${exitCode}: ${stderr}`)
	return stdout.toString().split("\n").filter(Boolean)
}

const loadsPreviewServer = (modules: string[]): boolean =>
	modules.some((module) => module.endsWith(PREVIEW_SERVER_SUFFIX))

const SPAWNED_PROCESS_TEST_TIMEOUT_MS = 30_000

describe("preview server loading", () => {
	test(
		"src/index.tsx's static imports don't load src/serve/server.ts",
		() => {
			expect(loadsPreviewServer(modulesLoadedInFreshProcess(tuiEntry))).toBe(false)
		},
		SPAWNED_PROCESS_TEST_TIMEOUT_MS,
	)

	test(
		"positive control: the probe sees src/serve/server.ts once it is imported",
		() => {
			expect(loadsPreviewServer(modulesLoadedInFreshProcess(tuiEntry, previewServer))).toBe(true)
		},
		SPAWNED_PROCESS_TEST_TIMEOUT_MS,
	)
})
