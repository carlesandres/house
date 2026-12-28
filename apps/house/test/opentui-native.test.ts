import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
	FFMPEG_MARKERS,
	ffmpegMarkersIn,
	OPENTUI_NOTICES,
	opentuiLibrarySwap,
	selfBuiltOpentui,
	thirdPartyNotices,
} from "../dev/opentui-native.ts"
import { releaseTargets } from "../dev/release-targets.ts"

const repoFile = (path: string) =>
	readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8")

type Step = {
	id?: string
	name?: string
	uses?: string
	run?: string
	if?: string
	with?: Record<string, string>
	env?: Record<string, string>
}
type Job = {
	name?: string
	needs?: string | string[]
	if?: string
	permissions?: Record<string, string>
	outputs?: Record<string, string>
	strategy?: { matrix: { include: { target: string; runner: string }[] } }
	steps: Step[]
}
const workflowJobs = (name: string) =>
	(Bun.YAML.parse(repoFile(`.github/workflows/${name}`)) as { jobs: Record<string, Job> }).jobs

const pins = Object.fromEntries(
	repoFile("apps/house/dev/opentui-native.env")
		.split("\n")
		.filter((line) => /^[A-Z0-9_]+=/.test(line))
		.map((line) => line.split("=", 2) as [string, string]),
)

const needsOf = (job: Job) => [job.needs ?? []].flat()
const UNPACK = "ci-unpack-opentui-native.sh"

describe("OpenTUI native library", () => {
	test("pins the OpenTUI release that package.json installs", () => {
		const manifests = ["apps/house/package.json", "packages/ui/package.json"].map(
			(path) => JSON.parse(repoFile(path)) as Record<string, Record<string, string> | undefined>,
		)
		const versions = manifests.flatMap((manifest) =>
			["dependencies", "devDependencies", "peerDependencies"].flatMap((field) =>
				Object.entries(manifest[field] ?? {})
					.filter(([name]) => name.startsWith("@opentui/"))
					.map(([name, version]) => `${name}@${version}`),
			),
		)
		expect(versions.length).toBeGreaterThan(0)
		expect(new Set(versions.map((entry) => entry.split("@").at(-1)))).toEqual(
			new Set([pins.OPENTUI_VERSION]),
		)
		expect(pins.OPENTUI_COMMIT).toMatch(/^[0-9a-f]{40}$/)
		expect(pins.ZIG_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
		for (const host of ["X86_64_LINUX", "AARCH64_LINUX", "X86_64_MACOS", "AARCH64_MACOS"])
			expect([host, pins[`ZIG_SHA256_${host}`]]).toEqual([
				host,
				expect.stringMatching(/^[0-9a-f]{64}$/),
			])
	})

	test("builds the library in its own job on every target's runner, cached only in CI", () => {
		const ci = workflowJobs("ci.yml")
		const publish = workflowJobs("publish.yml")
		const ciNative = ci["opentui-native"]!
		const publishNative = publish["opentui-native"]!
		for (const job of [ciNative, publishNative]) {
			expect(job.strategy!.matrix.include).toEqual(ci["target-smoke"]!.strategy!.matrix.include)
			expect(job.permissions).toBeUndefined()
			expect(Object.keys(job.outputs!).sort()).toEqual(
				releaseTargets.map((target) => `sha256-${target.id}`).sort(),
			)
			// Only the checkout, the build and its upload: no Bun, pnpm or dependency code.
			expect(JSON.stringify(job.steps)).not.toMatch(/setup-bun|pnpm|setup-node|\bbun\b|npm /)
		}
		expect(needsOf(publishNative)).toEqual(["verify"])

		const cache = ciNative.steps.find((step) => step.uses?.startsWith("actions/cache@"))!
		expect(cache.uses).toMatch(/^actions\/cache@[0-9a-f]{40}$/)
		expect(cache.with!.key!.replace(/\s+/g, "")).toBe(
			"opentui-native-${{steps.pins.outputs.opentui}}-zig-${{steps.pins.outputs.zig}}-${{matrix.target}}" +
				"-${{hashFiles('apps/house/dev/opentui-native.env','apps/house/dev/ci-build-opentui-native.sh'," +
				"'apps/house/dev/build-opentui-native.sh')}}",
		)
		expect(cache.with!["restore-keys"]).toBeUndefined()
		const build = (job: Job) =>
			job.steps.find((step) => step.name === "Build OpenTUI native library without FFmpeg")!
		expect(build(ciNative).if).toBe("steps.cache.outputs.cache-hit != 'true'")
		// publish.yml builds fresh: no cache, and otherwise the same steps as CI.
		expect(JSON.stringify(publishNative.steps)).not.toContain("actions/cache")
		expect(build(publishNative).if).toBeUndefined()
		const { if: _cacheCondition, ...ciBuild } = build(ciNative)
		expect(build(publishNative)).toEqual(ciBuild)
		const ciRest = ciNative.steps.filter((step) => !["pins", "cache"].includes(step.id ?? ""))
		expect(publishNative.steps).toEqual(
			ciRest.map((step) => (step === build(ciNative) ? ciBuild : step)),
		)
	})

	test("checks the library's hash in every job that embeds it, before building house", () => {
		const embedding = [
			["ci.yml", "check"],
			["ci.yml", "npm-install-smoke"],
			["ci.yml", "target-smoke"],
			["publish.yml", "build-binary"],
		] as const
		for (const [workflow, name] of embedding) {
			const job = workflowJobs(workflow)[name]!
			const where = `${workflow} ${name}`
			expect([where, needsOf(job)]).toEqual([where, expect.arrayContaining(["opentui-native"])])
			const runs = job.steps.map((step) => step.run ?? "")
			const unpack = runs.findIndex((run) => run.includes(UNPACK))
			const build = runs.findIndex((run) => run.includes("build:standalone"))
			expect([where, unpack >= 0, unpack < build]).toEqual([where, true, true])
			const step = job.steps[unpack]!
			const download = job.steps[unpack - 1]!
			expect(download.uses).toMatch(/^actions\/download-artifact@[0-9a-f]{40}$/)
			expect(download.with!.name).toBe(`opentui-native-${step.env!.TARGET}`)
			// The expected hash comes from the build job's outputs, never from the artifact.
			expect(step.env!.OPENTUI_NATIVE_SHA256).toMatch(/^\$\{\{ needs\.opentui-native\.outputs/)
		}
		for (const name of ["check", "npm-install-smoke", "target-smoke"])
			expect([name, workflowJobs("ci.yml")[name]!.if]).toEqual([name, "${{ !cancelled() }}"])
	})

	test("pins every action in every workflow to a full commit SHA", () => {
		for (const workflow of ["ci.yml", "publish.yml", "release.yml", "startup-timing.yml"]) {
			const uses = [
				...repoFile(`.github/workflows/${workflow}`).matchAll(/^\s*(?:- )?uses: (.*)$/gm),
			]
			expect(uses.length).toBeGreaterThan(0)
			for (const [, ref] of uses) {
				// A workflow of this repo, taken from the same commit.
				if (ref === "./.github/workflows/startup-timing.yml") continue
				expect([workflow, ref]).toEqual([
					workflow,
					expect.stringMatching(/^[\w./-]+@[0-9a-f]{40} # v\d/),
				])
			}
		}
	})

	test("ships every notice the build script copies, and only those", () => {
		const script = repoFile("apps/house/dev/build-opentui-native.sh")
		const copied = script
			.slice(script.indexOf("<<-EOF"), script.lastIndexOf("EOF"))
			.split("\n")
			.slice(1)
			.map((line) => line.trim().split(/\s+/)[1])
			.filter(Boolean)
		expect(copied.sort()).toEqual(OPENTUI_NOTICES.map(({ file }) => file).sort())
	})

	test("joins the notices in order and refuses an incomplete set", async () => {
		const dir = mkdtempSync(join(tmpdir(), "house-opentui-notices-"))
		try {
			const licenses = join(dir, "licenses")
			await mkdir(licenses)
			for (const { file } of OPENTUI_NOTICES)
				writeFileSync(join(licenses, file), `text of ${file}\n`)
			const notices = await thirdPartyNotices(licenses)
			const positions = OPENTUI_NOTICES.map(({ file, component }) =>
				notices.indexOf(`${component} (${file})\n`),
			)
			expect(positions.every((position) => position > 0)).toBe(true)
			expect(positions).toEqual([...positions].sort((a, b) => a - b))
			expect(notices).toContain("text of LICENSE-LCMS2\n")
			const withExtra = await thirdPartyNotices(licenses, [
				{ file: "EXTRA", component: "Extra", text: "extra text\n" },
			])
			expect(withExtra.indexOf("Extra (EXTRA)\n")).toBeGreaterThan(
				withExtra.indexOf(`${OPENTUI_NOTICES.at(-1)!.component} (`),
			)
			expect(withExtra).toContain("extra text\n")

			writeFileSync(join(licenses, "LICENSE-FFMPEG"), "LGPL")
			await expect(thirdPartyNotices(licenses)).rejects.toThrow("unknown: LICENSE-FFMPEG")
			rmSync(join(licenses, "LICENSE-FFMPEG"))
			rmSync(join(licenses, "LICENSE-YOGA"))
			await expect(thirdPartyNotices(licenses)).rejects.toThrow("missing: LICENSE-YOGA")
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})

	describe("swap plugin", () => {
		const target = releaseTargets.find((candidate) => candidate.id === "linux-x64")!
		/** Bundles an entry that imports `specifiers` the way OpenTUI picks its library. */
		const bundle = async (specifiers: readonly string[], stubs: readonly string[] = []) => {
			const dir = mkdtempSync(join(tmpdir(), "house-opentui-swap-"))
			try {
				const library = join(dir, "libopentui.so")
				writeFileSync(library, "self-built library")
				for (const name of stubs) {
					await mkdir(join(dir, "node_modules", name), { recursive: true })
					writeFileSync(join(dir, "node_modules", name, "package.json"), `{"name":"${name}"}`)
					writeFileSync(join(dir, "node_modules", name, "index.js"), "export default 'stock'\n")
				}
				const entry = join(dir, "entry.ts")
				writeFileSync(
					entry,
					specifiers.map((specifier) => `await import(${JSON.stringify(specifier)})\n`).join(""),
				)
				const result = await Bun.build({
					entrypoints: [entry],
					outdir: join(dir, "out"),
					target: "bun",
					plugins: [opentuiLibrarySwap(target, library)],
				})
				return result.outputs.map((output) => output.path)
			} finally {
				rmSync(dir, { recursive: true, force: true })
			}
		}

		test("embeds the self-built library for the target's package", async () => {
			const outputs = await bundle(["@opentui/core-linux-x64", "@opentui/core-darwin-arm64"])
			expect(outputs.some((path) => path.includes("libopentui"))).toBe(true)
		})

		test("fails the build when OpenTUI renames its native packages", async () => {
			// A name the plugin's filter misses resolves to the stock package from node_modules.
			await expect(
				bundle(["@opentui/native-linux-x64"], ["@opentui/native-linux-x64"]),
			).rejects.toThrow("the OpenTUI swap never replaced @opentui/core-linux-x64")
			await expect(
				bundle(["@opentui/core-linux-x64-gnu"], ["@opentui/core-linux-x64-gnu"]),
			).rejects.toThrow("swapped: none")
		})

		test("fails a compile build, as build:standalone runs it", async () => {
			const dir = mkdtempSync(join(tmpdir(), "house-opentui-swap-compile-"))
			try {
				await mkdir(join(dir, "node_modules", "@opentui", "native-linux-x64"), { recursive: true })
				writeFileSync(
					join(dir, "node_modules/@opentui/native-linux-x64/index.js"),
					"export default 1\n",
				)
				writeFileSync(join(dir, "entry.ts"), 'await import("@opentui/native-linux-x64")\n')
				// No target: the host's, so the build embeds the running Bun and downloads nothing.
				const build = Bun.build({
					entrypoints: [join(dir, "entry.ts")],
					compile: { outfile: join(dir, "house") },
					plugins: [opentuiLibrarySwap(target, join(dir, "libopentui.so"))],
				} as Parameters<typeof Bun.build>[0])
				await expect(build).rejects.toThrow("the OpenTUI swap never replaced")
			} finally {
				rmSync(dir, { recursive: true, force: true })
			}
		})

		test("fails the build when only other targets' packages went through the swap", async () => {
			await expect(bundle(["@opentui/core-darwin-arm64"])).rejects.toThrow(
				"swapped: @opentui/core-darwin-arm64",
			)
		})
	})

	test("finds FFmpeg's function names in a file", async () => {
		const dir = mkdtempSync(join(tmpdir(), "house-opentui-ffmpeg-"))
		try {
			const clean = join(dir, "clean")
			const ffmpeg = join(dir, "ffmpeg")
			writeFileSync(clean, "\0opentui\0ffmpeg is only a name here\0")
			writeFileSync(ffmpeg, `\0${FFMPEG_MARKERS.map((marker) => `${marker}x`).join("\0")}\0`)
			expect(await ffmpegMarkersIn(clean)).toEqual([])
			expect(await ffmpegMarkersIn(ffmpeg)).toEqual([...FFMPEG_MARKERS])
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})

	test("explains how to get the library when it is missing", async () => {
		const target = releaseTargets.find((candidate) => candidate.id === "darwin-arm64")!
		await expect(selfBuiltOpentui(target, {})).rejects.toThrow("HOUSE_OPENTUI_LIB_DIR is not set")
		await expect(
			selfBuiltOpentui(target, { HOUSE_OPENTUI_LIB_DIR: "/nonexistent" }),
		).rejects.toThrow(
			"missing self-built OpenTUI library /nonexistent/darwin-arm64/libopentui.dylib",
		)
	})
})
