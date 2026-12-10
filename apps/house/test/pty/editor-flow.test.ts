/**
 * PTY-backed regression: pressing `E` suspends opentui, hands the TTY
 * to `$EDITOR`, and on exit re-reads the file so the reader reflects
 * the edit. A fake `$EDITOR` script does the mutation deterministically
 * (no real editor in CI) and also exercises the POSIX shell-split path
 * since the env value contains arguments (`bun <script>`).
 *
 * With `$VISUAL` and `$EDITOR` unset, House falls back to the first of
 * `vim` → `nano` → `vi` on `PATH`. Those cases point `PATH` at a temp dir
 * holding only the fake editors we want House to find, so the result
 * doesn't depend on what the machine has installed.
 *
 * Off by default. Run with: `HOUSE_PTY=1 bun test test/pty/`.
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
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

/** Build a fixture dir with one markdown file plus a fake-editor script
 *  that appends a known marker to its target and exits. The script is a
 *  Bun runnable; we invoke it via `bun <script>` from $EDITOR so the
 *  resolver's shell-split is exercised end-to-end. */
function makeFixture(): { vault: string; editorCmd: string; targetMarker: string } {
	const dir = mkdtempSync(join(tmpdir(), "house-pty-edit-"))
	tempDirs.push(dir)
	mkdirSync(dir, { recursive: true })

	const targetMarker = "EDITED-BY-FAKE-99"
	writeFileSync(join(dir, "note.md"), "# original\n\nbefore edit\n")

	const script = join(dir, "fake-editor.ts")
	writeFileSync(
		script,
		`#!/usr/bin/env bun
const path = Bun.argv[2]
if (!path) { console.error("no path arg"); process.exit(2) }
const prev = await Bun.file(path).text()
await Bun.write(path, prev + "\\n## ${targetMarker}\\n")
`,
	)
	chmodSync(script, 0o755)

	const editorCmd = `${process.execPath} ${script}`
	return { vault: dir, editorCmd, targetMarker }
}

/** A `PATH` dir holding fake editors under the given names. Each one runs
 *  the fixture's fake-editor script on its file argument, or, with
 *  `exitCode`, exits with that code without touching the file. */
function makeFakeBin(
	vault: string,
	names: readonly string[],
	opts: { readonly exitCode?: number } = {},
): string {
	const bin = join(vault, "bin")
	mkdirSync(bin, { recursive: true })
	for (const name of names) {
		const shim = join(bin, name)
		const body =
			opts.exitCode === undefined
				? `exec "${process.execPath}" "${join(vault, "fake-editor.ts")}" "$@"`
				: `exit ${opts.exitCode}`
		writeFileSync(shim, `#!/bin/sh\n${body}\n`)
		chmodSync(shim, 0o755)
	}
	return bin
}

async function launchHouse(
	cwd: string,
	editorEnv: { readonly EDITOR: string; readonly PATH?: string },
): Promise<Session> {
	const session = await launchTerminal({
		command: process.execPath,
		args: ["run", HOUSE_ENTRY, "--root", cwd],
		cols: 80,
		rows: 24,
		env: {
			...process.env,
			HOUSE_THEME: "opencode",
			HOUSE_TONE: "dark",
			VISUAL: "",
			...editorEnv,
		},
	})
	sessions.push(session)
	return session
}

/** Wait for discovery, focus the reader, and press `E`. */
async function pressEditOnNote(session: Session): Promise<void> {
	await session.waitForText(/note\.md/, { timeout: 5_000 })
	await session.waitIdle({ timeout: 500 }).catch(() => {})
	await session.press("tab")
	await session.waitIdle({ timeout: 500 }).catch(() => {})
	await session.press(["shift", "e"])
}

describe.skipIf(!RUN)("`E` suspends, edits, resumes, reloads (PTY)", () => {
	test("the reader reflects an edit made by the fake $EDITOR", async () => {
		const { vault, editorCmd, targetMarker } = makeFixture()
		const session = await launchHouse(vault, { EDITOR: editorCmd })

		// Wait for house to come up and discovery to settle so `note.md` is
		// the selected (single) file.
		await session.waitForText(/note\.md/, { timeout: 5_000 })
		await session.waitIdle({ timeout: 500 }).catch(() => {})

		// Focus the reader so the user is looking at the rendered markdown,
		// then press `E`. The fake editor runs synchronously and exits;
		// on resume the reader should re-read and surface the marker.
		await session.press("tab")
		await session.waitIdle({ timeout: 500 }).catch(() => {})
		await session.press(["shift", "e"])

		// Wait specifically for the marker to appear in the rendered
		// content — proves both the editor ran *and* the post-edit reload
		// fired.
		await session.waitForText(new RegExp(targetMarker), { timeout: 5_000 })

		const frame = await session.text({ trimEnd: true })
		expect(frame).toContain(targetMarker)
	})

	test("a $EDITOR program that doesn't exist is named in an Error Notice", async () => {
		const { vault } = makeFixture()
		const session = await launchHouse(vault, { EDITOR: "house-pty-no-such-editor" })

		await pressEditOnNote(session)

		await session.waitForText(/\$EDITOR "house-pty-no-such-editor" not found/, {
			timeout: 5_000,
		})
		const frame = await session.text({ trimEnd: true })
		expect(frame).toContain("before edit")
	})
})

describe.skipIf(!RUN)("`E` with $VISUAL and $EDITOR unset (PTY)", () => {
	test("opens the first fallback editor on PATH and names it in the footer", async () => {
		const { vault, targetMarker } = makeFixture()
		// No `vim`, so House should skip to `nano` (and not reach `vi`).
		const bin = makeFakeBin(vault, ["nano", "vi"])
		const session = await launchHouse(vault, { EDITOR: "", PATH: bin })

		await pressEditOnNote(session)

		// The Success Notice clears itself after 2 s, so wait for it first
		// (waitForText polls every few ms); the reload follows it.
		await session.waitForText(/opened in nano · set \$EDITOR to choose your editor/, {
			timeout: 5_000,
		})
		await session.waitForText(new RegExp(targetMarker), { timeout: 5_000 })
	})

	test("shows an Error Notice when no fallback editor is installed", async () => {
		const { vault } = makeFixture()
		const bin = makeFakeBin(vault, [])
		const session = await launchHouse(vault, { EDITOR: "", PATH: bin })

		await pressEditOnNote(session)

		await session.waitForText(/no editor found · set \$EDITOR or install vim or nano/, {
			timeout: 5_000,
		})
		const frame = await session.text({ trimEnd: true })
		expect(frame).toContain("before edit")
	})

	test("a fallback editor that exits non-zero is named as the fallback", async () => {
		const { vault } = makeFixture()
		const bin = makeFakeBin(vault, ["vim"], { exitCode: 1 })
		const session = await launchHouse(vault, { EDITOR: "", PATH: bin })

		await pressEditOnNote(session)

		await session.waitForText(/vim \(fallback\) exited 1/, { timeout: 5_000 })
		const frame = await session.text({ trimEnd: true })
		expect(frame).toContain("before edit")
		expect(frame).not.toContain("set $EDITOR to choose your editor")
	})
})
