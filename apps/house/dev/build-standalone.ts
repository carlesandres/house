#!/usr/bin/env bun

import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { basename, dirname, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { BunPlugin } from "bun"
import pkg from "../package.json" with { type: "json" }
import {
	findReleaseTarget,
	hostReleaseTarget,
	releaseTargets,
	type ReleaseTarget,
} from "./release-targets.ts"
import { generateStandaloneHost } from "./standalone-host.ts"
import { assertHighlighterAssets } from "../src/markdown/highlighter.ts"
import { buildPreviewAssets, serializePreviewAssets } from "../src/serve/build-assets.ts"

const root = resolve(import.meta.dir, "..")
const repoRoot = resolve(root, "../..")
const releaseDir = resolve(root, "dist/release")
const require = createRequire(import.meta.url)

/**
 * Virtual entry name embedded into the compiled binary. OpenTUI's
 * TreeSitterClient resolves the worker via the compile-time
 * `OTUI_TREE_SITTER_WORKER_PATH` define (see OpenCode's build.ts and
 * opentui#807). Without this, `bun build --compile` silently loses
 * markdown/code highlighting after install.
 */
const TREE_SITTER_WORKER_VIRTUAL = "opentui-tree-sitter-worker.js"

const usage = `usage: bun run dev/build-standalone.ts [target-id]

target-id: ${releaseTargets.map((target) => target.id).join(", ")}

Omit target-id to build the host target. Each target requires its matching
Parcel native package to be installed, and HOUSE_OPENTUI_LIB_DIR/<target-id>/
to hold an OpenTUI native library built with -Dvideo=false (no FFmpeg).`

const fail = (message: string): never => {
	console.error(`build-standalone: ${message}`)
	process.exit(1)
}

const run = (cmd: readonly string[], options: { readonly cwd?: string } = {}): void => {
	const result = Bun.spawnSync({
		cmd: [...cmd],
		cwd: options.cwd ?? root,
		stderr: "inherit",
		stdout: "inherit",
	})
	if (!result.success) fail(`command failed (${result.exitCode}): ${cmd.join(" ")}`)
}

const targetsFromArg = (arg: string | undefined): readonly ReleaseTarget[] => {
	if (arg === undefined) {
		const host = hostReleaseTarget()
		if (host !== undefined) return [host]
		fail(`unsupported host ${process.platform}-${process.arch}`)
		return []
	}
	const target = findReleaseTarget(arg)
	if (target !== undefined) return [target]
	fail(`unknown target "${arg}"\n\n${usage}`)
	return []
}

const sha256 = async (path: string): Promise<string> => {
	const bytes = await Bun.file(path).arrayBuffer()
	return new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
}

/** Resolve from the depending package's directory so any install layout finds the copy it uses. */
const packageDirFrom = (name: string, fromDir: string): string =>
	dirname(require.resolve(name, { paths: [fromDir] }))

/**
 * HOU-333 spike: the standalone binary embeds an OpenTUI native library built
 * with `zig build -Dvideo=false` (no FFmpeg) instead of the one in
 * @opentui/core-<platform>. HOUSE_OPENTUI_LIB_DIR holds one directory per
 * target id, each with that target's libopentui.so or libopentui.dylib.
 */
const OPENTUI_LIB_DIR_ENV = "HOUSE_OPENTUI_LIB_DIR"

const opentuiLibraryFileName = (target: ReleaseTarget): string =>
	target.os === "darwin" ? "libopentui.dylib" : "libopentui.so"

const selfBuiltOpentuiLibrary = async (target: ReleaseTarget): Promise<string> => {
	const dir = process.env[OPENTUI_LIB_DIR_ENV]
	if (dir === undefined || dir === "")
		return fail(
			`${OPENTUI_LIB_DIR_ENV} is not set. Point it at a directory with ` +
				`${target.id}/${opentuiLibraryFileName(target)}, built from the matching OpenTUI ` +
				"release with `zig build -Dvideo=false -Doptimize=ReleaseFast`.",
		)
	const path = resolve(dir, target.id, opentuiLibraryFileName(target))
	if (!(await Bun.file(path).exists())) return fail(`missing self-built OpenTUI library ${path}`)
	return path
}

/**
 * OpenTUI picks its native library with dynamic imports of every
 * @opentui/core-<platform>-<arch>[-musl] package, and `bun build --compile`
 * embeds each one it can resolve (both Linux libcs, for example). Send the
 * target's package to the self-built library and every other one to a stub, so
 * the binary carries exactly one library and none of the FFmpeg builds.
 */
const opentuiLibrarySwap = (target: ReleaseTarget, libraryPath: string): BunPlugin => ({
	name: "swap-opentui-native-library",
	setup(build) {
		build.onResolve({ filter: /^@opentui\/core-[a-z0-9]+-[a-z0-9]+(?:-musl)?$/ }, ({ path }) => ({
			path,
			namespace: "house-opentui-native",
		}))
		build.onLoad({ filter: /.*/, namespace: "house-opentui-native" }, ({ path }) => ({
			contents:
				path === target.opentuiNativePackage
					? `import lib from ${JSON.stringify(libraryPath)} with { type: "file" }\nexport default lib\n`
					: `throw new Error(${JSON.stringify(`house ${target.id} does not include ${path}`)})\n`,
			loader: "js",
		}))
	},
})

/** Byte strings every FFmpeg-enabled OpenTUI library contains (FFmpeg's own function names). */
const FFMPEG_MARKERS = ["avcodec_", "av_frame_", "sws_scale", "avformat_"]

const assertNoFfmpeg = async (path: string): Promise<void> => {
	const bytes = Buffer.from(await Bun.file(path).arrayBuffer())
	const found = FFMPEG_MARKERS.filter((marker) => bytes.includes(marker))
	if (found.length > 0) fail(`${relative(root, path)} contains FFmpeg (${found.join(", ")})`)
	console.log(`no FFmpeg markers in ${relative(root, path)} (${bytes.length} bytes)`)
}

const assertNativePackagePresent = (target: ReleaseTarget): void => {
	try {
		packageDirFrom(target.parcelNativePackage, packageDirFrom("@parcel/watcher", root))
	} catch {
		fail(
			`${target.id} requires ${target.parcelNativePackage}, but it is not installed. ` +
				"Build this target on its native GitHub Actions runner.",
		)
	}
}

/**
 * Locate OpenTUI's parser worker source text.
 *
 * Prefer the package export (`@opentui/core/parser.worker`). On @opentui/core
 * 0.2.15 that export points at a missing `lib/tree-sitter/parser.worker.js`,
 * so fall back to `parser.worker.js` next to the package root (the file that
 * actually ships). OpenCode does the same embedding against a newer OpenTUI
 * where the export resolves cleanly.
 */
const resolveTreeSitterWorkerSource = async (): Promise<string> => {
	const candidates: string[] = []

	try {
		candidates.push(fileURLToPath(import.meta.resolve("@opentui/core/parser.worker")))
	} catch {
		// export map may not resolve on this OpenTUI version
	}

	try {
		const coreMain = require.resolve("@opentui/core", { paths: [root] })
		candidates.push(resolve(dirname(coreMain), "parser.worker.js"))
		candidates.push(resolve(dirname(coreMain), "lib/tree-sitter/parser.worker.js"))
	} catch {
		// core not installed
	}

	for (const path of candidates) {
		const file = Bun.file(path)
		if (!(await file.exists())) continue
		const source = await file.text()
		if (source.trim().length === 0) continue
		console.log(`tree-sitter worker: ${relative(repoRoot, path)}`)
		return source
	}

	return fail(
		"could not locate @opentui/core parser.worker.js. " +
			"Install dependencies before building standalone binaries.",
	)
}

/** Bun's embedded-fs root for compiled executables. Unix only for now (house ships no win32 targets). */
const bunfsWorkerPath = (virtualName: string): string => `/$bunfs/root/${virtualName}`

const resolveWebTreeSitterDependency = (specifier: string): string => {
	return require.resolve(specifier, { paths: [packageDirFrom("@opentui/core", root)] })
}

const treeSitterDependencyResolver: BunPlugin = {
	name: "resolve-opentui-tree-sitter-dependencies",
	setup(build) {
		build.onResolve({ filter: /^web-tree-sitter(?:\/tree-sitter\.wasm)?$/ }, ({ path }) => ({
			path: resolveWebTreeSitterDependency(path),
		}))
	},
}

const shikiScannerBundler: BunPlugin = {
	name: "bundle-shiki-javascript-scanner",
	setup(build) {
		build.onResolve({ filter: /^@shikijs\/engine-javascript$/ }, () => ({
			path: "engine",
			namespace: "house-shiki-engine",
		}))
		build.onLoad({ filter: /^engine$/, namespace: "house-shiki-engine" }, () => {
			const packageEntry = require.resolve("@shikijs/engine-javascript", { paths: [root] })
			return {
				contents: `export { createJavaScriptRegexEngine } from ${JSON.stringify(resolve(dirname(packageEntry), "engine-compile.mjs"))}`,
				loader: "js",
			}
		})
		build.onResolve({ filter: /^\.\/scanner-[\w-]+\.mjs$/ }, ({ importer, path }) => {
			if (!importer.includes("@shikijs/engine-javascript")) return
			return { path: resolve(dirname(importer), path), namespace: "house-shiki-scanner" }
		})
		build.onLoad({ filter: /.*/, namespace: "house-shiki-scanner" }, async ({ path }) => ({
			contents: await readFile(path, "utf8"),
			loader: "js",
		}))
	},
}

const buildTarget = async (
	target: ReleaseTarget,
	treeSitterWorker: string,
	previewAssets: ReturnType<typeof serializePreviewAssets>,
): Promise<{ readonly archive: string; readonly hash: string }> => {
	assertNativePackagePresent(target)
	const opentuiLibrary = await selfBuiltOpentuiLibrary(target)
	console.log(`opentui native library: ${opentuiLibrary}`)

	const targetDir = resolve(releaseDir, target.id)
	const outfile = resolve(targetDir, target.binaryName)
	const archive = resolve(releaseDir, `house-${target.id}.tar.gz`)
	const tempDir = resolve(releaseDir, `.host-${target.id}`)
	const generatedEntrypoint = resolve(tempDir, "standalone-host.ts")

	await rm(targetDir, { force: true, recursive: true })
	await rm(archive, { force: true })
	await rm(tempDir, { force: true, recursive: true })
	await mkdir(targetDir, { recursive: true })
	await mkdir(tempDir, { recursive: true })
	await mkdir(resolve(tempDir, "node_modules/@parcel"), { recursive: true })
	const watcherDir = packageDirFrom("@parcel/watcher", root)
	await symlink(watcherDir, resolve(tempDir, "node_modules/@parcel/watcher"))
	await symlink(
		packageDirFrom(target.parcelNativePackage, watcherDir),
		resolve(tempDir, "node_modules", target.parcelNativePackage),
	)
	await writeFile(generatedEntrypoint, generateStandaloneHost(target))

	console.log(`building ${target.id}`)
	try {
		// OpenCode-style packaging: embed OpenTUI's parser worker into the binary and
		// point TreeSitterClient at it via OTUI_TREE_SITTER_WORKER_PATH. Plain
		// `bun build --compile <entry>` does not bundle Worker entrypoints (opentui#807).
		// Cast: Bun's public BuildConfig types lag the compile/bytecode option surface.
		const result = await Bun.build({
			entrypoints: [generatedEntrypoint, TREE_SITTER_WORKER_VIRTUAL],
			format: "esm",
			// Keep production defaults that `--compile` implies on the CLI.
			minify: true,
			// Bun 1.3.10 bytecode breaks the embedded worker ("Cannot access 'E' before
			// initialization"), so tree-sitter cannot start in the binary.
			bytecode: false,
			files: {
				[TREE_SITTER_WORKER_VIRTUAL]: treeSitterWorker,
			},
			plugins: [
				opentuiLibrarySwap(target, opentuiLibrary),
				treeSitterDependencyResolver,
				shikiScannerBundler,
			],
			define: {
				// Inserted as source; must be a quoted string literal.
				OTUI_TREE_SITTER_WORKER_PATH: JSON.stringify(bunfsWorkerPath(TREE_SITTER_WORKER_VIRTUAL)),
				HOUSE_PREVIEW_ASSETS: JSON.stringify(previewAssets),
			},
			compile: {
				target: target.bunTarget,
				outfile,
				// Match prior CLI defaults: no runtime bunfig/dotenv autoload surprises.
				autoloadBunfig: false,
				autoloadDotenv: false,
			},
		} as any)

		if (!result.success) {
			for (const log of result.logs) console.error(log)
			fail(`bundle/compile failed for ${target.id}`)
		}
	} finally {
		await rm(tempDir, { force: true, recursive: true })
	}
	await assertNoFfmpeg(outfile)

	const host = hostReleaseTarget()
	if (host?.id === target.id) {
		console.log(`smoke ${relative(root, outfile)} --version`)
		const smoke = Bun.spawnSync({ cmd: [outfile, "--version"], stderr: "pipe", stdout: "pipe" })
		const stdout = new TextDecoder().decode(smoke.stdout).trim()
		const stderr = new TextDecoder().decode(smoke.stderr).trim()
		if (!smoke.success || stdout !== pkg.version) {
			fail(
				`smoke failed for ${target.id}: exit=${smoke.exitCode} stdout=${JSON.stringify(stdout)} stderr=${JSON.stringify(stderr)}`,
			)
		}
	}

	run(["tar", "-czf", archive, target.binaryName], { cwd: targetDir })
	return { archive, hash: await sha256(archive) }
}

const arg = Bun.argv[2]
if (Bun.argv.length > 3 || arg === "--help" || arg === "-h") {
	console.log(usage)
	process.exit(arg === "--help" || arg === "-h" ? 0 : 1)
}

await mkdir(releaseDir, { recursive: true })

try {
	assertHighlighterAssets()
} catch (error) {
	fail(error instanceof Error ? error.message : String(error))
}

const treeSitterWorker = await resolveTreeSitterWorkerSource()
console.log(`embedded ${TREE_SITTER_WORKER_VIRTUAL} (${treeSitterWorker.length} bytes)`)
const previewAssets = serializePreviewAssets(await buildPreviewAssets({ minify: true }))
console.log(`embedded ${Object.keys(previewAssets.files).length} browser preview assets`)

const outputs = []
for (const target of targetsFromArg(arg))
	outputs.push(await buildTarget(target, treeSitterWorker, previewAssets))

const checksums = outputs
	.map(({ archive, hash }) => `${hash}  ${basename(archive)}`)
	.sort()
	.join("\n")
await writeFile(resolve(releaseDir, "checksums.txt"), `${checksums}\n`)

console.log(`wrote ${relative(root, resolve(releaseDir, "checksums.txt"))}`)
