/**
 * PTY check that the reader writes Markdown links as OSC 8 hyperlinks, read from the raw bytes
 * house sends to the terminal. OpenTUI emits OSC 8 only when it detects terminal support, so one
 * run names a supporting terminal (`TERM_PROGRAM=vscode`, one of OpenTUI's detected terminals)
 * and the other strips every terminal hint, where the link text must still show, followed by
 * the URL.
 *
 * Off by default. Run with: `HOUSE_PTY=1 bun test test/pty/markdown-links.test.ts`.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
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

const DOC = `# Title [heading link](https://example.com/heading)

Inline [inline text](https://example.com/inline) here.

Reference [ref text][ref1] here.

Autolink <https://example.com/auto> here.

- item with [list link](https://example.com/list)

[ref1]: https://example.com/reference
`

// URL → visible text that each link kind must carry inside its OSC 8 span.
const EXPECTED: Record<string, string> = {
	"https://example.com/heading": "heading link",
	"https://example.com/inline": "inline text",
	"https://example.com/reference": "ref text",
	"https://example.com/auto": "https://example.com/auto",
	"https://example.com/list": "list link",
}

// Environment variables OpenTUI 0.6.6 passes to its native terminal detection
// (`DEFAULT_FORWARDED_ENV_KEYS`, minus `TMPDIR`), plus a few emulator markers. The test sets
// `TERM` itself and removes the rest, so the runner's own terminal can't change the result.
const TERMINAL_HINTS = [
	"SSH_CONNECTION",
	"SSH_CLIENT",
	"SSH_TTY",
	"MOSH_CONNECTION",
	"TMUX",
	"ZELLIJ",
	"ZELLIJ_SESSION_NAME",
	"ZELLIJ_PANE_ID",
	"OPENTUI_GRAPHICS",
	"OPENTUI_IMAGE_PROTOCOL",
	"TERM_PROGRAM",
	"TERM_PROGRAM_VERSION",
	"TERM_FEATURES",
	"VTE_VERSION",
	"FORCE_HYPERLINK",
	"ALACRITTY_SOCKET",
	"ALACRITTY_LOG",
	"COLORTERM",
	"TERMUX_VERSION",
	"VHS_RECORD",
	"OPENTUI_FORCE_WCWIDTH",
	"OPENTUI_FORCE_UNICODE",
	"OPENTUI_FORCE_NOZWJ",
	"OPENTUI_FORCE_EXPLICIT_WIDTH",
	"OPENTUI_NOTIFICATION_PROTOCOL",
	"OPENTUI_NOTIFICATIONS",
	"WT_SESSION",
	"STY",
	"WSL_DISTRO_NAME",
	"WSL_INTEROP",
	"KITTY_WINDOW_ID",
	"KITTY_PID",
	"WEZTERM_EXECUTABLE",
	"GHOSTTY_RESOURCES_DIR",
	"KONSOLE_VERSION",
]

function makeFixture(): string {
	const dir = mkdtempSync(join(tmpdir(), "house-links-pty-"))
	tempDirs.push(dir)
	writeFileSync(join(dir, "links.md"), DOC)
	return dir
}

async function launchHouse(cwd: string, hints: Record<string, string>): Promise<Session> {
	// tuistory spreads `process.env` under the launch env, so it cannot remove a variable. Start
	// house through `env -u` instead, and set the hints for this run after the removals.
	const unset = TERMINAL_HINTS.flatMap((key) => ["-u", key])
	const set = Object.entries(hints).map(([key, value]) => `${key}=${value}`)
	const session = await launchTerminal({
		command: "env",
		args: [...unset, ...set, process.execPath, "run", HOUSE_ENTRY, "--root", cwd, "links.md"],
		cols: 120,
		rows: 30,
		cwd,
		env: { TERM: "xterm-256color", HOUSE_THEME: "opencode", HOUSE_TONE: "dark" },
	})
	sessions.push(session)
	return session
}

const OSC8 = "\x1b]8;"
const BEL = "\x07"
const ST = "\x1b\\"

/** Visible text of every OSC 8 span in `raw`, grouped by URL, with SGR and cursor moves dropped. */
function hyperlinkSpans(raw: string): Map<string, string[]> {
	const spans = new Map<string, string[]>()
	let open: { url: string; start: number } | null = null
	// OSC 8 is `ESC ] 8 ; params ; url ST`, where ST is BEL or `ESC \`, and an empty url closes.
	let index = raw.indexOf(OSC8)
	while (index !== -1) {
		const bel = raw.indexOf(BEL, index)
		const st = raw.indexOf(ST, index)
		const end = bel === -1 ? st : st === -1 ? bel : Math.min(bel, st)
		if (end === -1) break
		if (open) {
			const text = Bun.stripANSI(raw.slice(open.start, index))
			spans.set(open.url, [...(spans.get(open.url) ?? []), text])
			open = null
		}
		const body = raw.slice(index + OSC8.length, end)
		const url = body.slice(body.indexOf(";") + 1)
		const next = end + (end === bel ? BEL.length : ST.length)
		if (url) open = { url, start: next }
		index = raw.indexOf(OSC8, next)
	}
	return spans
}

async function waitFor<T>(
	read: () => T | Promise<T>,
	done: (value: T) => boolean,
	timeoutMs = 15_000,
): Promise<T> {
	const deadline = Date.now() + timeoutMs
	let value = await read()
	while (!done(value) && Date.now() < deadline) {
		await new Promise<void>((resolve) => setTimeout(resolve, 100))
		value = await read()
	}
	return value
}

describe.skipIf(!RUN)("Markdown links (PTY)", () => {
	test("a terminal with OSC 8 support gets each link kind as a hyperlink", async () => {
		const session = await launchHouse(makeFixture(), { TERM_PROGRAM: "vscode" })
		// One polling wait, shorter than the test timeout, so a failure shows the diff below.
		const spans = await waitFor(
			() => hyperlinkSpans(session.getRawOutput()),
			(found) => Object.keys(EXPECTED).every((url) => found.has(url)),
		)
		// The reference URL also appears as a bare URL on its definition line, so match one span.
		for (const [url, text] of Object.entries(EXPECTED)) {
			expect({ url, spans: spans.get(url) ?? [] }).toEqual({
				url,
				spans: expect.arrayContaining([text]),
			})
		}

		// With hyperlinks, OpenTUI drops the `(url)` suffix after the link text.
		const screen = await session.text({ immediate: true, trimEnd: true })
		expect(screen).toContain("Reference ref text here.")
		expect(screen).not.toContain("(https://example.com/inline)")
	})

	test("a terminal without OSC 8 support shows the link text and URL instead", async () => {
		const session = await launchHouse(makeFixture(), {})
		const screen = await waitFor(
			() => session.text({ immediate: true, trimEnd: true }),
			(text) => text.includes("(https://example.com/list)"),
		)

		expect(screen).toContain("heading link (https://example.com/heading)")
		expect(screen).toContain("Inline inline text (https://example.com/inline) here.")
		expect(screen).toContain("Reference ref text (https://example.com/reference) here.")
		expect(screen).toContain("Autolink https://example.com/auto here.")
		expect(screen).toContain("item with list link (https://example.com/list)")
		expect(session.getRawOutput()).not.toContain("\x1b]8;")
	})
})
