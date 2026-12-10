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
// (`DEFAULT_FORWARDED_ENV_KEYS`, minus `TMPDIR`, and `TERM` and `COLORTERM`, which tuistory sets).
// The test removes them so the runner's own terminal can't change the result.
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
]

function makeFixture(): string {
	const dir = mkdtempSync(join(tmpdir(), "house-links-pty-"))
	tempDirs.push(dir)
	writeFileSync(join(dir, "links.md"), DOC)
	return dir
}

async function launchHouse(cwd: string, hints: Record<string, string>): Promise<Session> {
	const session = await launchTerminal({
		command: process.execPath,
		args: ["run", HOUSE_ENTRY, "--root", cwd, "links.md"],
		cols: 120,
		rows: 30,
		cwd,
		// tuistory spreads `process.env` under this, and Bun drops `undefined` values.
		env: {
			...Object.fromEntries(TERMINAL_HINTS.map((key) => [key, undefined])),
			HOUSE_THEME: "opencode",
			HOUSE_TONE: "dark",
			...hints,
		},
	})
	sessions.push(session)
	return session
}

// An OSC 8 span: `ESC ] 8 ; params ; url ST`, its text, up to the next OSC 8 (an empty url closes).
// ST is BEL or `ESC \`.
// oxlint-disable-next-line no-control-regex -- terminal escapes are what this matches
const OSC8_SPAN = /\x1b\]8;[^;]*;([^\x07\x1b]+)(?:\x07|\x1b\\)([\s\S]*?)(?=\x1b\]8;)/g

/** `[url, visible text]` for every OSC 8 span house has written, with SGR and cursor moves dropped. */
function hyperlinks(raw: string): [string, string][] {
	return [...raw.matchAll(OSC8_SPAN)].map(([, url, text]) => [url!, Bun.stripANSI(text!)])
}

describe.skipIf(!RUN)("Markdown links (PTY)", () => {
	test("a terminal with OSC 8 support gets each link kind as a hyperlink", async () => {
		const session = await launchHouse(makeFixture(), { TERM_PROGRAM: "vscode" })
		const linkedUrls = () => new Set(hyperlinks(session.getRawOutput()).map(([url]) => url))
		await session.text({
			timeout: 15_000,
			waitFor: () => Object.keys(EXPECTED).every((url) => linkedUrls().has(url)),
		})
		// The reference URL also appears as a bare URL on its definition line, so match one span.
		expect(hyperlinks(session.getRawOutput())).toEqual(
			expect.arrayContaining(Object.entries(EXPECTED)),
		)

		// With hyperlinks, OpenTUI drops the `(url)` suffix after the link text.
		const screen = await session.text({ immediate: true, trimEnd: true })
		expect(screen).toContain("Reference ref text here.")
		expect(screen).not.toContain("(https://example.com/inline)")
	})

	test("a terminal without OSC 8 support shows the link text and URL instead", async () => {
		const session = await launchHouse(makeFixture(), {})
		const screen = await session.waitForText("(https://example.com/list)", { timeout: 15_000 })

		expect(screen).toContain("heading link (https://example.com/heading)")
		expect(screen).toContain("Inline inline text (https://example.com/inline) here.")
		expect(screen).toContain("Reference ref text (https://example.com/reference) here.")
		expect(screen).toContain("Autolink https://example.com/auto here.")
		expect(screen).toContain("item with list link (https://example.com/list)")
		expect(session.getRawOutput()).not.toContain("\x1b]8;")
	})
})
