/**
 * PTY tests: real editors change the Reader File (the file the reader shows). House runs in one
 * terminal and the editor in another, both driven by tuistory, as a user would have them side by
 * side. The reader must keep the text it showed, and a Notice in the footer says that the file
 * changed on disk.
 *
 * The tests cover the ways editors save:
 * - vim, writing into the file (its default for files under /tmp, which `backupskip` lists);
 * - vim with `backupskip` empty, its default elsewhere: it renames the file to a backup and writes
 *   a new file under the old name;
 * - nano, writing into the file;
 * - writing a temporary file in the same folder and renaming it over the file, as many editors do.
 *   Neither vim nor nano can be set to save that way, so the test does that save itself.
 *
 * In CI a missing editor fails the test. Elsewhere it is skipped, with a message.
 *
 * Skipped unless `HOUSE_PTY=1` (or `bun run test:pty`). CI runs that suite.
 */

import {
	linkSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import type { Session } from "tuistory"
import {
	cleanUp,
	launchEditor,
	launchHouse,
	makeVault,
	tempDirs,
	waitForFile,
	withEditor,
} from "./helpers.ts"

const RUN = process.env.HOUSE_PTY === "1"

setDefaultTimeout(60_000)

afterEach(cleanUp)

const ORIGINAL = "ORIGINAL LINE"
const ORIGINAL_SHOWN = new RegExp(ORIGINAL)
const NOTE = `# Note\n\n${ORIGINAL}`
const CHANGED = /note\.md changed on disk/
const GONE = /note\.md was deleted or moved/

/** The screen as rows, and its last row, where the footer and its Notices are. */
async function screenRows(house: Session): Promise<{ above: string; footer: string }> {
	const rows = (await house.text({ trimEnd: true })).replace(/\n+$/, "").split("\n")
	return { above: rows.slice(0, -1).join("\n"), footer: rows.at(-1) ?? "" }
}

/**
 * The reader kept its text and a Notice in the footer says the file changed. When `before` is
 * given (the rows above the footer before the change), nothing above the footer changed.
 */
async function expectKeptWithNotice(
	house: Session,
	marker: string,
	before?: string,
): Promise<void> {
	await house.waitForText(CHANGED, { timeout: 15_000 })
	const screen = await screenRows(house)
	expect(screen.footer).toMatch(CHANGED)
	expect(screen.above).toContain(ORIGINAL)
	expect(screen.above).not.toContain(marker)
	expect(screen.above).not.toContain("changed on disk")
	if (before !== undefined) expect(screen.above).toBe(before)
}

/** Open the file again from the sidebar: the reader loads the new text and the Notice goes. */
async function expectOpenAgainLoads(house: Session, marker: string): Promise<void> {
	await house.press("enter")
	await house.waitForText(new RegExp(marker), { timeout: 15_000 })
	expect(await house.text({ trimEnd: true })).not.toMatch(CHANGED)
}

type EditorCase = {
	readonly name: string
	readonly command: string
	readonly args: (note: string) => string[]
	/** Add `marker` as a new line and save. */
	readonly save: (editor: Session, marker: string) => Promise<void>
	/** Whether the save leaves the same file (inode) under the name. */
	readonly keepsInode: boolean
}

const vimSave = async (vim: Session, marker: string): Promise<void> => {
	await vim.type("Go")
	await vim.type(marker)
	await vim.press("esc")
	await vim.type(":w")
	await vim.press("enter")
}

const editors: readonly EditorCase[] = [
	{
		name: "vim, writing into the file",
		command: "vim",
		args: (note) => ["--clean", note],
		save: vimSave,
		keepsInode: true,
	},
	{
		name: "vim, renaming the file to a backup and writing a new one",
		command: "vim",
		args: (note) => ["--clean", "-c", "set backupskip=", note],
		save: vimSave,
		keepsInode: false,
	},
	{
		name: "nano, writing into the file",
		command: "nano",
		args: (note) => ["--ignorercfiles", note],
		save: async (nano, marker) => {
			await nano.type(marker)
			await nano.press("enter")
			await nano.press(["ctrl", "o"])
			// nano 7 asks "File Name to Write", nano 8 "Write to File".
			await nano.waitForText(/File Name to Write|Write to File/, { timeout: 10_000 })
			await nano.press("enter")
		},
		keepsInode: true,
	},
]

describe.skipIf(!RUN)("the reader's file changes on disk (PTY, real editors)", () => {
	for (const editorCase of editors) {
		withEditor(editorCase.command)(
			`${editorCase.name}: the reader keeps its text and a Notice says the file changed`,
			async () => {
				const vault = makeVault(NOTE)
				const house = await launchHouse(vault, ORIGINAL_SHOWN)
				const before = (await screenRows(house)).above
				const inodeBefore = statSync(vault.note).ino
				const editor = await launchEditor(
					editorCase.command,
					editorCase.args(vault.note),
					vault,
					ORIGINAL_SHOWN,
				)

				const marker = "ADDED BY THE EDITOR"
				await editorCase.save(editor, marker)
				await waitForFile(vault.note, marker)
				expect(statSync(vault.note).ino === inodeBefore).toBe(editorCase.keepsInode)

				await expectKeptWithNotice(house, marker, before)
				await expectOpenAgainLoads(house, marker)
			},
		)
	}

	test("a temporary file renamed over the Reader File: the reader keeps its text and a Notice says the file changed", async () => {
		const vault = makeVault(NOTE)
		const house = await launchHouse(vault, ORIGINAL_SHOWN)
		const before = (await screenRows(house)).above
		const inodeBefore = statSync(vault.note).ino

		const marker = "ADDED BY A RENAME"
		const temporary = join(vault.dir, ".note.md.save-tmp")
		writeFileSync(temporary, `${NOTE}\n${marker}\n`)
		renameSync(temporary, vault.note)
		expect(readFileSync(vault.note, "utf8")).toContain(marker)
		expect(statSync(vault.note).ino).not.toBe(inodeBefore)

		await expectKeptWithNotice(house, marker, before)
		await expectOpenAgainLoads(house, marker)
	})

	withEditor("vim")("rapid saves in vim draw the Notice once", async () => {
		const vault = makeVault(NOTE)
		const house = await launchHouse(vault, ORIGINAL_SHOWN)
		const vim = await launchEditor(
			"vim",
			["--clean", "-c", "set backupskip=", vault.note],
			vault,
			ORIGINAL_SHOWN,
		)
		house.read()

		for (let save = 1; save <= 5; save++) await vimSave(vim, `RAPID SAVE ${save}`)
		await waitForFile(vault.note, "RAPID SAVE 5")

		await expectKeptWithNotice(house, "RAPID SAVE")
		// Give house time to handle every save the watcher reports: this wait only shows that the
		// Notice is not drawn again.
		await new Promise((resolve) => setTimeout(resolve, 1_500))
		// Drawn once: a Notice hidden and shown again for each save would be drawn again each time.
		const drawn = Bun.stripANSI(house.read())
		expect(drawn.match(/changed on disk/g)).toHaveLength(1)
	})

	withEditor("vim")(
		"E opens vim in house and reloads straight away, with no Notice about the change",
		async () => {
			const vault = makeVault(NOTE)
			const house = await launchHouse(vault, ORIGINAL_SHOWN, {
				VISUAL: "",
				EDITOR: "env TERM=xterm-256color vim --clean",
			})
			await house.press("tab")
			await house.press(["shift", "e"])
			await house.waitForText(/note\.md" \d+L/, { timeout: 15_000 })
			await house.type("Go")
			await house.type("EDITED WITH E")
			await house.press("esc")
			await house.type(":wq")
			await house.press("enter")

			await house.waitForText(/EDITED WITH E/, { timeout: 15_000 })
			// The watcher also saw the save. Give it time to (wrongly) show a Notice.
			await new Promise((resolve) => setTimeout(resolve, 1_000))
			const screen = await house.text({ trimEnd: true })
			expect(screen).toContain("EDITED WITH E")
			expect(screen).not.toMatch(CHANGED)
		},
	)

	test("a deleted Reader File keeps its text and says it was deleted or moved", async () => {
		const vault = makeVault(NOTE)
		const house = await launchHouse(vault, ORIGINAL_SHOWN)
		rmSync(vault.note)

		await house.waitForText(GONE, { timeout: 15_000 })
		const screen = await screenRows(house)
		expect(screen.footer).toMatch(GONE)
		expect(screen.above).toContain(ORIGINAL)
		expect(screen.above).not.toMatch(GONE)
		expect(screen.above).not.toContain("ENOENT")
	})

	test("a renamed Reader File keeps its text and says it was deleted or moved", async () => {
		const vault = makeVault(NOTE)
		const house = await launchHouse(vault, ORIGINAL_SHOWN)
		renameSync(vault.note, join(vault.dir, "renamed.md"))

		await house.waitForText(GONE, { timeout: 15_000 })
		const screen = await screenRows(house)
		expect(screen.footer).toMatch(GONE)
		expect(screen.above).toContain(ORIGINAL)
		expect(screen.above).not.toMatch(GONE)
		expect(screen.above).not.toContain("ENOENT")
	})

	test("house asks for focus reports from a terminal that doesn't say it supports them", async () => {
		// tuistory's terminal leaves the support query (`CSI ? 1004 $ p`) unanswered, as Konsole,
		// Zellij and mosh do.
		const house = await launchHouse(makeVault(NOTE), ORIGINAL_SHOWN)
		const deadline = Date.now() + 15_000
		while (!house.getRawOutput().includes("\x1b[?1004h") && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 20))
		}
		expect(house.getRawOutput()).toContain("\x1b[?1004h")
	})

	test("a change the watcher missed shows when the terminal regains focus", async () => {
		const vault = makeVault(NOTE)
		// A hard link outside the folder house watches: writing through it changes the Reader File
		// without an event in that folder, so the watcher misses it.
		const elsewhere = mkdtempSync(join(tmpdir(), "house-pty-link-"))
		tempDirs.push(elsewhere)
		const link = join(elsewhere, "same-file.md")
		linkSync(vault.note, link)
		const house = await launchHouse(vault, ORIGINAL_SHOWN)

		writeFileSync(link, `${NOTE}\n\nWRITTEN THROUGH A LINK\n`)
		expect(readFileSync(vault.note, "utf8")).toContain("WRITTEN THROUGH A LINK")
		// Showing that something does not happen needs a wait.
		await new Promise((resolve) => setTimeout(resolve, 1_500))
		expect(await house.text({ trimEnd: true })).not.toMatch(CHANGED)

		// What a terminal sends when its window regains focus (focus reporting, mode 1004).
		house.writeRaw("\x1b[I")
		await expectKeptWithNotice(house, "WRITTEN THROUGH A LINK")
	})
})
