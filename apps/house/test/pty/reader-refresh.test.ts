/**
 * PTY tests for `r` (HOU-340): a real editor changes the Reader File (the file the reader shows) in
 * its own terminal next to house, and `r` in house loads the new text at once, keeping the reader's
 * place. Both run under tuistory, as a user would have them side by side.
 *
 * In CI a missing editor fails the test. Elsewhere it is skipped, with a message.
 *
 * Skipped unless `HOUSE_PTY=1` (or `bun run test:pty`). CI runs that suite.
 */

import { afterEach, describe, expect, setDefaultTimeout } from "bun:test"
import type { Session } from "tuistory"
import {
	cleanUp,
	launchEditor,
	launchHouse,
	makeVault,
	waitForFile,
	withEditor,
} from "./helpers.ts"

const RUN = process.env.HOUSE_PTY === "1"

setDefaultTimeout(60_000)

afterEach(cleanUp)

const CHANGED = /note\.md changed on disk · press r for the new text/
const RELOADED = /note\.md reloaded/

/** `- L001` to `- L<count>`, one row each in the reader. */
const items = (count: number): string =>
	Array.from({ length: count }, (_, i) => `- L${String(i + 1).padStart(3, "0")}`).join("\n")

/** House, open on `note.md` with the reader focused, once `firstText` is on screen. */
async function openReader(
	vault: { dir: string; home: string },
	firstText: RegExp,
): Promise<Session> {
	const house = await launchHouse(vault, firstText)
	// Open file: the reader takes the keyboard and the sidebar hides.
	await house.press("enter")
	await waitForScreen(house, (screen) => !screen.includes("other.md"), "the sidebar to hide")
	return house
}

async function waitForScreen(
	session: Session,
	predicate: (screen: string) => boolean,
	label: string,
	timeoutMs = 15_000,
): Promise<string> {
	const deadline = Date.now() + timeoutMs
	for (;;) {
		const screen = await session.text({ trimEnd: true })
		if (predicate(screen)) return screen
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}:\n${screen}`)
		await new Promise((resolve) => setTimeout(resolve, 25))
	}
}

/** The list items on screen, top to bottom. */
const shownItems = (screen: string): string[] =>
	screen
		.split("\n")
		.map((row) => row.match(/\bL\d{3}\b/)?.[0])
		.filter((item): item is string => item !== undefined)

/**
 * Scroll the reader with `j` until the first item on screen is `atLeast` or later, and return the
 * items then on screen. Keys pressed in quick succession can scroll more than a row each, so the
 * exact place varies: the tests compare with where it is.
 */
async function scrollPast(house: Session, atLeast: string): Promise<string[]> {
	for (let step = 0; step < 100; step++) {
		const shown = shownItems(await house.text({ trimEnd: true }))
		const first = shown[0]
		if (first !== undefined && first >= atLeast) return shown
		await house.press("j")
		await waitForScreen(
			house,
			(screen) => shownItems(screen)[0] !== first,
			`the reader to scroll past ${first}`,
		)
	}
	throw new Error(`never scrolled to ${atLeast}`)
}

const vimSave = async (vim: Session, commands: readonly string[]): Promise<void> => {
	for (const command of commands) {
		await vim.type(command)
		await vim.press("enter")
	}
	await vim.type(":w")
	await vim.press("enter")
}

describe.skipIf(!RUN)("r reloads the Reader File (PTY, real editors)", () => {
	withEditor("vim")("after a save in vim, r shows the new text and the Notice goes", async () => {
		const vault = makeVault("# Note\n\nORIGINAL LINE")
		const house = await openReader(vault, /ORIGINAL LINE/)
		const vim = await launchEditor("vim", ["--clean", vault.note], vault, /ORIGINAL LINE/)
		await vimSave(vim, [":$put ='ADDED IN VIM'"])
		await waitForFile(vault.note, "ADDED IN VIM")
		await house.waitForText(CHANGED, { timeout: 15_000 })
		expect(await house.text({ trimEnd: true })).not.toContain("ADDED IN VIM")

		await house.press("r")
		const screen = await waitForScreen(
			house,
			(current) => current.includes("ADDED IN VIM") && RELOADED.test(current),
			"the new text",
		)
		expect(screen).toContain("ORIGINAL LINE")
		expect(screen).not.toMatch(CHANGED)
	})

	withEditor("nano")("after a save in nano, r shows the new text", async () => {
		const vault = makeVault("# Note\n\nORIGINAL LINE")
		const house = await openReader(vault, /ORIGINAL LINE/)
		const nano = await launchEditor("nano", ["--ignorercfiles", vault.note], vault, /ORIGINAL LINE/)
		await nano.type("ADDED IN NANO")
		await nano.press("enter")
		await nano.press(["ctrl", "o"])
		// nano 7 asks "File Name to Write", nano 8 "Write to File".
		await nano.waitForText(/File Name to Write|Write to File/, { timeout: 10_000 })
		await nano.press("enter")
		await waitForFile(vault.note, "ADDED IN NANO")
		await house.waitForText(CHANGED, { timeout: 15_000 })

		await house.press("r")
		const screen = await waitForScreen(
			house,
			(current) => current.includes("ADDED IN NANO") && RELOADED.test(current),
			"the new text",
		)
		expect(screen).not.toMatch(CHANGED)
	})

	withEditor("vim")("r keeps the reader's place when vim changes a line on screen", async () => {
		const vault = makeVault(items(80))
		const house = await openReader(vault, /L001/)
		const before = await scrollPast(house, "L025")
		const edited = before[3]!
		const vim = await launchEditor("vim", ["--clean", vault.note], vault, /L001/)
		await vimSave(vim, [`:%s/${edited}/${edited} EDITED IN VIM/`])
		await waitForFile(vault.note, "EDITED IN VIM")
		await house.waitForText(CHANGED, { timeout: 15_000 })

		await house.press("r")
		const screen = await waitForScreen(
			house,
			(current) => current.includes("EDITED IN VIM") && RELOADED.test(current),
			"the new text",
		)
		expect(shownItems(screen)[0]).toBe(before[0])
		expect(screen).toContain(`${edited} EDITED IN VIM`)
	})
})
