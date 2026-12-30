import { describe, expect, test } from "bun:test"
import { fileURLToPath } from "node:url"
import { commandHelp, openUsage, optionEntries, usage } from "../src/cli/argv.ts"
import { commandNames, findCommand, flagsOfCommand } from "../src/cli/commands.ts"

const entry = fileURLToPath(new URL("../src/index.tsx", import.meta.url))
const TEST_TIMEOUT_MS = 30_000

/** Runs house with no terminal, as a script does. */
const runHouse = async (...args: string[]) => {
	const child = Bun.spawn([process.execPath, entry, ...args], {
		env: { ...process.env, NO_UPDATE_NOTIFIER: "1" },
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	})
	// If a help started the command instead, kill it before the test's own limit, so no house
	// is left running.
	const timer = setTimeout(() => child.kill("SIGKILL"), 20_000)
	const exitCode = await child.exited
	clearTimeout(timer)
	return {
		exitCode,
		stdout: await new Response(child.stdout).text(),
		stderr: await new Response(child.stderr).text(),
	}
}

/** The long flags of a help text's option lines, in order. */
const flagsOf = (text: string): string[] =>
	optionLines(text).flatMap((line) => line.match(/^ {2}(?:-\w, )?(--[\w-]+)/)?.[1] ?? [])

/** The option lines of a help text: each starts with a flag, and its continuation lines follow. */
const optionLines = (text: string): string[] => {
	const lines: string[] = []
	let inOption = false
	for (const line of text.split("\n")) {
		if (/^ {2}-/.test(line)) inOption = true
		else if (!/^ {3,}\S/.test(line)) inOption = false
		if (inOption) lines.push(line)
	}
	return lines
}

describe("house open --help", () => {
	test("is short, and shorter than house --help", () => {
		const lines = (text: string) => text.split("\n").length
		expect(lines(openUsage)).toBeLessThan(45)
		expect(lines(openUsage)).toBeLessThan(lines(usage))
	})

	test("shows opening a file, a folder and --sidebar", () => {
		for (const line of [
			"  house open <file> [options]",
			"  house open <file> --sidebar [options]",
			"  house open <folder> [options]",
			"  house open README.md\n",
			"  house open README.md --sidebar\n",
			"  house open docs\n",
		])
			expect(openUsage).toContain(line)
	})

	test("shows how to open a file in a new Rex pane and in a new tmux pane", () => {
		expect(openUsage).toContain("house needs a terminal")
		expect(openUsage).toContain("\n  rex split -- house open README.md\n")
		expect(openUsage).toContain('\n  tmux split-window -h -c "$PWD" house open README.md\n')
	})

	test("lists every option open takes, with the same lines as house --help", () => {
		const lines = optionLines(openUsage)
		const full = optionLines(usage)
		for (const line of lines) expect(full).toContain(line)
		const flags = flagsOf(openUsage)
		expect([...flags].sort()).toEqual(
			[
				"--theme",
				"--tone",
				"--width",
				"--wrap",
				"--no-wrap",
				"--align",
				"--auto-hide-sidebar",
				"--no-auto-hide-sidebar",
				"--show",
				"--focus",
				"--order",
				"--ext",
				"--sidebar",
				"--no-update-check",
				"--filter",
				"--help",
			].sort(),
		)
		// Each one is an option open really takes, with a folder.
		const folder = import.meta.dir
		for (const flag of flags.filter((flag) => flag !== "--help"))
			expect(findCommand({ words: ["open", folder], flags: [flag] })).toEqual({
				name: "open",
				folder,
			})
	})

	test("groups the options that need a folder or --sidebar under their own headings", () => {
		const after = (heading: string) => openUsage.slice(openUsage.indexOf(heading)).split("\n\n")[0]!
		expect(after("with a folder, or with a file and --sidebar:")).toContain("--order <mode>")
		expect(after("with a folder only:")).toContain("--filter <text>")
		expect(after("options:")).not.toContain("--order <mode>")
		expect(after("options:")).not.toContain("--filter <text>")
	})
})

describe("option entries", () => {
	test("each entry's lines start with the flag it is found by", () => {
		for (const { flag, lines } of optionEntries) expect(flagsOf(lines)[0]).toBe(flag)
	})

	test("--root says that its folder must contain the file", () => {
		const root = optionEntries.find(({ flag }) => flag === "--root")!.lines
		expect(root).toContain("must contain the file")
		expect(commandHelp.serve).toContain(root)
		expect(usage).toContain(root)
	})
})

describe("house <command> --help", () => {
	// Goes through the table of commands, so a command added without its own help fails here.
	for (const name of commandNames) {
		test(
			`house ${name} --help prints ${name}'s own help, with exactly the options it takes`,
			async () => {
				const help = commandHelp[name]
				expect(await runHouse(name, "--help")).toEqual({
					exitCode: 0,
					stdout: `${help}\n`,
					stderr: "",
				})
				expect(help).not.toBe(usage)
				expect(help.split("\n").length).toBeLessThan(usage.split("\n").length)
				expect(help).toStartWith(`usage:\n  house ${name}`)
				expect(help).toEndWith("\n\nhouse --help lists the other commands, all options and the config file.")
				expect(flagsOf(help).sort()).toEqual([...flagsOfCommand(name), "--help"].sort())
				const full = optionLines(usage)
				for (const line of optionLines(help)) expect(full).toContain(line)
			},
			TEST_TIMEOUT_MS,
		)
	}
})

describe("house --help", () => {
	test("keeps the full help and says that every command has its own", () => {
		for (const heading of ["commands:", "options:", "examples:", "configuration:"])
			expect(usage).toContain(`\n${heading}\n`)
		expect(usage).toContain("every command has its own help: house <command> --help")
		expect(usage).toContain("house open --help shows how to open a file or a folder")
		expect(usage).toContain("--port <N>")
	})

	for (const args of [["--help"], ["docs", "--help"], ["--help", "README.md"]]) {
		test(
			`house ${args.join(" ")} prints the full help`,
			async () => {
				expect(await runHouse(...args)).toEqual({ exitCode: 0, stdout: `${usage}\n`, stderr: "" })
			},
			TEST_TIMEOUT_MS,
		)
	}
})
