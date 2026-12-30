import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import {
	formatConfigError,
	loadConfig,
	type CliOverrides,
	type HouseConfig,
} from "../../src/config/load.ts"

let dir: string
let cfgPath: string

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "house-cfg-"))
	cfgPath = join(dir, "config.toml")
})

afterEach(async () => {
	await rm(dir, { recursive: true, force: true })
})

const run = <A, E>(eff: Effect.Effect<A, E>) => Effect.runPromise(eff as Effect.Effect<A, E>)

const emptyCli: CliOverrides = {
	autoHideSidebar: null,
	theme: null,
	tone: null,
	extensions: null,
	show: null,
	focus: null,
	width: null,
	wrap: null,
	order: null,
	align: null,
}

const defaults: HouseConfig = {
	theme: "opencode",
	tone: "dark",
	defaultRoot: "cwd",
	autoHideSidebar: true,
	extensions: [],
	width: 80,
	wrap: false,
	show: [],
	focus: "sidebar",
	order: "recent",
	align: "left",
}

const loadMessage = async (options: Parameters<typeof loadConfig>[0]): Promise<string> => {
	try {
		await run(loadConfig(options))
	} catch (err) {
		return formatConfigError(err)
	}
	throw new Error("expected loadConfig to fail")
}

describe("loadConfig", () => {
	test("returns built-in defaults when nothing is set", async () => {
		expect(await run(loadConfig({ filePath: cfgPath }))).toEqual(defaults)
	})

	test("ignores the removed HOUSE_* environment variables", async () => {
		const removed: Record<string, string> = {
			HOUSE_THEME: "nord",
			HOUSE_TONE: "light",
			HOUSE_WIDTH: "88",
			HOUSE_WRAP: "true",
			HOUSE_ALIGN: "center",
			HOUSE_AUTO_HIDE_SIDEBAR: "false",
			HOUSE_EXTENSIONS: "txt",
			HOUSE_SHOW: "hidden",
			HOUSE_FOCUS: "filter",
			HOUSE_DEFAULT_ROOT: "git",
			HOUSE_ORDER: "tree",
		}
		const saved = Object.fromEntries(Object.keys(removed).map((name) => [name, process.env[name]]))
		Object.assign(process.env, removed)
		try {
			expect(await run(loadConfig({ filePath: cfgPath }))).toEqual(defaults)
		} finally {
			for (const [name, value] of Object.entries(saved)) {
				if (value === undefined) delete process.env[name]
				else process.env[name] = value
			}
		}
	})

	test("extensions resolve from file and CLI by precedence", async () => {
		await writeFile(cfgPath, `extensions = ["note"]\n`)
		expect((await run(loadConfig({ filePath: cfgPath }))).extensions).toEqual(["note"])
		const cfg = await run(
			loadConfig({
				filePath: cfgPath,
				cli: {
					autoHideSidebar: null,
					theme: null,
					tone: null,
					extensions: ["log"],
					show: null,
					focus: null,
					width: null,
					wrap: null,
					order: null,
					align: null,
				},
			}),
		)
		expect(cfg.extensions).toEqual(["log"])
	})

	test("empty CLI show and extensions replace file values", async () => {
		await writeFile(cfgPath, `extensions = ["note"]\nshow = ["hidden"]\n`)
		const cfg = await run(
			loadConfig({
				filePath: cfgPath,
				cli: { ...emptyCli, extensions: [], show: [] },
			}),
		)
		expect(cfg.extensions).toEqual([])
		expect(cfg.show).toEqual([])
	})

	test("width and wrap resolve from file and CLI by precedence", async () => {
		await writeFile(cfgPath, "width = 72\nwrap = true\n")
		const file = await run(loadConfig({ filePath: cfgPath }))
		expect(file.width).toBe(72)
		expect(file.wrap).toBe(true)
		const cfg = await run(
			loadConfig({
				filePath: cfgPath,
				cli: {
					autoHideSidebar: null,
					theme: null,
					tone: null,
					extensions: null,
					show: null,
					focus: null,
					width: 100,
					wrap: false,
					order: null,
					align: null,
				},
			}),
		)
		expect(cfg.width).toBe(100)
		expect(cfg.wrap).toBe(false)
	})

	test("autoHideSidebar resolves from file and CLI by precedence", async () => {
		await writeFile(cfgPath, "autoHideSidebar = false\n")
		expect((await run(loadConfig({ filePath: cfgPath }))).autoHideSidebar).toBe(false)
		expect(
			(
				await run(
					loadConfig({
						filePath: cfgPath,
						cli: { ...emptyCli, autoHideSidebar: true },
					}),
				)
			).autoHideSidebar,
		).toBe(true)
	})

	test("align resolves from file and CLI by precedence", async () => {
		await writeFile(cfgPath, 'align = "center"\n')
		const file = { filePath: cfgPath }
		const cli = { ...file, cli: { ...emptyCli, align: "left" } }
		expect((await run(loadConfig(file))).align).toBe("center")
		expect((await run(loadConfig(cli))).align).toBe("left")
	})

	test("rejects an invalid align from the config file and CLI", async () => {
		const cli = { ...emptyCli, align: "right" }
		const choices = /align: expected one of left, center.*right/
		expect(await loadMessage({ filePath: cfgPath, cli })).toMatch(choices)

		for (const value of ['"right"', "true"]) {
			await writeFile(cfgPath, `align = ${value}\n`)
			expect(await loadMessage({ filePath: cfgPath })).toMatch(/invalid value for align/)
		}
	})

	test("rejects an invalid CLI width", async () => {
		await expect(
			run(loadConfig({ filePath: cfgPath, cli: { ...emptyCli, width: 0 } })),
		).rejects.toThrow(/width: expected a positive integer/)
	})

	test("rejects invalid TOML width and wrap types", async () => {
		await writeFile(cfgPath, 'width = "80"\n')
		await expect(run(loadConfig({ filePath: cfgPath }))).rejects.toThrow(/invalid value for width/)

		await writeFile(cfgPath, 'wrap = "true"\n')
		await expect(run(loadConfig({ filePath: cfgPath }))).rejects.toThrow(/invalid value for wrap/)
	})

	test("rejects invalid autoHideSidebar values", async () => {
		await writeFile(cfgPath, 'autoHideSidebar = "true"\n')
		await expect(run(loadConfig({ filePath: cfgPath }))).rejects.toThrow(
			/invalid value for autoHideSidebar/,
		)
	})

	test("theme, tone, focus, and order resolve from file and CLI by precedence", async () => {
		await writeFile(
			cfgPath,
			'theme = "nord"\ntone = "light"\nfocus = "reader"\ndefaultRoot = "git"\norder = "recent"\n',
		)
		const cfg = await run(
			loadConfig({
				filePath: cfgPath,
				cli: {
					...emptyCli,
					theme: "opencode",
					tone: "dark",
					focus: "sidebar",
					order: "tree",
				},
			}),
		)
		expect(cfg.theme).toBe("opencode")
		expect(cfg.tone).toBe("dark")
		expect(cfg.focus).toBe("sidebar")
		expect(cfg.defaultRoot).toBe("git")
		expect(cfg.order).toBe("tree")
	})

	test("file values win over defaults when CLI is unset", async () => {
		await writeFile(
			cfgPath,
			'theme = "nord"\ntone = "light"\nfocus = "reader"\ndefaultRoot = "git"\norder = "recent"\n',
		)
		const cfg = await run(loadConfig({ filePath: cfgPath }))
		expect(cfg.theme).toBe("nord")
		expect(cfg.tone).toBe("light")
		expect(cfg.focus).toBe("reader")
		expect(cfg.defaultRoot).toBe("git")
		expect(cfg.order).toBe("recent")
	})

	test("rejects unknown theme, tone, focus, and order from the config file", async () => {
		await writeFile(cfgPath, 'theme = "neon"\n')
		expect(await loadMessage({ filePath: cfgPath })).toMatch(/invalid value for theme/)

		await writeFile(cfgPath, 'tone = "dim"\n')
		expect(await loadMessage({ filePath: cfgPath })).toMatch(/invalid value for tone/)

		await writeFile(cfgPath, 'focus = "palette"\n')
		expect(await loadMessage({ filePath: cfgPath })).toMatch(/invalid value for focus/)

		await writeFile(cfgPath, 'order = "dirs-first"\n')
		expect(await loadMessage({ filePath: cfgPath })).toMatch(/invalid value for order/)

		// The old name of the recent order has no alias.
		await writeFile(cfgPath, 'order = "recently-modified"\n')
		expect(await loadMessage({ filePath: cfgPath })).toMatch(/invalid value for order/)
	})

	test("rejects non-string theme, tone, focus, and order in TOML", async () => {
		await writeFile(cfgPath, "theme = true\n")
		expect(await loadMessage({ filePath: cfgPath })).toMatch(/invalid value for theme/)

		await writeFile(cfgPath, "tone = 1\n")
		expect(await loadMessage({ filePath: cfgPath })).toMatch(/invalid value for tone/)

		await writeFile(cfgPath, "focus = false\n")
		expect(await loadMessage({ filePath: cfgPath })).toMatch(/invalid value for focus/)

		await writeFile(cfgPath, "order = true\n")
		expect(await loadMessage({ filePath: cfgPath })).toMatch(/invalid value for order/)
	})

	test("rejects an invalid defaultRoot from the file instead of falling back", async () => {
		await writeFile(cfgPath, 'defaultRoot = "repo"\n')
		const file = await loadMessage({ filePath: cfgPath })
		expect(file).toMatch(/invalid value for defaultRoot/)
		expect(file).toMatch(/cwd/)
	})

	test("rejects invalid CLI theme, tone, focus, and order", async () => {
		expect(await loadMessage({ filePath: cfgPath, cli: { ...emptyCli, theme: "neon" } })).toMatch(
			/neon/,
		)
		expect(await loadMessage({ filePath: cfgPath, cli: { ...emptyCli, tone: "dim" } })).toMatch(
			/dim/,
		)
		expect(
			await loadMessage({
				filePath: cfgPath,
				cli: { ...emptyCli, focus: "palette" },
			}),
		).toMatch(/palette/)
		expect(
			await loadMessage({
				filePath: cfgPath,
				cli: { ...emptyCli, order: "dirs-first" },
			}),
		).toMatch(/dirs-first/)
	})
})
