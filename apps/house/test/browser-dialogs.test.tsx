/**
 * Keys in the command palette and the name prompt, which sit on tui-kit's `Dialog` (HOU-309): no
 * key typed into them may also reach a house shortcut or the panes behind.
 */

import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { act } from "react"
import { Browser } from "../src/Browser.tsx"
import { createEmptyFileExclusive } from "../src/io/createFile.ts"
import { frameLanded } from "../../../packages/ui/test/helpers/frame-landed.ts"
import { colors } from "../src/theme/colors.ts"
import {
	type BrowserTestSetup,
	VIEWPORT,
	deferred,
	makeFiles,
	readerTitleContains,
	registerBrowserTestHooks,
	renderBrowser,
	sidebarIsFocused,
	stepFrame,
	waitForCondition,
} from "./helpers/browser.ts"

let setup: BrowserTestSetup | null = null
registerBrowserTestHooks(
	() => setup,
	() => {
		setup = null
	},
)

const PALETTE_HINTS = "↑↓ select  enter run  esc close"
const PROMPT_HINTS = "enter create  esc cancel"

const withEditor = async (run: () => Promise<void>) => {
	const prevEditor = process.env.EDITOR
	const prevVisual = process.env.VISUAL
	process.env.EDITOR = "true"
	process.env.VISUAL = ""
	try {
		await run()
	} finally {
		if (prevEditor === undefined) delete process.env.EDITOR
		else process.env.EDITOR = prevEditor
		if (prevVisual === undefined) delete process.env.VISUAL
		else process.env.VISUAL = prevVisual
	}
}

const open = async (
	props: Partial<React.ComponentProps<typeof Browser>> = {},
	viewport = VIEWPORT,
) => {
	await act(async () => {
		setup = await renderBrowser(
			<Browser
				root={makeFiles(["alpha.md", "beta.md"])}
				readFile={async () => ""}
				onQuit={() => {}}
				{...props}
			/>,
			viewport,
		)
	})
	await stepFrame(setup!.renderOnce)
}

const press = async (keys: () => void | Promise<void>) => {
	await act(async () => {
		await keys()
	})
	await stepFrame(setup!.renderOnce)
}

/** A lone Esc waits for the input parser's timeout before it counts as Esc. */
const pressEscape = () =>
	press(async () => {
		setup!.mockInput.pressEscape()
		await new Promise<void>((resolve) => setTimeout(resolve, 60))
	})

/** One key and the frame after it, without `stepFrame`'s settle time, for long runs of keys. */
const pressQuickly = async (key: () => void) => {
	await act(async () => {
		key()
		await Bun.sleep(0)
	})
	await act(async () => {
		await setup!.renderOnce()
	})
	await frameLanded(setup!)
}

const type = (text: string) => {
	for (const ch of text) setup!.mockInput.pressKey(ch)
}

const frame = () => setup!.captureCharFrame()
const sidebarFocused = () => sidebarIsFocused(setup!.captureSpans(), frame())
/** The text after the `> ` prompt inside the dialog's frame (the sidebar's filter row has none). */
const query = () => /│ +> (.*?)\s*│/.exec(frame())?.[1] ?? null
/** The palette's selected command: the row marked `▸`. */
const selected = () => /▸ (.+?)\s{2,}/.exec(frame())?.[1] ?? null

describe("Tab in a dialog", () => {
	test("the palette's input keeps the focus, and Tab doesn't move the panes behind", async () => {
		await open()
		expect(sidebarFocused()).toBe(true)
		await press(() => setup!.mockInput.pressKey("p", { ctrl: true }))
		await press(() => setup!.mockInput.pressTab())
		await press(() => type("wrap"))

		expect(query()).toBe("wrap")
		expect(selected()).toBe("Toggle reader wrap")
		await pressEscape()
		expect(frame()).not.toContain(PALETTE_HINTS)
		expect(sidebarFocused()).toBe(true)
	})

	test("the name prompt's input keeps the focus, and Tab doesn't move the panes behind", async () => {
		await withEditor(async () => {
			await open()
			await press(() => setup!.mockInput.pressKey("n", { shift: true }))
			await press(() => type("ab"))
			await press(() => setup!.mockInput.pressTab())
			await press(() => type("c"))

			expect(query()).toBe("abc")
			expect(frame()).toContain(PROMPT_HINTS)
			await pressEscape()
			expect(frame()).not.toContain(PROMPT_HINTS)
			expect(sidebarFocused()).toBe(true)
		})
	})
})

describe("Backspace in an empty input", () => {
	test("leaves the palette open and its list whole", async () => {
		await open()
		await press(() => setup!.mockInput.pressKey("p", { ctrl: true }))
		await press(() => setup!.mockInput.pressBackspace())

		expect(frame()).toContain(PALETTE_HINTS)
		expect(query()).toBe("")
		expect(selected()).toBe("Filter files…")
		expect(frame()).toContain("Navigation")
	})

	test("leaves the name prompt open with its placeholder", async () => {
		await withEditor(async () => {
			await open()
			await press(() => setup!.mockInput.pressKey("n", { shift: true }))
			await press(() => setup!.mockInput.pressBackspace())

			expect(frame()).toContain(PROMPT_HINTS)
			expect(query()).toBe("File name")
			expect(readerTitleContains(frame(), "alpha.md")).toBe(true)
		})
	})
})

describe("moving up and down the palette", () => {
	test("Down and Up move the selection one command at a time and stop at the ends", async () => {
		await open()
		await press(() => setup!.mockInput.pressKey("p", { ctrl: true }))
		await press(() => setup!.mockInput.pressArrow("up"))
		expect(selected()).toBe("Filter files…")
		await press(() => {
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
		})
		expect(selected()).toBe("Toggle hidden / gitignored files")
		await press(() => setup!.mockInput.pressArrow("up"))
		expect(selected()).toBe("Clear filter")
		// The sidebar behind didn't move.
		expect(readerTitleContains(frame(), "alpha.md")).toBe(true)
	})

	test.each([
		["a short terminal", { width: 80, height: 14 }],
		["a terminal with room for one row of content", { width: 50, height: 9 }],
	])("on %s, the list scrolls and the selected command stays on screen", async (_, viewport) => {
		await open({}, viewport)
		await press(() => setup!.mockInput.pressKey("p", { ctrl: true }))
		const seen: string[] = []
		for (let step = 0; step < 40; step++) {
			const current = selected()
			expect(current).not.toBeNull()
			if (seen.at(-1) !== current) seen.push(current!)
			await pressQuickly(() => setup!.mockInput.pressArrow("down"))
		}
		expect(selected()).toBe("Quit")
		expect(frame()).not.toContain("Filter files…")
		expect(seen.length).toBeGreaterThan(20)
		for (let step = 0; step < 40; step++) {
			await pressQuickly(() => setup!.mockInput.pressArrow("up"))
			expect(selected()).not.toBeNull()
		}
		expect(selected()).toBe("Filter files…")
	}, 30_000)

	test("with room for one row of content, the query shows in the title instead", async () => {
		await open({}, { width: 50, height: 9 })
		await press(() => setup!.mockInput.pressKey("p", { ctrl: true }))
		await press(() => type("quit"))

		expect(frame()).toContain("Commands (ctrl+p) · > quit")
		expect(selected()).toBe("Quit")
	})
})

describe("keys typed before the input has focus", () => {
	test("keys in the same read as ctrl+p go into the palette's query, not to shortcuts", async () => {
		await open()
		const theme = colors.background.base.toString()
		// `t` changes the theme, `s` hides the sidebar and `q` quits when no dialog is open.
		await press(() => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			type("tsq")
			setup!.mockInput.pressBackspace()
			type("hem")
		})

		expect(query()).toBe("tshem")
		expect(colors.background.base.toString()).toBe(theme)
		expect(frame()).toContain("alpha.md")
	})

	test("keys in the same read as N go into the name prompt, not to shortcuts", async () => {
		await withEditor(async () => {
			let quit = 0
			await open({ onQuit: () => (quit += 1) })
			await press(() => {
				setup!.mockInput.pressKey("n", { shift: true })
				type("jqx")
				setup!.mockInput.pressBackspace()
				setup!.mockInput.pressArrow("down")
			})

			expect(query()).toBe("jq")
			expect(quit).toBe(0)
			expect(readerTitleContains(frame(), "alpha.md")).toBe(true)
		})
	})
})

describe("an open dialog keeps its keys from house's shortcuts", () => {
	test("typing q, s, t and ctrl+c in the palette neither quits, hides the sidebar nor changes the theme", async () => {
		let quit = 0
		await open({ onQuit: () => (quit += 1) })
		const theme = colors.background.base.toString()
		await press(() => setup!.mockInput.pressKey("p", { ctrl: true }))
		await press(() => {
			type("qst")
			setup!.mockInput.pressKey("c", { ctrl: true })
		})

		expect(query()).toBe("qst")
		expect(quit).toBe(0)
		expect(colors.background.base.toString()).toBe(theme)
		await pressEscape()
		expect(frame()).toContain("beta.md")
		expect(sidebarFocused()).toBe(true)
	})
})

describe("while the name prompt is submitting", () => {
	test("every key but Esc is ignored, and the file is created once with the name typed", async () => {
		await withEditor(async () => {
			const root = makeFiles(["alpha.md", "beta.md"])
			const gate = deferred<void>()
			const created: string[] = []
			let quit = 0
			await open({
				root,
				onQuit: () => (quit += 1),
				createEmptyFile: async (path) => {
					created.push(path)
					await gate.promise
					return createEmptyFileExclusive(path)
				},
				launchEditor: async () => ({ ok: true, exitCode: 0 }),
			})
			await press(() => setup!.mockInput.pressKey("n", { shift: true }))
			await press(() => {
				type("foo")
				setup!.mockInput.pressEnter()
			})
			await press(() => {
				type("xyq")
				setup!.mockInput.pressBackspace()
				setup!.mockInput.pressTab()
				setup!.mockInput.pressArrow("down")
				setup!.mockInput.pressKey("p", { ctrl: true })
				setup!.mockInput.pressKey("c", { ctrl: true })
				setup!.mockInput.pressEnter()
			})

			expect(query()).toBe("foo")
			expect(frame()).toContain(PROMPT_HINTS)
			expect(frame()).not.toContain(PALETTE_HINTS)
			expect(quit).toBe(0)
			expect(created).toEqual([join(root, "foo.md")])
			expect(sidebarFocused()).toBe(true)
			expect(readerTitleContains(frame(), "alpha.md")).toBe(true)

			await act(async () => {
				gate.resolve()
			})
			await waitForCondition(() => existsSync(join(root, "foo.md")), "foo.md")
			expect(created).toEqual([join(root, "foo.md")])
			expect(existsSync(join(root, "foox.md"))).toBe(false)
		})
	})
})

describe("the Rename prompt on a short terminal", () => {
	test("drops the path before it would cut the name field's status", async () => {
		await open({}, { width: 50, height: 10 })
		await press(() => setup!.mockInput.pressKey("r", { shift: true }))
		expect(query()).toBe("alpha.md")
		expect(frame()).toContain("│  alpha.md")
		await press(() => {
			for (let i = 0; i < "alpha.md".length; i++) setup!.mockInput.pressBackspace()
			type("beta")
		})

		expect(query()).toBe("beta")
		expect(frame()).toContain("already exists")
		expect(frame()).not.toContain("│  alpha.md")
	})
})

describe("keys in the same read after the palette runs a command", () => {
	test("New file… then a name and Enter go to the name prompt, which creates the file", async () => {
		await withEditor(async () => {
			const root = makeFiles(["alpha.md", "beta.md"])
			await open({ root, launchEditor: async () => ({ ok: true, exitCode: 0 }) })
			await press(() => setup!.mockInput.pressKey("p", { ctrl: true }))
			await press(() => type("new file"))
			expect(selected()).toBe("New file…")
			await press(() => {
				setup!.mockInput.pressEnter()
				type("x")
				setup!.mockInput.pressEnter()
			})

			await waitForCondition(() => existsSync(join(root, "x.md")), "x.md")
			expect(frame()).not.toContain(PALETTE_HINTS)
		})
	})

	test("Move to trash… then y cancels the confirmation, as a pasted y does", async () => {
		const root = makeFiles(["alpha.md", "beta.md"])
		const trashed: string[] = []
		await open({
			root,
			trashFile: async (path) => {
				trashed.push(path)
				return { ok: true }
			},
		})
		await press(() => setup!.mockInput.pressKey("p", { ctrl: true }))
		await press(() => type("trash"))
		expect(selected()).toBe("Move to trash…")
		await press(() => {
			setup!.mockInput.pressEnter()
			type("y")
		})

		expect(frame()).not.toContain("any other key cancels")
		expect(frame()).not.toContain(PALETTE_HINTS)
		expect(trashed).toEqual([])
		expect(existsSync(join(root, "alpha.md"))).toBe(true)
	})
})
