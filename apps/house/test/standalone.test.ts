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
		["naming an existing file", ["package.json"], "package.json"],
		["before a flag", ["docs", "--wrap"], "docs"],
		["after a flag's value", ["--root", "src", "docs"], "docs"],
		["after a boolean flag", ["--wrap", "docs"], "docs"],
		["after --filter's value", ["--filter", "a", "b"], "b"],
		["after --serve's value", ["--serve", "a.md", "b.md"], "b.md"],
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

	test.each([[["upgrade", "now"]], [["upgrade", "--wrap"]], [["--wrap", "upgrade"]]])(
		"runs upgrade only on its own: %j",
		(argv) => {
			const result = runStandalone(...argv)

			expect(result.exitCode).toBe(2)
			expect(result.stdout).toBe("")
			expect(result.stderr).toBe(
				'house: run "house upgrade" on its own, without options or other words\n',
			)
		},
	)

	test("upgrade changes nothing when house runs from source", () => {
		const result = runStandalone("upgrade")

		expect(result.exitCode).toBe(1)
		expect(result.stdout).toBe("")
		expect(result.stderr).toContain("so nothing was changed")
		expect(result.stderr).toContain("  npm install -g @carlesandres/house@latest\n")
	})

	test.each([
		["--filter", "house: --filter requires text to filter by\n"],
		["--serve", "house: --serve requires a file path\n"],
	])("rejects %s without a value", (flag, message) => {
		for (const argv of [[flag], [flag, "--wrap"]]) {
			const result = runStandalone(...argv)

			expect(result.exitCode).toBe(2)
			expect(result.stdout).toBe("")
			expect(result.stderr).toBe(message)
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
		["before --serve", ["README.md", "--serve"]],
		["before an empty --serve=", ["README.md", "--serve="]],
		["after another flag's value", ["--serve", "--port", "0", "README.md"]],
	])("explains where the --serve file goes when it comes %s", (_position, argv) => {
		const result = runStandalone(...argv)

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe(
			'house: --serve needs the file right after it: house --serve "README.md"\n',
		)
	})

	test.each([[["--serve", ""]], [["--serve="]]])("rejects an empty --serve path: %j", (argv) => {
		const result = runStandalone(...argv)

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe("house: --serve requires a file path\n")
	})

	test("keeps existing fast-exit validation order", () => {
		const result = runStandalone("--version", "--wrap", "--no-wrap")

		expect(result.exitCode).toBe(2)
		expect(result.stdout).toBe("")
		expect(result.stderr).toBe("house: --wrap and --no-wrap cannot be used together\n")
	})
})
