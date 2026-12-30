/**
 * What the PTY tests with real editors share: a vault in a temporary folder, house and an editor
 * each in its own terminal, and waits that poll. Each test file calls `afterEach(cleanUp)`.
 */

import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "bun:test"
import { launchTerminal, type Session } from "tuistory"

const HOUSE_ENTRY = new URL("../../src/index.tsx", import.meta.url).pathname
const IN_CI = (process.env.CI ?? "") !== ""

export const tempDirs: string[] = []
const sessions: Session[] = []

/** Close every session and remove every temporary folder the last test made. */
export const cleanUp = (): void => {
	for (const session of sessions.splice(0)) session.close()
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
}

const onPath = (name: string): boolean => {
	try {
		execFileSync("sh", ["-c", `command -v "$0"`, name], { stdio: "ignore" })
		return true
	} catch {
		return false
	}
}

/** Run the test only when `editor` is installed. CI has every editor these tests use. */
export const withEditor = (editor: string) => {
	if (onPath(editor) || IN_CI) return test
	console.warn(`[pty] ${editor} is not installed: skipping its tests`)
	return test.skip
}

/** A folder with `note.md` holding `text`, and `other.md`, plus an empty HOME. */
export function makeVault(text: string): { dir: string; note: string; home: string } {
	const dir = mkdtempSync(join(tmpdir(), "house-pty-vault-"))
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
			...opts.env,
		},
	})
	sessions.push(session)
	return session
}

/** House, open on `note.md`, once `firstText` is on screen. */
export async function launchHouse(
	vault: { dir: string; home: string },
	firstText: RegExp,
	env: Record<string, string> = {},
): Promise<Session> {
	const house = await launch({
		command: process.execPath,
		// Tree order lists note.md first, so it is the Reader File.
		args: [
			"run",
			HOUSE_ENTRY,
			"--theme",
			"opencode",
			"--tone",
			"dark",
			"--order",
			"tree",
			"open",
			vault.dir,
		],
		cwd: vault.dir,
		home: vault.home,
		env,
	})
	await house.waitForText(firstText, { timeout: 15_000 })
	return house
}

/**
 * An editor in its own terminal, once `firstText` is on screen. tuistory sets TERM=xterm-truecolor,
 * which ncurses (nano) has no entry for, so the editor gets a TERM every terminfo knows.
 */
export async function launchEditor(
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

export async function waitForFile(path: string, marker: string, timeoutMs = 15_000): Promise<void> {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		try {
			if (readFileSync(path, "utf8").includes(marker)) return
		} catch {}
		await new Promise((resolve) => setTimeout(resolve, 20))
	}
	throw new Error(`${path} never contained ${marker}`)
}
