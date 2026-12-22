/**
 * PTY-backed check that `house open <file>` starts the real terminal interface with exactly that
 * file in the reader, even when another file matches its name, and with every file of the
 * discovery root still in the sidebar (DESIGN.md §7.4).
 *
 * Skipped unless `HOUSE_PTY=1` (or `bun run test:pty`). CI runs that suite.
 */

import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { launchTerminal, type Session } from "tuistory"

const HOUSE_ENTRY = new URL("../../src/index.tsx", import.meta.url).pathname
const RUN = process.env.HOUSE_PTY === "1"

setDefaultTimeout(20_000)

const tempDirs: string[] = []
const sessions: Session[] = []

afterAll(() => {
	for (const s of sessions) s.close()
	for (const d of tempDirs) rmSync(d, { recursive: true, force: true })
})

function makeFixture(): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "house-pty-open-")))
	tempDirs.push(dir)
	for (const folder of ["project/docs", "elsewhere"])
		mkdirSync(join(dir, folder), { recursive: true })
	writeFileSync(join(dir, "project", "readme.md"), "# Root readme\n")
	writeFileSync(join(dir, "project", "docs", "readme.md"), "# Docs readme\n")
	writeFileSync(join(dir, "project", "intro.md"), "# Intro\n")
	writeFileSync(join(dir, "elsewhere", "notes.md"), "# Elsewhere notes\n")
	writeFileSync(join(dir, "elsewhere", "todo.md"), "# Todo\n")
	return dir
}

async function launchHouse(cwd: string, args: readonly string[]): Promise<Session> {
	const session = await launchTerminal({
		command: process.execPath,
		args: ["run", HOUSE_ENTRY, ...args],
		cols: 100,
		rows: 24,
		cwd,
		env: {
			...process.env,
			HOUSE_THEME: "opencode",
			HOUSE_TONE: "dark",
			HOUSE_AUTO_HIDE_SIDEBAR: "false",
			NO_UPDATE_NOTIFIER: "1",
			XDG_CONFIG_HOME: join(cwd, ".config-test"),
		},
	})
	sessions.push(session)
	return session
}

async function waitForSnapshot(
	session: Session,
	predicate: (text: string) => boolean,
	timeoutMs = 8_000,
): Promise<string> {
	const deadline = Date.now() + timeoutMs
	let text = ""
	while (Date.now() < deadline) {
		text = await session.text({ immediate: true, trimEnd: true })
		if (predicate(text)) return text
		await new Promise<void>((resolve) => setTimeout(resolve, 50))
	}
	return text
}

describe.skipIf(!RUN)("house open (PTY)", () => {
	test("shows exactly the named file, with the whole root still listed", async () => {
		const dir = makeFixture()
		const session = await launchHouse(join(dir, "project"), ["open", "docs/readme.md"])
		const text = await waitForSnapshot(
			session,
			(t) => t.includes("Docs readme") && t.includes("intro.md") && t.includes("docs/readme.md"),
		)
		expect(text).toContain("Docs readme")
		expect(text).not.toContain("Root readme")
		expect(text).toContain("intro.md")
	})

	test("browses the file's own folder when it is outside the discovery root", async () => {
		const dir = makeFixture()
		const session = await launchHouse(join(dir, "project"), ["open", "../elsewhere/notes.md"])
		const text = await waitForSnapshot(
			session,
			(t) => t.includes("Elsewhere notes") && t.includes("todo.md"),
		)
		expect(text).toContain("Elsewhere notes")
		expect(text).toContain("todo.md")
		expect(text).not.toContain("intro.md")
	})

	// The opened file is the Reader File, as any selected file is (DESIGN.md §7.7): a change made
	// outside house keeps the reader's text and shows a Notice, and opening it again loads the change.
	const changes = [
		{
			name: "inside the discovery root, saved in place",
			args: ["open", "docs/readme.md"],
			file: "project/docs/readme.md",
			shown: "Docs readme",
			notice: "docs/readme.md changed on disk",
			save: (path: string, text: string) => writeFileSync(path, text),
		},
		{
			name: "outside it, saved by renaming it away and writing a new file",
			args: ["open", "../elsewhere/notes.md"],
			file: "elsewhere/notes.md",
			shown: "Elsewhere notes",
			notice: "notes.md changed on disk",
			save: (path: string, text: string) => {
				renameSync(path, `${path}~`)
				writeFileSync(path, text)
			},
		},
	]
	for (const change of changes) {
		test(`the opened file changes on disk, ${change.name}`, async () => {
			const dir = makeFixture()
			const session = await launchHouse(join(dir, "project"), change.args)
			await session.waitForText(new RegExp(change.shown), { timeout: 15_000 })

			const marker = "CHANGED OUTSIDE HOUSE"
			change.save(join(dir, change.file), `# ${change.shown}\n\n${marker}\n`)
			await session.waitForText(/changed on disk/, { timeout: 15_000 })
			// The Notice is in the footer, the last row; the reader above it keeps its text.
			const rows = (await session.text({ trimEnd: true })).replace(/\n+$/, "").split("\n")
			expect(rows.at(-1)).toContain(change.notice)
			const above = rows.slice(0, -1).join("\n")
			expect(above).toContain(change.shown)
			expect(above).not.toContain(marker)

			// Open it again from the sidebar: the reader loads the new text and the Notice goes.
			await session.press("enter")
			await session.waitForText(new RegExp(marker), { timeout: 15_000 })
			expect(await session.text({ trimEnd: true })).not.toContain("changed on disk")
		})
	}
})
