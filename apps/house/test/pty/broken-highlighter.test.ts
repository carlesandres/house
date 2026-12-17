/**
 * PTY check that house starts and stays usable when Tree-sitter is broken (HOU-300). The real
 * entry file runs with `OTUI_TREE_SITTER_WORKER_PATH` pointing at a worker that fails to
 * initialize, as on an install whose `tree-sitter.wasm` cannot load. House must draw the document
 * as formatted Markdown with the code block in plain text, show one error notice, keep taking
 * keys, and exit cleanly when asked.
 *
 * Off by default. Run with: `HOUSE_PTY=1 bun test test/pty/broken-highlighter.test.ts`.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { launchTerminal, type Session } from "tuistory"

const HOUSE_ENTRY = new URL("../../src/index.tsx", import.meta.url).pathname
const BROKEN_WORKER = new URL("../fixtures/broken-tree-sitter-worker.ts", import.meta.url).pathname
const RUN = process.env.HOUSE_PTY === "1"

setDefaultTimeout(30_000)

const tempDirs: string[] = []
const sessions: Session[] = []

afterAll(() => {
	for (const s of sessions) s.close()
	for (const d of tempDirs) rmSync(d, { recursive: true, force: true })
})

const DOCUMENT = [
	"# Broken Highlighter Title",
	"",
	"Some **bold words** here.",
	"",
	"```typescript",
	"const answer = 42",
	"```",
	"",
].join("\n")

describe.skipIf(!RUN)("broken Tree-sitter (PTY)", () => {
	test("house shows the document and one error notice, and keeps running", async () => {
		const dir = mkdtempSync(join(tmpdir(), "house-broken-highlighter-pty-"))
		tempDirs.push(dir)
		writeFileSync(join(dir, "broken.md"), DOCUMENT)

		const session = await launchTerminal({
			command: process.execPath,
			args: ["run", HOUSE_ENTRY, "--no-update-check", "--root", dir],
			cwd: dir,
			cols: 100,
			rows: 24,
			env: {
				...process.env,
				HOUSE_THEME: "opencode",
				HOUSE_TONE: "dark",
				OTUI_TREE_SITTER_WORKER_PATH: BROKEN_WORKER,
			},
		})
		sessions.push(session)

		// Each wait returns early if house exits, which is what the old startup check did here.
		await session.waitForText(/code highlighting unavailable/, { timeout: 15_000 })
		const screen = await session.waitForText(/const answer = 42/, { timeout: 15_000 })
		expect(session.isDead).toBe(false)
		expect(screen).toContain("Broken Highlighter Title")
		expect(screen).not.toContain("# Broken Highlighter Title")
		expect(screen).toContain("Some bold words here.")
		expect(screen).not.toContain("```")
		expect(screen.match(/code highlighting unavailable/g)).toHaveLength(1)

		// Still taking keys: the command palette opens and closes.
		await session.press(["ctrl", "p"])
		await session.waitForText(/─ Commands ─/, { timeout: 5_000 })
		await session.press(["escape"])

		await session.press(["q"])
		expect(await session.waitForExit(10_000)).toBe(true)
		expect(session.exitInfo?.exitCode).toBe(0)
	})
})
