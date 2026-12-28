import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { act } from "react"
import type { DiscoveryPolicy } from "@house/ui/file-navigator"
import { Browser } from "../src/Browser.tsx"
import type { TrashFile, TrashResult } from "../src/io/trash.ts"
import {
	type BrowserTestSetup,
	VIEWPORT,
	deferred,
	footerText,
	installFakeWatcher,
	makeFiles,
	readerTitleContains,
	registerBrowserTestHooks,
	renderBrowser,
	runPaletteCommand,
	sidebarRows,
	stepFrame,
	waitForCondition,
	waitForFrame,
} from "./helpers/browser.ts"

let setup: BrowserTestSetup | null = null
registerBrowserTestHooks(
	() => setup,
	() => {
		setup = null
	},
)

const PROMPT = "y move to trash  any other key cancels"

/** A stand-in for the system trash: it moves the file to a folder of its own, never deletes. */
const fakeTrash = (onTrashed: (path: string) => void | Promise<void> = () => {}) => {
	const bin = mkdtempSync(join(tmpdir(), "house-fake-trash-"))
	const calls: string[] = []
	const trashFile: TrashFile = async (path): Promise<TrashResult> => {
		calls.push(path)
		if (!existsSync(path)) return { ok: false, reason: "missing" }
		renameSync(path, join(bin, `${calls.length}-${basename(path)}`))
		await onTrashed(path)
		return { ok: true }
	}
	return { calls, trashFile, cleanup: () => rmSync(bin, { recursive: true, force: true }) }
}

const press = async (name: string, mods: { shift?: boolean; ctrl?: boolean } = {}) => {
	await act(async () => {
		setup!.mockInput.pressKey(name, mods)
	})
	await stepFrame(setup!.renderOnce)
}
const pressTab = async () => {
	await act(async () => {
		setup!.mockInput.pressTab()
	})
	await stepFrame(setup!.renderOnce)
}

const header = (): string => setup!.captureCharFrame().split("\n")[0] ?? ""
const rowsNow = (): string[] => sidebarRows(setup!.captureCharFrame()).map((row) => row.trim())

const render = async (root: string, props: Partial<React.ComponentProps<typeof Browser>> = {}) => {
	await act(async () => {
		setup = await renderBrowser(
			<Browser root={root} onQuit={() => {}} disableNoticeAutoClear {...props} />,
			VIEWPORT,
		)
	})
	await stepFrame(setup!.renderOnce)
}

describe("Browser — move to trash", () => {
	test("D names the path, y moves exactly that file, and the next file is selected", async () => {
		const name = "b café 'q' \"x\".md"
		const root = makeFiles(["a.md", name, "c.md"])
		const trash = fakeTrash()
		try {
			await render(root, { trashFile: trash.trashFile })
			await press("j")
			expect(readerTitleContains(header(), name)).toBe(true)
			await press("d", { shift: true })
			const frame = setup!.captureCharFrame()
			expect(frame).toContain(" Move to trash ")
			expect(frame).toContain(name)
			expect(frame).toContain("This file will go to the trash.")
			expect(frame).toContain(PROMPT)
			expect(frame).not.toMatch(/delet/i)

			await press("y")
			await waitForCondition(() => trash.calls.length === 1, "trash call")
			expect(trash.calls).toEqual([join(root, name)])
			await waitForFrame((f) => readerTitleContains(f, "c.md") && !f.includes(name))
			expect(readerTitleContains(header(), "c.md")).toBe(true)
			expect(rowsNow()).toEqual(["a.md", "c.md"])
			expect(footerText()).toContain(`moved ${name} to the trash`)
			expect(existsSync(join(root, "a.md")) && existsSync(join(root, "c.md"))).toBe(true)
		} finally {
			trash.cleanup()
		}
	})

	test("the last file: the previous one is selected", async () => {
		const root = makeFiles(["a.md", "b.md", "c.md"])
		const trash = fakeTrash()
		try {
			await render(root, { trashFile: trash.trashFile })
			await press("g", { shift: true })
			await press("d", { shift: true })
			await press("y")
			await waitForFrame((f) => readerTitleContains(f, "b.md") && !f.includes("c.md"))
			expect(trash.calls).toEqual([join(root, "c.md")])
			expect(readerTitleContains(header(), "b.md")).toBe(true)
			expect(rowsNow()).toEqual(["a.md", "b.md"])
		} finally {
			trash.cleanup()
		}
	})

	test("Y confirms too; the only file leaves an empty list", async () => {
		const root = makeFiles(["only.md"])
		const trash = fakeTrash()
		try {
			await render(root, { trashFile: trash.trashFile })
			await press("d", { shift: true })
			await press("y", { shift: true })
			await waitForFrame((f) => f.includes("No markdown files in"))
			expect(trash.calls).toEqual([join(root, "only.md")])
			expect(setup!.captureCharFrame()).toContain("No markdown files in")
		} finally {
			trash.cleanup()
		}
	})

	test("every other key cancels and changes nothing, and so does pasted text", async () => {
		const root = makeFiles(["a.md", "b.md"])
		const trash = fakeTrash()
		let quits = 0
		try {
			await render(root, { trashFile: trash.trashFile, onQuit: () => (quits += 1) })
			const cancels: [string, (() => void) | [string, { shift?: boolean; ctrl?: boolean }?]][] = [
				["n", ["n"]],
				["N", ["n", { shift: true }]],
				["return", () => setup!.mockInput.pressEnter()],
				["escape", () => setup!.mockInput.pressEscape()],
				["q", ["q"]],
				["ctrl+c", ["c", { ctrl: true }]],
				["space", [" "]],
				["D again", ["d", { shift: true }]],
				["j", ["j"]],
				["pasted y", () => void setup!.mockInput.pasteBracketedText("y")],
				// A terminal without bracketed paste sends pasted text as keys in one read.
				[
					"y then more keys at once",
					() => {
						setup!.mockInput.pressKey("y")
						setup!.mockInput.pressKey("e")
					},
				],
			]
			for (const [label, keys] of cancels) {
				await press("d", { shift: true })
				expect(setup!.captureCharFrame()).toContain(PROMPT)
				await act(async () => {
					if (typeof keys === "function") keys()
					else setup!.mockInput.pressKey(keys[0], keys[1])
				})
				// Escape reaches house only once the terminal input parser times out.
				const frame = await waitForFrame((f) => !f.includes(PROMPT))
				expect({ label, open: frame.includes(PROMPT) }).toEqual({ label, open: false })
				expect({ label, header: readerTitleContains(frame, "a.md") }).toEqual({
					label,
					header: true,
				})
			}
			// A paste that ends in `Dy`, in a terminal without bracketed paste: one read.
			await act(async () => {
				setup!.mockInput.pressKey("d", { shift: true })
				setup!.mockInput.pressKey("y")
			})
			await waitForFrame((f) => !f.includes(PROMPT))
			expect(setup!.captureCharFrame()).not.toContain(PROMPT)
			expect(trash.calls).toEqual([])
			expect(quits).toBe(0)
			expect(rowsNow()).toEqual(["a.md", "b.md"])
			expect(existsSync(join(root, "a.md"))).toBe(true)
		} finally {
			trash.cleanup()
		}
	})

	test("a failure leaves the file and the selection, with an Error Notice", async () => {
		const root = makeFiles(["a.md", "b.md"])
		const calls: string[] = []
		await render(root, {
			trashFile: async (path) => {
				calls.push(path)
				return { ok: false, reason: "permission" }
			},
		})
		await press("j")
		await press("d", { shift: true })
		await press("y")
		await waitForFrame((f) => f.includes("no permission to move b.md to the trash"))
		expect(calls).toEqual([join(root, "b.md")])
		expect(footerText()).toContain("no permission to move b.md to the trash")
		expect(readerTitleContains(header(), "b.md")).toBe(true)
		expect(rowsNow()).toEqual(["a.md", "b.md"])
		expect(existsSync(join(root, "b.md"))).toBe(true)
	})

	for (const order of ["tree", "recently-modified"] as const) {
		test(`with a filter applied, in ${order} order, the next matching file is selected`, async () => {
			const root = makeFiles(["note-1.md", "note-2.md", "note-3.md", "other.md"])
			// Distinct times, so the two orders differ.
			for (const [i, name] of ["note-2.md", "note-3.md", "note-1.md", "other.md"].entries())
				utimesSync(join(root, name), 1_000_000 + i, 1_000_000 + i)
			const trash = fakeTrash()
			try {
				await render(root, { trashFile: trash.trashFile, order, initialQuery: "note" })
				const before = rowsNow()
				expect(before).toHaveLength(3)
				await press("j")
				const middle = before[1]!
				expect(readerTitleContains(header(), middle)).toBe(true)
				await press("d", { shift: true })
				await press("y")
				await waitForFrame((f) => readerTitleContains(f, before[2]!))
				expect(trash.calls).toEqual([join(root, middle)])
				expect(readerTitleContains(header(), before[2]!)).toBe(true)
				expect(rowsNow()).toEqual([before[0]!, before[2]!])
				expect(setup!.captureCharFrame()).toContain("> note")
			} finally {
				trash.cleanup()
			}
		})
	}

	test("in a small terminal a long path is cut but the keys stay on screen", async () => {
		const name = `${"very-long-folder-name/".repeat(12)}note.md`
		const root = makeFiles([name])
		const calls: string[] = []
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					onQuit={() => {}}
					disableNoticeAutoClear
					trashFile={async (path) => {
						calls.push(path)
						return { ok: false, reason: "failed" }
					}}
				/>,
				{ width: 40, height: 12 },
			)
		})
		await stepFrame(setup!.renderOnce)
		await press("d", { shift: true })
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("Move to trash")
		expect(frame).toContain("…")
		expect(frame).toContain("note.md")
		expect(frame).toContain("y move to trash")
		expect(frame).toContain("any other key cancels")
		await press("n")
		expect(calls).toEqual([])
	})

	test("a path one character too long for a row keeps its file name when one row is left", async () => {
		// 40 columns give the path rows of 32 characters; this one has 33.
		const root = makeFiles(["folder-name-that-is-long/notes.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={root} onQuit={() => {}} trashFile={async () => ({ ok: false, reason: "failed" })} />,
				{ width: 40, height: 5 },
			)
		})
		await stepFrame(setup!.renderOnce)
		await press("d", { shift: true })
		const frame = setup!.captureCharFrame()
		expect(frame).toMatch(/│ …[^│]*notes\.md/)
		expect(frame).toContain("y move to trash")
		expect(frame).toContain("any other key cancels")
		await press("n")
	})

	test("from the palette, which also lists it for the word delete", async () => {
		const root = makeFiles(["a.md"])
		const trash = fakeTrash()
		try {
			await render(root, { trashFile: trash.trashFile })
			await press("p", { ctrl: true })
			await act(async () => {
				for (const character of "delete") setup!.mockInput.pressKey(character)
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("Move to trash…")
			await act(async () => {
				setup!.mockInput.pressEscape()
			})
			await waitForFrame((f) => !f.includes("Move to trash…"))
			await runPaletteCommand("move to trash")
			expect(setup!.captureCharFrame()).toContain(PROMPT)
			await press("n")
			expect(trash.calls).toEqual([])
		} finally {
			trash.cleanup()
		}
	})
})

describe("Browser — move to trash from the Reader", () => {
	test("trashes the Reader File, selects the next file, and says nothing about a deleted file", async () => {
		const root = makeFiles(["a.md", "b.md", "c.md"])
		writeFileSync(join(root, "b.md"), "TEXT OF B")
		writeFileSync(join(root, "c.md"), "TEXT OF C")
		const watcher = installFakeWatcher()
		// The list drops the file before the trash call returns, as it may on a fast disk.
		const gate = deferred<void>()
		const trash = fakeTrash(async (path) => {
			watcher.emit([{ type: "delete", path }])
			await gate.promise
		})
		try {
			await render(root, { trashFile: trash.trashFile, watch: true })
			await waitForCondition(() => watcher.callbacks.size === 1, "watcher subscription")
			await press("j")
			await waitForFrame((f) => f.includes("TEXT OF B"))
			await pressTab()
			await press("d", { shift: true })
			expect(setup!.captureCharFrame()).toMatch(/│ b\.md\s/)
			await press("y")
			// The trash call has not returned, but the list has already dropped the file.
			const duringTrash = await waitForFrame(
				(f) => trash.calls.length === 1 && !sidebarRows(f).some((row) => row.includes("b.md")),
			)
			expect(sidebarRows(duringTrash).some((row) => row.includes("b.md"))).toBe(false)
			// A bounded wait: long enough for the Notice to show if one were coming.
			const later = await waitForFrame((f) => f.includes("was deleted or moved"))
			expect(later).not.toContain("was deleted or moved")
			gate.resolve()
			await waitForFrame((f) => f.includes("TEXT OF C") && footerText().includes("trash"))
			expect(trash.calls).toEqual([join(root, "b.md")])
			expect(readerTitleContains(header(), "c.md")).toBe(true)
			expect(footerText()).toContain("moved b.md to the trash")
			expect(setup!.captureCharFrame()).not.toContain("was deleted or moved")
		} finally {
			trash.cleanup()
		}
	})

	test("a Reader File that left the list is the one named and trashed, not the selection", async () => {
		const root = makeFiles(["a.md", "b.md"])
		writeFileSync(join(root, "a.md"), "TEXT OF A")
		writeFileSync(join(root, "b.md"), "TEXT OF B")
		let listA = true
		const policy: DiscoveryPolicy = {
			revision: "test-hide-a",
			respectGitignore: false,
			includeFile: (path) => path.endsWith(".md") && (listA || !path.endsWith("a.md")),
		}
		const watcher = installFakeWatcher()
		const trash = fakeTrash()
		try {
			await render(root, { trashFile: trash.trashFile, watch: true, policy })
			await waitForCondition(() => watcher.callbacks.size === 1, "watcher subscription")
			await waitForFrame((f) => f.includes("TEXT OF A"))
			await pressTab()
			// a.md stays on disk but leaves the list: the Reader keeps it while b.md is selected.
			listA = false
			watcher.emit([{ type: "update", path: join(root, "a.md") }])
			await waitForFrame((f) => !sidebarRows(f).some((row) => row.includes("a.md")))
			expect(setup!.captureCharFrame()).toContain("TEXT OF A")

			await press("d", { shift: true })
			expect(setup!.captureCharFrame()).toContain(PROMPT)
			expect(setup!.captureCharFrame()).toMatch(/│ a\.md\s/)
			await press("y")
			await waitForFrame((f) => f.includes("TEXT OF B"))
			expect(trash.calls).toEqual([join(root, "a.md")])
			expect(existsSync(join(root, "b.md"))).toBe(true)
			expect(readerTitleContains(header(), "b.md")).toBe(true)
			expect(setup!.captureCharFrame()).not.toContain("was deleted or moved")
		} finally {
			trash.cleanup()
		}
	})
})

describe("Browser — the path stays fixed while the confirmation is open", () => {
	test("the list changing under the confirmation does not change the file it trashes", async () => {
		const root = makeFiles(["a.md", "b.md", "c.md"])
		const watcher = installFakeWatcher()
		const trash = fakeTrash()
		try {
			await render(root, { trashFile: trash.trashFile, watch: true })
			await waitForCondition(() => watcher.callbacks.size === 1, "watcher subscription")
			await press("j")
			await press("d", { shift: true })
			// b.md is renamed outside house: the list drops it and selects another file.
			renameSync(join(root, "b.md"), join(root, "bb.md"))
			watcher.emit([
				{ type: "delete", path: join(root, "b.md") },
				{ type: "create", path: join(root, "bb.md") },
			])
			await waitForFrame((f) => f.includes("bb.md"))
			expect(setup!.captureCharFrame()).toContain(PROMPT)
			expect(setup!.captureCharFrame()).toMatch(/│ b\.md\s/)
			await press("y")
			await waitForFrame((f) => f.includes("b.md is already gone"))
			expect(trash.calls).toEqual([join(root, "b.md")])
			expect(existsSync(join(root, "bb.md"))).toBe(true)
			expect(existsSync(join(root, "a.md")) && existsSync(join(root, "c.md"))).toBe(true)
		} finally {
			trash.cleanup()
		}
	})
})
