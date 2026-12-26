/**
 * The lint rule that keeps colours out of the terminal interface's code (DESIGN.md §7.5) is
 * tui-kit's, and tui-kit's tests cover what it fails on. This runs house's real `.oxlintrc.json` on
 * small files, placed where house's own code is, to check that the rule loads and which folders it
 * covers.
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"

const repo = resolve(import.meta.dir, "../../..")
const oxlint = resolve(import.meta.dir, "../node_modules/.bin/oxlint")

const BAD = `export const x = "#1a1b26"`

const GOOD = `
import { colors } from "./theme/colors.ts"
export const x = <input backgroundColor="transparent" textColor={colors.text.base} />
`

let dir: string
const flagged = new Map<string, number>()

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "house-color-lint-"))
	// Its own repo, so that a temp folder inside an ignored one is still linted.
	mkdirSync(join(dir, ".git"))
	cpSync(join(repo, ".oxlintrc.json"), join(dir, ".oxlintrc.json"))
	// The config loads the rule from house's installed tui-kit package.
	mkdirSync(join(dir, "apps/house"), { recursive: true })
	symlinkSync(join(repo, "apps/house/node_modules"), join(dir, "apps/house/node_modules"))
	const put = (path: string, text: string) => {
		mkdirSync(dirname(join(dir, path)), { recursive: true })
		writeFileSync(join(dir, path), text)
	}
	put("apps/house/src/good.tsx", GOOD)
	for (const folder of [
		"apps/house/src",
		"packages/ui/src",
		"apps/house/src/serve",
		"apps/house/src/markdown-html",
		"apps/house/test",
	])
		put(`${folder}/hex.tsx`, BAD)
	// oxlint follows the symlink, so keep it out of house's whole node_modules.
	const result = Bun.spawnSync(
		[
			oxlint,
			"-c",
			".oxlintrc.json",
			"--ignore-pattern",
			"**/node_modules/**",
			"--format",
			"json",
			".",
		],
		{ cwd: dir },
	)
	const { diagnostics } = JSON.parse(result.stdout.toString()) as {
		diagnostics: { code: string; filename: string }[]
	}
	for (const { code, filename } of diagnostics)
		if (code.includes("no-hard-coded-color"))
			flagged.set(filename, (flagged.get(filename) ?? 0) + 1)
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe("theme/no-hard-coded-color", () => {
	test("accepts theme tokens and transparency", () => {
		expect(flagged.get("apps/house/src/good.tsx")).toBeUndefined()
	})
	test("covers the app and packages/ui, but not the web pages or tests", () => {
		expect(flagged.get("apps/house/src/hex.tsx")).toBe(1)
		expect(flagged.get("packages/ui/src/hex.tsx")).toBe(1)
		expect(flagged.get("apps/house/src/serve/hex.tsx")).toBeUndefined()
		expect(flagged.get("apps/house/src/markdown-html/hex.tsx")).toBeUndefined()
		expect(flagged.get("apps/house/test/hex.tsx")).toBeUndefined()
	})
})
