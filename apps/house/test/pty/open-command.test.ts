/**
 * PTY-backed checks of the real terminal interface (DESIGN.md §7.4). `house open <file>` shows that
 * file on its own, in single-file mode, wherever it is. `house open <file> --sidebar` shows exactly
 * that file in the reader, even when another file matches its name, with every file of the
 * discovery root still in the sidebar, and warns when the sidebar must list more to show it.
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
	mkdirSync(join(dir, "project", "node_modules", "pkg"), { recursive: true })
	writeFileSync(join(dir, "project", "node_modules", "pkg", "README.md"), "# Package readme\n")
	writeFileSync(join(dir, "project", ".hidden.md"), "# Hidden notes\n")
	writeFileSync(join(dir, "project", ".gitignore"), "drafts/\n")
	mkdirSync(join(dir, "project", "drafts"))
	writeFileSync(join(dir, "project", "drafts", "draft.md"), "# Draft\n")
	writeFileSync(join(dir, "project", "drafts", "other-draft.md"), "# Other draft\n")
	Bun.spawnSync(["git", "-C", join(dir, "project"), "init", "-q"])
	return dir
}

async function launchHouse(cwd: string, args: readonly string[]): Promise<Session> {
	// Keep the sidebar after Open file. With a file and no `--sidebar`, the flag is an error.
	const sidebar = args.includes("--sidebar") ? ["--no-auto-hide-sidebar"] : []
	const session = await launchTerminal({
		command: process.execPath,
		args: ["run", HOUSE_ENTRY, "--theme", "opencode", "--tone", "dark", ...sidebar, ...args],
		cols: 100,
		rows: 24,
		cwd,
		env: {
			...process.env,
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

describe.skipIf(!RUN)("house open <file> (PTY): single-file mode", () => {
	test("shows only the file, whatever the config file says", async () => {
		const dir = makeFixture()
		const project = join(dir, "project")
		mkdirSync(join(project, ".config-test", "house"), { recursive: true })
		writeFileSync(
			join(project, ".config-test", "house", "config.toml"),
			'order = "tree"\nautoHideSidebar = true\nfocus = "filter"\nshow = ["hidden"]\n',
		)
		const session = await launchHouse(project, ["open", "docs/readme.md"])
		const text = await waitForSnapshot(session, (t) => t.includes("Docs readme"))
		expect(text).toContain("Docs readme")
		// The header names the file.
		expect(text).toContain("house · readme.md")
		for (const other of ["intro.md", "Root readme", "filter", "┬"])
			expect(text).not.toContain(other)
	})

	for (const [name, file, shown] of [
		["in node_modules", "node_modules/pkg/README.md", "Package readme"],
		["hidden", ".hidden.md", "Hidden notes"],
		["ignored by git", "drafts/draft.md", "Draft"],
	]) {
		test(`opens a file that is ${name}`, async () => {
			const dir = makeFixture()
			const session = await launchHouse(join(dir, "project"), ["open", file!])
			const text = await waitForSnapshot(session, (t) => t.includes(shown!))
			expect(text).toContain(shown!)
			expect(text).not.toContain("intro.md")
		})
	}

	for (const save of [
		{ name: "saved in place", write: (path: string, text: string) => writeFileSync(path, text) },
		{
			name: "saved by renaming a new file over it",
			write: (path: string, text: string) => {
				writeFileSync(`${path}.tmp`, text)
				renameSync(`${path}.tmp`, path)
			},
		},
	]) {
		test(`the file changes on disk, ${save.name}: a Notice, then r loads it`, async () => {
			const dir = makeFixture()
			const session = await launchHouse(join(dir, "project"), ["open", "docs/readme.md"])
			await session.waitForText(/Docs readme/, { timeout: 15_000 })
			const marker = "CHANGED OUTSIDE HOUSE"
			save.write(join(dir, "project", "docs", "readme.md"), `# Docs readme\n\n${marker}\n`)
			await session.waitForText(/readme\.md changed on disk/, { timeout: 15_000 })
			expect(await session.text({ trimEnd: true })).not.toContain(marker)
			await session.press("r")
			await session.waitForText(new RegExp(marker), { timeout: 15_000 })
		})
	}
})

describe.skipIf(!RUN)("house open <file> --sidebar (PTY): folder mode", () => {
	test("warns once over a git-ignored file, and lists other ignored files", async () => {
		const dir = makeFixture()
		const session = await launchHouse(join(dir, "project"), [
			"open",
			"drafts/draft.md",
			"--sidebar",
		])
		const text = await waitForSnapshot(
			session,
			(t) => t.includes("More files in the sidebar") && t.includes("other-draft.md"),
		)
		expect(text).toContain("It is ignored by git.")
		expect(text).toContain("intro.md")
		await session.press("enter")
		const closed = await waitForSnapshot(session, (t) => !t.includes("More files in the sidebar"))
		expect(closed).not.toContain("More files in the sidebar")
		expect(closed).toContain("other-draft.md")
	})

	test("no warning when --show on the command line already lists that kind", async () => {
		const dir = makeFixture()
		const session = await launchHouse(join(dir, "project"), [
			"open",
			"drafts/draft.md",
			"--sidebar",
			"--show",
			"gitignored",
		])
		const text = await waitForSnapshot(session, (t) => t.includes("other-draft.md"))
		expect(text).not.toContain("More files in the sidebar")
	})

	test("shows exactly the named file, with the whole root still listed", async () => {
		const dir = makeFixture()
		const session = await launchHouse(join(dir, "project"), ["open", "docs/readme.md", "--sidebar"])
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
		const session = await launchHouse(join(dir, "project"), [
			"open",
			"../elsewhere/notes.md",
			"--sidebar",
		])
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
			args: ["open", "docs/readme.md", "--sidebar"],
			file: "project/docs/readme.md",
			shown: "Docs readme",
			notice: "docs/readme.md changed on disk",
			save: (path: string, text: string) => writeFileSync(path, text),
		},
		{
			name: "outside it, saved by renaming it away and writing a new file",
			args: ["open", "../elsewhere/notes.md", "--sidebar"],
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
