#!/usr/bin/env bun
/**
 * Records recordings/house-demo.tape with VHS into recordings/out/ (git-ignored).
 *
 * The tape runs in a temporary folder, against a copy of recordings/samples/, with a `house` command
 * that runs this checkout's source and a temporary home folder. So the video never shows another
 * house, your config or your paths.
 */
import { chmod, cp, mkdir, mkdtemp, readdir, realpath, rm, stat, utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { getThemeDefinition } from "../src/theme/registry.ts"
import { resolveTheme } from "../src/theme/resolve.ts"

const VHS_VERSION = "2.0.1"
/** Records with another VHS version, for trying one out. */
const VHS_VERSION_ENV = "HOUSE_DEMO_VHS_VERSION"

/** The theme on screen when the tape takes its still, and the tokens that must be there exactly. */
const STILL_THEME = "osaka-jade"
const STILL_TOKENS = [
	"background",
	"backgroundPanel",
	"text",
	"textMuted",
	"markdownHeading",
] as const

/** Must match the tape's Framerate, Padding and theme background. */
const FRAMERATE = "25"
const PADDING = 24
const PADDING_COLOUR = "0x0a0a0a"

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
	const expected = resolveTheme(theme.source, "dark")
	const pixels = Bun.spawnSync(
		["ffmpeg", "-loglevel", "error", "-i", still, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
		{ maxBuffer: Number.POSITIVE_INFINITY },
	).stdout
	const counts = new Map<number, number>()
	for (let i = 0; i + 2 < pixels.length; i += 3) {
		const colour = pixels.readUIntBE(i, 3)
		counts.set(colour, (counts.get(colour) ?? 0) + 1)
	}
	for (const token of STILL_TOKENS) {
		const hex = expected[token]
		const count = counts.get(Number.parseInt(hex.slice(1), 16)) ?? 0
		console.log(`${STILL_THEME} ${token} ${hex}: ${count} pixels`)
		if (count === 0) throw new Error(`${token} ${hex} is not in the still: colours are wrong`)
	}
}

/**
 * VHS converts colours with the BT.601 matrix but does not say so in the file, and players assume
 * BT.709 for HD video, which shifts every colour. This adds the label without re-encoding.
 */
const labelColours = (cwd: string): void =>
	ffmpeg(cwd, [
		"-i",
		"recorded.mp4",
		"-c",
		"copy",
		"-movflags",
		"+faststart",
		"-bsf:v",
		"h264_metadata=video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=6",
		"house-demo.mp4",
	])

/** VHS cannot write WebP, so this builds it from VHS's PNG frames: text and cursor are separate. */
const encodeWebp = (cwd: string): void => {
	const size = `iw+${2 * PADDING}:ih+${2 * PADDING}:${PADDING}:${PADDING}`
	const frames = (layer: string) => [
		"-framerate",
		FRAMERATE,
		"-i",
		`frames/frame-${layer}-%05d.png`,
	]
	const filter = `[0][1]overlay=format=auto,pad=${size}:color=${PADDING_COLOUR},format=bgra`
	const output = ["-c:v", "libwebp_anim", "-lossless", "1", "-loop", "0", "house-demo.webp"]
	ffmpeg(cwd, [...frames("text"), ...frames("cursor"), "-filter_complex", filter, ...output])
}

const record = async (home: string): Promise<void> => {
	await copySamples(join(home, "notes"))
	const bin = join(home, "bin")
	await writeHouseCommand(bin, home)
	run(["vhs", join(recordings, "house-demo.tape")], home, demoEnv(bin))
	labelColours(home)
	encodeWebp(home)
}

checkTools()
// realpath, so house can shorten the folder to ~/notes where the temporary folder is a symlink.
const home = await realpath(await mkdtemp(join(tmpdir(), "house-demo-")))
try {
	await record(home)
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
