// The browser bar's colours must stay the page's background in each tone.
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"

import { THEME_COLOR } from "../lib/theme"

test("theme-color is --background in both tones", () => {
	const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8")
	const background = /--background: light-dark\((#[0-9a-f]+), (#[0-9a-f]+)\)/.exec(css)
	expect(background?.slice(1)).toEqual([THEME_COLOR.light, THEME_COLOR.dark])
})
