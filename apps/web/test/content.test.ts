// Keeps the page from drifting away from house: the install commands must be the README's, and
// every key the page lists must be one the app binds to that action.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

import { INSTALL, KEYS, keyLabel, USAGE } from "../content/site"

const repo = new URL("../../../", import.meta.url)
const read = (path: string) => readFileSync(new URL(path, repo), "utf8")
const readme = read("README.md")
const keymap = read("apps/house/src/keymap/browser.ts")

/** The keys of the binding with this id: the string literals in its `keys: [...]`. */
const bindingKeys = (id: string): string[] | undefined => {
	const start = keymap.indexOf(`id: "${id}",`)
	if (start === -1) return undefined
	const open = keymap.indexOf("keys: [", start)
	if (open === -1) return undefined
	const keys: string[] = []
	const literal = /\s*(?:"((?:\\.|[^"\\])*)"\s*,?|\])/y
	literal.lastIndex = open + "keys: [".length
	for (let match = literal.exec(keymap); match !== null; match = literal.exec(keymap)) {
		if (match[1] === undefined) return keys
		keys.push(JSON.parse(`"${match[1]}"`) as string)
	}
	return undefined
}

describe("install", () => {
	test("both commands are the README's", () => {
		const block = /## Install\s+```bash\n([\s\S]*?)```/.exec(readme)?.[1]
		expect(block).toBeDefined()
		expect(block).toContain(`${INSTALL.npm}\n`)
		expect(block).toContain(`${INSTALL.bun}\n`)
	})
})

describe("keys", () => {
	test("reads keys from the keymap source", () => {
		expect(bindingKeys("palette.open")).toEqual(["?", "ctrl+p"])
		expect(bindingKeys("reader.nextFile")).toEqual(["]"])
		expect(bindingKeys("filter.clearOrOpen")).toEqual(["ctrl+\\"])
		expect(bindingKeys("no.such.binding")).toBeUndefined()
	})

	for (const entry of KEYS) {
		test(`${entry.binding}: ${entry.keys.join(", ")}`, () => {
			const keys = bindingKeys(entry.binding)
			expect(keys).toBeDefined()
			for (const key of entry.keys) expect(keys).toContain(key)
		})
	}

	test("lists each action once", () => {
		const ids = KEYS.map((entry) => entry.binding)
		expect(new Set(ids).size).toBe(ids.length)
	})

	test("shows shifted letters and named keys as the README does", () => {
		expect(keyLabel("shift+o")).toBe("O")
		expect(keyLabel("escape")).toBe("esc")
		expect(keyLabel("down")).toBe("↓")
		expect(keyLabel("ctrl+p")).toBe("ctrl+p")
	})
})

describe("usage", () => {
	test("every command and flag appears in the README", () => {
		for (const { command } of USAGE) {
			const [, subcommand] = command.split(" ")
			if (subcommand !== undefined && !subcommand.startsWith("-")) {
				expect(readme).toContain(`house ${subcommand}`)
			}
			for (const flag of command.match(/--[a-z-]+/g) ?? []) expect(readme).toContain(`\`${flag}`)
		}
	})
})
