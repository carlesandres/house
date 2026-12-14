import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import pkg from "../../package.json" with { type: "json" }
import { detectInstall, installArgs, installCommand } from "../../src/update/install.ts"
import { formatInfoNotice, formatQuitNotice } from "../../src/update/notice.ts"

const PROGRAM = `${pkg.name}-${process.platform}-${process.arch}/bin/house`

let dir: string
let tools: string

beforeEach(async () => {
	dir = await realpath(await mkdtemp(join(tmpdir(), "house-install-")))
	tools = join(dir, "tools")
	await mkdir(tools)
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const writeScript = async (path: string, body: string): Promise<void> => {
	await mkdir(dirname(path), { recursive: true })
	await writeFile(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
}
const writeProgram = async (path: string): Promise<string> => {
	await writeScript(path, "exit 0")
	return path
}
const detect = (program: string, path = tools) =>
	detectInstall(program, { PATH: [path, "/usr/bin", "/bin"].join(delimiter) }, true)

const npmProgram = (prefix: string): string =>
	join(prefix, "lib/node_modules", pkg.name, "node_modules", PROGRAM)

/** A Bun global folder, with house in its package.json unless `dependencies` says otherwise. */
const createBunInstall = async (
	dependencies: Record<string, string> = { [pkg.name]: "^1.0.0" },
): Promise<{ global: string; program: string }> => {
	const global = join(dir, ".bun/install/global")
	const program = await writeProgram(join(global, "node_modules", PROGRAM))
	await writeFile(join(global, "package.json"), JSON.stringify({ dependencies }))
	return { global, program }
}

describe("detectInstall", () => {
	test("recognises npm when npm uses that global folder", async () => {
		const program = await writeProgram(npmProgram(join(dir, "prefix")))
		await writeScript(join(tools, "npm"), `echo "${dir}/prefix/lib/node_modules"`)

		expect(await detect(program)).toMatchObject({
			kind: "npm",
			tool: join(tools, "npm"),
			cwd: join(dir, "prefix/lib"),
			program,
		})
	})

	test("follows a link to the running program", async () => {
		const program = await writeProgram(npmProgram(join(dir, "prefix")))
		await symlink(program, join(dir, "house"))
		await writeScript(join(tools, "npm"), `echo "${dir}/prefix/lib/node_modules"`)

		expect(await detect(join(dir, "house"))).toMatchObject({ kind: "npm", program })
	})

	test("is unsure when npm uses another global folder", async () => {
		const program = await writeProgram(npmProgram(join(dir, "prefix")))
		await mkdir(join(dir, "other/lib/node_modules"), { recursive: true })
		await writeScript(join(tools, "npm"), `echo "${dir}/other/lib/node_modules"`)

		expect((await detect(program)).kind).toBe("unknown")
	})

	test.each([
		["fails", `echo "$0"; exit 1`],
		["prints nothing", "exit 0"],
	])("is unsure when npm %s", async (_what, body) => {
		const program = await writeProgram(npmProgram(join(dir, "prefix")))
		await writeScript(join(tools, "npm"), body)

		expect((await detect(program)).kind).toBe("unknown")
	})

	test("never runs an npm from a relative PATH entry", async () => {
		const program = await writeProgram(npmProgram(join(dir, "prefix")))
		const ran = join(dir, "ran")
		// The entry is relative to the folder npm would run in.
		await writeScript(
			join(dir, "prefix/lib/bin/npm"),
			`touch "${ran}"; echo "${dir}/prefix/lib/node_modules"`,
		)
		const install = await detectInstall(program, { PATH: ["bin", ".", ""].join(delimiter) }, true)

		expect(install.kind).toBe("unknown")
		expect(await Bun.file(ran).exists()).toBe(false)
	})

	test("recognises Bun when Bun uses that global folder", async () => {
		const { global, program } = await createBunInstall()
		await writeScript(join(tools, "bun"), `echo "${global} node_modules (2)"`)

		expect(await detect(program)).toMatchObject({ kind: "Bun", cwd: global, program })
	})

	test("is unsure when Bun uses another global folder", async () => {
		const { program } = await createBunInstall()
		await writeScript(join(tools, "bun"), `echo "${dir} node_modules (2)"`)

		expect((await detect(program)).kind).toBe("unknown")
	})

	test("is unsure when Bun's global package.json does not list house", async () => {
		const { global, program } = await createBunInstall({})
		await writeScript(join(tools, "bun"), `echo "${global} node_modules (2)"`)

		expect((await detect(program)).kind).toBe("unknown")
	})

	test.each([
		["a project's node_modules", `project/node_modules/${PROGRAM}`],
		["pnpm", `pnpm/global/5/.pnpm/house@1.0.0/node_modules/${PROGRAM}`],
	])("is unsure about a copy in %s", async (_where, path) => {
		await writeScript(join(tools, "npm"), `echo "${dir}/project/node_modules"`)

		expect((await detect(await writeProgram(join(dir, path)))).kind).toBe("unknown")
	})

	test("recognises a standalone download, but not house run from source", async () => {
		const program = await writeProgram(join(dir, "Downloads/house"))

		expect(await detect(program)).toEqual({ kind: "standalone", program })
		expect((await detectInstall(program, {}, false)).kind).toBe("unknown")
	})
})

test("asks both tools for the exact version", () => {
	expect(installArgs("npm", "1.2.3")).toEqual([
		"install",
		"-g",
		"--prefer-online",
		"@carlesandres/house@1.2.3",
	])
	expect(installArgs("Bun", "1.2.3")).toEqual([
		"add",
		"-g",
		"--no-cache",
		"@carlesandres/house@1.2.3",
	])
	expect(installCommand("npm", "1.2.3")).toBe("npm install -g @carlesandres/house@1.2.3")
	expect(installCommand("Bun", "1.2.3")).toBe("bun add -g @carlesandres/house@1.2.3")
})

describe("update notices", () => {
	const info = { pkgName: pkg.name, currentVersion: "1.0.0", latestVersion: "1.2.3" }

	test.each(["npm", "Bun"] as const)("point to house upgrade for an %s install", (installKind) => {
		expect(formatInfoNotice({ ...info, installKind })).toBe(
			"update 1.2.3: run house upgrade",
		)
		expect(formatQuitNotice({ ...info, installKind })).toBe(
			"\nhouse 1.2.3 is available (you have 1.0.0).\n  house upgrade\n",
		)
	})

	test("give the steps by hand for any other install", () => {
		expect(formatInfoNotice({ ...info, installKind: "unknown" })).not.toContain("house upgrade")
		expect(formatQuitNotice({ ...info, installKind: "unknown" })).toContain(
			"  npm install -g @carlesandres/house@latest\n  bun add -g @carlesandres/house@latest\n",
		)
		expect(formatQuitNotice({ ...info, installKind: "standalone" })).toContain(
			"  https://github.com/carlesandres/house/releases/latest\n",
		)
	})
})
