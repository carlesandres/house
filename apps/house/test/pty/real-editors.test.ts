/**
 * Proof: tuistory drives real editors (vim, nano, kakoune) in their own terminal while house runs
 * in another, on the same file.
 *
 * Skipped unless `HOUSE_PTY=1` (or `bun run test:pty`). CI runs that suite.
 */

import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { launchTerminal, type Session } from "tuistory"

const HOUSE_ENTRY = new URL("../../src/index.tsx", import.meta.url).pathname
const RUN = process.env.HOUSE_PTY === "1"

setDefaultTimeout(30_000)

const tempDirs: string[] = []
const sessions: Session[] = []

afterAll(() => {
	for (const s of sessions) s.close()
	for (const d of tempDirs) rmSync(d, { recursive: true, force: true })
})

const which = (name: string): string | null => {
	try {
		return execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim() || null
	} catch {
		return null
	}
}

const version = (cmd: string, args: string[]): string => {
	try {
		return execFileSync(cmd, args, { encoding: "utf8" }).split("\n")[0] ?? ""
	} catch (err) {
		return `failed: ${String(err)}`
	}
}

function makeVault(): { dir: string; note: string; home: string } {
	const dir = mkdtempSync(join(tmpdir(), "house-pty-real-editor-"))
	tempDirs.push(dir)
	const home = mkdtempSync(join(tmpdir(), "house-pty-home-"))
	tempDirs.push(home)
	const note = join(dir, "note.md")
	writeFileSync(note, "# Note\n\nORIGINAL LINE\n")
	return { dir, note, home }
}

async function launch(
	command: string,
	args: string[],
	cwd: string,
	home: string,
	term?: string,
): Promise<Session> {
	// tuistory sets TERM=xterm-truecolor, which ncurses (nano) has no entry for.
	const session = await launchTerminal({
		command: term ? "env" : command,
		args: term ? [`TERM=${term}`, command, ...args] : args,
		cwd,
		cols: 80,
		rows: 24,
		env: {
			...process.env,
			HOME: home,
			HOUSE_THEME: "opencode",
			HOUSE_TONE: "dark",
		},
	})
	sessions.push(session)
	return session
}

async function waitForDisk(path: string, marker: string, timeoutMs = 10_000): Promise<void> {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		try {
			if (readFileSync(path, "utf8").includes(marker)) return
		} catch {}
		await new Promise((resolve) => setTimeout(resolve, 25))
	}
	throw new Error(`${path} never contained ${marker}`)
}

describe.skipIf(!RUN)("real editors next to house (PTY proof)", () => {
	test("editors on PATH", () => {
		for (const name of ["vim", "vi", "nano", "kak", "emacs", "nvim"]) {
			const path = which(name)
			console.log(`[editors] ${name}: ${path ?? "missing"}`)
		}
		if (which("vim")) console.log(`[editors] ${version("vim", ["--version"])}`)
		if (which("nano")) console.log(`[editors] ${version("nano", ["--version"])}`)
		console.log(`[editors] CI=${process.env.CI ?? ""} uname=${version("uname", ["-a"])}`)
	})

	for (const editor of ["vim", "vim-rename", "nano", "kak"] as const) {
		test.skipIf(which(editor.replace("-rename", "")) === null)(
			`${editor} saves the open file while house runs`,
			async () => {
				const { dir, note, home } = makeVault()
				const house = await launch(process.execPath, ["run", HOUSE_ENTRY, "--root", dir], dir, home)
				await house.waitForText(/ORIGINAL LINE/, { timeout: 10_000 })
				const inodeBefore = statSync(note).ino

				const marker = `${editor.toUpperCase().replace("-", " ")} ADDED`
				if (editor === "vim" || editor === "vim-rename") {
					const extra = editor === "vim-rename" ? ["-c", "set backupskip="] : []
					const vim = await launch("vim", ["--clean", ...extra, note], dir, home, "xterm-256color")
					await vim.waitForText(/ORIGINAL LINE/, { timeout: 10_000 })
					await vim.type("Go")
					await vim.type(marker)
					await vim.press("esc")
					await vim.type(":w")
					await vim.press("enter")
				} else if (editor === "nano") {
					const nano = await launch("nano", ["--ignorercfiles", note], dir, home, "xterm-256color")
					await nano.waitForText(/ORIGINAL LINE/, { timeout: 10_000 })
					await nano.type(marker)
					await nano.press("enter")
					await nano.press(["ctrl", "o"])
					await nano.waitForText(/File Name to Write|Write to File/, { timeout: 5_000 })
					await nano.press("enter")
				} else {
					const kak = await launch(
						"kak",
						["-n", "-e", "set-option global writemethod replace", note],
						dir,
						home,
						"xterm-256color",
					)
					await kak.waitForText(/ORIGINAL LINE/, { timeout: 10_000 })
					await kak.type("geo")
					await kak.type(marker)
					await kak.press("esc")
					await kak.type(":w")
					await kak.press("enter")
				}
				await waitForDisk(note, marker)
				const inodeAfter = statSync(note).ino
				console.log(`[editors] ${editor} kept inode: ${inodeBefore === inodeAfter}`)
				await house.waitForText(new RegExp(marker), { timeout: 10_000 })
				expect(await house.text({ trimEnd: true })).toContain(marker)
			},
		)
	}
})
