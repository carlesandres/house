import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import pkg from "../package.json" with { type: "json" }
import { openUsage, usage } from "../src/cli/argv.ts"
import { missingTerminal, noTerminalMessage } from "../src/cli/terminal.ts"

/**
 * Started with neither input nor output a terminal, the terminal interface stops with one message
 * on stderr. Commands that need no terminal still run, and a bad command line keeps its own error.
 * `test/pty/no-terminal.test.ts` checks the cases where only one end is not a terminal.
 */

const entry = fileURLToPath(new URL("../src/index.tsx", import.meta.url))
const TEST_TIMEOUT_MS = 30_000

let dir: string

beforeEach(async () => {
	dir = await realpath(await mkdtemp(join(tmpdir(), "house-no-terminal-")))
	await mkdir(join(dir, "docs"))
	await writeFile(join(dir, "README.md"), "# Readme\n")
	await writeFile(join(dir, "docs", "my notes.md"), "# Notes\n")
})

afterEach(async () => {
	await rm(dir, { recursive: true, force: true })
})

/** Runs house with stdin and stdout not a terminal, as a script does. */
const runHouse = async (...args: string[]) => {
	const child = Bun.spawn([process.execPath, entry, ...args], {
		cwd: dir,
		env: {
			...Object.fromEntries(
				Object.entries(process.env).filter(([key]) => !key.startsWith("HOUSE_")),
			),
			XDG_CONFIG_HOME: join(dir, "config"),
			XDG_CACHE_HOME: join(dir, "cache"),
			NO_UPDATE_NOTIFIER: "1",
		},
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	})
	// If the terminal interface started anyway, stop it instead of waiting forever.
	const timer = setTimeout(() => child.kill("SIGKILL"), 20_000)
	const exitCode = await child.exited
	clearTimeout(timer)
	return {
		exitCode,
		stdout: await new Response(child.stdout).text(),
		stderr: await new Response(child.stderr).text(),
	}
}

describe("missingTerminal", () => {
	test("names the end that is not a terminal, input and output apart", () => {
		expect(missingTerminal({ input: true, output: true })).toBeNull()
		expect(missingTerminal({ input: false, output: true })).toBe("input")
		expect(missingTerminal({ input: true, output: false })).toBe("output")
		expect(missingTerminal({ input: false, output: false })).toBe("both")
	})
})

describe("noTerminalMessage", () => {
	test("shows the same command line in a new Rex pane and a new tmux pane", () => {
		expect(noTerminalMessage(["open", "README.md"], "output")).toBe(
			[
				"house: the terminal interface needs a terminal, and its output is not a terminal.",
				"Run the same command in a terminal, or open it in a new pane:",
				"  rex split -- house open README.md",
				'  tmux split-window -h -c "$PWD" house open README.md',
			].join("\n"),
		)
	})
	test("quotes the words a shell would split or expand", () => {
		const message = noTerminalMessage(["open", "docs/my notes.md", "--theme=x"], "input")
		expect(message).toContain("its input is not a terminal.")
		expect(message).toContain("  rex split -- house open 'docs/my notes.md' --theme=x\n")
		expect(noTerminalMessage(["open", "it's $HOME.md"], "both")).toContain(
			"neither its input nor its output is a terminal.",
		)
		expect(noTerminalMessage(["open", "it's $HOME.md"], "both")).toContain(
			`house open 'it'\\''s $HOME.md'`,
		)
	})
})

describe("the terminal interface without a terminal", () => {
	for (const args of [
		[],
		["open", "README.md"],
		["open", "docs"],
		["open", "README.md", "--sidebar"],
		["open", "docs/my notes.md", "--theme", "nord"],
	]) {
		test(
			`house ${args.join(" ")} prints one message to stderr and nothing to stdout`,
			async () => {
				expect(await runHouse(...args)).toEqual({
					exitCode: 1,
					stdout: "",
					stderr: `${noTerminalMessage(args, "both")}\n`,
				})
			},
			TEST_TIMEOUT_MS,
		)
	}
})

describe("a bad command line keeps its own error without a terminal", () => {
	for (const [args, error] of [
		[["open", "README.md", "--order", "tree"], "add --sidebar"],
		[["open", "missing.md"], "there is no such file or folder"],
		[["open", "README.md", "--theme", "nope"], "nope"],
		[["--width", "0"], "--width must be a positive integer"],
		[["docs"], "unknown command"],
	] as const) {
		test(
			`house ${args.join(" ")}`,
			async () => {
				const result = await runHouse(...args)
				expect(result.exitCode).toBe(2)
				expect(result.stdout).toBe("")
				expect(result.stderr).toContain(error)
				expect(result.stderr).not.toContain("needs a terminal")
			},
			TEST_TIMEOUT_MS,
		)
	}
})

describe("commands that need no terminal still run without one", () => {
	test(
		"--help, open --help, --version and --config-path",
		async () => {
			for (const [args, stdout] of [
				[["--help"], usage],
				[["open", "--help"], openUsage],
				[["open", "README.md", "--help"], openUsage],
				[["--version"], pkg.version],
				[["--config-path"], join(dir, "config", "house", "config.toml")],
			] as const) {
				expect(await runHouse(...args)).toEqual({ exitCode: 0, stdout: `${stdout}\n`, stderr: "" })
			}
		},
		TEST_TIMEOUT_MS,
	)
	test(
		"house upgrade reaches its own checks (a source checkout can't be upgraded)",
		async () => {
			const result = await runHouse("upgrade")
			expect(result.stderr).toContain("can't tell how this copy")
			expect(result.stderr).not.toContain("needs a terminal")
		},
		TEST_TIMEOUT_MS,
	)
	// house serve: test/serve-command.test.ts runs it without a terminal throughout.
})
