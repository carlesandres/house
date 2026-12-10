/**
 * Tests for the editor resolver (`$VISUAL` / `$EDITOR`, then the fallback
 * list) and POSIX shell-split.
 *
 * Spawn argv/cwd construction is covered via `planEditorLaunch`. The
 * actual TTY hand-off is exercised by the PTY smoke tests.
 */

import { describe, expect, test } from "bun:test"
import {
	editorClosedNotice,
	editorFailedNotice,
	FALLBACK_EDITORS,
	openInEditor,
	planEditorLaunch,
	resolveEditor,
	splitEditorString,
	unresolvedEditorNotice,
	type ResolvedEditor,
} from "../src/io/editor.ts"

describe("splitEditorString", () => {
	test("bare command", () => {
		expect(splitEditorString("vim")).toEqual(["vim"])
	})

	test("command with flags", () => {
		expect(splitEditorString("code --wait")).toEqual(["code", "--wait"])
		expect(splitEditorString("nvim -u NONE -p")).toEqual(["nvim", "-u", "NONE", "-p"])
	})

	test("collapses runs of whitespace and tabs", () => {
		expect(splitEditorString("vim   --noplugin\t-u\tNONE")).toEqual([
			"vim",
			"--noplugin",
			"-u",
			"NONE",
		])
	})

	test("double-quoted path with spaces", () => {
		expect(splitEditorString('"/Applications/Sublime Text/subl" --wait')).toEqual([
			"/Applications/Sublime Text/subl",
			"--wait",
		])
	})

	test("single-quoted args are literal", () => {
		expect(splitEditorString("vim '+set ft=markdown'")).toEqual(["vim", "+set ft=markdown"])
	})

	test("backslash escapes space outside quotes", () => {
		expect(splitEditorString("/usr/local/bin/My\\ Editor --wait")).toEqual([
			"/usr/local/bin/My Editor",
			"--wait",
		])
	})

	test('double-quoted escapes for \\" and \\\\', () => {
		expect(splitEditorString('vim "say \\"hi\\""')).toEqual(["vim", 'say "hi"'])
		expect(splitEditorString('vim "a\\\\b"')).toEqual(["vim", "a\\b"])
	})

	test("empty input → no tokens", () => {
		expect(splitEditorString("")).toEqual([])
		expect(splitEditorString("   \t  ")).toEqual([])
	})

	test("unbalanced quote emits the partial token rather than throwing", () => {
		// `sh` would error; we defer the error to spawn so callers see a
		// real ENOENT/etc. with the bad argv instead of a swallowed parse.
		expect(splitEditorString('vim "unterminated')).toEqual(["vim", "unterminated"])
	})

	test("adjacent quoted+unquoted segments coalesce into one token", () => {
		// POSIX behavior: `foo"bar baz"` → `foobar baz`. Rare in $EDITOR but
		// worth pinning so we don't regress to whitespace-only splitting.
		expect(splitEditorString('pre"fix mid"post')).toEqual(["prefix midpost"])
	})
})

describe("resolveEditor", () => {
	/** A PATH lookup that finds only the given names. */
	const installed =
		(...names: string[]) =>
		(name: string): string | null =>
			names.includes(name) ? `/usr/bin/${name}` : null
	const nothingInstalled = installed()
	const resolved = (editor: ResolvedEditor) => ({ ok: true, editor }) as const

	test("$VISUAL wins over $EDITOR", () => {
		const r = resolveEditor({ VISUAL: "code --wait", EDITOR: "vim" }, nothingInstalled)
		expect(r).toEqual(resolved({ cmd: "code", args: ["--wait"], source: "VISUAL" }))
	})

	test("falls back to $EDITOR when $VISUAL is unset", () => {
		expect(resolveEditor({ EDITOR: "vim" }, nothingInstalled)).toEqual(
			resolved({ cmd: "vim", args: [], source: "EDITOR" }),
		)
	})

	test("falls back to $EDITOR when $VISUAL is empty / whitespace-only", () => {
		// Empty $VISUAL is common in dotfiles that conditionally export it;
		// honoring it as 'set' would block the $EDITOR fallback. Trim and
		// treat as unset.
		const expected = resolved({ cmd: "micro", args: [], source: "EDITOR" })
		expect(resolveEditor({ VISUAL: "", EDITOR: "micro" }, nothingInstalled)).toEqual(expected)
		expect(resolveEditor({ VISUAL: "   ", EDITOR: "micro" }, nothingInstalled)).toEqual(expected)
	})

	test("a set variable wins over installed fallback editors", () => {
		let lookups = 0
		const find = (name: string) => {
			lookups++
			return installed("vim", "nano", "vi")(name)
		}
		expect(resolveEditor({ EDITOR: "micro" }, find)).toEqual(
			resolved({ cmd: "micro", args: [], source: "EDITOR" }),
		)
		expect(lookups).toBe(0)
	})

	test("a set variable that parses to no command reports that variable, without a fallback", () => {
		expect(resolveEditor({ VISUAL: '""' }, installed("vim"))).toEqual({
			ok: false,
			reason: "no-command",
			variable: "VISUAL",
		})
		expect(resolveEditor({ EDITOR: "''" }, installed("vim"))).toEqual({
			ok: false,
			reason: "no-command",
			variable: "EDITOR",
		})
	})

	test("trims surrounding whitespace before splitting", () => {
		expect(resolveEditor({ EDITOR: "  vim --noplugin  " }, nothingInstalled)).toEqual(
			resolved({ cmd: "vim", args: ["--noplugin"], source: "EDITOR" }),
		)
	})

	test("the fallback list is vim, then nano, then vi", () => {
		expect(FALLBACK_EDITORS).toEqual(["vim", "nano", "vi"])
	})

	test("both unset → vim when vim is installed", () => {
		expect(resolveEditor({}, installed("vim", "nano", "vi"))).toEqual(
			resolved({ cmd: "vim", args: [], source: "fallback" }),
		)
	})

	test("both empty → nano when vim is missing", () => {
		expect(resolveEditor({ VISUAL: "", EDITOR: " " }, installed("nano", "vi"))).toEqual(
			resolved({ cmd: "nano", args: [], source: "fallback" }),
		)
	})

	test("both unset → vi when only vi is installed", () => {
		expect(resolveEditor({}, installed("vi"))).toEqual(
			resolved({ cmd: "vi", args: [], source: "fallback" }),
		)
	})

	test("looks up fallback names in order and stops at the first found", () => {
		const looked: string[] = []
		resolveEditor({}, (name) => {
			looked.push(name)
			return name === "nano" ? "/bin/nano" : null
		})
		expect(looked).toEqual(["vim", "nano"])
	})

	test("nothing set and nothing installed → none-found", () => {
		const none = { ok: false, reason: "none-found" } as const
		expect(resolveEditor({}, nothingInstalled)).toEqual(none)
		expect(resolveEditor({ VISUAL: "", EDITOR: "" }, nothingInstalled)).toEqual(none)
	})
})

describe("editor Notices", () => {
	const fromEditor: ResolvedEditor = { cmd: "vim", args: [], source: "EDITOR" }
	const fromVisual: ResolvedEditor = { cmd: "code", args: ["--wait"], source: "VISUAL" }
	const fallback: ResolvedEditor = { cmd: "vim", args: [], source: "fallback" }

	test("Success Notice: a fallback editor's names it and how to choose another", () => {
		expect(editorClosedNotice({ cmd: "nano", args: [], source: "fallback" })).toBe(
			"opened in nano · set $EDITOR to choose your editor",
		)
	})

	test("Success Notice: an editor from a variable is just named", () => {
		expect(editorClosedNotice(fromEditor)).toBe("opened in vim")
	})

	test("Success Notice: a program given by path shows only its file name", () => {
		const subl: ResolvedEditor = {
			cmd: "/Applications/Sublime Text/subl",
			args: ["--wait"],
			source: "VISUAL",
		}
		expect(editorClosedNotice(subl)).toBe("opened in subl")
	})

	test("Error Notice: nothing set and nothing installed mentions both ways out", () => {
		expect(unresolvedEditorNotice({ ok: false, reason: "none-found" })).toBe(
			"no editor found · set $EDITOR or install vim or nano",
		)
	})

	test("Error Notice: a set variable with no command names the variable", () => {
		expect(unresolvedEditorNotice({ ok: false, reason: "no-command", variable: "EDITOR" })).toBe(
			"$EDITOR has no command in it",
		)
		expect(unresolvedEditorNotice({ ok: false, reason: "no-command", variable: "VISUAL" })).toBe(
			"$VISUAL has no command in it",
		)
	})

	test("Error Notice: a missing program names it and its variable", () => {
		const notFound = { ok: false, reason: "not-found", detail: "ENOENT" } as const
		expect(editorFailedNotice({ cmd: "vimm", args: [], source: "EDITOR" }, notFound)).toBe(
			'$EDITOR "vimm" not found',
		)
		expect(editorFailedNotice(fallback, notFound)).toBe("vim (fallback) not found")
	})

	test("Error Notice: a non-zero exit names the program and where it came from", () => {
		const exited = { ok: false, reason: "non-zero", detail: "1" } as const
		expect(editorFailedNotice(fromEditor, exited)).toBe("vim (from $EDITOR) exited 1")
		expect(editorFailedNotice(fromVisual, exited)).toBe("code (from $VISUAL) exited 1")
		expect(editorFailedNotice(fallback, exited)).toBe("vim (fallback) exited 1")
	})

	test("Error Notice: a program that can't start says so with the error code", () => {
		expect(
			editorFailedNotice(fromEditor, { ok: false, reason: "spawn-failed", detail: "EACCES" }),
		).toBe("vim (from $EDITOR) could not start: EACCES")
	})
})

describe("openInEditor", () => {
	test("a program that doesn't exist is reported as not-found", async () => {
		const result = await openInEditor({
			editor: { cmd: "house-test-no-such-editor", args: [], source: "EDITOR" },
		})
		expect(result).toEqual({ ok: false, reason: "not-found", detail: "ENOENT" })
	})
})

describe("planEditorLaunch", () => {
	test("edit current file appends the path and has no cwd", () => {
		expect(
			planEditorLaunch({
				editor: { cmd: "nvim", args: [], source: "EDITOR" },
				filePath: "/vault/a.md",
			}),
		).toEqual({ argv: ["nvim", "/vault/a.md"] })
	})

	test("omitting a file path leaves argv as the editor command only", () => {
		expect(
			planEditorLaunch({
				editor: { cmd: "nvim", args: [], source: "EDITOR" },
				cwd: "/vault",
			}),
		).toEqual({ argv: ["nvim"], cwd: "/vault" })
	})

	test("preserves editor args when a path is omitted", () => {
		expect(
			planEditorLaunch({
				editor: { cmd: "code", args: ["--wait"], source: "EDITOR" },
				cwd: "/vault",
			}),
		).toEqual({ argv: ["code", "--wait"], cwd: "/vault" })
	})
})
