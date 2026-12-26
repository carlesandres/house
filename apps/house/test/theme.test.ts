import { readFileSync } from "node:fs"
import type { RGBA } from "@opentui/core"
import { getThemeDefinition, resolveThemeDocument } from "@carlesandres/tui-kit"
import { afterEach, describe, expect, test } from "bun:test"
import pkg from "../package.json" with { type: "json" }
import {
	colors,
	dialogColors,
	scrimColor,
	setActiveTheme,
	syntaxStyles,
} from "../src/theme/colors.ts"

// tui-kit's own tests cover its themes, `setActiveTheme` and `dialogColors()`. These cover what
// house adds.

// `colors` is a process-wide singleton and bun runs every test file in one process.
const initialColors = { ...colors }
afterEach(() => {
	Object.assign(colors, initialColors)
})

describe("the active theme", () => {
	test("starts as opencode's dark tone, house's default", () => {
		const opencode = resolveThemeDocument(getThemeDefinition("opencode")!.document, "dark")
		expect(colors.background.base).toEqual(opencode.background.base)
		expect(colors.text.base).toEqual(opencode.text.base)
	})
})

describe("versions", () => {
	test("tui-kit and OpenTUI are pinned to exact versions", () => {
		for (const name of ["@carlesandres/tui-kit", "@opentui/core", "@opentui/react"] as const)
			expect(pkg.dependencies[name], name).toMatch(/^\d+\.\d+\.\d+$/)
	})

	test("tui-kit's @opencode/theme shares house's OpenTUI and effect", () => {
		const workspace = readFileSync(new URL("../../../pnpm-workspace.yaml", import.meta.url), "utf8")
		for (const name of ["@opentui/core", "effect"] as const)
			expect(workspace).toContain(`'@opencode/theme>${name}': ${pkg.dependencies[name]}\n`)
	})

	test("the only other OpenTUI installed is tuistory's own, for the PTY tests", () => {
		const lock = readFileSync(new URL("../../../pnpm-lock.yaml", import.meta.url), "utf8")
		const installed = [...lock.matchAll(/^ {2}'@opentui\/core@([\d.]+)':$/gm)].map(([, v]) => v)
		const tuistory = lock.match(/^ {2}tuistory@.*:\n(?: {4,}.*\n)*? {6}'@opentui\/core': ([\d.]+)/m)
		expect(installed.sort()).toEqual([tuistory?.[1], pkg.dependencies["@opentui/core"]].sort())
	})
})

describe("syntaxStyles", () => {
	test("follow the tone", () => {
		const nord = getThemeDefinition("nord")!
		setActiveTheme(nord, "dark")
		const dark = syntaxStyles()["default"]!.fg as RGBA
		setActiveTheme(nord, "light")
		expect((syntaxStyles()["default"]!.fg as RGBA).equals(dark)).toBe(false)
	})

	test("keep see-through colours see-through", () => {
		setActiveTheme(getThemeDefinition("cursor")!, "dark")
		expect(syntaxStyles()["markup.strikethrough"]!.fg).toBe(colors.text.muted)
	})
})

describe("scrimColor", () => {
	test("is the page background, partly see-through", () => {
		setActiveTheme(getThemeDefinition("nord")!, "light")
		expect(scrimColor().toInts().slice(0, 3)).toEqual(colors.background.base.toInts().slice(0, 3))
		expect(scrimColor().toInts()[3]).toBe(150)
	})
	test("is the dialog background where the theme leaves the page to the terminal", () => {
		setActiveTheme(getThemeDefinition("lucent-orng")!, "light")
		expect(scrimColor().toInts().slice(0, 3)).toEqual(
			dialogColors().background.base.toInts().slice(0, 3),
		)
	})
})
