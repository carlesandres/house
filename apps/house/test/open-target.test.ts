import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import type { ShowCategory } from "../src/discovery/show.ts"
import { resolveOpenTarget } from "../src/discovery/openTarget.ts"
import { resolveDiscoveryRoot } from "../src/index.tsx"

let dir: string

beforeEach(async () => {
	dir = await realpath(await mkdtemp(join(tmpdir(), "house-open-")))
})

afterEach(async () => {
	await rm(dir, { recursive: true, force: true })
})

const touch = async (...rels: string[]): Promise<void> => {
	for (const rel of rels) {
		await mkdir(dirname(join(dir, rel)), { recursive: true })
		await writeFile(join(dir, rel), "# x\n")
	}
}

const git = (...args: string[]): void => {
	const result = Bun.spawnSync(["git", "-C", dir, ...args], { stderr: "pipe" })
	if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`)
}

const open = async (
	file: string,
	{
		cwd = dir,
		defaultRoot = "cwd",
		show = [],
		extensions = [],
	}: {
		cwd?: string
		defaultRoot?: "cwd" | "git"
		show?: readonly ShowCategory[]
		extensions?: readonly string[]
	} = {},
) =>
	resolveOpenTarget({
		file,
		cwd,
		discoveryRoot: await resolveDiscoveryRoot({ folder: null, defaultRoot, cwd }),
		show,
		extensions,
	})

describe("resolveOpenTarget — which folder house browses", () => {
	test("a file inside the discovery root keeps that root", async () => {
		await touch("docs/a.md")
		expect(await open("docs/a.md")).toEqual({ root: dir, path: join(dir, "docs/a.md") })
	})

	test("a relative path outside the discovery root browses the file's folder", async () => {
		await touch("other/x.md", "here/a.md")
		expect(await open("../other/x.md", { cwd: join(dir, "here") })).toEqual({
			root: join(dir, "other"),
			path: join(dir, "other/x.md"),
		})
	})

	test("an absolute path outside the discovery root browses the file's folder", async () => {
		await touch("other/x.md", "here/a.md")
		expect(await open(join(dir, "other/x.md"), { cwd: join(dir, "here") })).toEqual({
			root: join(dir, "other"),
			path: join(dir, "other/x.md"),
		})
	})

	test("a name that starts with two dots is still inside the root", async () => {
		await touch("..drafts/a.md", "..b.md")
		for (const rel of ["..drafts/a.md", "..b.md"]) {
			expect(await open(rel, { show: ["hidden"] })).toEqual({
				root: dir,
				path: join(dir, rel),
			})
		}
	})

	test('defaultRoot = "git" browses the repo when the file is inside it', async () => {
		await touch("docs/a.md")
		git("init", "-q")
		expect(await open("a.md", { cwd: join(dir, "docs"), defaultRoot: "git" })).toEqual({
			root: dir,
			path: join(dir, "docs/a.md"),
		})
	})
})

describe("resolveOpenTarget — files house can't list", () => {
	test("a file that is not Markdown", async () => {
		await touch("notes.txt")
		expect(await open("notes.txt")).toEqual({
			error:
				'cannot open "notes.txt": house lists only .md and .markdown files; to add .txt files, use --ext txt',
		})
		expect(await open("notes.txt", { extensions: ["txt"] })).toEqual({
			root: dir,
			path: join(dir, "notes.txt"),
		})
	})

	test("a file without an extension", async () => {
		await touch("NOTES")
		expect(await open("NOTES")).toEqual({
			error: 'cannot open "NOTES": house lists only .md and .markdown files',
		})
	})

	test.each([
		[".a.md", "it is hidden"],
		[".drafts/a.md", "it is in a hidden folder"],
	])("a hidden file: %s", async (rel, why) => {
		await touch(rel)
		expect(await open(rel)).toEqual({
			error: `cannot open "${rel}": ${why}; to show hidden files, use --show hidden`,
		})
		expect(await open(rel, { show: ["hidden"] })).toEqual({ root: dir, path: join(dir, rel) })
	})

	test.each(["node_modules/pkg/a.md", ".git/a.md", "sub/.venv/a.md"])(
		"a file in a folder house always skips: %s",
		async (rel) => {
			await touch(rel)
			expect(await open(rel, { show: ["hidden", "gitignored"] })).toEqual({
				error: `cannot open "${rel}": house never lists files in node_modules, .git or .venv`,
			})
		},
	)

	test("a file git ignores", async () => {
		await touch("kept.md", "ignored.md", "drafts/b.md")
		await writeFile(join(dir, ".gitignore"), "ignored.md\ndrafts/\n")
		git("init", "-q")
		for (const rel of ["ignored.md", "drafts/b.md"]) {
			expect(await open(rel)).toEqual({
				error: `cannot open "${rel}": git ignores it; to show ignored files, use --show gitignored`,
			})
			expect(await open(rel, { show: ["gitignored"] })).toEqual({
				root: dir,
				path: join(dir, rel),
			})
		}
		expect(await open("kept.md")).toEqual({ root: dir, path: join(dir, "kept.md") })
	})

	test("a tracked file is listed even when an ignore rule matches it, as the scanner does", async () => {
		await touch("tracked.md")
		git("init", "-q")
		git("add", "tracked.md")
		await writeFile(join(dir, ".gitignore"), "tracked.md\n")
		expect(await open("tracked.md")).toEqual({ root: dir, path: join(dir, "tracked.md") })
	})

	test("a nested repository's own ignore rules apply inside it, as the scanner does", async () => {
		await touch("top.md", "sub/kept.md", "sub/ignored.md")
		git("init", "-q")
		Bun.spawnSync(["git", "-C", join(dir, "sub"), "init", "-q"])
		await writeFile(join(dir, "sub", ".gitignore"), "ignored.md\n")
		expect(await open("sub/kept.md")).toEqual({ root: dir, path: join(dir, "sub/kept.md") })
		expect(await open("sub/ignored.md")).toEqual({
			error:
				'cannot open "sub/ignored.md": git ignores it; to show ignored files, use --show gitignored',
		})
	})

	test.each([false, true])(
		"a file through a linked folder that leads outside the root browses that folder as typed (in a repo: %p)",
		async (inRepo) => {
			await touch("elsewhere/notes.md", "project/a.md")
			await symlink(join(dir, "elsewhere"), join(dir, "project", "linked"))
			if (inRepo) Bun.spawnSync(["git", "-C", join(dir, "project"), "init", "-q"])
			const cwd = join(dir, "project")
			expect(await open("linked/notes.md", { cwd })).toEqual({
				root: join(cwd, "linked"),
				path: join(cwd, "linked/notes.md"),
			})
		},
	)

	test("a file outside the root keeps the folder as typed, even through a link to a hidden folder", async () => {
		await touch(".dot/notes/a.md", "here/b.md")
		await symlink(join(dir, ".dot", "notes"), join(dir, "notes"))
		expect(await open("../notes/a.md", { cwd: join(dir, "here") })).toEqual({
			root: join(dir, "notes"),
			path: join(dir, "notes/a.md"),
		})
	})

	test("a file inside the root through a link to another folder of the root selects the real file", async () => {
		await touch("docs/a.md")
		await symlink(join(dir, "docs"), join(dir, "linked"))
		expect(await open("linked/a.md")).toEqual({ root: dir, path: join(dir, "docs/a.md") })
	})

	test("a linked file opens the file it points to", async () => {
		await touch("elsewhere/notes.md", "project/a.md", "project/docs/b.md")
		await symlink(join(dir, "elsewhere", "notes.md"), join(dir, "project", "notes.md"))
		await symlink(join(dir, "project", "docs", "b.md"), join(dir, "project", "b-link.md"))
		const cwd = join(dir, "project")
		expect(await open("notes.md", { cwd })).toEqual({
			root: join(dir, "elsewhere"),
			path: join(dir, "elsewhere/notes.md"),
		})
		expect(await open("b-link.md", { cwd })).toEqual({ root: cwd, path: join(cwd, "docs/b.md") })
	})

	test("a working folder reached through a link still contains its files", async () => {
		await touch("docs/a.md")
		await symlink(join(dir, "docs"), join(dir, "ldocs"))
		const cwd = join(dir, "ldocs")
		for (const file of ["a.md", join(dir, "docs/a.md")]) {
			expect(await open(file, { cwd })).toEqual({ root: cwd, path: join(cwd, "a.md") })
		}
	})

	test("outside a git repo nothing counts as ignored", async () => {
		await touch("ignored.md")
		await writeFile(join(dir, ".gitignore"), "ignored.md\n")
		expect(await open("ignored.md")).toEqual({ root: dir, path: join(dir, "ignored.md") })
	})
})

/** True when the temp folder's disk ignores case, as macOS's does by default. */
const tempDiskIgnoresCase = async (): Promise<boolean> => {
	const probe = await mkdtemp(join(tmpdir(), "house-case-"))
	try {
		await writeFile(join(probe, "Probe"), "")
		return await Bun.file(join(probe, "PROBE")).exists()
	} finally {
		await rm(probe, { recursive: true, force: true })
	}
}

describe.skipIf(!(await tempDiskIgnoresCase()))("resolveOpenTarget — a disk that ignores case", () => {
	test("selects the file by the names its folders hold, inside the discovery root", async () => {
		await touch("Notes/todo.md", "Notes/a.md")
		expect(await open("notes/TODO.md")).toEqual({ root: dir, path: join(dir, "Notes/todo.md") })
	})

	test("a whole path in another case is still inside the discovery root", async () => {
		await touch("Notes/todo.md", "Notes/a.md")
		const typed = join(dirname(dir), basename(dir).toUpperCase(), "notes/TODO.md")
		expect(await open(typed)).toEqual({ root: dir, path: join(dir, "Notes/todo.md") })
	})

	test("selects the file by the name its folder holds, outside the discovery root", async () => {
		await touch("Notes/todo.md", "Notes/a.md", "here/b.md")
		expect(await open("../notes/TODO.md", { cwd: join(dir, "here") })).toEqual({
			root: join(dir, "notes"),
			path: join(dir, "notes/todo.md"),
		})
	})
})
