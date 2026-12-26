// CI installs one Chromium, for apps/house's Playwright, and test/accessibility.browser.ts uses it.
import { expect, test } from "bun:test"

import house from "../../house/package.json"
import web from "../package.json"

test("Playwright is pinned to the same version as apps/house's", () => {
	expect(web.devDependencies.playwright).toBe(house.devDependencies.playwright)
})
