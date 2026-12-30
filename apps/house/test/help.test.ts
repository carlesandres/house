import { describe, expect, test } from "bun:test"
import { openUsage, usage } from "../src/cli/argv.ts"
import { findCommand } from "../src/cli/commands.ts"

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
		const flags = lines.flatMap((line) => line.match(/^ {2}(?:-\w, )?(--[\w-]+)/)?.[1] ?? [])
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

describe("house --help", () => {
	test("keeps the full help and points to house open --help", () => {
		for (const heading of ["commands:", "options:", "examples:", "configuration:"])
			expect(usage).toContain(`\n${heading}\n`)
		expect(usage).toContain("house open --help")
		expect(usage).toContain("--port <N>")
	})
})
