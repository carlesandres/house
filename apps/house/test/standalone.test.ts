import { describe, expect, test } from "bun:test"
import pkg from "../package.json" with { type: "json" }

const runStandalone = (...args: readonly string[]) => {
	const result = Bun.spawnSync({
		cmd: ["bun", "run", "src/standalone.ts", "--", ...args],
		cwd: new URL("..", import.meta.url).pathname,
		stderr: "pipe",
		stdout: "pipe",
	})
	const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)
	return {
		exitCode: result.exitCode,
		stdout: decode(result.stdout),
		stderr: decode(result.stderr),
	}
}

describe("standalone entrypoint", () => {
	test("prints version without launching the TUI", () => {
		const result = runStandalone("--version")

		expect(result.exitCode).toBe(0)
		expect(result.stdout).toBe(`${pkg.version}\n`)
		expect(result.stderr).toBe("")
	})

	test("prints help without launching the TUI", () => {
		const result = runStandalone("--help")

		expect(result.exitCode).toBe(0)
		expect(result.stdout).toContain("usage:\n  house [options]")
		expect(result.stdout).toContain("-v, --version  print version and exit")
		expect(result.stderr).toBe("")
	})

	test.each([
		["alone", ["update"], "update"],
		["naming a folder", ["src"], "src"],
		["before a flag", ["docs", "--wrap"], "docs"],
		["after a flag's value", ["--root", "src", "docs"], "docs"],
		["after a boolean flag", ["--wrap", "docs"], "docs"],
		["after --filter's value", ["--filter", "a", "b"], "b"],
		["after --", ["--", "docs"], "docs"],
		["after -- that looks like a flag", ["--", "--filter", "x"], "--filter"],
		["that is a lone dash", ["-"], "-"],
	])("rejects a bare word %s", (_position, argv, word) => {
		const result = runStandalone(...argv)

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe(
			`house: unknown command "${word}"; to filter files, use --filter="${word}"\n`,
		)
	})

	test.each([
		[["package.json"], "package.json"],
		[["./CHANGELOG.md"], "./CHANGELOG.md"],
		[["--wrap", "package.json"], "package.json"],
	])("suggests house open for a bare word that names a file: %j", (argv, file) => {
		const result = runStandalone(...argv)

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe(
			`house: unknown command "${file}"; to open that file, use house open "${file}"\n`,
		)
	})

	test.each([
		[["upgrade", "now"]],
		[["upgrade", "--wrap"]],
		[["--wrap", "upgrade"]],
		[["upgrade", "--bogus"]],
	])("runs upgrade only on its own: %j", (argv) => {
		const result = runStandalone(...argv)

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe(
			'house: run "house upgrade" on its own, without options or other words\n',
		)
	})

	test("upgrade changes nothing when house runs from source", () => {
		const result = runStandalone("upgrade")

		expect(result.exitCode).toBe(1)
		expect(result.stdout).toBe("")
		expect(result.stderr).toContain("so nothing was changed")
		expect(result.stderr).toContain("  npm install -g @carlesandres/house@latest\n")
	})

	test("rejects --filter without a value", () => {
		for (const argv of [["--filter"], ["--filter", "--wrap"]]) {
			const result = runStandalone(...argv)

			expect(result.exitCode).toBe(2)
			expect(result.stdout).toBe("")
			expect(result.stderr).toBe("house: --filter requires text to filter by\n")
		}
	})

	test.each(["-draft", "-hidden", "--my-notes"])("explains how to filter by %s", (text) => {
		const result = runStandalone("--filter", text)

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe(
			`house: to filter by text that starts with a dash, use --filter="${text}"\n`,
		)
	})

	test.each([
		[["--serve", "README.md"], 'house serve "README.md"'],
		[["--serve=README.md", "--port", "0"], 'house serve "README.md"'],
		[["--port", "0", "--serve", "README.md"], 'house serve "README.md"'],
		[["README.md", "--serve"], "house serve <file>"],
		[["--serve"], "house serve <file>"],
		[["--serve="], "house serve <file>"],
		[["--serve", "--port", "0"], "house serve <file>"],
		[["--serve", "README.md", "-h"], 'house serve "README.md"'],
		[["--help", "--serve"], "house serve <file>"],
		[["--serve", "README.md", "--filter", "-hidden"], 'house serve "README.md"'],
	])("points the removed --serve flag to the serve command: %j", (argv, command) => {
		const result = runStandalone(...argv)

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe(`house: --serve is now a command: ${command}\n`)
	})

	test("keeps existing fast-exit validation order", () => {
		const result = runStandalone("--version", "--wrap", "--no-wrap")

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe("house: --wrap and --no-wrap cannot be used together\n")
	})

	const SERVE_USAGE = "house serve <file> [--port N] [--root dir] [--no-update-check]"

	test.each([
		[["serve"]],
		[["serve", ""]],
		[["serve", "--port", "0"]],
		[["--no-update-check", "serve"]],
	])("serve without a file says how to give one: %j", (argv) => {
		const result = runStandalone(...argv)

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe(`house: serve needs a file: ${SERVE_USAGE}\n`)
	})

	test("serve reads its options before the command word too", () => {
		const result = runStandalone("--no-update-check", "--port", "0", "serve", "src")

		expect(result.exitCode).toBe(2)
		expect(result.stderr).toBe('house: cannot serve "src": it is a folder, not a file\n')
	})

	test("serve refuses a folder", () => {
		const result = runStandalone("serve", "src")

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe('house: cannot serve "src": it is a folder, not a file\n')
	})

	test("serve refuses a file that does not exist", () => {
		const result = runStandalone("serve", "missing.md")

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe('house: cannot serve "missing.md": there is no such file\n')
	})

	test("serve takes one file", () => {
		const result = runStandalone("serve", "package.json", "README.md")

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe(
			`house: serve takes one file, not also "README.md": ${SERVE_USAGE}\n`,
		)
	})

	test.each([
		[["serve", "package.json", "--theme", "nord"], "--theme"],
		[["serve", "package.json", "--filter=x"], "--filter"],
		[["--wrap", "serve", "package.json"], "--wrap"],
		[["serve", "package.json", "--version"], "--version"],
		[["serve", "package.json", "--bogus"], "--bogus"],
	])("serve refuses options it does not take: %j", (argv, flag) => {
		const result = runStandalone(...argv)

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe(`house: serve does not take ${flag}: ${SERVE_USAGE}\n`)
	})

	test("help lists each command with its arguments", () => {
		const result = runStandalone("--help")

		expect(result.stdout).toContain(`  house upgrade\n  ${SERVE_USAGE}\n`)
		expect(result.stdout).toContain("  serve <file>   preview a file as HTML in the browser")
		expect(result.stdout).not.toContain("--serve")
	})

	const OPEN_USAGE = "house open <file> [options]"

	test.each([[["open"]], [["open", ""]], [["open", "--wrap"]], [["--root", "src", "open"]]])(
		"open without a file says how to give one: %j",
		(argv) => {
			const result = runStandalone(...argv)

			expect(result.exitCode).toBe(2)
			expect(result.stdout).toBe("")
			expect(result.stderr).toBe(`house: open needs a file: ${OPEN_USAGE}\n`)
		},
	)

	test("open refuses a folder and points to --root", () => {
		const result = runStandalone("open", "src")

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe(
			'house: cannot open "src": it is a folder, not a file; to browse it, use --root "src"\n',
		)
	})

	test("open refuses a file that does not exist", () => {
		const result = runStandalone("open", "missing.md")

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe('house: cannot open "missing.md": there is no such file\n')
	})

	test("open takes one file", () => {
		const result = runStandalone("open", "CHANGELOG.md", "package.json")

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe(
			`house: open takes one file, not also "package.json": ${OPEN_USAGE}\n`,
		)
	})

	test.each([
		[["open", "CHANGELOG.md", "--filter", "x"], "--filter"],
		[["open", "CHANGELOG.md", "--port", "0"], "--port"],
		[["open", "CHANGELOG.md", "--version"], "--version"],
	])("open refuses options it does not take: %j", (argv, flag) => {
		const result = runStandalone(...argv)

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe(`house: open does not take ${flag}: ${OPEN_USAGE}\n`)
	})

	test("help lists house open", () => {
		const result = runStandalone("--help")

		expect(result.stdout).toContain(`  ${SERVE_USAGE}\n  ${OPEN_USAGE}\n`)
		expect(result.stdout).toContain("  open <file>    open house with exactly this file shown")
	})
})
