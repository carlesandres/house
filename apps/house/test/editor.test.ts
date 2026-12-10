/**
 * Tests for the editor resolver (`$VISUAL` / `$EDITOR`, then the fallback
 * list) and POSIX shell-split.
 *
 * Spawn argv/cwd construction is covered via `planEditorLaunch`. The
 * actual TTY hand-off is exercised by the PTY smoke tests.
 */

import { describe, expect, test } from "bun:test"
import {
	FALLBACK_EDITORS,
	fallbackEditorNotice,
	NO_EDITOR_NOTICE,
	planEditorLaunch,
	resolveEditor,
	splitEditorString,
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

	test("$VISUAL wins over $EDITOR", () => {
		const r = resolveEditor({ VISUAL: "code --wait", EDITOR: "vim" }, nothingInstalled)
		expect(r).toEqual({ cmd: "code", args: ["--wait"], source: "env" })
	})

	test("falls back to $EDITOR when $VISUAL is unset", () => {
		expect(resolveEditor({ EDITOR: "vim" }, nothingInstalled)).toEqual({
			cmd: "vim",
			args: [],
			source: "env",
		})
	})

	test("falls back to $EDITOR when $VISUAL is empty / whitespace-only", () => {
		// Empty $VISUAL is common in dotfiles that conditionally export it;
		// honoring it as 'set' would block the $EDITOR fallback. Trim and
		// treat as unset.
		const expected = { cmd: "micro", args: [], source: "env" } as const
		expect(resolveEditor({ VISUAL: "", EDITOR: "micro" }, nothingInstalled)).toEqual(expected)
		expect(resolveEditor({ VISUAL: "   ", EDITOR: "micro" }, nothingInstalled)).toEqual(expected)
	})

	test("a set variable wins over installed fallback editors", () => {
		let lookups = 0
		const find = (name: string) => {
			lookups++
			return installed("vim", "nano", "vi")(name)
		}
		expect(resolveEditor({ EDITOR: "micro" }, find)).toEqual({
			cmd: "micro",
			args: [],
			source: "env",
		})
		expect(lookups).toBe(0)
	})

	test("a set variable that parses to no command does not use a fallback", () => {
		expect(resolveEditor({ VISUAL: '""' }, installed("vim"))).toBeNull()
	})

	test("trims surrounding whitespace before splitting", () => {
		expect(resolveEditor({ EDITOR: "  vim --noplugin  " }, nothingInstalled)).toEqual({
			cmd: "vim",
			args: ["--noplugin"],
			source: "env",
		})
	})

	test("the fallback list is vim, then nano, then vi", () => {
		expect(FALLBACK_EDITORS).toEqual(["vim", "nano", "vi"])
	})

	test("both unset → vim when vim is installed", () => {
		expect(resolveEditor({}, installed("vim", "nano", "vi"))).toEqual({
			cmd: "vim",
			args: [],
			source: "fallback",
		})
	})

	test("both empty → nano when vim is missing", () => {
		expect(resolveEditor({ VISUAL: "", EDITOR: " " }, installed("nano", "vi"))).toEqual({
			cmd: "nano",
			args: [],
			source: "fallback",
		})
	})

	test("both unset → vi when only vi is installed", () => {
		expect(resolveEditor({}, installed("vi"))).toEqual({
			cmd: "vi",
			args: [],
			source: "fallback",
		})
	})

	test("looks up fallback names in order and stops at the first found", () => {
		const looked: string[] = []
		resolveEditor({}, (name) => {
			looked.push(name)
			return name === "nano" ? "/bin/nano" : null
		})
		expect(looked).toEqual(["vim", "nano"])
	})

	test("nothing set and nothing installed → null", () => {
		expect(resolveEditor({}, nothingInstalled)).toBeNull()
		expect(resolveEditor({ VISUAL: "", EDITOR: "" }, nothingInstalled)).toBeNull()
	})
})

describe("editor notices", () => {
	test("the fallback notice names the editor and how to choose another", () => {
		expect(fallbackEditorNotice({ cmd: "nano", args: [], source: "fallback" })).toBe(
			"opened in nano · set $EDITOR to choose your editor",
		)
	})

	test("the no-editor notice mentions both ways out", () => {
		expect(NO_EDITOR_NOTICE).toBe("no editor found · set $EDITOR or install vim or nano")
	})
})

describe("planEditorLaunch", () => {
	test("edit current file appends the path and has no cwd", () => {
		expect(
			planEditorLaunch({
				editor: { cmd: "nvim", args: [], source: "env" },
				filePath: "/vault/a.md",
			}),
		).toEqual({ argv: ["nvim", "/vault/a.md"] })
	})

	test("omitting a file path leaves argv as the editor command only", () => {
		expect(
			planEditorLaunch({
				editor: { cmd: "nvim", args: [], source: "env" },
				cwd: "/vault",
			}),
		).toEqual({ argv: ["nvim"], cwd: "/vault" })
	})

	test("preserves editor args when a path is omitted", () => {
		expect(
			planEditorLaunch({
				editor: { cmd: "code", args: ["--wait"], source: "env" },
				cwd: "/vault",
			}),
		).toEqual({ argv: ["code", "--wait"], cwd: "/vault" })
	})
})
