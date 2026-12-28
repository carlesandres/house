import { describe, expect, test } from "bun:test"
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { OPENTUI_NOTICES } from "../dev/opentui-native.ts"
import {
	assertBunMatchesNotices,
	bunRuntime,
	loadVendoredLicenses,
	releaseNotices,
	VENDORED_LICENSES_DIR,
	type BunRuntime,
} from "../dev/third-party-notices.ts"

const repoFile = (path: string) =>
	readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8")

const pins = Object.fromEntries(
	repoFile("apps/house/dev/opentui-native.env")
		.split("\n")
		.filter((line) => /^[A-Z0-9_]+=/.test(line))
		.map((line) => line.split("=", 2) as [string, string]),
)

/** A runtime unlike any real Bun, so the test proves the notice reads it rather than a constant. */
const fakeRuntime = async (): Promise<BunRuntime> => ({
	version: (await loadVendoredLicenses()).sources.bun.version,
	revision: "1".repeat(40),
	webkit: "2".repeat(40),
	tinycc: "3".repeat(40),
})

/** Builds the notices with a stand-in for the OpenTUI licences that build-opentui-native.sh copies. */
const withNotices = async <T>(
	run: (options: { opentuiLicensesDir: string; vendoredDir: string }) => Promise<T>,
): Promise<T> => {
	const dir = mkdtempSync(join(tmpdir(), "house-third-party-notices-"))
	try {
		const opentuiLicensesDir = join(dir, "licenses")
		await mkdir(opentuiLicensesDir)
		for (const { file } of OPENTUI_NOTICES)
			writeFileSync(join(opentuiLicensesDir, file), `text of ${file}\n`)
		const vendoredDir = join(dir, "vendored")
		cpSync(VENDORED_LICENSES_DIR, vendoredDir, { recursive: true })
		return await run({ opentuiLicensesDir, vendoredDir })
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

describe("third-party notices", () => {
	test("vendors the licences of the Bun in .bun-version and the uucode OpenTUI pins", async () => {
		const { sources } = await loadVendoredLicenses()
		expect(sources.bun.version).toBe(repoFile(".bun-version").trim())
		expect(sources.uucode).toEqual({
			opentui: pins.UUCODE_OPENTUI_COMMIT!,
			ghostty: pins.UUCODE_GHOSTTY_COMMIT!,
		})
		for (const commit of [sources.bun.revision, sources.bun.webkit, sources.bun.tinycc])
			expect(commit).toMatch(/^[0-9a-f]{40}$/)
	})

	test("names Bun, JavaScriptCore, WebKit and TinyCC with their licences and sources", async () => {
		const runtime = await fakeRuntime()
		const notices = await withNotices((dirs) =>
			releaseNotices({ houseVersion: "9.8.7", runtime, ...dirs }),
		)
		for (const name of ["Bun", "JavaScriptCore", "WebKit", "TinyCC"])
			expect(notices).toContain(name)
		// The licence texts themselves, not only their names.
		expect(notices).toContain("Bun itself is MIT-licensed.")
		expect(notices).toMatch(/GNU LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1, February 1999/)
		expect(notices).toMatch(/GNU LIBRARY GENERAL PUBLIC LICENSE\s+Version 2, June 1991/)
		// Where to get the matching source, from the runtime that ran the build.
		expect(notices).toContain(`https://github.com/oven-sh/bun/tree/bun-v${runtime.version}`)
		expect(notices).toContain(`commit ${runtime.revision}`)
		expect(notices).toContain(`https://github.com/oven-sh/WebKit/tree/${runtime.webkit}`)
		expect(notices).toContain(`https://github.com/oven-sh/tinycc/tree/${runtime.tinycc}`)
		expect(notices).toContain("https://github.com/carlesandres/house/tree/v9.8.7")
		expect(notices).toContain("bun run build:standalone")
		// OpenTUI's library follows, with uucode's licences.
		expect(notices.indexOf("Part 2: OpenTUI's native library")).toBeGreaterThan(
			notices.indexOf("Part 1: the Bun runtime"),
		)
		expect(notices).toContain("uucode (LICENSE-UUCODE)")
		expect(notices).toContain("UNICODE LICENSE V3")
		expect(notices).toContain("Bjoern Hoehrmann")
		// The themes are opencode's, under its own MIT licence.
		expect(notices).toContain("Part 3: opencode's themes")
		expect(notices).toContain("Copyright (c) 2025 opencode")
	})

	test("fails when a vendored licence is missing, unknown or edited by hand", async () => {
		const runtime = await fakeRuntime()
		await withNotices(async (dirs) => {
			const build = () => releaseNotices({ houseVersion: "9.8.7", runtime, ...dirs })
			const lgpl = readFileSync(join(dirs.vendoredDir, "LGPL-2.1"), "utf8")
			rmSync(join(dirs.vendoredDir, "LGPL-2.1"))
			await expect(build()).rejects.toThrow("missing: LGPL-2.1")
			writeFileSync(join(dirs.vendoredDir, "LGPL-2.1"), `${lgpl}edited\n`)
			await expect(build()).rejects.toThrow("LGPL-2.1 does not match sources.json")
			writeFileSync(join(dirs.vendoredDir, "LGPL-2.1"), lgpl)
			writeFileSync(join(dirs.vendoredDir, "LICENSE-FFMPEG"), "LGPL")
			await expect(build()).rejects.toThrow("unknown: LICENSE-FFMPEG")
			rmSync(join(dirs.vendoredDir, "LICENSE-FFMPEG"))
			rmSync(join(dirs.opentuiLicensesDir, "LICENSE-UUCODE"))
			await expect(build()).rejects.toThrow("missing: LICENSE-UUCODE")
		})
	})

	test("refuses a build on a Bun other than the one the notices are for", async () => {
		const { sources } = await loadVendoredLicenses()
		const other = { ...(await fakeRuntime()), version: "0.0.1" }
		expect(() => assertBunMatchesNotices(other, sources)).toThrow(
			`the Bun notices are for Bun ${sources.bun.version}, but this build runs Bun 0.0.1`,
		)
		await expect(
			withNotices((dirs) => releaseNotices({ houseVersion: "9.8.7", runtime: other, ...dirs })),
		).rejects.toThrow("but this build runs Bun 0.0.1")
	})

	test("reads the WebKit and TinyCC commits from the running Bun", () => {
		const runtime = bunRuntime()
		expect(runtime.version).toBe(Bun.version)
		expect(runtime.revision).toBe(Bun.revision)
		expect(runtime.webkit).toMatch(/^[0-9a-f]{40}$/)
		expect(runtime.tinycc).toMatch(/^[0-9a-f]{40}$/)
	})
})
