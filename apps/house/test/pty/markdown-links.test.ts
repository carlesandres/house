/**
 * PTY check that the reader writes Markdown links as OSC 8 hyperlinks, read from the raw bytes
 * house sends to the terminal. OpenTUI emits OSC 8 only when it detects terminal support, so one
 * run names a supporting terminal (`TERM_PROGRAM=vscode`, one of OpenTUI's detected terminals)
 * and the other strips every terminal hint, where the link text must still show, followed by
 * the URL.
 *
 * The links come from `test/fixtures/sample.md`, the file people open in house to check the
 * reader by hand, so the manual and automated checks look at the same links.
 *
 * Off by default. Run with: `HOUSE_PTY=1 bun test test/pty/markdown-links.test.ts`.
 */

import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { launchTerminal, type Session } from "tuistory"

const HOUSE_ENTRY = new URL("../../src/index.tsx", import.meta.url).pathname
const FIXTURES = new URL("../fixtures/", import.meta.url).pathname
const RUN = process.env.HOUSE_PTY === "1"

setDefaultTimeout(30_000)

const sessions: Session[] = []

afterAll(() => {
	for (const s of sessions) s.close()
})

// URL → visible text that each link kind in sample.md's Links section must carry inside its
// OSC 8 span.
const EXPECTED: Record<string, string> = {
	"https://example.com/inline": "inline text",
	"https://example.com/reference": "ref text",
	"https://example.com/collapsed": "collapsed ref",
	"https://example.com/shortcut": "shortcut ref",
	"https://example.com/auto": "https://example.com/auto",
	"https://example.com/bare": "https://example.com/bare",
	"https://example.com/heading": "heading link",
	"https://example.com/list": "list link",
	"https://example.com/table": "table link",
	"https://example.com/quote": "quote link",
}

// Environment variables OpenTUI 0.9.17 passes to its native terminal detection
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
	"KONSOLE_VERSION",
	"XTERM_VERSION",
	"OPENTUI_FORCE_TRUECOLOR",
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

async function launchHouse(hints: Record<string, string>): Promise<Session> {
	const session = await launchTerminal({
		command: process.execPath,
		args: ["run", HOUSE_ENTRY, "--root", FIXTURES, "--filter", "sample.md"],
		cols: 120,
		// House only writes the rows on screen. sample.md's Links section comes first and ends
		// before row 80, so this shows all of it without scrolling.
		rows: 100,
		cwd: FIXTURES,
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
		const session = await launchHouse({ TERM_PROGRAM: "vscode" })
		const linked = () => hyperlinks(session.getRawOutput())
		await session.text({
			timeout: 15_000,
			waitFor: () =>
				Object.entries(EXPECTED).every(([url, text]) =>
					linked().some(([u, t]) => u === url && t === text),
				),
		})
		// Some URLs get more than one span (the reference URL is also a bare URL on its definition
		// line), so check each expected span is among them.
		expect(linked()).toEqual(expect.arrayContaining(Object.entries(EXPECTED)))

		// With hyperlinks, OpenTUI drops the `(url)` suffix after the link text.
		const screen = await session.text({ immediate: true, trimEnd: true })
		expect(screen).toContain("Reference ref text here.")
		expect(screen).not.toContain("(https://example.com/inline)")
	})

	test("a terminal without OSC 8 support shows the link text and URL instead", async () => {
		const session = await launchHouse({})
		const screen = await session.waitForText("(https://example.com/quote)", { timeout: 15_000 })

		expect(screen).toContain("Inline inline text (https://example.com/inline) here.")
		expect(screen).toContain("Reference ref text (https://example.com/reference) here.")
		expect(screen).toContain("Collapsed collapsed ref (https://example.com/collapsed) here.")
		expect(screen).toContain("Shortcut shortcut ref (https://example.com/shortcut) here.")
		expect(screen).toContain("Autolink https://example.com/auto here.")
		expect(screen).toContain("Bare https://example.com/bare here.")
		expect(screen).toContain("Title heading link (https://example.com/heading)")
		expect(screen).toContain("item with list link (https://example.com/list)")
		expect(screen).toContain("table link (https://example.com/table)")
		expect(screen).toContain("quoted quote link (https://example.com/quote)")
		expect(session.getRawOutput()).not.toContain("\x1b]8;")
	})
})
