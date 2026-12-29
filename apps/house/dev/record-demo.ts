#!/usr/bin/env bun
/**
 * Records the earlier, VHS-based demo video into recordings/out/ (git-ignored): each take in
 * dev/demo-scenes.ts with VHS, the browser preview with Chromium, then dev/demo-compose.ts cuts
 * them into one video.
 *
 * Each take runs in a temporary folder, against a copy of recordings/samples/, with a `house`
 * command that runs this checkout's source and a temporary home folder. So the video never shows
 * another house, your config or your paths.
 *
 * `--compose` skips recording and composes the takes of the last run again, from out/takes/.
 */
import { existsSync } from "node:fs"
import { chmod, cp, mkdir, mkdtemp, readdir, realpath, rm, stat, utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { getThemeDefinition, resolveThemeDocument, type ResolvedTheme } from "@carlesandres/tui-kit"
import { chromium } from "playwright"
import { compose, OUTPUTS } from "./demo-compose.ts"
import { SAMPLE_AGES, TAKES, TERMINAL, type Take } from "./demo-scenes.ts"

const VHS_VERSION = "2.0.1"
/** Records with another VHS version, for trying one out. */
const VHS_VERSION_ENV = "HOUSE_DEMO_VHS_VERSION"

/** The theme on screen when the browse take takes its still, with the reader focused, and the tokens that must be there. */
const STILL_THEME = "opencode"
const stillTokens = (theme: ResolvedTheme) => ({
	"background.base": theme.background.base,
	"background.raised.base": theme.background.raised.base,
	"text.base": theme.text.base,
	"text.muted": theme.text.muted,
	"markdown.heading": theme.markdown.heading,
})

/** The file the browser preview shows, in a window of this size. */
const PREVIEW_FILE = "recipes/pour-over.md"
const PREVIEW_VIEWPORT = { width: 1000, height: 560 }

const app = resolve(import.meta.dir, "..")
const recordings = join(app, "recordings")
const outDir = join(recordings, "out")
const takesDir = join(outDir, "takes")

const fail = (message: string): never => {
	console.error(`record-demo: ${message}`)
	process.exit(1)
}

const run = (cmd: readonly string[], cwd: string, env = process.env): void => {
	const result = Bun.spawnSync({ cmd: [...cmd], cwd, env, stdout: "inherit", stderr: "inherit" })
	if (!result.success) throw new Error(`${cmd[0]} failed (${result.exitCode})`)
}

/** What composing needs: also checked before recording, which takes minutes. */
const checkComposeTools = (): void => {
	for (const tool of ["ffmpeg", "ffprobe"]) {
		if (Bun.which(tool) === null) fail(`${tool} is not on PATH`)
	}
	if (!existsSync(chromium.executablePath())) {
		fail(
			"Playwright's Chromium is not installed: run pnpm exec playwright install chromium in apps/house",
		)
	}
	const encoders = Bun.spawnSync(["ffmpeg", "-hide_banner", "-encoders"]).stdout.toString()
	for (const encoder of ["libx264", "libvpx-vp9", "libwebp_anim"]) {
		if (!new RegExp(`\\s${encoder}\\s`).test(encoders)) {
			fail(`this ffmpeg has no ${encoder} encoder (see CONTRIBUTING.md)`)
		}
	}
}

const checkRecordTools = (): void => {
	const wanted = process.env[VHS_VERSION_ENV] || VHS_VERSION
	if (Bun.which("vhs") === null) fail(`vhs is not on PATH (it must be version ${wanted})`)
	// Without a display, house cannot copy on Linux and its footer would say something else.
	if (process.platform === "linux" && Bun.which("Xvfb") === null) {
		fail("Xvfb is not on PATH: on Linux, house copies the dragged text to its display")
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

/**
 * Fixed ages, because house lists the most recently modified file first and groups files by day.
 * Older files sit at noon of their day; today's at the current time, no later than noon. Files of
 * the same day are a second apart.
 */
const copySamples = async (notes: string): Promise<void> => {
	await cp(join(recordings, "samples"), notes, { recursive: true })
	const files = (await readdir(notes, { recursive: true })).filter((path) => path.endsWith(".md"))
	const unaged = files.filter((path) => SAMPLE_AGES[path] === undefined)
	if (unaged.length > 0) throw new Error(`no age in SAMPLE_AGES for ${unaged.join(", ")}`)
	const now = new Date()
	const noon = (days: number) =>
		new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 12).getTime() / 1000
	// A minute after midnight at the earliest, so that today's files all stay in today.
	const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000
	const today = Math.min(noon(0), Math.max(now.getTime() / 1000, midnight + 60))
	for (const [index, [path, days]] of Object.entries(SAMPLE_AGES).entries()) {
		const time = (days === 0 ? today : noon(days)) - (index + 1)
		await utimes(join(notes, path), time, time)
	}
}

const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`

/**
 * Only house gets the temporary home folder: VHS needs the real one to find installed fonts.
 * house runs inside dev/demo-pty.ts, which runs the take's cues.
 */
const writeHouseCommand = async (bin: string, home: string, take: string): Promise<void> => {
	const command = join(bin, "house")
	const bun = shellQuote(process.execPath)
	const pty = shellQuote(join(app, "dev/demo-pty.ts"))
	await mkdir(bin)
	await Bun.write(
		command,
		[
			"#!/bin/sh",
			`export HOME=${shellQuote(home)} XDG_CONFIG_HOME=${shellQuote(join(home, ".config"))}`,
			// The trash and the update check use these: they stay in the temporary home too.
			`export XDG_DATA_HOME=${shellQuote(join(home, ".local/share"))} XDG_CACHE_HOME=${shellQuote(join(home, ".cache"))}`,
			"export NO_UPDATE_NOTIFIER=1",
			`exec ${bun} ${pty} ${take} ${bun} ${shellQuote(join(app, "src/index.tsx"))} "$@"`,
			"",
		].join("\n"),
	)
	await chmod(command, 0o755)
}

/** The terminal's own colours, under house's: opencode's dark background. */
const VHS_THEME = {
	name: "house-demo",
	black: "#080808",
	red: "#e06c75",
	green: "#7fd88f",
	yellow: "#e5c07b",
	blue: "#5c9cf5",
	magenta: "#9d7cd8",
	cyan: "#56b6c2",
	white: "#ffffff",
	brightBlack: "#808080",
	brightRed: "#e06c75",
	brightGreen: "#7fd88f",
	brightYellow: "#e5c07b",
	brightBlue: "#5c9cf5",
	brightMagenta: "#9d7cd8",
	brightCyan: "#56b6c2",
	brightWhite: "#ffffff",
	background: "#080808",
	foreground: "#ffffff",
	selection: "#323232",
	cursor: "#ffffff",
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")

/** House starts while the recording is hidden, and quits after it. */
const tapeFor = (take: Take): string =>
	[
		"Output frames/",
		'Set Shell "bash"',
		`Set Columns ${TERMINAL.columns}`,
		`Set Rows ${TERMINAL.rows}`,
		`Set FontSize ${TERMINAL.fontSize}`,
		"Set Padding 0",
		`Set Framerate ${TERMINAL.framerate}`,
		"Set TypingSpeed 110ms",
		"Set CursorBlink false",
		"Set WaitTimeout 20s",
		`Set Theme ${JSON.stringify(VHS_THEME)}`,
		// Without this, house rounds its theme colours to the 256-colour palette.
		'Env COLORTERM "truecolor"',
		"Hide",
		"Wait />\\s*$/",
		'Type "cd notes && clear"',
		"Enter",
		"Wait />\\s*$/",
		`Type ${JSON.stringify(["house", ...take.args].join(" "))}`,
		"Enter",
		`Wait+Screen /${escapeRegExp(take.ready)}/`,
		"Show",
		...take.tape,
		"Hide",
		'Type "q"',
		"Wait />\\s*$/",
		"",
	].join("\n")

/** A private X display for house's clipboard on Linux, so a copy never reaches yours. */
const startDisplay = async (): Promise<{ display: string; stop: () => void } | undefined> => {
	if (process.platform !== "linux") return undefined
	const xvfb = Bun.spawn(["Xvfb", "-displayfd", "1", "-nolisten", "tcp"], {
		stdout: "pipe",
		stderr: "ignore",
	})
	const number = await readUntil(xvfb.stdout, /^(\d+)\n/)
	if (number === undefined) throw new Error("Xvfb did not start")
	return { display: `:${number}`, stop: () => xvfb.kill() }
}

/**
 * The first match of the pattern's group in a stream, or undefined if it ends first. It reads with
 * a reader and lets go of it: leaving a `for await` loop early cancels the stream, after which
 * Chromium stalls in this process.
 */
const readUntil = async (
	stream: ReadableStream<Uint8Array>,
	pattern: RegExp,
): Promise<string | undefined> => {
	const reader = stream.getReader()
	const decoder = new TextDecoder()
	let text = ""
	try {
		for (;;) {
			const { value, done } = await reader.read()
			if (done) return undefined
			text += decoder.decode(value, { stream: true })
			const match = pattern.exec(text)?.[1]
			if (match !== undefined) return match
		}
	} finally {
		reader.releaseLock()
	}
}

const recordTake = async (root: string, take: Take, display: string | undefined): Promise<void> => {
	const home = join(root, take.name)
	await mkdir(home)
	await copySamples(join(home, "notes"))
	const bin = join(home, "bin")
	await writeHouseCommand(bin, home, take.name)
	await Bun.write(join(home, "take.tape"), tapeFor(take))
	const env = {
		// Without WAYLAND_DISPLAY, house copies to the private display, not to your desktop.
		...Object.fromEntries(
			Object.entries(process.env).filter(
				([key]) => !key.startsWith("HOUSE_") && key !== "WAYLAND_DISPLAY",
			),
		),
		PATH: `${bin}:${process.env.PATH}`,
		...(display === undefined ? {} : { DISPLAY: display }),
	}
	run(["vhs", "take.tape"], home, env)
	// VHS draws the cursor on frames of its own; house hides it, so only the text frames count.
	const frames = (await readdir(join(home, "frames"))).filter((name) =>
		name.startsWith("frame-text-"),
	)
	const out = join(takesDir, take.name)
	await mkdir(out)
	for (const name of frames) await cp(join(home, "frames", name), join(out, name))
	if (take.tape.includes("Screenshot still.png")) {
		await cp(join(home, "still.png"), join(takesDir, "still.png"))
	}
}

/** The live preview of a sample, served by this checkout's `house serve`, as Chromium shows it. */
const recordPreview = async (root: string): Promise<void> => {
	const home = join(root, "preview")
	await copySamples(join(home, "notes"))
	const server = Bun.spawn(
		[process.execPath, join(app, "src/index.tsx"), "serve", PREVIEW_FILE, "--port", "0"],
		{
			cwd: join(home, "notes"),
			env: {
				...process.env,
				HOME: home,
				XDG_CONFIG_HOME: join(home, ".config"),
				XDG_DATA_HOME: join(home, ".local/share"),
				XDG_CACHE_HOME: join(home, ".cache"),
				NO_UPDATE_NOTIFIER: "1",
			},
			stdout: "pipe",
			stderr: "inherit",
		},
	)
	try {
		const url = await readUntil(server.stdout, /\bat (http:\/\/\S+)/)
		if (url === undefined) throw new Error("house serve stopped before printing its URL")
		const browser = await chromium.launch()
		try {
			const page = await browser.newPage({
				viewport: PREVIEW_VIEWPORT,
				deviceScaleFactor: 2.4,
				colorScheme: "dark",
			})
			await page.goto(url, { waitUntil: "networkidle" })
			await page.screenshot({ path: join(takesDir, "preview.png"), fullPage: true })
		} finally {
			await browser.close()
		}
	} finally {
		server.kill()
		await server.exited
	}
}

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

const record = async (): Promise<void> => {
	checkRecordTools()
	await rm(outDir, { recursive: true, force: true })
	await mkdir(takesDir, { recursive: true })
	// realpath, so house can shorten the folder to ~/notes where the temporary folder is a symlink.
	const root = await realpath(await mkdtemp(join(tmpdir(), "house-demo-")))
	let display: Awaited<ReturnType<typeof startDisplay>>
	try {
		display = await startDisplay()
		for (const take of TAKES) {
			console.log(`record-demo: recording ${take.name}`)
			await recordTake(root, take, display?.display)
		}
		await recordPreview(root)
	} finally {
		display?.stop()
		await rm(root, { recursive: true, force: true })
	}
	checkStillColours(join(takesDir, "still.png"))
}

try {
	checkComposeTools()
	if (!process.argv.includes("--compose")) await record()
	await compose(takesDir, outDir)
	for (const name of OUTPUTS) {
		const out = join(outDir, name)
		console.log(`${out} ${((await stat(out)).size / 1e6).toFixed(2)} MB`)
	}
} catch (error) {
	console.error(`record-demo: ${error instanceof Error ? error.message : String(error)}`)
	process.exitCode = 1
}
