import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { stat } from "node:fs/promises"
import { join } from "node:path"
import { act } from "react"
import { Browser } from "../src/Browser.tsx"
import { createEmptyFileExclusive } from "../src/io/createFile.ts"
import { frameLanded } from "../../../packages/ui/test/helpers/frame-landed.ts"
import {
	type BrowserTestSetup,
	VIEWPORT,
	deferred,
	fakePreviewLoader,
	initRepo,
	makeFiles,
	pressServeWithoutLauncher,
	readerTitleContains,
	registerBrowserTestHooks,
	renderBrowser,
	sidebarIsFocused,
	stepFrame,
	waitForCondition,
	waitForFrame,
	waitForFrameContaining,
	withoutBrowserLauncher,
} from "./helpers/browser.ts"

let setup: BrowserTestSetup | null = null
registerBrowserTestHooks(
	() => setup,
	() => {
		setup = null
	},
)

describe("Browser — new file prompt", () => {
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

	const typeName = (name: string) => {
		for (const ch of name) {
			if (ch === " ") setup!.mockInput.pressKey(" ")
			else if (ch !== ch.toLowerCase()) setup!.mockInput.pressKey(ch.toLowerCase(), { shift: true })
			else setup!.mockInput.pressKey(ch)
		}
	}

	const openPrompt = async () => {
		await act(async () => {
			setup!.mockInput.pressKey("n", { shift: true })
		})
		await stepFrame(setup!.renderOnce)
	}

	const waitUntil = async (pred: () => boolean, label: string) => {
		for (let i = 0; i < 30; i++) {
			if (setup) await frameLanded(setup)
			if (pred()) return
			await act(async () => {
				await new Promise<void>((resolve) => setTimeout(resolve, 40))
			})
			if (setup) await stepFrame(setup.renderOnce)
		}
		throw new Error(`timed out waiting for ${label}\n${setup?.captureCharFrame() ?? ""}`)
	}

	test("prompt shows title, placeholder, and hints", async () => {
		await withEditor(async () => {
			await act(async () => {
				setup = await renderBrowser(
					<Browser root={makeFiles(["a.md"])} readFile={async () => ""} onQuit={() => {}} />,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			const frame = setup!.captureCharFrame()
			expect(frame).toContain("New file")
			expect(frame).toContain("File name")
			expect(frame).toContain("enter create  esc cancel")
		})
	})

	test("accepts and deletes non-BMP Unicode as complete code points", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			const launched: string[] = []
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				setup!.mockInput.pressKey("😀")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("😀")

			await act(async () => {
				setup!.mockInput.pressBackspace()
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("name required")
			expect(setup!.captureCharFrame()).not.toContain("�")

			await act(async () => {
				setup!.mockInput.pressKey("😀")
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => existsSync(join(root, "😀.md")), "Unicode file")
			await waitUntil(() => launched[0] === join(root, "😀.md"), "Unicode editor path")
		})
	})

	test("prompt swallows quit, palette, and movement keys while typing", async () => {
		await withEditor(async () => {
			let quit = 0
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={makeFiles(["a.md", "b.md"])}
						readFile={async () => ""}
						onQuit={() => {
							quit += 1
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			expect(readerTitleContains(setup!.captureCharFrame(), "a.md")).toBe(true)
			await openPrompt()
			await act(async () => {
				setup!.mockInput.pressKey("q")
				setup!.mockInput.pressKey("?")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("q?")
			await act(async () => {
				setup!.mockInput.pressKey("c", { ctrl: true })
				setup!.mockInput.pressKey("p", { ctrl: true })
				setup!.mockInput.pressArrow("down")
			})
			await stepFrame(setup!.renderOnce)
			const frame = setup!.captureCharFrame()
			expect(frame).toContain("q?")
			expect(frame).toContain("enter create  esc cancel")
			expect(frame).not.toContain(" Commands ")
			expect(quit).toBe(0)
			expect(readerTitleContains(frame, "a.md")).toBe(true)
			expect(readerTitleContains(frame, "b.md")).toBe(false)
		})
	})

	test("Esc closes, restores prior focus, and leaves query and selection unchanged", async () => {
		await withEditor(async () => {
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={makeFiles(["alpha.md", "beta.md"])}
						readFile={async () => ""}
						onQuit={() => {}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await act(async () => {
				setup!.mockInput.pressTab()
			})
			await stepFrame(setup!.renderOnce)
			expect(sidebarIsFocused(setup!.captureSpans(), setup!.captureCharFrame())).toBe(false)
			expect(readerTitleContains(setup!.captureCharFrame(), "alpha.md")).toBe(true)

			await openPrompt()
			expect(setup!.captureCharFrame()).toContain("New file")
			await act(async () => {
				typeName("zzz")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("zzz")
			expect(setup!.captureCharFrame()).not.toContain("zzz.md")

			await act(async () => {
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			const frame = setup!.captureCharFrame()
			expect(frame).not.toContain("enter create  esc cancel")
			expect(readerTitleContains(frame, "alpha.md")).toBe(true)
			expect(sidebarIsFocused(setup!.captureSpans(), frame)).toBe(false)
		})
	})

	test("Enter on empty or whitespace stays open with name required", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			await act(async () => {
				setup = await renderBrowser(
					<Browser root={root} readFile={async () => ""} onQuit={() => {}} />,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("name required")
			expect(setup!.captureCharFrame()).toContain("enter create  esc cancel")
			expect(existsSync(join(root, ".md"))).toBe(false)

			await act(async () => {
				typeName("   ")
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("name required")
		})
	})

	test("path and hidden names stay in the prompt with errors", async () => {
		await withEditor(async () => {
			await act(async () => {
				setup = await renderBrowser(
					<Browser root={makeFiles(["a.md"])} readFile={async () => ""} onQuit={() => {}} />,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("notes/foo")
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain(
				"name must be a single file in the discovery root",
			)
			expect(setup!.captureCharFrame()).toContain("enter create  esc cancel")

			await act(async () => {
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName(".notes")
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("hidden names aren't supported yet")
			expect(setup!.captureCharFrame()).toContain("enter create  esc cancel")
		})
	})

	test("live extension warnings appear as they type", async () => {
		await withEditor(async () => {
			await act(async () => {
				setup = await renderBrowser(
					<Browser root={makeFiles(["a.md"])} readFile={async () => ""} onQuit={() => {}} />,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()

			await act(async () => {
				typeName("foo.txt")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("will be created as foo.txt.md")
			expect(setup!.captureCharFrame()).toContain("foo.txt")

			await act(async () => {
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo.MD")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("extension will be saved as .md")

			await act(async () => {
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo.md")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).not.toContain("extension will be saved as .md")
			expect(setup!.captureCharFrame()).not.toContain("will be created as")

			await act(async () => {
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo.")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("will be created as foo..md")
		})
	})

	test("existing file or directory reports already exists and is not truncated", async () => {
		await withEditor(async () => {
			const root = makeFiles(["keep.md"])
			writeFileSync(join(root, "keep.md"), "do not touch")
			mkdirSync(join(root, "folder.md"))
			await act(async () => {
				setup = await renderBrowser(
					<Browser root={root} readFile={async () => ""} onQuit={() => {}} />,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("keep")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("already exists")
			await act(async () => {
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("already exists")
			expect(setup!.captureCharFrame()).toContain("enter create  esc cancel")
			expect(await Bun.file(join(root, "keep.md")).text()).toBe("do not touch")

			await act(async () => {
				for (let i = 0; i < 4; i++) setup!.mockInput.pressBackspace()
				typeName("folder")
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("already exists")
		})
	})

	test("creates foo.md, selects it, and opens it in the editor", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			const launched: string[] = []
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						disableNoticeAutoClear
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo")
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => existsSync(join(root, "foo.md")), "foo.md on disk")
			expect((await stat(join(root, "foo.md"))).size).toBe(0)
			await waitUntil(() => launched[0] === join(root, "foo.md"), "editor path")
			expect(launched).toEqual([join(root, "foo.md")])
			await waitUntil(
				() => readerTitleContains(setup!.captureCharFrame(), "foo.md"),
				"selected foo.md",
			)
			await waitUntil(
				() => setup!.captureCharFrame().includes("opened in true"),
				"editor Success Notice",
			)
		})
	})

	test("foo.md does not double-append; foo.MD and foo.txt resolve as specified", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			const launched: string[] = []
			const launchEditor = async (options: { filePath?: string }) => {
				if (options.filePath) launched.push(options.filePath)
				return { ok: true as const, exitCode: 0 }
			}
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						launchEditor={launchEditor}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo.md")
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => existsSync(join(root, "foo.md")), "foo.md")
			await waitUntil(() => launched.length === 1, "editor for foo.md")
			expect(existsSync(join(root, "foo.md.md"))).toBe(false)

			await openPrompt()
			await act(async () => {
				typeName("bar.MD")
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => existsSync(join(root, "bar.md")), "bar.md from bar.MD")
			await waitUntil(() => launched.length === 2, "editor for bar.md")

			await openPrompt()
			await act(async () => {
				typeName("baz.txt")
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => existsSync(join(root, "baz.txt.md")), "baz.txt.md")
			await waitUntil(() => launched.length === 3, "editor for baz.txt.md")
			expect(launched).toEqual([
				join(root, "foo.md"),
				join(root, "bar.md"),
				join(root, "baz.txt.md"),
			])
		})
	})

	test("a hiding filter warns, then becomes the basename after create", async () => {
		await withEditor(async () => {
			const root = makeFiles(["readme.md"])
			const launched: string[] = []
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await act(async () => {
				setup!.mockInput.pressKey("/")
				typeName("readme")
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("notes")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("filter will change to notes.md")
			await act(async () => {
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => existsSync(join(root, "notes.md")), "notes.md")
			await waitUntil(() => launched.length === 1, "editor launched")
			// The file exists before house updates the filter and the title.
			await waitUntil(() => {
				const frame = setup!.captureCharFrame()
				return frame.includes("> notes.md") && readerTitleContains(frame, "notes.md")
			}, "the filter and title to follow the new file")
			const frame = setup!.captureCharFrame()
			expect(frame).toContain("> notes.md")
			expect(readerTitleContains(frame, "notes.md")).toBe(true)
		})
	})

	test("a query that already matches is left unchanged", async () => {
		await withEditor(async () => {
			const root = makeFiles(["food.md"])
			const launched: string[] = []
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await act(async () => {
				setup!.mockInput.pressKey("/")
				typeName("foo")
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("food-two")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).not.toContain("filter will change")
			await act(async () => {
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => launched.length === 1, "editor launched")
			expect(setup!.captureCharFrame()).toContain("> foo")
			expect(setup!.captureCharFrame()).not.toContain("> food-two.md")
		})
	})

	test("membership timeout keeps the file and does not edit", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			writeFileSync(join(root, ".gitignore"), "ghost.md\n")
			initRepo(root)
			const launched: string[] = []
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						disableNoticeAutoClear
						newFileMembershipTimeoutMs={120}
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("ghost")
				setup!.mockInput.pressEnter()
			})
			await waitUntil(
				() => setup!.captureCharFrame().includes("created ghost.md, but it isn't in the file list"),
				"timeout Error Notice",
			)
			expect(existsSync(join(root, "ghost.md"))).toBe(true)
			expect(launched).toEqual([])
		})
	})

	test("typing during create does not change the submitted name", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			const launched: string[] = []
			const gate = deferred<void>()
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						createEmptyFile={async (path) => {
							await gate.promise
							return createEmptyFileExclusive(path)
						}}
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo")
				setup!.mockInput.pressEnter()
				typeName("x")
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("foo")
			expect(setup!.captureCharFrame()).not.toContain("foox")
			await act(async () => {
				gate.resolve()
			})
			await waitUntil(() => existsSync(join(root, "foo.md")), "foo.md")
			expect(existsSync(join(root, "foox.md"))).toBe(false)
			await waitUntil(() => launched.length === 1, "editor launched")
		})
	})

	test("Esc during create keeps the file and reports it on the footer", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			const launched: string[] = []
			const gate = deferred<void>()
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						disableNoticeAutoClear
						createEmptyFile={async (path) => {
							await gate.promise
							return createEmptyFileExclusive(path)
						}}
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo")
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			await act(async () => {
				setup!.mockInput.pressEscape()
				await new Promise<void>((resolve) => setTimeout(resolve, 60))
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).not.toContain("enter create  esc cancel")
			await act(async () => {
				gate.resolve()
			})
			await waitUntil(() => existsSync(join(root, "foo.md")), "foo.md")
			await waitUntil(
				() => setup!.captureCharFrame().includes("created foo.md"),
				"created Success Notice",
			)
			expect(setup!.captureCharFrame()).not.toContain("isn't in the file list")
			expect(launched).toEqual([])
		})
	})

	test("Esc during a create that then fails reports an Error Notice", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md"])
			const gate = deferred<void>()
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						disableNoticeAutoClear
						createEmptyFile={async () => {
							await gate.promise
							return { ok: false, reason: "io", message: "EACCES: permission denied" }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("foo")
				setup!.mockInput.pressEnter()
			})
			await stepFrame(setup!.renderOnce)
			await act(async () => {
				setup!.mockInput.pressEscape()
			})
			await waitUntil(
				() => !setup!.captureCharFrame().includes("enter create  esc cancel"),
				"prompt closed",
			)
			await act(async () => {
				gate.resolve()
			})
			await waitUntil(
				() => setup!.captureCharFrame().includes("create failed: EACCES: permission denied"),
				"create failed Error Notice",
			)
		})
	})

	test("moving selection during membership wait does not launch the editor", async () => {
		await withEditor(async () => {
			const root = makeFiles(["a.md", "b.md"])
			writeFileSync(join(root, ".gitignore"), "ghost.md\n")
			initRepo(root)
			const launched: string[] = []
			await act(async () => {
				setup = await renderBrowser(
					<Browser
						root={root}
						readFile={async () => ""}
						onQuit={() => {}}
						disableNoticeAutoClear
						newFileMembershipTimeoutMs={400}
						launchEditor={async (options) => {
							if (options.filePath) launched.push(options.filePath)
							return { ok: true, exitCode: 0 }
						}}
					/>,
					VIEWPORT,
				)
			})
			await stepFrame(setup!.renderOnce)
			await openPrompt()
			await act(async () => {
				typeName("ghost")
				setup!.mockInput.pressEnter()
			})
			await waitUntil(() => existsSync(join(root, "ghost.md")), "ghost.md")
			await waitUntil(() => {
				const frame = setup!.captureCharFrame()
				return (
					!frame.includes("enter create  esc cancel") &&
					frame.includes("a.md") &&
					frame.includes("b.md")
				)
			}, "prompt closed and files visible")
			await act(async () => {
				setup!.mockInput.pressKey("j")
			})
			await stepFrame(setup!.renderOnce)
			expect(readerTitleContains(setup!.captureCharFrame(), "b.md")).toBe(true)
			await act(async () => {
				await new Promise<void>((resolve) => setTimeout(resolve, 450))
			})
			await stepFrame(setup!.renderOnce)
			expect(launched).toEqual([])
			const frame = setup!.captureCharFrame()
			expect(frame).not.toContain("isn't in the file list")
			expect(frame).toContain("created ghost.md")
		})
	})

	test("palette lists New file…", async () => {
		await withEditor(async () => {
			await act(async () => {
				setup = await renderBrowser(
					<Browser root={makeFiles(["a.md"])} readFile={async () => ""} onQuit={() => {}} />,
					{ width: 120, height: 40 },
				)
			})
			await stepFrame(setup!.renderOnce)
			await act(async () => {
				setup!.mockInput.pressKey("p", { ctrl: true })
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("New file…")
		})
	})
})

describe("Browser — rename prompt", () => {
	const typeName = (name: string) => {
		for (const ch of name) {
			if (ch === " ") setup!.mockInput.pressKey(" ")
			else if (ch !== ch.toLowerCase()) setup!.mockInput.pressKey(ch.toLowerCase(), { shift: true })
			else setup!.mockInput.pressKey(ch)
		}
	}

	const clearInput = (count: number) => {
		for (let i = 0; i < count; i++) setup!.mockInput.pressBackspace()
	}

	const openRename = async () => {
		await act(async () => {
			setup!.mockInput.pressKey("r", { shift: true })
		})
		await stepFrame(setup!.renderOnce)
	}

	const waitUntil = async (pred: () => boolean, label: string) => {
		for (let i = 0; i < 30; i++) {
			if (setup) await frameLanded(setup)
			if (pred()) return
			await act(async () => {
				await new Promise<void>((resolve) => setTimeout(resolve, 40))
			})
			if (setup) await stepFrame(setup.renderOnce)
		}
		throw new Error(`timed out waiting for ${label}\n${setup?.captureCharFrame() ?? ""}`)
	}

	test("prompt shows title, context, prefilled basename, and hints", async () => {
		const root = makeFiles(["notes/foo.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={root} readFile={async () => ""} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("Rename")
		expect(frame).toContain("notes/foo.md")
		expect(frame).toContain("foo.md")
		expect(frame).toContain("enter rename  esc cancel")

		await act(async () => {
			clearInput(6)
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("File name")
	})

	test("Esc closes and leaves query and selection unchanged", async () => {
		const root = makeFiles(["alpha.md", "beta.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={root} readFile={async () => ""} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		expect(readerTitleContains(setup!.captureCharFrame(), "alpha.md")).toBe(true)
		await openRename()
		await act(async () => {
			clearInput(8)
			typeName("zzz")
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).not.toContain("enter rename  esc cancel")
		expect(readerTitleContains(frame, "alpha.md")).toBe(true)
		expect(existsSync(join(root, "alpha.md"))).toBe(true)
		expect(existsSync(join(root, "zzz.md"))).toBe(false)
	})

	test("Enter on identical basename closes as a no-op", async () => {
		const root = makeFiles(["same.md"])
		writeFileSync(join(root, "same.md"), "keep")
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={root} readFile={async () => ""} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).not.toContain("enter rename  esc cancel")
		expect(await Bun.file(join(root, "same.md")).text()).toBe("keep")
	})

	test("path-shaped and hidden names stay open with errors", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={makeFiles(["a.md"])} readFile={async () => ""} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			clearInput(4)
			typeName("notes/foo")
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("name must be a single file name")
		expect(setup!.captureCharFrame()).toContain("enter rename  esc cancel")

		await act(async () => {
			clearInput(9)
			typeName(".hidden")
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("hidden names aren't supported yet")
	})

	test("renames a nested file in place and selects the new path", async () => {
		const root = makeFiles(["notes/foo.md"])
		writeFileSync(join(root, "notes/foo.md"), "body")
		const launched: string[] = []
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={async () => ""}
					onQuit={() => {}}
					disableNoticeAutoClear
					launchEditor={async (options) => {
						if (options.filePath) launched.push(options.filePath)
						return { ok: true, exitCode: 0 }
					}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			clearInput(6)
			typeName("bar")
			setup!.mockInput.pressEnter()
		})
		await waitUntil(() => existsSync(join(root, "notes/bar.md")), "notes/bar.md")
		expect(existsSync(join(root, "notes/foo.md"))).toBe(false)
		expect(await Bun.file(join(root, "notes/bar.md")).text()).toBe("body")
		await waitUntil(
			() => readerTitleContains(setup!.captureCharFrame(), "notes/bar.md"),
			"selected notes/bar.md",
		)
		expect(launched).toEqual([])
		expect(setup!.captureCharFrame()).toContain("renamed to bar.md")
	})

	test("destination collision stays open with already exists", async () => {
		const root = makeFiles(["a.md", "b.md"])
		writeFileSync(join(root, "a.md"), "A")
		writeFileSync(join(root, "b.md"), "B")
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={root} readFile={async () => ""} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			clearInput(4)
			typeName("b")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("already exists")
		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("already exists")
		expect(setup!.captureCharFrame()).toContain("enter rename  esc cancel")
		expect(await Bun.file(join(root, "a.md")).text()).toBe("A")
		expect(await Bun.file(join(root, "b.md")).text()).toBe("B")
	})

	test("a hiding filter warns, then becomes the new basename after rename", async () => {
		const root = makeFiles(["readme.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={root} readFile={async () => ""} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("/")
			typeName("readme")
			setup!.mockInput.pressEscape()
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			clearInput(9)
			typeName("notes")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("filter will change to notes.md")
		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await waitUntil(() => existsSync(join(root, "notes.md")), "notes.md")
		// The file moves before house updates the filter and the title.
		await waitUntil(() => {
			const frame = setup!.captureCharFrame()
			return frame.includes("> notes.md") && readerTitleContains(frame, "notes.md")
		}, "the filter and title to follow the rename")
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("> notes.md")
		expect(readerTitleContains(frame, "notes.md")).toBe(true)
	})

	test("membership timeout keeps the rename and reports an Error Notice", async () => {
		const root = makeFiles(["visible.md"])
		writeFileSync(join(root, ".gitignore"), "ghost.md\n")
		initRepo(root)
		writeFileSync(join(root, "visible.md"), "x")
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={async () => ""}
					onQuit={() => {}}
					disableNoticeAutoClear
					newFileMembershipTimeoutMs={120}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			clearInput(10)
			typeName("ghost")
			setup!.mockInput.pressEnter()
		})
		await waitUntil(
			() =>
				setup!.captureCharFrame().includes("renamed to ghost.md, but it isn't in the file list"),
			"timeout Error Notice",
		)
		expect(existsSync(join(root, "ghost.md"))).toBe(true)
		expect(existsSync(join(root, "visible.md"))).toBe(false)
	})

	test("prompt swallows quit, palette, and movement keys while typing", async () => {
		let quit = 0
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md", "b.md"])}
					readFile={async () => ""}
					onQuit={() => {
						quit += 1
					}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			setup!.mockInput.pressKey("q")
			setup!.mockInput.pressKey("?")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("q?")
		await act(async () => {
			setup!.mockInput.pressKey("c", { ctrl: true })
			setup!.mockInput.pressKey("p", { ctrl: true })
			setup!.mockInput.pressArrow("down")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("q?")
		expect(frame).toContain("enter rename  esc cancel")
		expect(frame).not.toContain(" Commands ")
		expect(quit).toBe(0)
		expect(readerTitleContains(frame, "a.md")).toBe(true)
	})

	test("left/right arrows move the caret inside the name field", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={makeFiles(["ab.md"])} readFile={async () => ""} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			for (let i = 0; i < 5; i++) setup!.mockInput.pressArrow("left")
			setup!.mockInput.pressKey("x")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("xab.md")
	})

	test("renaming retargets HTML preview when it serves the Action Target", async () => {
		const root = makeFiles(["a.md", "other.md"])
		writeFileSync(join(root, "a.md"), "A")
		const source = join(root, "a.md")
		const dest = join(root, "renamed.md")
		const setTargets: string[] = []
		let current = source
		const preview = {
			url: "http://localhost:0",
			setTarget: (path: string) => {
				setTargets.push(path)
				current = path
			},
			currentTarget: () => current,
			stop: async () => {},
		}
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={async () => ""}
					onQuit={() => {}}
					initialPreviewServer={preview}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			clearInput(4)
			typeName("renamed")
			setup!.mockInput.pressEnter()
		})
		await waitUntil(() => existsSync(dest), "renamed.md")
		// The file moves before house retargets the preview.
		await waitUntil(() => setTargets.length > 0, "the preview to retarget")
		expect(setTargets).toEqual([dest])
	})

	test("renaming leaves HTML preview alone when it serves another file", async () => {
		const root = makeFiles(["a.md", "other.md"])
		writeFileSync(join(root, "a.md"), "A")
		const setTargets: string[] = []
		const other = join(root, "other.md")
		const preview = {
			url: "http://localhost:0",
			setTarget: (path: string) => setTargets.push(path),
			currentTarget: () => other,
			stop: async () => {},
		}
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={async () => ""}
					onQuit={() => {}}
					initialPreviewServer={preview}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await openRename()
		await act(async () => {
			clearInput(4)
			typeName("renamed")
			setup!.mockInput.pressEnter()
		})
		await waitUntil(() => existsSync(join(root, "renamed.md")), "renamed.md")
		expect(setTargets).toEqual([])
	})

	test("renaming while the preview server loads starts it on the new name", async () => {
		const root = makeFiles(["a.md", "other.md"])
		writeFileSync(join(root, "a.md"), "A")
		const dest = join(root, "renamed.md")
		const gate = deferred<void>()
		const { preview, load } = fakePreviewLoader("http://localhost:4", gate.promise)
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={async () => ""}
					onQuit={() => {}}
					loadPreviewServer={load}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await pressServeWithoutLauncher(() =>
			waitForCondition(() => preview.loads === 1, "the server load"),
		)
		await openRename()
		await act(async () => {
			clearInput(4)
			typeName("renamed")
			setup!.mockInput.pressEnter()
		})
		const renamedFrame = await waitForFrame((frame) => readerTitleContains(frame, "renamed.md"))
		expect(readerTitleContains(renamedFrame, "renamed.md")).toBe(true)
		await withoutBrowserLauncher(async () => {
			gate.resolve()
			await waitForCondition(() => preview.started.length === 1, "the server start")
		})
		expect(preview.started).toEqual([dest])
	})

	test("a rename that finishes after its prompt was dismissed still moves the loading preview", async () => {
		const root = makeFiles(["a.md", "other.md"])
		const source = join(root, "a.md")
		const dest = join(root, "renamed.md")
		const gate = deferred<void>()
		const { preview, load } = fakePreviewLoader("http://localhost:6", gate.promise)
		const renameRequested = deferred<void>()
		const rename = deferred<void>()
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={async () => ""}
					onQuit={() => {}}
					disableNoticeAutoClear
					renameFile={async () => {
						renameRequested.resolve()
						await rename.promise
						return { ok: true, from: source, to: dest }
					}}
					loadPreviewServer={load}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await pressServeWithoutLauncher(() =>
			waitForCondition(() => preview.loads === 1, "the server load"),
		)
		await openRename()
		await act(async () => {
			clearInput(4)
			typeName("renamed")
			setup!.mockInput.pressEnter()
		})
		await act(async () => {
			await renameRequested.promise
		})
		await act(async () => {
			setup!.mockInput.pressEscape()
		})
		await waitForCondition(
			() => !setup!.captureCharFrame().includes("esc cancel"),
			"the rename prompt to close",
		)
		await act(async () => {
			rename.resolve()
		})
		const frame = await waitForFrameContaining("renamed to renamed.md")
		expect(frame).toContain("renamed to renamed.md")
		await withoutBrowserLauncher(async () => {
			gate.resolve()
			await waitForCondition(() => preview.started.length === 1, "the server start")
		})
		expect(preview.started).toEqual([dest])
	})

	test("palette lists Rename… when a file is selected", async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={makeFiles(["a.md"])} readFile={async () => ""} onQuit={() => {}} />,
				{ width: 120, height: 40 },
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("Rename…")
	})
})
