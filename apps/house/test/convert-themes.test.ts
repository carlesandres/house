/**
 * The V2 themes in src/theme/themes-v2 are too long to review by eye, so this makes them again from
 * opencode's originals in dev/opencode-themes and compares. It also checks that those originals are
 * still the files downloaded from opencode. Nothing is downloaded.
 */
import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "bun:test"
import { convertThemes, SOURCE_DIR, V2_DIR } from "../dev/convert-themes.ts"
import { themeDefinitions } from "../src/theme/registry.ts"

describe("opencode's original themes", () => {
	const sums = readFileSync(join(SOURCE_DIR, "SHA256SUMS"), "utf8")
		.trimEnd()
		.split("\n")
		// `<hash>  <file>`, or `<hash> *<file>` from `sha256sum -b`.
		.map((line) => line.split(/ [ *]/) as [string, string])

	test("are exactly the files listed in SHA256SUMS", () => {
		const files = readdirSync(SOURCE_DIR).filter((file) => file.endsWith(".json"))
		expect(files.sort()).toEqual(sums.map(([, file]) => file).sort())
	})

	test.each(sums.map(([sum, file]) => [file, sum] as const))("%s is unchanged", (file, sum) => {
		const bytes = readFileSync(join(SOURCE_DIR, file))
		expect(createHash("sha256").update(bytes).digest("hex")).toBe(sum)
	})
})

describe("V2 themes", () => {
	const converted = convertThemes()

	test("are exactly the 33 made from the originals, one per bundled theme", () => {
		expect(converted).toHaveLength(33)
		expect(readdirSync(V2_DIR).sort()).toEqual(converted.map(({ id }) => `${id}.json`))
		const ids = converted.map(({ id }) => id).sort()
		expect(themeDefinitions.map(({ id }) => id).sort()).toEqual(ids)
	})

	test.each(converted.map((theme) => [theme.id, theme] as const))("%s", (id, theme) => {
		const saved: unknown = JSON.parse(readFileSync(join(V2_DIR, `${id}.json`), "utf8"))
		// As text, so that the order of the keys counts too. The format check covers the spacing.
		expect(JSON.stringify(saved, null, "\t")).toBe(JSON.stringify(theme.document, null, "\t"))
	})
})
