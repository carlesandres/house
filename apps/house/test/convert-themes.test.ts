/**
 * The V2 themes in src/theme/themes-v2 are too long to review by eye, so this converts the old
 * theme files again and compares. Nothing is downloaded.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "bun:test"
import { convertThemes, V2_DIR } from "../dev/convert-themes.ts"
import { getThemeDefinition } from "../src/theme/registry.ts"

describe("V2 themes", () => {
	const converted = convertThemes()

	test("are exactly the 33 converted ones", () => {
		expect(converted).toHaveLength(33)
		expect(readdirSync(V2_DIR).sort()).toEqual(converted.map(({ id }) => `${id}.json`))
	})

	test.each(converted.map((theme) => [theme.id, theme] as const))("%s", (id, theme) => {
		const saved: unknown = JSON.parse(readFileSync(join(V2_DIR, `${id}.json`), "utf8"))
		// As text, so that the order of the keys counts too. The format check covers the spacing.
		expect(JSON.stringify(saved, null, "\t")).toBe(JSON.stringify(theme.document, null, "\t"))
		expect(getThemeDefinition(id)?.name).toBe(theme.name)
	})
})
