import type { HostClipboardService, HostClipboardWriteResult } from "@opentui/core"
import { describe, expect, test } from "bun:test"
import { createCopyText } from "../src/io/clipboard.ts"

// A fake clipboard of this machine and a fake terminal: these tests never touch a real clipboard.
const setup = (options: {
	readonly remote: boolean
	readonly host: HostClipboardWriteResult["status"]
	readonly osc52?: "supported" | "unsupported" | "unknown"
}) => {
	const hostWrites: string[] = []
	const terminalWrites: string[] = []
	const host = {
		maxWriteBytes: 1024,
		writeText: async (text: string) => {
			hostWrites.push(text)
			return options.host === "failed"
				? { status: "failed", error: new Error("raw native error") }
				: { status: options.host }
		},
	} as unknown as HostClipboardService
	const renderer = {
		capabilities: { remote: options.remote, osc52_support: options.osc52 ?? "unknown" },
		copyToClipboardOSC52: (text: string) => {
			terminalWrites.push(text)
			return true
		},
		clearClipboardOSC52: () => true,
	}
	return { copy: createCopyText(renderer, () => host), hostWrites, terminalWrites }
}

describe("createCopyText", () => {
	test("on a local terminal, writes to the clipboard of this machine only", async () => {
		const { copy, hostWrites, terminalWrites } = setup({ remote: false, host: "written" })
		expect(await copy("text")).toBe("copied")
		expect(hostWrites).toEqual(["text"])
		expect(terminalWrites).toEqual([])
	})

	test("over ssh, sends the text to the terminal and never to the remote machine's clipboard", async () => {
		const { copy, hostWrites, terminalWrites } = setup({ remote: true, host: "written" })
		expect(await copy("text")).toBe("sent")
		expect(hostWrites).toEqual([])
		expect(terminalWrites).toEqual(["text"])
	})

	test("with no clipboard on this machine, falls back to the terminal", async () => {
		const { copy, terminalWrites } = setup({ remote: false, host: "unsupported" })
		expect(await copy("text")).toBe("sent")
		expect(terminalWrites).toEqual(["text"])
	})

	test("fails when neither the machine nor the terminal can take it", async () => {
		expect(await setup({ remote: false, host: "failed", osc52: "unsupported" }).copy("text")).toBe(
			"failed",
		)
		expect(await setup({ remote: false, host: "written" }).copy("x".repeat(2048))).toBe("failed")
	})
})
