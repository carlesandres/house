/**
 * The lint rule that keeps colours out of the terminal interface's code (DESIGN.md §7.5). This runs
 * the real `.oxlintrc.json` on small files, placed where house's own code is.
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"

const repo = resolve(import.meta.dir, "../../..")
const oxlint = resolve(import.meta.dir, "../node_modules/.bin/oxlint")

const BAD = {
	"a hex string": `export const x = "#1a1b26"`,
	"a short hex string": `export const x = "#fff"`,
	"hex in a template": "export const x = (a: string) => `#1a1b26${a}`",
	"a CSS colour function": `export const x = "rgba(0, 0, 0, 0.5)"`,
	"an escape code": `export const x = "\\u001b[31mred"`,
	"RGBA from numbers": `import { RGBA } from "@opentui/core"\nexport const x = RGBA.fromInts(0, 0, 0, 150)`,
	"RGBA from hex without #": `import { RGBA } from "@opentui/core"\nexport const x = RGBA.fromHex("ffffff")`,
	"a colour given to a text helper": `import { fg } from "@opentui/core"\nexport const x = fg("red")("x")`,
	"a colour chosen for a text helper": `import { bg } from "@opentui/core"\nexport const x = (a: boolean) => bg(a ? "red" : "transparent")("x")`,
	"a named colour in a style": `export const x = { fg: "red" }`,
	"a named colour prop": `export const x = <box borderColor="white" />`,
	"a named colour behind a condition": `export const x = (a: boolean) => ({ selectedColor: a ? "red" : undefined })`,
	"a fallback colour": `export const x = (a?: string) => ({ textColor: a ?? "white" })`,
	"a default parameter": `export const x = ({ fg = "gray" }) => fg`,
	"a colour helper": `import { red } from "@opentui/core"\nexport const x = red("x")`,
}

const GOOD = `
import { RGBA } from "@opentui/core"
import { colors } from "./theme/colors.ts"
// See #145 and #1a1b26.
const { r, g, b } = colors.background.base
export const scrim = RGBA.fromValues(r, g, b, 0.5)
export const x = <input backgroundColor="transparent" textColor={colors.text.base} />
export const bold = "\\u001b[1mhouse\\u001b[0m"
export const heading = "# Title"
`

let dir: string
const flagged = new Map<string, number>()

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "house-color-lint-"))
	// Its own repo, so that a temp folder inside an ignored one is still linted.
	mkdirSync(join(dir, ".git"))
	cpSync(join(repo, ".oxlintrc.json"), join(dir, ".oxlintrc.json"))
	cpSync(join(repo, "dev"), join(dir, "dev"), { recursive: true })
	const put = (path: string, text: string) => {
		mkdirSync(dirname(join(dir, path)), { recursive: true })
		writeFileSync(join(dir, path), text)
	}
	Object.values(BAD).forEach((code, i) => put(`apps/house/src/bad-${i}.tsx`, code))
	put("apps/house/src/good.tsx", GOOD)
	for (const folder of [
		"packages/ui/src",
		"apps/house/src/serve",
		"apps/house/src/markdown-html",
		"apps/house/test",
	])
		put(`${folder}/hex.tsx`, BAD["a hex string"])
	const result = Bun.spawnSync([oxlint, "-c", ".oxlintrc.json", "--format", "json", "."], {
		cwd: dir,
	})
	const { diagnostics } = JSON.parse(result.stdout.toString()) as {
		diagnostics: { code: string; filename: string }[]
	}
	for (const { code, filename } of diagnostics)
		if (code.includes("no-hard-coded-color"))
			flagged.set(filename, (flagged.get(filename) ?? 0) + 1)
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe("theme/no-hard-coded-color", () => {
	test.each(Object.keys(BAD).map((name, i) => [name, i] as const))("fails on %s", (_name, i) => {
		expect(flagged.get(`apps/house/src/bad-${i}.tsx`)).toBe(1)
	})
	test("accepts theme tokens, transparency, comments and text that is not a colour", () => {
		expect(flagged.get("apps/house/src/good.tsx")).toBeUndefined()
	})
	test("covers packages/ui, but not the web pages or tests", () => {
		expect(flagged.get("packages/ui/src/hex.tsx")).toBe(1)
		expect(flagged.get("apps/house/src/serve/hex.tsx")).toBeUndefined()
		expect(flagged.get("apps/house/src/markdown-html/hex.tsx")).toBeUndefined()
		expect(flagged.get("apps/house/test/hex.tsx")).toBeUndefined()
	})
})
