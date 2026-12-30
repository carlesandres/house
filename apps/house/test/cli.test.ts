import { describe, expect, test } from "bun:test"
import { fileURLToPath } from "node:url"
import {
	BOOLEAN_FLAGS,
	parseArgv as parseArgvWithFlags,
	type ParsedArgs,
	VALUE_FLAGS,
} from "../src/cli/argv.ts"
import { findCommand, isCommandName } from "../src/cli/commands.ts"

/** `flags` is checked on its own, below. */
const parseArgv = (argv: readonly string[]): Omit<ParsedArgs, "flags"> => {
	const { flags: _flags, ...rest } = parseArgvWithFlags(argv)
	return rest
}

const empty: Omit<ParsedArgs, "flags"> = {
	words: [],
	filter: null,
	dashFilter: null,
	root: null,
	theme: null,
	tone: null,
	width: null,
	wrap: null,
	wrapConflict: false,
	autoHideSidebar: null,
	autoHideSidebarConflict: false,
	sidebar: false,
	serve: null,
	port: null,
	help: false,
	version: false,
	configPath: false,
	noUpdateCheck: false,
	extensions: null,
	show: null,
	focus: null,
	order: null,
	align: null,
}
const args = (overrides: Partial<ParsedArgs>): Omit<ParsedArgs, "flags"> => ({
	...empty,
	...overrides,
})

describe("parseArgv — bare words", () => {
	test("returns empty defaults when no args", () => {
		expect(parseArgv([])).toEqual(empty)
	})
	test("reports every bare word, in order, and none as a filter", () => {
		expect(parseArgv(["foo.md", "bar.md"])).toEqual(args({ words: ["foo.md", "bar.md"] }))
	})
	test("reports the words of a command around its options", () => {
		expect(parseArgv(["serve", "--port", "0", "a.md", "--no-update-check"])).toEqual(
			args({ words: ["serve", "a.md"], port: "0", noUpdateCheck: true }),
		)
	})
	test("reports every word after --, even one that looks like a flag", () => {
		expect(parseArgv(["serve", "--", "-draft.md"])).toEqual(args({ words: ["serve", "-draft.md"] }))
	})
})

describe("parseArgv — flags", () => {
	test("lists the known flags given, without their values", () => {
		expect(
			parseArgvWithFlags(["serve", "a.md", "--port=0", "--root", "docs", "-h", "--wrap"]).flags,
		).toEqual(["--port", "--root", "-h", "--wrap"])
	})
	test("lists unknown flags too, but nothing after --", () => {
		expect(parseArgvWithFlags(["--sort", "x", "--", "--theme"]).flags).toEqual(["--sort"])
	})
})

describe("parseArgv — --filter", () => {
	test("captures the value after --filter", () => {
		expect(parseArgv(["--filter", "README.md"])).toEqual(args({ filter: "README.md" }))
	})
	test("captures text that starts with a dash through =", () => {
		expect(parseArgv(["--filter=-draft"])).toEqual(args({ filter: "-draft" }))
	})
	test("reports separate text that starts with a dash", () => {
		expect(parseArgv(["--filter", "-draft"]).dashFilter).toBe("-draft")
		expect(parseArgv(["--filter", "--wrap"]).dashFilter).toBeNull()
		expect(parseArgv(["--filter", "--root=docs"]).dashFilter).toBeNull()
	})
	test("captures empty string verbatim", () => {
		expect(parseArgv(["--filter", ""])).toEqual(args({ filter: "" }))
	})
	test("captures a lone dash", () => {
		expect(parseArgv(["--filter", "-"])).toEqual(args({ filter: "-" }))
	})
	test("--filter does not swallow the following flag", () => {
		expect(parseArgv(["--filter", "--wrap"])).toEqual(args({ filter: null, wrap: true }))
	})
})

describe("parseArgv — removed --serve", () => {
	test("is a known flag, so its value is not a command", () => {
		expect(parseArgvWithFlags(["--serve", "README.md", "--port", "0"])).toMatchObject({
			words: [],
			flags: ["--serve", "--port"],
			serve: "README.md",
			port: "0",
		})
	})
})

describe("parseArgv — --root", () => {
	test("captures the value after --root", () => {
		expect(parseArgv(["--root", "docs"])).toEqual(args({ root: "docs" }))
	})
	test("--root with no value yields null", () => {
		expect(parseArgv(["--root"])).toEqual(args({ root: null }))
	})
})

describe("parseArgv — --theme", () => {
	test("captures the value after --theme", () => {
		expect(parseArgv(["--theme", "light"])).toEqual(args({ theme: "light" }))
	})
	test("captures unknown theme values verbatim (boot validates)", () => {
		expect(parseArgv(["--theme", "neon"])).toEqual(args({ theme: "neon" }))
	})
	test("--theme with no value yields null", () => {
		expect(parseArgv(["--theme"])).toEqual(args({ theme: null }))
	})
})

describe("parseArgv — --width", () => {
	test("captures the value after --width", () => {
		expect(parseArgv(["--width", "80"])).toEqual(args({ width: "80" }))
	})
	test("captures non-numeric values verbatim (boot validates)", () => {
		expect(parseArgv(["--width", "wide"])).toEqual(args({ width: "wide" }))
	})
	test("bare --width yields null so boot can report the required value", () => {
		expect(parseArgv(["--width"])).toEqual(args({ width: null }))
	})
})

describe("parseArgv — boolean flags", () => {
	test("--help and -h are parsed as help", () => {
		expect(parseArgv(["--help"])).toEqual(args({ help: true }))
		expect(parseArgv(["-h"])).toEqual(args({ help: true }))
	})
	test("--version and -v are parsed as version", () => {
		expect(parseArgv(["--version"])).toEqual(args({ version: true }))
		expect(parseArgv(["-v"])).toEqual(args({ version: true }))
	})
	test("--config-path is parsed as boolean", () => {
		expect(parseArgv(["--config-path"])).toEqual(args({ configPath: true }))
	})
	test("--no-update-check is parsed as noUpdateCheck", () => {
		expect(parseArgv(["--no-update-check"])).toEqual(args({ noUpdateCheck: true }))
		expect(parseArgv(["serve", "a.md", "--no-update-check"])).toEqual(
			args({ words: ["serve", "a.md"], noUpdateCheck: true }),
		)
	})
	test("--wrap and --no-wrap set startup wrap overrides", () => {
		expect(parseArgv(["--wrap"])).toEqual(args({ wrap: true }))
		expect(parseArgv(["--no-wrap"])).toEqual(args({ wrap: false }))
		expect(parseArgv(["--wrap", "--no-wrap"])).toEqual(args({ wrap: true, wrapConflict: true }))
	})
	test("--auto-hide-sidebar and --no-auto-hide-sidebar set the startup behavior", () => {
		expect(parseArgv(["--auto-hide-sidebar"])).toEqual(args({ autoHideSidebar: true }))
		expect(parseArgv(["--no-auto-hide-sidebar"])).toEqual(args({ autoHideSidebar: false }))
		expect(parseArgv(["--auto-hide-sidebar", "--no-auto-hide-sidebar"])).toEqual(
			args({ autoHideSidebar: true, autoHideSidebarConflict: true }),
		)
	})
	test("conflicting auto-hide sidebar flags exit with a CLI error", async () => {
		const entry = fileURLToPath(new URL("../src/index.tsx", import.meta.url))
		const child = Bun.spawn(
			[process.execPath, entry, "--auto-hide-sidebar", "--no-auto-hide-sidebar"],
			{ stdout: "pipe", stderr: "pipe" },
		)
		expect(await child.exited).toBe(2)
		expect(await new Response(child.stderr).text()).toContain(
			"--auto-hide-sidebar and --no-auto-hide-sidebar cannot be used together",
		)
	})
	test("--ext is parsed as a string value", () => {
		expect(parseArgv(["--ext", "note,txt"])).toEqual(args({ extensions: "note,txt" }))
	})
})

describe("parseArgv — --focus", () => {
	test("captures the value after --focus", () => {
		expect(parseArgv(["--focus", "filter"])).toEqual(args({ focus: "filter" }))
	})
	test("captures unknown focus values verbatim (boot validates)", () => {
		expect(parseArgv(["--focus", "weird"])).toEqual(args({ focus: "weird" }))
	})
	test("--focus with no value yields null", () => {
		expect(parseArgv(["--focus"])).toEqual(args({ focus: null }))
	})
	test("--focus does not swallow the following flag", () => {
		expect(parseArgv(["--focus", "--width", "80"])).toEqual(args({ focus: null, width: "80" }))
	})
})

describe("parseArgv — --align", () => {
	test("captures the value after --align, which is not a command", () => {
		expect(parseArgv(["--align", "center"])).toEqual(args({ align: "center" }))
	})
	test("captures unknown align values verbatim (boot validates)", () => {
		expect(parseArgv(["--align", "right"])).toEqual(args({ align: "right" }))
	})
	test("--align with no value yields null and does not swallow the following flag", () => {
		expect(parseArgv(["--align"])).toEqual(args({ align: null }))
		expect(parseArgv(["--align", "--width", "80"])).toEqual(args({ align: null, width: "80" }))
	})
})

describe("parseArgv — --order", () => {
	test("captures the value after --order", () => {
		expect(parseArgv(["--order", "recently-modified"])).toEqual(
			args({ order: "recently-modified" }),
		)
	})
	test("captures unknown order values verbatim (boot validates)", () => {
		expect(parseArgv(["--order", "dirs-first"])).toEqual(args({ order: "dirs-first" }))
	})
	test("--order with no value yields null", () => {
		expect(parseArgv(["--order"])).toEqual(args({ order: null }))
	})
	test("--order does not swallow the following flag", () => {
		expect(parseArgv(["--order", "--width", "80"])).toEqual(args({ order: null, width: "80" }))
	})
})

describe("parseArgv — --show", () => {
	test("captures the value after --show", () => {
		expect(parseArgv(["--show", "hidden,gitignored"])).toEqual(args({ show: "hidden,gitignored" }))
	})
	test("captures a single category", () => {
		expect(parseArgv(["--show", "hidden"])).toEqual(args({ show: "hidden" }))
	})
	test("captures empty string verbatim (means: clear)", () => {
		// Explicit empty set — the parser must keep this distinct from
		// "flag absent" so the boot layer can tell "user opted in to no
		// categories" from "user didn't say".
		expect(parseArgv(["--show", ""])).toEqual(args({ show: "" }))
	})
	test("captures unknown tokens verbatim (boot validates)", () => {
		expect(parseArgv(["--show", "bogus,hidden"])).toEqual(args({ show: "bogus,hidden" }))
	})
	test("--show with no value yields null", () => {
		expect(parseArgv(["--show"])).toEqual(args({ show: null }))
	})
	test("--all is NOT a recognised flag (removed in the show refactor)", () => {
		// Regression guard for the breaking change: --all is gone, only the
		// shift+a UI keybind retains the "show everything" sugar.
		expect(parseArgv(["--all"])).toEqual(empty)
	})
	test("--hidden / --gitignored are NOT recognised flags", () => {
		// They moved into --show <list>. Guard against accidental
		// re-introduction during future refactors.
		expect(parseArgv(["--hidden"])).toEqual(empty)
		expect(parseArgv(["--gitignored"])).toEqual(empty)
	})
})

describe("parseArgv — removed flags", () => {
	test("--sort does not swallow the next word", () => {
		expect(parseArgv(["--sort", "dirs-first"])).toEqual(args({ words: ["dirs-first"] }))
	})
})

describe("parseArgv — --sidebar", () => {
	test("is a flag with no value, so it does not swallow the next word", () => {
		expect(parseArgv(["open", "plan.md", "--sidebar"])).toEqual(
			args({ words: ["open", "plan.md"], sidebar: true }),
		)
		expect(parseArgv(["--sidebar", "off"])).toEqual(args({ words: ["off"], sidebar: true }))
	})
	test("does not swallow the following flag", () => {
		expect(parseArgv(["--sidebar", "--width", "80"])).toEqual(args({ sidebar: true, width: "80" }))
	})
})

describe("parseArgv — combined", () => {
	test("multiple flags", () => {
		expect(
			parseArgv([
				"--filter",
				"docs",
				"--theme",
				"light",
				"--width",
				"80",
				"--show",
				"hidden,gitignored",
			]),
		).toEqual(args({ filter: "docs", theme: "light", width: "80", show: "hidden,gitignored" }))
	})
})

describe("isCommandName", () => {
	test("knows the commands", () => {
		expect(["upgrade", "serve", "open"].every(isCommandName)).toBe(true)
		expect(isCommandName("docs")).toBe(false)
		expect(isCommandName(undefined)).toBe(false)
	})
})

describe("house open's options", () => {
	const file = import.meta.path
	const folder = import.meta.dir

	test("are every option of the terminal interface, and --filter only with a folder", () => {
		const notForOpen = new Set(["--serve", "--root", "--port", "--config-path"])
		const notOptions = new Set(["--help", "-h", "--version", "-v"])
		const expected = [...VALUE_FLAGS, ...BOOLEAN_FLAGS].filter(
			(flag) => !notForOpen.has(flag) && !notOptions.has(flag),
		)
		for (const flag of expected) {
			expect(findCommand({ words: ["open", folder], flags: [flag] })).toEqual({
				name: "open",
				folder,
			})
		}
		for (const flag of expected.filter((flag) => flag !== "--filter")) {
			expect(findCommand({ words: ["open", file], flags: [flag, "--sidebar"] })).toEqual({
				name: "open",
				file,
				sidebar: true,
			})
		}
		for (const flag of ["--filter", "--sidebar"]) {
			expect(findCommand({ words: ["open", file], flags: [flag, "--sidebar"] })).toEqual(
				flag === "--filter"
					? { error: `open takes --filter only with a folder, and "${file}" is a file` }
					: { name: "open", file, sidebar: true },
			)
		}
		expect(findCommand({ words: ["open", file], flags: ["--filter"] })).toEqual({
			error: `open takes --filter only with a folder, and "${file}" is a file`,
		})
		for (const flag of notForOpen) {
			for (const path of [file, folder]) {
				expect(findCommand({ words: ["open", path], flags: [flag] })).toEqual({
					error: `open does not take ${flag}: house open <file|folder> [options]`,
				})
			}
		}
	})

	test("with a file and no --sidebar, refuse the options about the sidebar and suggest --sidebar", () => {
		const sidebarOnly = [
			"--order",
			"--focus",
			"--show",
			"--auto-hide-sidebar",
			"--no-auto-hide-sidebar",
		]
		for (const flag of sidebarOnly) {
			expect(findCommand({ words: ["open", file], flags: [flag] })).toEqual({
				error: `open "${file}" shows the file on its own, with no sidebar; to use ${flag}, add --sidebar`,
			})
		}
		const others = ["--theme", "--tone", "--width", "--wrap", "--no-wrap", "--align", "--ext"]
		expect(findCommand({ words: ["open", file], flags: [...others, "--no-update-check"] })).toEqual(
			{ name: "open", file, sidebar: false },
		)
	})
})
