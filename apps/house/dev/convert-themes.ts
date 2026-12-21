#!/usr/bin/env bun

/**
 * Makes house's V2 themes in src/theme/themes-v2 from opencode's original theme files, saved
 * unchanged in dev/opencode-themes (see its README.md). A file in opencode's old format (V1) is
 * converted with opencode's own converter, `migrateV1NewDesigns`, the one opencode uses for its
 * built-in themes; a file already in V2 is copied with the same content, which oxfmt then spaces like
 * the others. Nothing is added, removed or adjusted.
 * It reads only files in this repo and downloads nothing.
 *
 *   bun run --cwd apps/house dev/convert-themes.ts
 *
 * test/convert-themes.test.ts runs the same conversion and fails when a file in themes-v2 differs.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { migrateV1NewDesigns, type ThemeDocument } from "@opencode/theme/tui"
import type { ThemeV1Json } from "@opencode/theme/tui/v1"

export const SOURCE_DIR = resolve(import.meta.dir, "opencode-themes")
export const V2_DIR = resolve(import.meta.dir, "../src/theme/themes-v2")

export interface ConvertedTheme {
	readonly id: string
	readonly document: ThemeDocument
}

/** V1 keeps its colours under `theme`; V2 has `base`, `dark` and `light` instead. */
const toV2 = (file: string, json: Record<string, unknown>): ThemeDocument => {
	if ("theme" in json) return migrateV1NewDesigns(json as unknown as ThemeV1Json)
	if ("base" in json || "dark" in json || "light" in json) return json as unknown as ThemeDocument
	throw new Error(`${file} is in neither of opencode's theme formats`)
}

/** Every theme in dev/opencode-themes, in V2. Writes nothing. */
export const convertThemes = (): readonly ConvertedTheme[] =>
	readdirSync(SOURCE_DIR)
		.filter((file) => file.endsWith(".json"))
		.sort()
		.map((file) => ({
			id: basename(file, ".json"),
			document: toV2(file, JSON.parse(readFileSync(join(SOURCE_DIR, file), "utf8"))),
		}))

if (import.meta.main) {
	const themes = convertThemes()
	for (const { id, document } of themes)
		writeFileSync(join(V2_DIR, `${id}.json`), JSON.stringify(document, null, "\t") + "\n")
	const oxfmt = resolve(import.meta.dir, "../node_modules/.bin/oxfmt")
	const { exitCode } = Bun.spawnSync([oxfmt, V2_DIR], { stdout: "inherit", stderr: "inherit" })
	if (exitCode !== 0) process.exit(exitCode)
	console.log(`Made ${themes.length} themes.`)
}
