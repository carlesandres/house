/**
 * PTY test for `D` (HOU-20): in a real terminal, Return and a pasted `y` cancel the confirmation and
 * a typed `y` moves the file to the freedesktop.org trash, here in a temporary data folder.
 *
 * Linux only: on macOS house would call `/usr/bin/trash`, which uses the user's real trash.
 * Skipped unless `HOUSE_PTY=1` (or `bun run test:pty`). CI runs that suite.
 */

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Session } from "tuistory"
import { cleanUp, launchHouse, makeVault } from "./helpers.ts"

const RUN = process.env.HOUSE_PTY === "1" && process.platform === "linux"

setDefaultTimeout(60_000)

afterEach(cleanUp)

const PROMPT = /y move to trash {2}any other key cancels/

async function waitForScreen(
	session: Session,
	predicate: (screen: string) => boolean,
	label: string,
): Promise<string> {
	const deadline = Date.now() + 15_000
	for (;;) {
		const screen = await session.text({ trimEnd: true })
		if (predicate(screen)) return screen
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}:\n${screen}`)
		await new Promise((resolve) => setTimeout(resolve, 25))
	}
}

describe("PTY — move to trash", () => {
	test.skipIf(!RUN)("Return and pasted text cancel; y moves the file to the trash", async () => {
		const vault = makeVault("# Note\n\nNOTE TEXT")
		const dataHome = join(vault.home, "data")
		const house = await launchHouse(vault, /NOTE TEXT/, { XDG_DATA_HOME: dataHome })

		await house.type("D")
		await house.waitForText(PROMPT, { timeout: 15_000 })
		await house.press("enter")
		await waitForScreen(house, (screen) => !PROMPT.test(screen), "the confirmation to close")
		expect(existsSync(vault.note)).toBe(true)

		// A bracketed paste of `y`, as a terminal sends it: house turns bracketed paste on.
		await house.type("D")
		await house.waitForText(PROMPT, { timeout: 15_000 })
		await house.type("\x1b[200~y\x1b[201~")
		await waitForScreen(house, (screen) => !PROMPT.test(screen), "the confirmation to close")
		expect(existsSync(vault.note)).toBe(true)

		await house.type("D")
		await house.waitForText(PROMPT, { timeout: 15_000 })
		await house.type("y")
		await house.waitForText(/moved note\.md to the trash/, { timeout: 15_000 })
		await waitForScreen(house, (screen) => screen.includes("OTHER FILE"), "other.md in the reader")

		expect(existsSync(vault.note)).toBe(false)
		expect(readFileSync(join(dataHome, "Trash/files/note.md"), "utf8")).toContain("NOTE TEXT")
		expect(readFileSync(join(dataHome, "Trash/info/note.md.trashinfo"), "utf8")).toContain(
			`Path=${vault.note}`,
		)
	})
})
