import { readdirSync, readFileSync } from "node:fs"
import type { RGBA } from "@opentui/core"
import { parseThemeDocument, resolveThemeDocument, type ResolvedTheme } from "@opencode/theme/tui"
import { afterEach, describe, expect, test } from "bun:test"
import pkg from "../package.json" with { type: "json" }
import {
	colors,
	dialogColors,
	scrimColor,
	setActiveTheme,
	syntaxStyles,
} from "../src/theme/colors.ts"
import { getThemeDefinition, isThemeId, themeDefinitions } from "../src/theme/registry.ts"
import { themeFiles } from "../src/theme/theme-files.js"

const tones = ["dark", "light"] as const

const luminance = (color: RGBA): number => {
	const [r, g, b] = color.toInts().map((value) => {
		const channel = value / 255
		return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
	})
	return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

const contrastRatio = (a: RGBA, b: RGBA): number => {
	const [l1, l2] = [luminance(a), luminance(b)]
	return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

const forEachTheme = (check: (theme: ResolvedTheme, label: string) => void): void => {
	for (const { id, document } of themeDefinitions)
		for (const tone of tones) check(resolveThemeDocument(document, tone), `${id}:${tone}`)
}

// `colors` is a process-wide singleton and bun runs every test file in one process.
const initialColors = { ...colors }
afterEach(() => {
	Object.assign(colors, initialColors)
})

describe("registry", () => {
	test("ships 33 themes, each a valid V2 file", () => {
		expect(themeDefinitions).toHaveLength(33)
		for (const { id, document } of themeDefinitions)
			expect(() => parseThemeDocument(document, id), id).not.toThrow()
	})
	test("lists every file in themes-v2 once, in theme-files.js and in loader.ts", () => {
		const files = readdirSync(new URL("../src/theme/themes-v2/", import.meta.url))
		const ids = files.map((file) => file.replace(/\.json$/, "")).sort()
		expect(Object.keys(themeFiles).sort()).toEqual(ids)
		expect(themeDefinitions.map(({ id }) => id).sort()).toEqual(ids)
	})
	test("isThemeId narrows known ids", () => {
		expect(isThemeId("nord")).toBe(true)
		expect(isThemeId("opencode")).toBe(true)
		expect(isThemeId("does-not-exist")).toBe(false)
		expect(isThemeId(42)).toBe(false)
	})
	test("getThemeDefinition returns the definition or undefined", () => {
		expect(getThemeDefinition("nord")?.id).toBe("nord")
		expect(getThemeDefinition("nope")).toBeUndefined()
	})

	test("bundled themes have distinct, readable selection chrome", () => {
		forEachTheme((theme, label) => {
			for (const surface of [theme, theme.surface("dialog")]) {
				const fill = surface.background.action.primary.focused
				const text = surface.text.action.primary.focused
				expect(fill.a, `${label} selected row fill`).toBe(1)
				expect(fill.equals(surface.background.base), `${label} selected row fill`).toBe(false)
				// The theme picks both colours; solarized's dark mode is the lowest, at 3.57.
				expect(contrastRatio(text, fill), `${label} selected row contrast`).toBeGreaterThan(3)
			}
		})
	})

	test("dialogs are never see-through, even where the page is", () => {
		forEachTheme((theme, label) => {
			expect(theme.surface("dialog").background.base.a, label).toBe(1)
		})
		expect(
			resolveThemeDocument(getThemeDefinition("lucent-orng")!.document, "dark").background.base.a,
		).toBe(0)
	})
})

describe("@opencode/theme", () => {
	test("shares house's OpenTUI and effect", () => {
		const workspace = readFileSync(new URL("../../../pnpm-workspace.yaml", import.meta.url), "utf8")
		for (const name of ["@opentui/core", "effect"] as const)
			expect(workspace).toContain(`'@opencode/theme>${name}': ${pkg.dependencies[name]}\n`)
	})
})

describe("setActiveTheme", () => {
	test("mutates the singleton in place; reference stays stable", () => {
		const ref = colors
		setActiveTheme(getThemeDefinition("opencode")!, "dark")
		const opencodeBg = colors.background.base

		setActiveTheme(getThemeDefinition("nord")!, "dark")
		expect(colors).toBe(ref)
		expect(colors.background.base.equals(opencodeBg)).toBe(false)
	})

	test("tone changes the page, dialogs and syntax styles", () => {
		const nord = getThemeDefinition("nord")!
		const read = () => [
			colors.background.base,
			dialogColors().background.base,
			syntaxStyles()["default"]!.fg as RGBA,
		]
		setActiveTheme(nord, "dark")
		const dark = read()
		setActiveTheme(nord, "light")
		for (const [i, color] of read().entries()) expect(color.equals(dark[i])).toBe(false)
	})

	test("a theme with one mode uses it for both tones", () => {
		const aura = getThemeDefinition("aura")!
		setActiveTheme(aura, "light")
		expect(
			colors.background.base.equals(resolveThemeDocument(aura.document, "dark").background.base),
		).toBe(true)
	})

	test("keeps see-through colours see-through", () => {
		setActiveTheme(getThemeDefinition("cursor")!, "dark")
		expect(colors.text.muted.a).toBeLessThan(1)
		expect(colors.border.base.a).toBeLessThan(1)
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
