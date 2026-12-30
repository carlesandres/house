import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import {
	resolveOpenTarget,
	resolveSingleFile,
	unlistedFileWarning,
} from "../src/discovery/openTarget.ts"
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
		extensions = [],
	}: {
		cwd?: string
		defaultRoot?: "cwd" | "git"
		extensions?: readonly string[]
	} = {},
) =>
	resolveOpenTarget({
		file,
		cwd,
		discoveryRoot: await resolveDiscoveryRoot({ folder: null, defaultRoot, cwd }),
		extensions,
	})

describe("resolveOpenTarget — which folder house browses", () => {
	test("a file inside the discovery root keeps that root", async () => {
		await touch("docs/a.md")
		expect(await open("docs/a.md")).toEqual({ root: dir, path: join(dir, "docs/a.md"), unlisted: [] })
	})

	test("a relative path outside the discovery root browses the file's folder", async () => {
		await touch("other/x.md", "here/a.md")
		expect(await open("../other/x.md", { cwd: join(dir, "here") })).toEqual({
			root: join(dir, "other"),
			path: join(dir, "other/x.md"),
			unlisted: [],
		})
	})

	test("an absolute path outside the discovery root browses the file's folder", async () => {
		await touch("other/x.md", "here/a.md")
		expect(await open(join(dir, "other/x.md"), { cwd: join(dir, "here") })).toEqual({
			root: join(dir, "other"),
			path: join(dir, "other/x.md"),
			unlisted: [],
		})
	})

	test("a name that starts with two dots is still inside the root", async () => {
		await touch("..drafts/a.md", "..b.md")
		for (const rel of ["..drafts/a.md", "..b.md"]) {
			expect(await open(rel)).toEqual({
				root: dir,
				path: join(dir, rel),
				unlisted: ["hidden"],
			})
		}
	})

	test('defaultRoot = "git" browses the repo when the file is inside it', async () => {
		await touch("docs/a.md")
		git("init", "-q")
		expect(await open("a.md", { cwd: join(dir, "docs"), defaultRoot: "git" })).toEqual({
			root: dir,
			path: join(dir, "docs/a.md"),
			unlisted: [],
		})
	})
})

describe("resolveOpenTarget — files the sidebar lists only for the session, or never", () => {
	test("a file that is not Markdown", async () => {
		await touch("notes.txt")
		expect(await open("notes.txt")).toEqual({
			error:
				'cannot open "notes.txt": house lists only .md and .markdown files; to add .txt files, use --ext txt',
		})
		expect(await open("notes.txt", { extensions: ["txt"] })).toEqual({
			root: dir,
			path: join(dir, "notes.txt"),
			unlisted: [],
		})
	})

	test("a file without an extension", async () => {
		await touch("NOTES")
		expect(await open("NOTES")).toEqual({
			error: 'cannot open "NOTES": house lists only .md and .markdown files',
		})
	})

	test.each([
		[".a.md"],
		[".drafts/a.md"],
	])("a hidden file needs hidden files listed: %s", async (rel) => {
		await touch(rel)
		expect(await open(rel)).toEqual({ root: dir, path: join(dir, rel), unlisted: ["hidden"] })
	})

	test.each(["node_modules/pkg/a.md", ".git/a.md", "sub/.venv/a.md"])(
		"a file in a folder house always skips: %s",
		async (rel) => {
			await touch(rel)
			expect(await open(rel)).toEqual({
				error: `cannot open "${rel}" with --sidebar: the sidebar never lists files in node_modules, .git or .venv; to read it, open it without --sidebar`,
			})
		},
	)

	test("a file git ignores needs git-ignored files listed", async () => {
		await touch("kept.md", "ignored.md", "drafts/b.md")
		await writeFile(join(dir, ".gitignore"), "ignored.md\ndrafts/\n")
		git("init", "-q")
		for (const rel of ["ignored.md", "drafts/b.md"]) {
			expect(await open(rel)).toEqual({
				root: dir,
				path: join(dir, rel),
				unlisted: ["gitignored"],
			})
		}
		expect(await open("kept.md")).toEqual({ root: dir, path: join(dir, "kept.md"), unlisted: [] })
	})

	test("a tracked file is listed even when an ignore rule matches it, as the scanner does", async () => {
		await touch("tracked.md")
		git("init", "-q")
		git("add", "tracked.md")
		await writeFile(join(dir, ".gitignore"), "tracked.md\n")
		expect(await open("tracked.md")).toEqual({ root: dir, path: join(dir, "tracked.md"), unlisted: [] })
	})

	test("a nested repository's own ignore rules apply inside it, as the scanner does", async () => {
		await touch("top.md", "sub/kept.md", "sub/ignored.md")
		git("init", "-q")
		Bun.spawnSync(["git", "-C", join(dir, "sub"), "init", "-q"])
		await writeFile(join(dir, "sub", ".gitignore"), "ignored.md\n")
		expect(await open("sub/kept.md")).toEqual({ root: dir, path: join(dir, "sub/kept.md"), unlisted: [] })
		expect(await open("sub/ignored.md")).toEqual({
			root: dir,
			path: join(dir, "sub/ignored.md"),
			unlisted: ["gitignored"],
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
				unlisted: [],
			})
		},
	)

	test("a file outside the root keeps the folder as typed, even through a link to a hidden folder", async () => {
		await touch(".dot/notes/a.md", "here/b.md")
		await symlink(join(dir, ".dot", "notes"), join(dir, "notes"))
		expect(await open("../notes/a.md", { cwd: join(dir, "here") })).toEqual({
			root: join(dir, "notes"),
			path: join(dir, "notes/a.md"),
			unlisted: [],
		})
	})

	test("a file inside the root through a link to another folder of the root selects the real file", async () => {
		await touch("docs/a.md")
		await symlink(join(dir, "docs"), join(dir, "linked"))
		expect(await open("linked/a.md")).toEqual({ root: dir, path: join(dir, "docs/a.md"), unlisted: [] })
	})

	test("a linked file opens the file it points to", async () => {
		await touch("elsewhere/notes.md", "project/a.md", "project/docs/b.md")
		await symlink(join(dir, "elsewhere", "notes.md"), join(dir, "project", "notes.md"))
		await symlink(join(dir, "project", "docs", "b.md"), join(dir, "project", "b-link.md"))
		const cwd = join(dir, "project")
		expect(await open("notes.md", { cwd })).toEqual({
			root: join(dir, "elsewhere"),
			path: join(dir, "elsewhere/notes.md"),
			unlisted: [],
		})
		expect(await open("b-link.md", { cwd })).toEqual({ root: cwd, path: join(cwd, "docs/b.md"), unlisted: [] })
	})

	test("a working folder reached through a link still contains its files", async () => {
		await touch("docs/a.md")
		await symlink(join(dir, "docs"), join(dir, "ldocs"))
		const cwd = join(dir, "ldocs")
		for (const file of ["a.md", join(dir, "docs/a.md")]) {
			expect(await open(file, { cwd })).toEqual({ root: cwd, path: join(cwd, "a.md"), unlisted: [] })
		}
	})

	test("a hidden file git ignores needs both kinds listed", async () => {
		await touch(".draft.md", "kept.md")
		await writeFile(join(dir, ".gitignore"), ".draft.md\n")
		git("init", "-q")
		expect(await open(".draft.md")).toEqual({
			root: dir,
			path: join(dir, ".draft.md"),
			unlisted: ["hidden", "gitignored"],
		})
	})

	test("a hidden file that is not Markdown is still refused for its extension", async () => {
		await touch(".notes.txt")
		expect(await open(".notes.txt")).toEqual({
			error:
				'cannot open ".notes.txt": house lists only .md and .markdown files; to add .txt files, use --ext txt',
		})
	})

	test("outside a git repo nothing counts as ignored", async () => {
		await touch("ignored.md")
		await writeFile(join(dir, ".gitignore"), "ignored.md\n")
		expect(await open("ignored.md")).toEqual({ root: dir, path: join(dir, "ignored.md"), unlisted: [] })
	})
})

describe("resolveSingleFile — the file single-file mode shows", () => {
	const single = (file: string, { cwd = dir, extensions = [] as string[] } = {}) =>
		resolveSingleFile({ file, cwd, extensions })

	test.each(["a.md", ".hidden.md", ".drafts/a.md", "node_modules/pkg/README.md", ".git/a.md"])(
		"opens any Markdown file, wherever it is: %s",
		async (rel) => {
			await touch(rel)
			expect(await single(rel)).toEqual({ root: dirname(join(dir, rel)), path: join(dir, rel) })
		},
	)

	test("opens a file git ignores", async () => {
		await touch("ignored.md")
		await writeFile(join(dir, ".gitignore"), "ignored.md\n")
		git("init", "-q")
		expect(await single("ignored.md")).toEqual({ root: dir, path: join(dir, "ignored.md") })
	})

	test("other file types need --ext, even in a folder the sidebar never lists", async () => {
		await touch("notes.txt", "node_modules/pkg/notes.txt", "NOTES")
		for (const rel of ["notes.txt", "node_modules/pkg/notes.txt"]) {
			expect(await single(rel)).toEqual({
				error: `cannot open "${rel}": house opens only .md and .markdown files; to add .txt files, use --ext txt`,
			})
		}
		expect(await single("NOTES")).toEqual({
			error: 'cannot open "NOTES": house opens only .md and .markdown files',
		})
		expect(await single("notes.txt", { extensions: ["txt"] })).toEqual({
			root: dir,
			path: join(dir, "notes.txt"),
		})
	})

	test("keeps the folder as typed, and follows a linked file to the file it points to", async () => {
		await touch("elsewhere/notes.md", "project/a.md")
		await symlink(join(dir, "elsewhere"), join(dir, "project", "linked"))
		await symlink(join(dir, "elsewhere", "notes.md"), join(dir, "project", "notes.md"))
		const cwd = join(dir, "project")
		expect(await single("linked/notes.md", { cwd })).toEqual({
			root: join(cwd, "linked"),
			path: join(cwd, "linked/notes.md"),
		})
		expect(await single("notes.md", { cwd })).toEqual({
			root: join(dir, "elsewhere"),
			path: join(dir, "elsewhere/notes.md"),
		})
	})
})

describe("unlistedFileWarning — the warning over house open <file> --sidebar", () => {
	test("says what the file is and what the sidebar shows until quit", () => {
		expect(
			unlistedFileWarning({ unlisted: ["gitignored"], cliShow: [], settingsShow: [] }),
		).toEqual({
			title: "More files in the sidebar",
			message:
				"It is ignored by git. To list it, the sidebar will also show other git-ignored files until you quit.",
		})
		expect(
			unlistedFileWarning({ unlisted: ["hidden", "gitignored"], cliShow: [], settingsShow: [] }),
		).toEqual({
			title: "More files in the sidebar",
			message:
				"It is hidden and ignored by git. To list it, the sidebar will also show other hidden and git-ignored files until you quit.",
		})
	})

	test("is skipped only for the kinds --show on the command line includes", () => {
		expect(unlistedFileWarning({ unlisted: [], cliShow: [], settingsShow: [] })).toBeNull()
		expect(
			unlistedFileWarning({ unlisted: ["hidden"], cliShow: ["hidden"], settingsShow: [] }),
		).toBeNull()
		expect(
			unlistedFileWarning({
				unlisted: ["hidden", "gitignored"],
				cliShow: ["gitignored"],
				settingsShow: [],
			}),
		).toEqual({
			title: "More files in the sidebar",
			message: "It is hidden. To list it, the sidebar will also show other hidden files until you quit.",
		})
	})

	test("says so, without claiming more files, when the settings already show that kind", () => {
		expect(
			unlistedFileWarning({ unlisted: ["hidden"], cliShow: [], settingsShow: ["hidden"] }),
		).toEqual({
			title: "Listed by your settings",
			message: "It is hidden. Your settings already make the sidebar show hidden files.",
		})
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
		expect(await open("notes/TODO.md")).toEqual({ root: dir, path: join(dir, "Notes/todo.md"), unlisted: [] })
	})

	test("a whole path in another case is still inside the discovery root", async () => {
		await touch("Notes/todo.md", "Notes/a.md")
		const typed = join(dirname(dir), basename(dir).toUpperCase(), "notes/TODO.md")
		expect(await open(typed)).toEqual({ root: dir, path: join(dir, "Notes/todo.md"), unlisted: [] })
	})

	test("selects the file by the name its folder holds, outside the discovery root", async () => {
		await touch("Notes/todo.md", "Notes/a.md", "here/b.md")
		expect(await open("../notes/TODO.md", { cwd: join(dir, "here") })).toEqual({
			root: join(dir, "notes"),
			path: join(dir, "notes/todo.md"),
			unlisted: [],
		})
	})
})
