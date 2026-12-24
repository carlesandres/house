/**
 * PTY tests for `r` (HOU-340): a real editor changes the Reader File (the file the reader shows) in
 * its own terminal next to house, and `r` in house loads the new text at once, keeping the reader's
 * place. Both run under tuistory, as a user would have them side by side.
 *
 * In CI a missing editor fails the test. Elsewhere it is skipped, with a message.
 *
 * Skipped unless `HOUSE_PTY=1` (or `bun run test:pty`). CI runs that suite.
 */

import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { launchTerminal, type Session } from "tuistory"

const HOUSE_ENTRY = new URL("../../src/index.tsx", import.meta.url).pathname
const RUN = process.env.HOUSE_PTY === "1"
const IN_CI = (process.env.CI ?? "") !== ""

setDefaultTimeout(60_000)

const tempDirs: string[] = []
const sessions: Session[] = []

afterEach(() => {
	for (const session of sessions.splice(0)) session.close()
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const onPath = (name: string): boolean => {
	try {
		execFileSync("sh", ["-c", `command -v "$0"`, name], { stdio: "ignore" })
		return true
	} catch {
		return false
	}
}

/** Run the test only when `editor` is installed. CI has every editor these tests use. */
const withEditor = (editor: string) => {
	if (onPath(editor) || IN_CI) return test
	console.warn(`[reader-refresh] ${editor} is not installed: skipping its tests`)
	return test.skip
}

const CHANGED = /note\.md changed on disk · press r for the new text/
const RELOADED = /note\.md reloaded/

/** `- L001` to `- L<count>`, one row each in the reader. */
const items = (count: number): string =>
	Array.from({ length: count }, (_, i) => `- L${String(i + 1).padStart(3, "0")}`).join("\n")

function makeVault(text: string): { dir: string; note: string; home: string } {
	const dir = mkdtempSync(join(tmpdir(), "house-pty-refresh-"))
	const home = mkdtempSync(join(tmpdir(), "house-pty-home-"))
	tempDirs.push(dir, home)
	const note = join(dir, "note.md")
	writeFileSync(note, `${text}\n`)
	writeFileSync(join(dir, "other.md"), "# Other\n\nOTHER FILE\n")
	return { dir, note, home }
}

async function launch(opts: {
	command: string
	args: string[]
	cwd: string
	home: string
	env?: Record<string, string>
}): Promise<Session> {
	const session = await launchTerminal({
		command: opts.command,
		args: opts.args,
		cwd: opts.cwd,
		cols: 100,
		rows: 24,
		env: {
			...process.env,
			HOME: opts.home,
			HOUSE_THEME: "opencode",
			HOUSE_TONE: "dark",
			...opts.env,
		},
	})
	sessions.push(session)
	return session
}

/** House, open on `note.md` with the reader focused, once `firstText` is on screen. */
async function launchHouse(
	vault: { dir: string; home: string },
	firstText: RegExp,
): Promise<Session> {
	const house = await launch({
		command: process.execPath,
		args: ["run", HOUSE_ENTRY, "open", vault.dir],
		cwd: vault.dir,
		home: vault.home,
		// Tree order lists note.md first, so it is the Reader File.
		env: { HOUSE_ORDER: "tree" },
	})
	await house.waitForText(firstText, { timeout: 15_000 })
	// Open file: the reader takes the keyboard and the sidebar hides.
	await house.press("enter")
	await waitForScreen(house, (screen) => !screen.includes("other.md"), "the sidebar to hide")
	return house
}

/**
 * An editor in its own terminal. tuistory sets TERM=xterm-truecolor, which ncurses (nano) has no
 * entry for, so the editor gets a TERM every terminfo knows.
 */
async function launchEditor(
	command: string,
	args: string[],
	vault: { dir: string; home: string },
	firstText: RegExp,
): Promise<Session> {
	const editor = await launch({
		command: "env",
		args: ["TERM=xterm-256color", command, ...args],
		cwd: vault.dir,
		home: vault.home,
	})
	await editor.waitForText(firstText, { timeout: 15_000 })
	return editor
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

async function waitForFile(path: string, marker: string, timeoutMs = 15_000): Promise<void> {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		if (readFileSync(path, "utf8").includes(marker)) return
		await new Promise((resolve) => setTimeout(resolve, 20))
	}
	throw new Error(`${path} never contained ${marker}`)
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
		const house = await launchHouse(vault, /ORIGINAL LINE/)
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
		const house = await launchHouse(vault, /ORIGINAL LINE/)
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
		const house = await launchHouse(vault, /L001/)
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

	const placeCases = [
		{
			name: "vim adds lines above",
			commands: [":0put ='- ADDED ABOVE 1'", ":0put ='- ADDED ABOVE 2'"],
			marker: "ADDED ABOVE 2",
		},
		{
			name: "vim removes lines above",
			commands: [":1,5d", ":0put ='REMOVED ABOVE'"],
			marker: "REMOVED ABOVE",
		},
	] as const
	for (const placeCase of placeCases) {
		withEditor("vim")(`r keeps the same text at the top when ${placeCase.name}`, async () => {
			const vault = makeVault(items(80))
			const house = await launchHouse(vault, /L001/)
			const before = await scrollPast(house, "L025")
			const vim = await launchEditor("vim", ["--clean", vault.note], vault, /L001/)
			await vimSave(vim, placeCase.commands)
			await waitForFile(vault.note, placeCase.marker)
			await house.waitForText(CHANGED, { timeout: 15_000 })

			await house.press("r")
			const screen = await waitForScreen(house, (current) => RELOADED.test(current), "the reload")
			expect(shownItems(screen)[0]).toBe(before[0])
		})
	}

	withEditor("vim")("r shows all of a file vim made much shorter", async () => {
		const vault = makeVault(items(80))
		const house = await launchHouse(vault, /L001/)
		await scrollPast(house, "L025")
		const vim = await launchEditor("vim", ["--clean", vault.note], vault, /L001/)
		await vimSave(vim, [":6,$d", ":$put ='- SHORT NOW'"])
		await waitForFile(vault.note, "SHORT NOW")
		await house.waitForText(CHANGED, { timeout: 15_000 })

		await house.press("r")
		const screen = await waitForScreen(
			house,
			(current) => RELOADED.test(current) && current.includes("SHORT NOW"),
			"the reload",
		)
		expect(shownItems(screen)).toEqual(["L001", "L002", "L003", "L004", "L005"])
	})
})
