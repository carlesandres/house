import { readdir } from "node:fs/promises"
import { resolve } from "node:path"
import type { BunPlugin } from "bun"
import type { ReleaseTarget } from "./release-targets.ts"

/**
 * House's standalone binaries embed an OpenTUI native library that house builds itself with
 * `zig build -Dvideo=false`, so no FFmpeg (LGPL) ships in them (ADR 0005). This env var names the
 * directory with one `<target-id>/` per target, as dev/build-opentui-native.sh writes it.
 */
export const OPENTUI_LIB_DIR_ENV = "HOUSE_OPENTUI_LIB_DIR"

/** The file shipped beside `house` with the notices of the code in the embedded library. */
export const THIRD_PARTY_NOTICES = "THIRD_PARTY_NOTICES"

/** The notices dev/build-opentui-native.sh copies, in the order THIRD_PARTY_NOTICES lists them. */
export const OPENTUI_NOTICES = [
	{ file: "LICENSE-OPENTUI", component: "OpenTUI" },
	{ file: "LICENSE-GHOSTTY", component: "Ghostty" },
	{ file: "LICENSE-YOGA", component: "Yoga" },
	{ file: "LICENSE-ZIG", component: "Zig standard library and compiler-rt" },
	{ file: "LICENSE-LLVM", component: "LLVM libc++, libc++abi and libunwind" },
	{ file: "LICENSE-LIBWEBP", component: "libwebp" },
	{ file: "PATENTS-LIBWEBP", component: "libwebp patent grant" },
	{ file: "AUTHORS-LIBWEBP", component: "libwebp authors" },
	{ file: "LICENSE-LCMS2", component: "Little CMS (lcms2)" },
	{ file: "LICENSE-WUFFS", component: "Wuffs" },
	{ file: "LICENSE-STB", component: "stb" },
] as const

/** Function-name prefixes every FFmpeg-enabled OpenTUI library contains. */
export const FFMPEG_MARKERS = ["avcodec_", "av_frame_", "sws_scale", "avformat_"] as const

export const opentuiLibraryFileName = (target: ReleaseTarget): string =>
	target.os === "darwin" ? "libopentui.dylib" : "libopentui.so"

export interface SelfBuiltOpentui {
	readonly library: string
	readonly licenses: string
}

/** Locates the target's self-built library and notices, or explains how to build them. */
export const selfBuiltOpentui = async (
	target: ReleaseTarget,
	env: Record<string, string | undefined> = process.env,
): Promise<SelfBuiltOpentui> => {
	const dir = env[OPENTUI_LIB_DIR_ENV]
	if (dir === undefined || dir === "")
		throw new Error(
			`${OPENTUI_LIB_DIR_ENV} is not set. Build the library with ` +
				`dev/build-opentui-native.sh (see CONTRIBUTING.md) and point ${OPENTUI_LIB_DIR_ENV} ` +
				`at its output directory, which must hold ${target.id}/${opentuiLibraryFileName(target)}.`,
		)
	const library = resolve(dir, target.id, opentuiLibraryFileName(target))
	if (!(await Bun.file(library).exists()))
		throw new Error(`missing self-built OpenTUI library ${library}`)
	return { library, licenses: resolve(dir, target.id, "licenses") }
}

/**
 * OpenTUI picks its native library with dynamic imports of every
 * `@opentui/core-<platform>-<arch>[-musl]` package, and `bun build --compile` embeds each one it
 * can resolve. Send the target's package to the self-built library and every other one to a stub
 * that throws, so the binary carries exactly one library and none of the FFmpeg builds.
 */
export const opentuiLibrarySwap = (target: ReleaseTarget, library: string): BunPlugin => ({
	name: "swap-opentui-native-library",
	setup(build) {
		build.onResolve({ filter: /^@opentui\/core-[a-z0-9]+-[a-z0-9]+(?:-musl)?$/ }, ({ path }) => ({
			path,
			namespace: "house-opentui-native",
		}))
		build.onLoad({ filter: /.*/, namespace: "house-opentui-native" }, ({ path }) => ({
			contents:
				path === target.opentuiNativePackage
					? `import lib from ${JSON.stringify(library)} with { type: "file" }\nexport default lib\n`
					: `throw new Error(${JSON.stringify(`house ${target.id} does not include ${path}`)})\n`,
			loader: "js",
		}))
	},
})

/** The FFmpeg markers found in a file's bytes. */
export const ffmpegMarkersIn = async (path: string): Promise<readonly string[]> => {
	const bytes = Buffer.from(await Bun.file(path).arrayBuffer())
	return FFMPEG_MARKERS.filter((marker) => bytes.includes(marker))
}

/** Joins the notices into one text file; fails if one is missing or an unknown one appears. */
export const thirdPartyNotices = async (licensesDir: string): Promise<string> => {
	const expected = OPENTUI_NOTICES.map(({ file }) => file)
	const present = (await readdir(licensesDir)).sort()
	const missing = expected.filter((file) => !present.includes(file))
	const unknown = present.filter((file) => !(expected as readonly string[]).includes(file))
	if (missing.length > 0 || unknown.length > 0)
		throw new Error(
			`${licensesDir} does not match OPENTUI_NOTICES ` +
				`(missing: ${missing.join(", ") || "none"}; unknown: ${unknown.join(", ") || "none"})`,
		)
	const sections = await Promise.all(
		OPENTUI_NOTICES.map(async ({ file, component }) => {
			const text = (await Bun.file(resolve(licensesDir, file)).text()).trimEnd()
			return `${"=".repeat(78)}\n${component} (${file})\n${"=".repeat(78)}\n\n${text}\n`
		}),
	)
	return (
		"house embeds a build of OpenTUI's native library made without FFmpeg. That library\n" +
		"contains the code below, under these notices.\n\n" +
		sections.join("\n")
	)
}
