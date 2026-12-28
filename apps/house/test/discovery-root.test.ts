import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import {
	formatPartialDiscoveryStatus,
	resolveInitialQuery,
	resolveDiscoveryRoot,
	validateDiscoveryRoot,
} from "../src/index.tsx"
import { formatFatalDiscoveryStatus } from "../src/discovery/status.ts"

let dir: string

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "house-root-"))
})

afterEach(async () => {
	await rm(dir, { recursive: true, force: true })
})

describe("resolveDiscoveryRoot", () => {
	test("the folder house open names wins over defaultRoot", async () => {
		await mkdir(join(dir, ".git"))
		const resolved = await resolveDiscoveryRoot({ folder: "docs", defaultRoot: "git", cwd: dir })
		expect(resolved).toBe(join(dir, "docs"))
	})

	test("normalizes equivalent folder spellings to the same absolute root", async () => {
		await mkdir(join(dir, "docs"))
		const bare = await resolveDiscoveryRoot({ folder: "docs", defaultRoot: "cwd", cwd: dir })
		const dotted = await resolveDiscoveryRoot({ folder: "./docs/", defaultRoot: "cwd", cwd: dir })
		const absolute = await resolveDiscoveryRoot({
			folder: join(dir, "docs"),
			defaultRoot: "cwd",
			cwd: dir,
		})

		expect(bare).toBe(join(dir, "docs"))
		expect(dotted).toBe(bare)
		expect(absolute).toBe(bare)
	})

	test("keeps a link to a folder as typed, so the header shows the name the user gave", async () => {
		await mkdir(join(dir, "docs"))
		await symlink(join(dir, "docs"), join(dir, "linked"))
		const resolved = await resolveDiscoveryRoot({ folder: "linked", defaultRoot: "cwd", cwd: dir })
		expect(resolved).toBe(join(dir, "linked"))
	})

	test('defaultRoot="cwd" returns cwd', async () => {
		const resolved = await resolveDiscoveryRoot({ folder: null, defaultRoot: "cwd", cwd: dir })
		expect(resolved).toBe(dir)
	})

	test('defaultRoot="git" finds the repo root from nested cwd', async () => {
		await mkdir(join(dir, ".git"))
		const nested = join(dir, "docs", "deep")
		await mkdir(nested, { recursive: true })
		const resolved = await resolveDiscoveryRoot({ folder: null, defaultRoot: "git", cwd: nested })
		expect(resolved).toBe(dir)
	})

	test('defaultRoot="git" falls back to cwd when no repo root is found', async () => {
		const nested = join(dir, "docs", "deep")
		await mkdir(nested, { recursive: true })
		const resolved = await resolveDiscoveryRoot({ folder: null, defaultRoot: "git", cwd: nested })
		expect(resolved).toBe(nested)
	})
})

describe("resolveInitialQuery", () => {
	test("returns empty query when no filter was given", () => {
		expect(resolveInitialQuery({ filter: null, discoveryRoot: dir, cwd: dir })).toBe("")
	})

	test("keeps an empty filter empty when cwd is below the root", () => {
		expect(resolveInitialQuery({ filter: "", discoveryRoot: dir, cwd: join(dir, "docs") })).toBe("")
	})

	test("converts a relative file inside the root into a relative query", async () => {
		const nested = join(dir, "docs")
		await mkdir(nested, { recursive: true })
		expect(resolveInitialQuery({ filter: "./docs/intro.md", discoveryRoot: dir, cwd: dir })).toBe(
			"docs/intro.md",
		)
	})

	test("converts an absolute path inside the root into a relative query", async () => {
		const file = join(dir, "docs", "intro.md")
		await mkdir(join(dir, "docs"), { recursive: true })
		await writeFile(file, "x", "utf8")
		expect(resolveInitialQuery({ filter: file, discoveryRoot: dir, cwd: dir })).toBe(
			"docs/intro.md",
		)
	})

	test("reads --filter relative to the working directory when house open names a folder", () => {
		const docs = join(dir, "docs")
		expect(resolveInitialQuery({ filter: "docs/guide", discoveryRoot: docs, cwd: dir })).toBe("guide")
		expect(resolveInitialQuery({ filter: "guide", discoveryRoot: docs, cwd: dir })).toBe("guide")
	})

	test("preserves a path outside the discovery root", () => {
		expect(resolveInitialQuery({ filter: "../elsewhere.md", discoveryRoot: dir, cwd: dir })).toBe(
			"../elsewhere.md",
		)
	})
})

describe("validateDiscoveryRoot", () => {
	test("accepts an existing directory", async () => {
		await expect(validateDiscoveryRoot(dir)).resolves.toBeUndefined()
	})

	test("rejects a missing path", async () => {
		await expect(validateDiscoveryRoot(join(dir, "missing"))).rejects.toThrow(
			/cannot access discovery root/,
		)
	})

	test("rejects a file path", async () => {
		const file = join(dir, "README.md")
		await writeFile(file, "x", "utf8")
		await expect(validateDiscoveryRoot(file)).rejects.toThrow(/discovery root must be a directory/)
	})

	test.skipIf(process.getuid?.() === 0)("rejects an unreadable directory", async () => {
		const locked = join(dir, "locked")
		await mkdir(locked)
		await chmod(locked, 0o000)
		try {
			await expect(validateDiscoveryRoot(locked)).rejects.toThrow(/cannot read discovery root/)
		} finally {
			await chmod(locked, 0o700)
		}
	})
})

describe("house open <folder>", () => {
	test.skipIf(process.getuid?.() === 0)(
		"reports a folder it cannot read on stderr before the TUI starts",
		async () => {
			const locked = join(dir, "locked")
			await mkdir(locked)
			await chmod(locked, 0o000)
			try {
				const entry = fileURLToPath(new URL("../src/index.tsx", import.meta.url))
				const env = Object.fromEntries(
					Object.entries(process.env).filter(([key]) => !key.startsWith("HOUSE_")),
				)
				const child = Bun.spawn([process.execPath, entry, "open", "locked", "--no-update-check"], {
					cwd: dir,
					env: { ...env, XDG_CONFIG_HOME: dir },
					stdin: "ignore",
					stdout: "pipe",
					stderr: "pipe",
				})
				expect(await child.exited).toBe(1)
				expect(await new Response(child.stderr).text()).toContain(
					`house: cannot read discovery root ${locked}`,
				)
				expect(await new Response(child.stdout).text()).toBe("")
			} finally {
				await chmod(locked, 0o700)
			}
		},
	)
})

describe("formatPartialDiscoveryStatus", () => {
	test("returns null when nothing was skipped", () => {
		expect(formatPartialDiscoveryStatus({ skippedCount: 0, lastSkippedPath: null })).toBeNull()
	})

	test("includes the path when exactly one directory was skipped", () => {
		expect(formatPartialDiscoveryStatus({ skippedCount: 1, lastSkippedPath: "/tmp/locked" })).toBe(
			"scan incomplete: skipped 1 directory: /tmp/locked",
		)
	})

	test("uses a plural summary for multiple skipped directories", () => {
		expect(formatPartialDiscoveryStatus({ skippedCount: 2, lastSkippedPath: "/tmp/locked" })).toBe(
			"scan incomplete: skipped 2 directories",
		)
	})
})

describe("formatFatalDiscoveryStatus", () => {
	test("names the phase that failed and its error", () => {
		expect(
			formatFatalDiscoveryStatus({
				phase: "watch",
				error: new Error("Error starting FSEvents stream"),
			}),
		).toBe("watch failed: Error starting FSEvents stream")
		expect(formatFatalDiscoveryStatus({ phase: "scan", error: new Error("EACCES: denied") })).toBe(
			"scan failed: EACCES: denied",
		)
		expect(formatFatalDiscoveryStatus({ phase: "projection", error: new Error("bad query") })).toBe(
			"file list failed: bad query",
		)
	})

	test("keeps a multi-line error on one line", () => {
		const status = formatFatalDiscoveryStatus({
			phase: "scan",
			error: new Error("first line\n  second line\n"),
		})
		expect(status).toBe("scan failed: first line second line")
	})
})
