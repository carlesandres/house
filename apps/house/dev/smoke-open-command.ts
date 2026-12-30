/**
 * Checks `house open` on a built house binary: a folder is browsed, with `--filter` too, and a
 * file is shown in the reader. On a disk that ignores case, as macOS's does by default,
 * `house open notes/TODO.md` must show `Notes/todo.md` and not the first file listed (HOU-372).
 * `smoke-file-navigator.ts` runs this, so CI runs it on all four targets; the case check runs only
 * where the temp folder's disk ignores case, which is the macOS runners.
 */
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { launchTerminal } from "tuistory"

/** Last-resort limit for a binary that hangs without drawing or exiting. */
const LIMIT_MS = 15_000

interface Case {
	readonly name: string
	readonly args: readonly string[]
	/** Text the screen must show. */
	readonly shows: readonly string[]
	/** Text the screen must not show once it shows everything above. */
	readonly hides: readonly string[]
}

const runCase = async (
	label: string,
	binary: string,
	cwd: string,
	env: Record<string, string | undefined>,
	{ name, args, shows, hides }: Case,
): Promise<void> => {
	const session = await launchTerminal({
		command: binary,
		args: ["--no-update-check", ...args],
		cwd,
		cols: 120,
		rows: 24,
		env,
		waitForData: false,
	})
	const fail = async (problem: string, cause?: unknown): Promise<never> => {
		const screen = await session.text({ immediate: true, trimEnd: true }).catch(() => "")
		const exit = session.exitInfo
		const state = exit ? `exited with code ${exit.exitCode}` : "still running"
		const output = session.readAll().trim().slice(-4000)
		throw new Error(
			`open-command smoke: ${label} ${name}: ${problem} (process ${state})\n` +
				`screen:\n${screen}\noutput (stdout and stderr):\n${output || "<none>"}`,
			{ cause },
		)
	}
	try {
		let screen = ""
		for (const text of shows) {
			try {
				// waitForText returns early if the process exits first.
				screen = await session.waitForText(text, { timeout: LIMIT_MS })
			} catch (error) {
				await fail(`did not show "${text}"`, error)
			}
			if (session.exitInfo) await fail(`exited before it showed "${text}"`)
		}
		const shown = hides.find((text) => screen.includes(text))
		if (shown !== undefined) await fail(`showed "${shown}"`)
		console.log(`open-command smoke: ${label} ${name}`)
	} finally {
		session.close()
	}
}

export const checkOpenCommand = async (
	label: string,
	binary: string,
	env: Record<string, string | undefined>,
): Promise<void> => {
	const directory = await mkdtemp(resolve(tmpdir(), "house-open-smoke-"))
	try {
		const cwd = resolve(directory, "work")
		await mkdir(resolve(cwd, "docs", "guide"), { recursive: true })
		await mkdir(resolve(cwd, "Notes"))
		await writeFile(resolve(cwd, "outside.md"), "# Outside smoke\n")
		await writeFile(resolve(cwd, "docs", "intro.md"), "# Intro smoke\n")
		await writeFile(resolve(cwd, "docs", "guide", "setup.md"), "# Setup smoke\n")
		await writeFile(resolve(cwd, "Notes", "todo.md"), "# Todo smoke\n")
		await writeFile(resolve(cwd, "Notes", "a.md"), "# A smoke\n")
		// a.md is the newest file, so the browse order lists it first: a selection house could not
		// find would fall back to it.
		const now = Date.now() / 1000
		await utimes(resolve(cwd, "Notes", "todo.md"), now - 60, now - 60)
		await utimes(resolve(cwd, "Notes", "a.md"), now, now)

		const cases: Case[] = [
			{
				name: "browses a folder",
				args: ["open", "docs"],
				shows: ["intro.md", "setup.md"],
				hides: ["outside.md", "todo.md"],
			},
			{
				name: "browses a folder with --filter",
				args: ["open", "docs", "--filter", "docs/guide"],
				shows: ["Setup smoke"],
				hides: ["intro.md"],
			},
			{
				name: "shows a file on its own",
				args: ["open", "Notes/todo.md"],
				shows: ["Todo smoke"],
				hides: ["A smoke", "intro.md"],
			},
			{
				name: "shows a file with the sidebar",
				args: ["open", "Notes/todo.md", "--sidebar"],
				shows: ["Todo smoke", "intro.md"],
				hides: ["A smoke"],
			},
		]
		await writeFile(resolve(cwd, "Probe"), "")
		const ignoresCase = await Bun.file(resolve(cwd, "PROBE")).exists()
		await rm(resolve(cwd, "Probe"))
		if (ignoresCase) {
			cases.push(
				{
					name: "shows a file named in another case",
					args: ["open", "notes/TODO.md", "--sidebar"],
					shows: ["Todo smoke"],
					hides: ["A smoke"],
				},
				{
					name: "shows a file whose whole path is in another case, in the usual folder",
					args: ["open", resolve(directory, "WORK", "notes", "TODO.md"), "--sidebar"],
					shows: ["Todo smoke", "intro.md"],
					hides: ["A smoke"],
				},
				{
					name: "browses a folder named in another case",
					args: ["open", "notes"],
					shows: ["todo.md", "a.md"],
					hides: ["intro.md"],
				},
			)
		} else {
			console.log(`open-command smoke: ${label} skipped the case checks: this disk keeps case`)
		}
		for (const smokeCase of cases) await runCase(label, binary, cwd, env, smokeCase)
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
}
