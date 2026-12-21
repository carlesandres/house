#!/usr/bin/env bun

/**
 * Converts house's copies of opencode's themes from the old format (V1, in src/theme/themes) to V2
 * files in src/theme/themes-v2, with opencode's own converter. It reads only files in this repo and
 * downloads nothing. CONTRIBUTING.md, "Themes", says how those copies differ from opencode's
 * originals.
 *
 *   bun run --cwd apps/house dev/convert-themes.ts
 *
 * test/convert-themes.test.ts runs the same conversion and fails when a file in themes-v2 differs.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { RGBA, rgbToHex } from "@opentui/core"
import { migrateV1, resolveThemeDocument, type ThemeDocument } from "@opencode/theme/tui"
import type { ThemeV1Json } from "@opencode/theme/tui/v1"

export const V1_DIR = resolve(import.meta.dir, "../src/theme/themes")
export const V2_DIR = resolve(import.meta.dir, "../src/theme/themes-v2")

type V1Colors = Record<string, unknown>

/**
 * V1 has twelve colours for showing file differences. House never showed them and removed them from
 * its copies, but the converter needs them, so these are house's choice and not opencode's. Eight reuse
 * another colour of the same theme; `diffBackgrounds` makes the other four.
 */
const DIFF_COLORS = {
	diffAdded: "success",
	diffRemoved: "error",
	diffContext: "textMuted",
	diffHunkHeader: "textMuted",
	diffHighlightAdded: "success",
	diffHighlightRemoved: "error",
	diffContextBg: "backgroundPanel",
	diffLineNumber: "textMuted",
}

/** One part `color` to four parts `page`; the same strength of `color` where the page is see-through. */
const tint = (color: RGBA, page: RGBA): string => {
	const [r, g, b] = color.toInts()
	const [pageR, pageG, pageB, pageAlpha] = page.toInts()
	if (pageAlpha !== 255) return rgbToHex(RGBA.fromInts(r, g, b, 51))
	const mix = (a: number, b: number) => Math.round(a * 0.2 + b * 0.8)
	return rgbToHex(RGBA.fromInts(mix(r, pageR), mix(g, pageG), mix(b, pageB)))
}

const migrate = (v1: object, theme: V1Colors): ThemeDocument =>
	migrateV1({ ...v1, theme } as unknown as ThemeV1Json)

const diffBackgrounds = (v1: object, theme: V1Colors): V1Colors => {
	// The tints need the theme's real colours, so convert once with any valid value in their place.
	const draft = migrate(v1, {
		...theme,
		diffAddedBg: "background",
		diffRemovedBg: "background",
		diffAddedLineNumberBg: "background",
		diffRemovedLineNumberBg: "background",
	})
	const tones = (kind: "success" | "error") => {
		const of = (tone: "dark" | "light") => {
			const { text, background } = resolveThemeDocument(draft, tone)
			return tint(text.feedback[kind].base, background.base)
		}
		return { dark: of("dark"), light: of("light") }
	}
	const [added, removed] = [tones("success"), tones("error")]
	return {
		diffAddedBg: added,
		diffRemovedBg: removed,
		diffAddedLineNumberBg: added,
		diffRemovedLineNumberBg: removed,
	}
}

export interface ConvertedTheme {
	readonly id: string
	readonly name: string
	readonly document: ThemeDocument
}

/** Every theme in src/theme/themes, converted. Writes nothing. */
export const convertThemes = (): readonly ConvertedTheme[] =>
	readdirSync(V1_DIR)
		.sort()
		.map((file) => {
			const v1 = JSON.parse(readFileSync(join(V1_DIR, file), "utf8")) as {
				readonly name: string
				readonly theme: V1Colors
			}
			const theme = { ...DIFF_COLORS, ...v1.theme }
			return {
				id: basename(file, ".json"),
				name: v1.name,
				document: migrate(v1, { ...theme, ...diffBackgrounds(v1, theme) }),
			}
		})

if (import.meta.main) {
	const themes = convertThemes()
	for (const { id, document } of themes)
		writeFileSync(join(V2_DIR, `${id}.json`), JSON.stringify(document, null, "\t") + "\n")
	const oxfmt = resolve(import.meta.dir, "../node_modules/.bin/oxfmt")
	const { exitCode } = Bun.spawnSync([oxfmt, V2_DIR], { stdout: "inherit", stderr: "inherit" })
	if (exitCode !== 0) process.exit(exitCode)
	console.log(`Converted ${themes.length} themes.`)
}
