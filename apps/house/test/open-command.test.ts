import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * `house open <file>` errors that need the config (the discovery root, `--ext`, `--show`) come
 * after it loads. They must still exit with code 2 before the terminal interface starts.
 */

const entry = fileURLToPath(new URL("../src/index.tsx", import.meta.url))
const TEST_TIMEOUT_MS = 30_000

let dir: string

beforeEach(async () => {
	dir = await realpath(await mkdtemp(join(tmpdir(), "house-open-cli-")))
	await mkdir(join(dir, "docs"))
	await mkdir(join(dir, "notes"))
	await writeFile(join(dir, "docs", "a.md"), "# a\n")
	await writeFile(join(dir, "notes", "b.md"), "# b\n")
	await writeFile(join(dir, "notes", "c.txt"), "c\n")
	await mkdir(join(dir, "node_modules", "pkg"), { recursive: true })
	await writeFile(join(dir, "node_modules", "pkg", "README.md"), "# pkg\n")
})

afterEach(async () => {
	await rm(dir, { recursive: true, force: true })
})

const runHouse = async (...args: string[]) => {
	const child = Bun.spawn([process.execPath, entry, ...args], {
		cwd: dir,
		env: {
			...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("HOUSE_"))),
			XDG_CONFIG_HOME: join(dir, "config"),
			XDG_CACHE_HOME: join(dir, "cache"),
			NO_UPDATE_NOTIFIER: "1",
		},
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	})
	// If the terminal interface started by mistake, stop it instead of waiting forever.
	const timer = setTimeout(() => child.kill("SIGKILL"), 15_000)
	const exitCode = await child.exited
	clearTimeout(timer)
	return {
		exitCode,
		stdout: await new Response(child.stdout).text(),
		stderr: await new Response(child.stderr).text(),
	}
}

describe("house open errors after the config loads", () => {
	test(
		"a file of a type house doesn't read, on its own or with --sidebar",
		async () => {
			const add = "only .md and .markdown files; to add .txt files, use --ext txt\n"
			expect(await runHouse("open", "notes/c.txt")).toEqual({
				exitCode: 2,
				stdout: "",
				stderr: `house: cannot open "notes/c.txt": house opens ${add}`,
			})
			expect(await runHouse("open", "notes/c.txt", "--sidebar")).toEqual({
				exitCode: 2,
				stdout: "",
				stderr: `house: cannot open "notes/c.txt": house lists ${add}`,
			})
		},
		TEST_TIMEOUT_MS,
	)

	test(
		"--sidebar with a file in a folder the sidebar never lists suggests opening it on its own",
		async () => {
			expect(await runHouse("open", "node_modules/pkg/README.md", "--sidebar")).toEqual({
				exitCode: 2,
				stdout: "",
				stderr:
					'house: cannot open "node_modules/pkg/README.md" with --sidebar: the sidebar never lists files in node_modules, .git or .venv; to read it, open it without --sidebar\n',
			})
		},
		TEST_TIMEOUT_MS,
	)

	test(
		"--sidebar takes no value",
		async () => {
			expect(await runHouse("open", "notes/b.md", "--sidebar=off")).toEqual({
				exitCode: 2,
				stdout: "",
				stderr:
					'house: --sidebar takes no value (got "--sidebar=off"); without it, house open <file> shows the file on its own\n',
			})
		},
		TEST_TIMEOUT_MS,
	)

	test(
		"an option about the sidebar with a file and no --sidebar suggests --sidebar",
		async () => {
			expect(await runHouse("open", "notes/b.md", "--order", "tree")).toEqual({
				exitCode: 2,
				stdout: "",
				stderr:
					'house: open "notes/b.md" shows the file on its own, with no sidebar; to use --order, add --sidebar\n',
			})
		},
		TEST_TIMEOUT_MS,
	)
})
