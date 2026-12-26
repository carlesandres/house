/**
 * PTY test for HOU-311: a mouse drag over the reader in a real terminal sends the selected text to
 * the terminal as OSC 52. SSH_TTY makes OpenTUI treat the session as remote, so house never writes
 * to the clipboard of the machine running the test.
 *
 * Skipped unless `HOUSE_PTY=1` (or `bun run test:pty`). CI runs that suite.
 */

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { cleanUp, launchHouse, makeVault } from "./helpers.ts"

const RUN = process.env.HOUSE_PTY === "1"

setDefaultTimeout(60_000)

afterEach(cleanUp)

describe.skipIf(!RUN)("copy selected text (PTY)", () => {
	test("a drag in the reader sends the selected text to the terminal", async () => {
		const vault = makeVault("# Note\n\nAlpha bravo charlie.")
		const house = await launchHouse(vault, /Alpha bravo/, { SSH_TTY: "/dev/pts/0" })
		const rows = house.getTerminalData().lines.map((line) => line.spans.map((s) => s.text).join(""))
		const y = rows.findIndex((row) => row.includes("Alpha"))
		const x = rows[y]!.indexOf("Alpha")
		const rawBefore = house.getRawOutput().length

		// SGR mouse reports: press, two drag steps, release; cells are 1-based on the wire.
		const at = (x: number) => `${x + 1};${y + 1}`
		house.writeRaw(`\x1b[<0;${at(x)}M\x1b[<32;${at(x + 5)}M\x1b[<32;${at(x + 10)}M\x1b[<0;${at(x + 10)}m`)

		await house.waitForText(/asked the terminal to copy the selection/, { timeout: 10_000 })
		// oxlint-disable-next-line no-control-regex -- terminal escapes are what this matches
		const sent = house.getRawOutput().slice(rawBefore).match(/\x1b\]52;c;([A-Za-z0-9+/=]+)/)?.[1]
		expect(Buffer.from(sent ?? "", "base64").toString()).toBe("Alpha bravo")
	})
})
