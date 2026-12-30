/**
 * The terminal interface with only one end a terminal: output to a file with the keyboard still
 * there, or input from a file while the screen is a terminal. Either way house stops with one
 * message on stderr, as `test/no-terminal.test.ts` checks for both ends at once.
 *
 * Skipped unless `HOUSE_PTY=1` (or `bun run test:pty`). CI runs that suite.
 */

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { type MissingTerminal, noTerminalMessage } from "../../src/cli/terminal.ts"

const HOUSE_ENTRY = new URL("../../src/index.tsx", import.meta.url).pathname
const RUN = process.env.HOUSE_PTY === "1"

setDefaultTimeout(30_000)

const tempDirs: string[] = []
const children: Bun.Subprocess[] = []

afterAll(() => {
	for (const child of children) child.kill("SIGKILL")
	for (const d of tempDirs) rmSync(d, { recursive: true, force: true })
})

/** The shell redirection that takes one end of house away from the terminal, and that end. */
const cases: readonly (readonly [MissingTerminal, string])[] = [
	["output", '>"$OUT" 2>"$ERR"'],
	["input", '<"$IN" 2>"$ERR"'],
]

/** Runs house in a terminal with `redirect` applied, until it exits; returns what it wrote. */
async function runHouse(redirect: string, args: readonly string[]) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "house-pty-no-terminal-")))
	tempDirs.push(dir)
	mkdirSync(join(dir, "docs"))
	writeFileSync(join(dir, "README.md"), "# Readme\n")
	writeFileSync(join(dir, "docs", "a.md"), "# A\n")
	writeFileSync(join(dir, "in.md"), "# Piped\n")
	// Bun's own terminal: tuistory waits for a first write, and house must write nothing here.
	let screen = ""
	const decoder = new TextDecoder()
	const child = Bun.spawn(
		["sh", "-c", `exec "$0" run "$@" ${redirect}`, process.execPath, HOUSE_ENTRY, ...args],
		{
			cwd: dir,
			env: {
				...process.env,
				NO_UPDATE_NOTIFIER: "1",
				XDG_CONFIG_HOME: join(dir, ".config-test"),
				IN: join(dir, "in.md"),
				OUT: join(dir, "out"),
				ERR: join(dir, "err"),
			},
			terminal: {
				cols: 100,
				rows: 24,
				data(_terminal, data) {
					screen += decoder.decode(data, { stream: true })
				},
			},
		},
	)
	children.push(child)
	// The limit only decides when to give up: a house that keeps running fails here.
	const exitCode = await Promise.race([child.exited, Bun.sleep(20_000).then(() => null)])
	const read = (name: string) => {
		try {
			return readFileSync(join(dir, name), "utf8")
		} catch {
			return null
		}
	}
	return {
		exitCode,
		stderr: read("err"),
		// With the output redirected, what house wrote is in the file; otherwise on the terminal.
		stdout: read("out") ?? screen,
	}
}

describe.skipIf(!RUN)("the terminal interface with only one end a terminal (PTY)", () => {
	for (const [missing, redirect] of cases) {
		for (const args of [
			[],
			["open", "README.md"],
			["open", "docs"],
			["open", "README.md", "--sidebar"],
		]) {
			test(`house ${args.join(" ")}, ${missing} not a terminal`, async () => {
				expect(await runHouse(redirect, args)).toEqual({
					exitCode: 1,
					stderr: `${noTerminalMessage(args, missing)}\n`,
					stdout: "",
				})
			})
		}
		test(`a bad option keeps its error, ${missing} not a terminal`, async () => {
			const result = await runHouse(redirect, ["open", "README.md", "--order", "tree"])
			expect(result.exitCode).toBe(2)
			expect(result.stderr).toContain("add --sidebar")
			expect(result.stdout).toBe("")
		})
	}
})
