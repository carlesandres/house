#!/usr/bin/env bun
/**
 * Records recordings/house-demo.tape with VHS into recordings/out/ (git-ignored).
 *
 * The tape runs in a temporary folder, against a copy of recordings/samples/, with a `house` command
 * that runs this checkout's source and a temporary home folder. So the video never shows another
 * house, your config or your paths.
 */
import { existsSync } from "node:fs"
import { chmod, cp, mkdir, mkdtemp, readdir, realpath, rm, stat, utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { resolveThemeDocument, type ResolvedTheme } from "@opencode/theme/tui"
import { getThemeDefinition } from "../src/theme/registry.ts"

const VHS_VERSION = "2.0.1"
/** Records with another VHS version, for trying one out. */
const VHS_VERSION_ENV = "HOUSE_DEMO_VHS_VERSION"
/** Path of an optional script that runs VHS and turns the tape's "# caption:" lines into captions. */
const CAPTIONS_ENV = "HOUSE_DEMO_CAPTIONS"

/** The theme on screen when the tape takes its still, and the tokens that must be there exactly. */
const STILL_THEME = "osaka-jade"
const stillTokens = (theme: ResolvedTheme) => ({
	"background.base": theme.background.base,
	"background.raised.base": theme.background.raised.base,
	"text.base": theme.text.base,
	"text.muted": theme.text.muted,
	"markdown.heading": theme.markdown.heading,
})

/** The README shows the image about 830 px wide. */
const WEBP_WIDTH = 1000
const WEBP_FRAMERATE = 10

const app = resolve(import.meta.dir, "..")
const recordings = join(app, "recordings")
const outDir = join(recordings, "out")

const fail = (message: string): never => {
	console.error(`record-demo: ${message}`)
	process.exit(1)
}

const run = (cmd: readonly string[], cwd: string, env = process.env): void => {
	const result = Bun.spawnSync({ cmd: [...cmd], cwd, env, stdout: "inherit", stderr: "inherit" })
	if (!result.success) throw new Error(`${cmd[0]} failed (${result.exitCode})`)
}

const ffmpeg = (cwd: string, args: readonly string[]): void =>
	run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", ...args], cwd)

/** The caption script, or undefined to record without captions. */
const findCaptionScript = (): string | undefined => {
	const path = process.env[CAPTIONS_ENV]
	if (!path) {
		console.log(`record-demo: ${CAPTIONS_ENV} is not set, so the recording has no captions`)
		return undefined
	}
	const script = resolve(path)
	if (!existsSync(script)) fail(`${CAPTIONS_ENV} names a file that does not exist: ${script}`)
	if (Bun.which("python3") === null) fail("python3 is not on PATH (the caption script needs it)")
	return script
}

const checkTools = (): void => {
	const wanted = process.env[VHS_VERSION_ENV] || VHS_VERSION
	for (const tool of ["vhs", "ffmpeg"]) {
		if (Bun.which(tool) === null) fail(`${tool} is not on PATH (VHS must be version ${wanted})`)
	}
	const output = Bun.spawnSync(["vhs", "--version"]).stdout.toString().trim()
	const found = /\bv?(\d+\.\d+\.\d+\S*)/.exec(output)?.[1]
	if (found !== wanted) {
		fail(
			`needs VHS ${wanted}, found ${found ?? `"${output}"`}. ` +
				`To try another version, set ${VHS_VERSION_ENV}=<version>.`,
		)
	}
	// Some ffmpeg builds have no WebP encoder, and the WebP is only made after the whole recording.
	const encoders = Bun.spawnSync(["ffmpeg", "-hide_banner", "-encoders"]).stdout.toString()
	if (!/\slibwebp_anim\s/.test(encoders)) {
		fail("this ffmpeg has no libwebp_anim encoder, which the WebP needs (see CONTRIBUTING.md)")
	}
}

/** Fixed, distinct times, because house lists the most recently modified file first. */
const copySamples = async (notes: string): Promise<void> => {
	await cp(join(recordings, "samples"), notes, { recursive: true })
	const files = (await readdir(notes, { recursive: true })).filter((path) => path.endsWith(".md"))
	const newestFirst = files.sort((a, b) =>
		a === "README.md" ? -1 : b === "README.md" ? 1 : a.localeCompare(b),
	)
	const now = Date.now() / 1000
	for (const [index, path] of newestFirst.entries()) {
		const time = now - (index + 1) * 3600
		await utimes(join(notes, path), time, time)
	}
}

const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`

/** Only house gets the temporary home folder: VHS needs the real one to find installed fonts. */
const writeHouseCommand = async (bin: string, home: string): Promise<void> => {
	const command = join(bin, "house")
	await mkdir(bin)
	await Bun.write(
		command,
		[
			"#!/bin/sh",
			`export HOME=${shellQuote(home)} XDG_CONFIG_HOME=${shellQuote(join(home, ".config"))}`,
			"export NO_UPDATE_NOTIFIER=1",
			`exec ${shellQuote(process.execPath)} ${shellQuote(join(app, "src/index.tsx"))} "$@"`,
			"",
		].join("\n"),
	)
	await chmod(command, 0o755)
}

const demoEnv = (bin: string): Record<string, string | undefined> => ({
	...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("HOUSE_"))),
	PATH: `${bin}:${process.env.PATH}`,
})

const checkStillColours = (still: string): void => {
	const theme = getThemeDefinition(STILL_THEME)
	if (theme === undefined) throw new Error(`no theme ${STILL_THEME}`)
	const expected = stillTokens(resolveThemeDocument(theme.document, "dark"))
	const decoded = Bun.spawnSync(
		["ffmpeg", "-loglevel", "error", "-i", still, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
		{ maxBuffer: Number.POSITIVE_INFINITY },
	)
	if (!decoded.success) {
		const reason = decoded.stderr.toString().trim()
		throw new Error(`ffmpeg could not decode the still (${decoded.exitCode}): ${reason}`)
	}
	const pixels = decoded.stdout
	const counts = new Map<number, number>()
	for (let i = 0; i + 2 < pixels.length; i += 3) {
		const colour = pixels.readUIntBE(i, 3)
		counts.set(colour, (counts.get(colour) ?? 0) + 1)
	}
	for (const [token, color] of Object.entries(expected)) {
		const [r, g, b] = color.toInts()
		const value = (r << 16) | (g << 8) | b
		const hex = `#${value.toString(16).padStart(6, "0")}`
		const count = counts.get(value) ?? 0
		console.log(`${STILL_THEME} ${token} ${hex}: ${count} pixels`)
		if (count === 0) throw new Error(`${token} ${hex} is not in the still: colours are wrong`)
	}
}

/**
 * VHS converts colours with the BT.601 matrix but does not say so in the file, and players assume
 * BT.709 for HD video, which shifts every colour. This adds the label without re-encoding.
 */
const labelColours = (cwd: string, video: string): void =>
	ffmpeg(cwd, [
		"-i",
		video,
		"-c",
		"copy",
		"-movflags",
		"+faststart",
		"-bsf:v",
		"h264_metadata=video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=6",
		"house-demo.mp4",
	])

/**
 * VHS cannot write WebP, so this makes the README image from the finished video. Lossless, because
 * lossy WebP leaves patches and ghosts of faded captions on dark backgrounds; in lossless mode,
 * quality is effort. Area scaling makes fewer in-between colours than lanczos, so the file is
 * smaller, with text as sharp.
 */
const encodeWebp = (cwd: string): void => {
	const filter = `fps=${WEBP_FRAMERATE},scale=${WEBP_WIDTH}:-2:flags=area,format=bgra`
	const quality = ["-lossless", "1", "-quality", "100", "-compression_level", "6"]
	const output = ["-c:v", "libwebp_anim", ...quality, "-loop", "0", "house-demo.webp"]
	ffmpeg(cwd, ["-i", "house-demo.mp4", "-vf", filter, ...output])
}

const record = async (home: string, captionScript: string | undefined): Promise<void> => {
	await copySamples(join(home, "notes"))
	const bin = join(home, "bin")
	await writeHouseCommand(bin, home)
	const recorder = captionScript === undefined ? ["vhs"] : ["python3", captionScript]
	run([...recorder, join(recordings, "house-demo.tape")], home, demoEnv(bin))
	// The caption script leaves recorded.mp4 as it is and writes a second file next to it.
	labelColours(home, captionScript === undefined ? "recorded.mp4" : "recorded-captioned.mp4")
	encodeWebp(home)
}

checkTools()
const captionScript = findCaptionScript()
// realpath, so house can shorten the folder to ~/notes where the temporary folder is a symlink.
const home = await realpath(await mkdtemp(join(tmpdir(), "house-demo-")))
try {
	await record(home, captionScript)
	checkStillColours(join(home, "house-demo.png"))
	await rm(outDir, { recursive: true, force: true })
	await mkdir(outDir, { recursive: true })
	for (const name of ["house-demo.mp4", "house-demo.webp", "house-demo.png"]) {
		const out = join(outDir, name)
		await cp(join(home, name), out)
		console.log(`${out} ${((await stat(out)).size / 1e6).toFixed(2)} MB`)
	}
} catch (error) {
	console.error(`record-demo: ${error instanceof Error ? error.message : String(error)}`)
	process.exitCode = 1
} finally {
	await rm(home, { recursive: true, force: true })
}
