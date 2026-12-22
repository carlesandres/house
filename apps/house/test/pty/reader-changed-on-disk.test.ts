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

import { execFileSync } from "node:child_process"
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

/** Run `body` only when `editor` is installed. CI has every editor these tests use. */
const withEditor = (editor: string) => {
	if (onPath(editor) || IN_CI) return test
	console.warn(`[reader-changed-on-disk] ${editor} is not installed: skipping its tests`)
	return test.skip
}

const ORIGINAL = "ORIGINAL LINE"
const CHANGED = /note\.md changed on disk/
const GONE = /note\.md was deleted or moved/

function makeVault(): { dir: string; note: string; home: string } {
	const dir = mkdtempSync(join(tmpdir(), "house-pty-disk-"))
	const home = mkdtempSync(join(tmpdir(), "house-pty-home-"))
	tempDirs.push(dir, home)
	const note = join(dir, "note.md")
	writeFileSync(note, `# Note\n\n${ORIGINAL}\n`)
	writeFileSync(join(dir, "other.md"), "# Other\n\nOTHER FILE\n")
	return { dir, note, home }
}

async function launch(opts: {
	command: string
	args: string[]
	cwd: string
	home: string
	env?: Record<string, string>
	cols?: number
}): Promise<Session> {
	const session = await launchTerminal({
		command: opts.command,
		args: opts.args,
		cwd: opts.cwd,
		cols: opts.cols ?? 100,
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

/** House, open on `note.md`, with `ORIGINAL LINE` on screen. */
async function launchHouse(
	vault: { dir: string; home: string },
	env: Record<string, string> = {},
): Promise<Session> {
	const house = await launch({
		command: process.execPath,
		args: ["run", HOUSE_ENTRY, "--root", vault.dir],
		cwd: vault.dir,
		home: vault.home,
		// Tree order lists note.md first, so it is the Reader File.
		env: { HOUSE_ORDER: "tree", ...env },
	})
	await house.waitForText(new RegExp(ORIGINAL), { timeout: 15_000 })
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
): Promise<Session> {
	const editor = await launch({
		command: "env",
		args: ["TERM=xterm-256color", command, ...args],
		cwd: vault.dir,
		home: vault.home,
	})
	await editor.waitForText(new RegExp(ORIGINAL), { timeout: 15_000 })
	return editor
}

async function waitForFile(path: string, marker: string, timeoutMs = 15_000): Promise<void> {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		try {
			if (readFileSync(path, "utf8").includes(marker)) return
		} catch {}
		await new Promise((resolve) => setTimeout(resolve, 20))
	}
	throw new Error(`${path} never contained ${marker}`)
}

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
				const vault = makeVault()
				const house = await launchHouse(vault)
				const before = (await screenRows(house)).above
				const inodeBefore = statSync(vault.note).ino
				const editor = await launchEditor(editorCase.command, editorCase.args(vault.note), vault)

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
		const vault = makeVault()
		const house = await launchHouse(vault)
		const before = (await screenRows(house)).above
		const inodeBefore = statSync(vault.note).ino

		const marker = "ADDED BY A RENAME"
		const temporary = join(vault.dir, ".note.md.save-tmp")
		writeFileSync(temporary, `# Note\n\n${ORIGINAL}\n${marker}\n`)
		renameSync(temporary, vault.note)
		expect(readFileSync(vault.note, "utf8")).toContain(marker)
		expect(statSync(vault.note).ino).not.toBe(inodeBefore)

		await expectKeptWithNotice(house, marker, before)
		await expectOpenAgainLoads(house, marker)
	})

	withEditor("vim")("rapid saves in vim draw the Notice once", async () => {
		const vault = makeVault()
		const house = await launchHouse(vault)
		const vim = await launchEditor("vim", ["--clean", "-c", "set backupskip=", vault.note], vault)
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
			const vault = makeVault()
			const house = await launchHouse(vault, {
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
		const vault = makeVault()
		const house = await launchHouse(vault)
		rmSync(vault.note)

		await house.waitForText(GONE, { timeout: 15_000 })
		const screen = await screenRows(house)
		expect(screen.footer).toMatch(GONE)
		expect(screen.above).toContain(ORIGINAL)
		expect(screen.above).not.toMatch(GONE)
		expect(screen.above).not.toContain("ENOENT")
	})

	test("a renamed Reader File keeps its text and says it was deleted or moved", async () => {
		const vault = makeVault()
		const house = await launchHouse(vault)
		renameSync(vault.note, join(vault.dir, "renamed.md"))

		await house.waitForText(GONE, { timeout: 15_000 })
		const screen = await screenRows(house)
		expect(screen.footer).toMatch(GONE)
		expect(screen.above).toContain(ORIGINAL)
		expect(screen.above).not.toMatch(GONE)
		expect(screen.above).not.toContain("ENOENT")
	})

	test("a change the watcher missed shows when the terminal regains focus", async () => {
		const vault = makeVault()
		// A hard link outside the folder house watches: writing through it changes the Reader File
		// without an event in that folder, so the watcher misses it.
		const elsewhere = mkdtempSync(join(tmpdir(), "house-pty-link-"))
		tempDirs.push(elsewhere)
		const link = join(elsewhere, "same-file.md")
		linkSync(vault.note, link)
		const house = await launchHouse(vault)

		writeFileSync(link, `# Note\n\n${ORIGINAL}\n\nWRITTEN THROUGH A LINK\n`)
		expect(readFileSync(vault.note, "utf8")).toContain("WRITTEN THROUGH A LINK")
		// Showing that something does not happen needs a wait.
		await new Promise((resolve) => setTimeout(resolve, 1_500))
		expect(await house.text({ trimEnd: true })).not.toMatch(CHANGED)

		// What a terminal sends when its window regains focus (focus reporting, mode 1004).
		house.writeRaw("\x1b[I")
		await expectKeptWithNotice(house, "WRITTEN THROUGH A LINK")
	})
})
