import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { act } from "react"
import { Browser } from "../src/Browser.tsx"
import type { EditorRunResult, OpenInEditorOptions } from "../src/io/editor.ts"
import { resolveThemeDocument, themeDefinitions } from "@carlesandres/tui-kit"
import { colors, setActiveTheme } from "../src/theme/colors.ts"
import { themeAtom } from "../src/theme/atom.ts"
import { destroyTestRenderer } from "./helpers/opentui-test-cleanup.ts"
import {
	type BrowserTestSetup,
	VIEWPORT,
	deferred,
	fakePreviewLoader,
	makeFiles,
	makeReader,
	pressServeWithoutLauncher,
	readerTitleContains,
	registerBrowserTestHooks,
	renderBrowser,
	settleBrowser,
	sidebarIsVisible,
	stepFrame,
	waitForCondition,
	waitForFrame,
	waitForFrameContaining,
	yieldMacrotask,
} from "./helpers/browser.ts"

let setup: BrowserTestSetup | null = null
registerBrowserTestHooks(
	() => setup,
	() => {
		setup = null
	},
)

describe("Browser — open in browser (shift+o)", () => {
	test("shift+o retargets the running preview to the selected file", async () => {
		const root = makeFiles(["a.md", "b.md"])
		const setTargets: string[] = []
		let current = join(root, "b.md")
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
					readFile={makeReader({ "a.md": "# A", "b.md": "# B" })}
					order="tree"
					initialPreviewServer={preview}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForFrame((frame) => readerTitleContains(frame, "a.md"))
		const frame = await pressServeWithoutLauncher(() =>
			waitForFrameContaining("serving a.md at http://localhost:0"),
		)
		expect(setTargets).toEqual([join(root, "a.md")])
		expect(frame).toContain("serving a.md at http://localhost:0")
	})

	test("the first shift+o loads the preview server and starts it on the selected file", async () => {
		const root = makeFiles(["a.md", "b.md"])
		const { preview, load } = fakePreviewLoader("http://localhost:1")
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={makeReader({ "a.md": "# A", "b.md": "# B" })}
					loadPreviewServer={load}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForFrame((frame) => readerTitleContains(frame, "a.md"))
		expect(preview.loads).toBe(0)
		const frame = await pressServeWithoutLauncher(() =>
			waitForFrameContaining("serving at http://localhost:1"),
		)
		expect(frame).toContain("serving at http://localhost:1")
		expect(preview.loads).toBe(1)
		expect(preview.started).toEqual([join(root, "a.md")])
		expect(preview.startedRoots).toEqual([root])
	})

	test("a second shift+o while the server loads serves the newer selection once", async () => {
		const root = makeFiles(["a.md", "b.md"])
		const gate = deferred<void>()
		const { preview, load } = fakePreviewLoader("http://localhost:2", gate.promise)
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={makeReader({ "a.md": "# A", "b.md": "# B" })}
					loadPreviewServer={load}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForFrame((frame) => readerTitleContains(frame, "a.md"))
		await pressServeWithoutLauncher(() =>
			waitForCondition(() => preview.loads === 1, "the server load"),
		)
		await act(async () => {
			setup!.mockInput.pressKey("j")
		})
		await waitForFrame((frame) => readerTitleContains(frame, "b.md"))
		await pressServeWithoutLauncher(async () => {
			gate.resolve()
			await waitForCondition(() => preview.serving === join(root, "b.md"), "b.md being served")
		})
		expect(preview.loads).toBe(1)
		expect(preview.started).toEqual([join(root, "b.md")])
		expect(preview.startedRoots).toEqual([root])
	})

	test("a preview server that finishes loading after unmount is not started", async () => {
		const root = makeFiles(["a.md"])
		const gate = deferred<void>()
		const { preview, load } = fakePreviewLoader("http://localhost:3", gate.promise)
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={makeReader({ "a.md": "# A" })}
					loadPreviewServer={load}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForFrame((frame) => readerTitleContains(frame, "a.md"))
		await pressServeWithoutLauncher(() =>
			waitForCondition(() => preview.loads === 1, "the server load"),
		)
		await destroyTestRenderer(setup)
		setup = null
		gate.resolve()
		await yieldMacrotask()
		expect(preview.started).toEqual([])
	})

	test("a preview server that fails to load is reported and the next shift+o tries again", async () => {
		const root = makeFiles(["a.md"])
		const { load } = fakePreviewLoader("http://localhost:5")
		let attempts = 0
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={root}
					readFile={makeReader({ "a.md": "# A" })}
					loadPreviewServer={() =>
						++attempts === 1 ? Promise.reject(new Error("no preview module")) : load()
					}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await waitForFrame((frame) => readerTitleContains(frame, "a.md"))
		const failed = await pressServeWithoutLauncher(() => waitForFrameContaining("serve failed"))
		expect(failed).toContain("serve failed: Error: no preview module")
		const frame = await pressServeWithoutLauncher(() =>
			waitForFrameContaining("serving at http://localhost:5"),
		)
		expect(frame).toContain("serving at http://localhost:5")
	})
})

describe("Browser — quit", () => {
	test("q invokes onQuit", async () => {
		let calls = 0
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {
						calls++
					}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("q")
		})
		expect(calls).toBe(1)
	})

	test("ctrl+c invokes onQuit", async () => {
		let calls = 0
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {
						calls++
					}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressCtrlC()
		})
		expect(calls).toBe(1)
	})
})

describe("Browser — editor", () => {
	const withEditor = async (fn: () => Promise<void>) => {
		const prevEditor = process.env.EDITOR
		process.env.EDITOR = "true"
		try {
			await fn()
		} finally {
			if (prevEditor === undefined) delete process.env.EDITOR
			else process.env.EDITOR = prevEditor
		}
	}

	const renderWithFile = async () => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
	}

	test("E while a terminal transition is pending shows an Error Notice and leaves the renderer alone", () =>
		withEditor(async () => {
			await renderWithFile()
			let resumes = 0
			setup!.renderer.suspend = () => {
				throw new Error("pending transition")
			}
			setup!.renderer.resume = async () => {
				resumes++
			}
			await act(async () => {
				setup!.mockInput.pressKey("e", { shift: true })
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("editor unavailable right now, try again")
			expect(resumes).toBe(0)
		}))

	test("E tries to resume the renderer when suspending fails part-way", () =>
		withEditor(async () => {
			await renderWithFile()
			let resumes = 0
			setup!.renderer.suspend = () => Promise.reject(new Error("boom"))
			setup!.renderer.resume = async () => {
				resumes++
			}
			await act(async () => {
				setup!.mockInput.pressKey("e", { shift: true })
			})
			await stepFrame(setup!.renderOnce)
			expect(setup!.captureCharFrame()).toContain("could not open the editor")
			expect(resumes).toBe(1)
		}))

	const withoutEditorVars = async (fn: () => Promise<void>) => {
		const prevEditor = process.env.EDITOR
		const prevVisual = process.env.VISUAL
		delete process.env.EDITOR
		delete process.env.VISUAL
		try {
			await fn()
		} finally {
			if (prevEditor === undefined) delete process.env.EDITOR
			else process.env.EDITOR = prevEditor
			if (prevVisual === undefined) delete process.env.VISUAL
			else process.env.VISUAL = prevVisual
		}
	}

	const renderForEditor = async (opts: {
		readonly findExecutable: (name: string) => string | null
		readonly launched: OpenInEditorOptions[]
		readonly result?: EditorRunResult
		readonly editorStaysOpenUntil?: Promise<void>
	}) => {
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={makeFiles(["a.md"])}
					readFile={makeReader({ "a.md": "x" })}
					onQuit={() => {}}
					disableNoticeAutoClear
					findExecutable={opts.findExecutable}
					launchEditor={async (options) => {
						opts.launched.push(options)
						await opts.editorStaysOpenUntil
						return opts.result ?? { ok: true, exitCode: 0 }
					}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressKey("e", { shift: true })
		})
	}

	test("E with no editor variables opens the first installed fallback and names it", () =>
		withoutEditorVars(async () => {
			const launched: OpenInEditorOptions[] = []
			await renderForEditor({
				findExecutable: (name) => (name === "nano" || name === "vi" ? `/usr/bin/${name}` : null),
				launched,
			})
			const frame = await waitForFrameContaining("opened in nano")
			expect(frame).toContain("opened in nano · set $EDITOR to choose your editor")
			expect(launched).toHaveLength(1)
			expect(launched[0]!.editor).toEqual({ cmd: "nano", args: [], source: "fallback" })
			expect(launched[0]!.filePath).toEndWith("a.md")
		}))

	test("the fallback Success Notice appears only once the editor closes", () =>
		withoutEditorVars(async () => {
			const launched: OpenInEditorOptions[] = []
			const closeEditor = deferred<void>()
			await renderForEditor({
				findExecutable: (name) => (name === "vim" ? "/usr/bin/vim" : null),
				launched,
				editorStaysOpenUntil: closeEditor.promise,
			})
			await waitForFrame(() => launched.length > 0)
			expect(launched).toHaveLength(1)
			expect(setup!.captureCharFrame()).not.toContain("opened in")
			await act(async () => {
				closeEditor.resolve()
			})
			const frame = await waitForFrameContaining("opened in vim")
			expect(frame).toContain("opened in vim · set $EDITOR to choose your editor")
		}))

	test("E with no editor variables and no fallback installed shows an Error Notice", () =>
		withoutEditorVars(async () => {
			const launched: OpenInEditorOptions[] = []
			await renderForEditor({ findExecutable: () => null, launched })
			const frame = await waitForFrameContaining("no editor found")
			expect(frame).toContain("no editor found · set $EDITOR or install vim or nano")
			expect(launched).toHaveLength(0)
		}))

	test("E with $EDITOR set uses it and its Success Notice has no fallback hint", () =>
		withoutEditorVars(async () => {
			process.env.EDITOR = "true"
			const launched: OpenInEditorOptions[] = []
			const looked: string[] = []
			await renderForEditor({
				findExecutable: (name) => {
					looked.push(name)
					return `/usr/bin/${name}`
				},
				launched,
			})
			const frame = await waitForFrameContaining("opened in true")
			expect(frame).toContain("opened in true")
			expect(launched).toHaveLength(1)
			expect(launched[0]!.editor).toEqual({ cmd: "true", args: [], source: "EDITOR" })
			expect(looked).toEqual([])
			expect(frame).not.toContain("set $EDITOR to choose your editor")
		}))

	test("E with $EDITOR set to no command names the variable instead of 'no editor found'", () =>
		withoutEditorVars(async () => {
			process.env.EDITOR = '""'
			const launched: OpenInEditorOptions[] = []
			await renderForEditor({ findExecutable: (name) => `/usr/bin/${name}`, launched })
			const frame = await waitForFrameContaining("$EDITOR has no command in it")
			expect(frame).toContain("$EDITOR has no command in it")
			expect(frame).not.toContain("no editor found")
			expect(launched).toHaveLength(0)
		}))

	test("E with a $EDITOR program that doesn't exist names it and the variable", () =>
		withoutEditorVars(async () => {
			process.env.EDITOR = "vimm"
			const launched: OpenInEditorOptions[] = []
			await renderForEditor({
				findExecutable: () => null,
				launched,
				result: { ok: false, reason: "not-found", detail: "ENOENT" },
			})
			expect(await waitForFrameContaining('$EDITOR "vimm" not found')).toContain('$EDITOR "vimm" not found')
		}))

	test("E whose $VISUAL editor exits non-zero names the program and the variable", () =>
		withoutEditorVars(async () => {
			process.env.VISUAL = "vim"
			const launched: OpenInEditorOptions[] = []
			await renderForEditor({
				findExecutable: () => null,
				launched,
				result: { ok: false, reason: "non-zero", detail: "1" },
			})
			expect(await waitForFrameContaining("vim (from $VISUAL) exited 1")).toContain("vim (from $VISUAL) exited 1")
		}))

	test("E whose fallback editor exits non-zero says it was the fallback", () =>
		withoutEditorVars(async () => {
			const launched: OpenInEditorOptions[] = []
			await renderForEditor({
				findExecutable: (name) => (name === "vim" ? "/usr/bin/vim" : null),
				launched,
				result: { ok: false, reason: "non-zero", detail: "1" },
			})
			const frame = await waitForFrameContaining("vim (fallback) exited 1")
			expect(frame).toContain("vim (fallback) exited 1")
			expect(frame).not.toContain("set $EDITOR to choose your editor")
		}))
})

describe("Browser — command palette", () => {
	test("ctrl+p opens the palette and shows the Commands title", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("Commands")
		expect(frame).toContain("Navigation")
		expect(frame).toContain("View")
		// Default-visible command titles from the annotation map are shown.
		expect(frame).toContain("Toggle sidebar")
		expect(frame).toContain("Filter files…")
	})

	test("`?` opens the palette from idle navigation", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("?")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("Commands")
		expect(frame).toContain("Toggle sidebar")
	})

	test("`?` types into the palette query and does not close it", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain(" Commands ")

		await act(async () => {
			setup!.mockInput.pressKey("?")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain(" Commands ")
		expect(frame).toContain("> ?")
	})

	test("palette body accounts for group headers and spacers when sizing", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				// Height must fit every empty-query row (commands + category
				// headers + spacers), including Reload file, Rename… and Move to trash… in the File group,
				// plus the query and blank rows, the dialog's border, rule and hints, and its 2-row margins.
				{ width: 120, height: 47 },
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("App")
		expect(frame).toContain("Quit")
	})

	test("typing keeps headers only for categories with matching commands", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("Navigation")

		await act(async () => {
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressKey("h")
			setup!.mockInput.pressKey("e")
			setup!.mockInput.pressKey("m")
			setup!.mockInput.pressKey("e")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("Next theme")
		expect(frame).toContain("Appearance")
		expect(frame).not.toContain("Navigation")
	})

	test("Esc closes the palette", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("Commands")

		await act(async () => {
			setup!.mockInput.pressEscape()
			// Escape is `\x1b`, the lead of escape sequences. The parser waits
			// before emitting — see the existing filter tests.
			await new Promise<void>((resolve) => setTimeout(resolve, 60))
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).not.toContain(" Commands ")
	})

	test("typing narrows the palette list by fuzzy match", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressKey("h")
			setup!.mockInput.pressKey("e")
			setup!.mockInput.pressKey("m")
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("Next theme")
		expect(frame).toContain("Appearance")
		// Non-matching commands drop out.
		expect(frame).not.toContain("Quit")
		expect(frame).not.toContain("Toggle sidebar")
	})

	test("Return runs the selected command (quit fires onQuit)", async () => {
		let quitCalls = 0
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x" })}
					onQuit={() => {
						quitCalls++
					}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		// Filter to a single "Quit" match, then Return.
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			setup!.mockInput.pressKey("q")
			setup!.mockInput.pressKey("u")
			setup!.mockInput.pressKey("i")
			setup!.mockInput.pressKey("t")
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(quitCalls).toBe(1)
	})

	test("Return on Open file applies the sidebar auto-hide policy", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			for (const char of "open file") setup!.mockInput.pressKey(char)
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("Open file")

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(sidebarIsVisible(setup!.captureCharFrame())).toBe(false)
	})

	test("Return runs Copy file contents and copies the selected file's raw contents", async () => {
		const copied: string[] = []
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "# Read me\n\nBody\n" })}
					copyText={async (text) => {
						copied.push(text)
						return "copied"
					}}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			for (const key of "copy file contents") setup!.mockInput.pressKey(key)
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("Copy file contents")

		await act(async () => {
			setup!.mockInput.pressEnter()
			await new Promise<void>((resolve) => setTimeout(resolve, 1))
		})
		await stepFrame(setup!.renderOnce)

		expect(copied).toEqual(["# Read me\n\nBody\n"])
		expect(setup!.captureCharFrame()).toContain("copied README.md")
	})

	test("Copy file contents shows a plain Error Notice when nothing could copy", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "# Read me\n" })}
					copyText={async () => "failed"}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			for (const key of "copy file contents") setup!.mockInput.pressKey(key)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressEnter()
			await new Promise<void>((resolve) => setTimeout(resolve, 1))
		})
		const frame = await waitForFrameContaining("copy failed: no clipboard available")
		expect(frame).toContain("copy failed: no clipboard available")
	})

	test("Copy file contents shows a specific read Error Notice", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={async () => Promise.reject(new Error("ENOENT"))}
					copyText={async () => {
						throw new Error("should not reach clipboard")
					}}
					onQuit={() => {}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			for (const key of "copy file contents") setup!.mockInput.pressKey(key)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressEnter()
			await new Promise<void>((resolve) => setTimeout(resolve, 1))
		})
		const frame = await waitForFrameContaining("copy failed: cannot read README.md")
		expect(frame).toContain("copy failed: cannot read README.md")
	})

	test("Return runs the highlighted grouped command", async () => {
		let quitCalls = 0
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser
					root={files}
					readFile={makeReader({ "README.md": "x" })}
					onQuit={() => {
						quitCalls++
					}}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("▸ Filter files…")

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)

		const frame = setup!.captureCharFrame()
		expect(quitCalls).toBe(0)
		expect(frame).not.toContain(" Commands ")
		expect(frame).toContain("> ")
	})

	test("filtered grouped selection highlights and runs the selected command", async () => {
		const startIdx = themeDefinitions.findIndex((theme, index) => {
			const previous =
				themeDefinitions[(index - 1 + themeDefinitions.length) % themeDefinitions.length]
			return (
				previous !== undefined &&
				resolveThemeDocument(theme.document, "dark").background.base.toString() !==
					resolveThemeDocument(previous.document, "dark").background.base.toString()
			)
		})
		const index = startIdx >= 0 ? startIdx : 0
		const startTheme = themeDefinitions[index]!
		const previousTheme =
			themeDefinitions[(index - 1 + themeDefinitions.length) % themeDefinitions.length]!
		setActiveTheme(startTheme, "dark")
		const initialValues = [[themeAtom, { id: startTheme.id, tone: "dark" }]] as Iterable<
			readonly [any, any]
		>
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
				initialValues,
			)
		})
		await stepFrame(setup!.renderOnce)
		const before = colors.background.base.toString()

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressKey("h")
			setup!.mockInput.pressKey("e")
			setup!.mockInput.pressKey("m")
			setup!.mockInput.pressKey("e")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("Appearance")

		await act(async () => {
			setup!.mockInput.pressArrow("down")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("▸ Previous theme")

		await act(async () => {
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)
		expect(colors.background.base.toString()).not.toBe(before)
		expect(colors.background.base.toString()).toBe(
			resolveThemeDocument(previousTheme.document, "dark").background.base.toString(),
		)
	})

	test("rapid Down then Return runs the highlighted command, not the previous command", async () => {
		const startIdx = themeDefinitions.findIndex((theme, index) => {
			const previous =
				themeDefinitions[(index - 1 + themeDefinitions.length) % themeDefinitions.length]
			return (
				previous !== undefined &&
				resolveThemeDocument(theme.document, "dark").background.base.toString() !==
					resolveThemeDocument(previous.document, "dark").background.base.toString()
			)
		})
		const index = startIdx >= 0 ? startIdx : 0
		const startTheme = themeDefinitions[index]!
		const previousTheme =
			themeDefinitions[(index - 1 + themeDefinitions.length) % themeDefinitions.length]!
		setActiveTheme(startTheme, "dark")
		const initialValues = [[themeAtom, { id: startTheme.id, tone: "dark" }]] as Iterable<
			readonly [any, any]
		>
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
				initialValues,
			)
		})
		await stepFrame(setup!.renderOnce)

		// These keys can arrive in one React batch in a real terminal. Palette
		// navigation must update the command index synchronously before Return
		// reads it, otherwise Return runs the previous row (`Next theme`).
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
			setup!.mockInput.pressKey("t")
			setup!.mockInput.pressKey("h")
			setup!.mockInput.pressKey("e")
			setup!.mockInput.pressKey("m")
			setup!.mockInput.pressKey("e")
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain("▸ Next theme")

		await act(async () => {
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressEnter()
		})
		await stepFrame(setup!.renderOnce)

		expect(colors.background.base.toString()).toBe(
			resolveThemeDocument(previousTheme.document, "dark").background.base.toString(),
		)
	})

	test("ctrl+p a second time closes the palette (toggle)", async () => {
		const files = makeFiles(["README.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "README.md": "x" })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain(" Commands ")

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).not.toContain(" Commands ")
	})

	test("regression: arrow keys in the palette do NOT scroll the reader", async () => {
		// Bug: opentui's <scrollbox focused> consumes arrow keys *before* React's
		// useKeyboard fires, so palette navigation also scrolled the reader.
		// Fix: the scrollbox unfocuses while the palette is open.
		// This test would fail with `focused={readerActive}` and passes with
		// `focused={readerActive && !paletteOpen}`.
		// Avoid `_` in the marker — markdown italicizes underscore-delimited
		// runs and our scrubber drops them from the rendered cells.
		const longContent = Array.from(
			{ length: 80 },
			(_, i) => `MARKER${String(i).padStart(2, "0")}`,
		).join("\n")
		const files = makeFiles(["doc.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "doc.md": longContent })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await waitForFrameContaining("MARKER00")

		// Move focus to the reader so the scrollbox is "focused" (the
		// preconditioned state that exhibits the bug). Right-arrow from the
		// sidebar moves focus to the reader.
		await act(async () => {
			setup!.mockInput.pressArrow("right")
		})
		await stepFrame(setup!.renderOnce)
		const beforeFrame = setup!.captureCharFrame()
		expect(beforeFrame).toContain("MARKER00")

		// Open the palette and arrow down a bunch.
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		await act(async () => {
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
		})
		await stepFrame(setup!.renderOnce)
		const duringFrame = setup!.captureCharFrame()
		// Palette is up.
		expect(duringFrame).toContain(" Commands ")

		// Close palette before asserting on the underlying reader surface; the
		// grouped palette can legitimately cover the top reader line.
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const afterFrame = await waitForFrameContaining("MARKER00")
		expect(afterFrame).not.toContain(" Commands ")
		// Reader has NOT scrolled. With the old `focused={readerActive}` code,
		// MARKER00 would have scrolled out of the visible viewport.
		expect(afterFrame).toContain("MARKER00")
	})

	test("regression: arrow keys with palette open do NOT scroll the reader", async () => {
		// Same root cause as the other palette regression: the scrollbox must
		// unfocus while the palette owns arrow-key handling.
		const longContent = Array.from(
			{ length: 80 },
			(_, i) => `MARKER${String(i).padStart(2, "0")}`,
		).join("\n")
		const files = makeFiles(["doc.md"])
		await act(async () => {
			setup = await renderBrowser(
				<Browser root={files} readFile={makeReader({ "doc.md": longContent })} onQuit={() => {}} />,
				VIEWPORT,
			)
		})
		await settleBrowser()

		await act(async () => {
			setup!.mockInput.pressArrow("right")
		})
		await stepFrame(setup!.renderOnce)
		expect(await waitForFrameContaining("MARKER00")).toContain("MARKER00")

		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		expect(setup!.captureCharFrame()).toContain(" Commands ")
		await act(async () => {
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
			setup!.mockInput.pressArrow("down")
		})
		await stepFrame(setup!.renderOnce)

		// Close palette before asserting on the underlying reader surface.
		await act(async () => {
			setup!.mockInput.pressKey("p", { ctrl: true })
		})
		await stepFrame(setup!.renderOnce)
		const frame = await waitForFrameContaining("MARKER00")
		expect(frame).not.toContain(" Commands ")
		// Reader did not scroll — first line is still at the top.
		expect(frame).toContain("MARKER00")
	})
})
