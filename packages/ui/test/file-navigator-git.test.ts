import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { delimiter, dirname, join } from "node:path"
import { devNull, tmpdir } from "node:os"
import { scanFiles } from "../src/file-navigator/core/scanner.ts"
import type { DiscoveryPolicy } from "../src/file-navigator/core/types.ts"

// These tests run the real git. The scanner must find it on PATH like it does for users.
const realGit = Bun.which("git")
if (!realGit) throw new Error("these tests need git on PATH")

const saved = {
	GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
	GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
}
let sandbox = ""
let globalIgnore = ""

// Isolate git from the machine's own configuration, and give it a global ignore file to honor.
beforeAll(async () => {
	sandbox = await realpath(await mkdtemp(join(tmpdir(), "house-file-navigator-git-")))
	globalIgnore = join(sandbox, "global-ignore")
	await writeFile(globalIgnore, "global-ignored.md\n")
	await writeFile(join(sandbox, "gitconfig"), `[core]\n\texcludesFile = ${globalIgnore}\n`)
	process.env.GIT_CONFIG_GLOBAL = join(sandbox, "gitconfig")
	process.env.GIT_CONFIG_NOSYSTEM = "1"
})
afterAll(async () => {
	for (const [name, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[name]
		else process.env[name] = value
	}
	await rm(sandbox, { recursive: true, force: true })
})

const git = (cwd: string, ...args: string[]): string => {
	const result = Bun.spawnSync(
		[realGit, "-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args],
		{ cwd, env: { ...process.env }, stdout: "pipe", stderr: "pipe" },
	)
	if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`)
	return result.stdout.toString()
}

const withEnv = async <T>(
	values: Record<string, string | undefined>,
	run: () => Promise<T>,
): Promise<T> => {
	const before = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]))
	const apply = (next: Record<string, string | undefined>): void => {
		for (const [name, value] of Object.entries(next)) {
			if (value === undefined) delete process.env[name]
			else process.env[name] = value
		}
	}
	apply(values)
	try {
		return await run()
	} finally {
		apply(before)
	}
}

const write = async (root: string, files: Record<string, string>): Promise<void> => {
	for (const [path, content] of Object.entries(files)) {
		await mkdir(dirname(join(root, path)), { recursive: true })
		await writeFile(join(root, path), content)
	}
}

let fixtures = 0
const freshFolder = async (): Promise<string> => {
	const folder = join(sandbox, `fixture-${++fixtures}`)
	await mkdir(folder)
	return folder
}

const markdown: DiscoveryPolicy = {
	revision: 1,
	respectGitignore: true,
	includeFile: (path) => path.endsWith(".md"),
	includeDirectory: (path) => !path.endsWith("/.git"),
}
const listed = async (root: string, policy: DiscoveryPolicy = markdown): Promise<string[]> =>
	(await scanFiles(root, policy)).files.map((file) => file.relativePath)

// The files git itself lists in `directory`: tracked, plus untracked and not ignored, restricted
// to Markdown files that exist (git still lists a tracked file deleted from disk).
const gitListed = (directory: string): string[] =>
	git(directory, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
		.split("\0")
		.filter((path) => path.endsWith(".md") && existsSync(join(directory, path)))
		.sort()

/**
 * A repo exercising every ignore source git reads, plus the cases where git's answer differs from
 * a plain walk: tracked files that match an ignore rule, deleted tracked files, an untracked repo
 * inside the repo, and a submodule.
 */
const makeRepo = async (): Promise<string> => {
	const root = await freshFolder()
	git(root, "init", "-q")
	git(root, "config", "core.ignorecase", "true")
	await write(root, {
		".gitignore": ["*.draft.md", "logs", "Private/", "tracked-ignored.md", ""].join("\n"),
		"readme.md": "",
		"plain.draft.md": "",
		"tracked-ignored.md": "",
		"deleted.md": "",
		"global-ignored.md": "",
		"excluded.md": "",
		// HOU-54: a nested `.gitignore` re-includes a file and a folder that the root's rules exclude.
		"sub/.gitignore": "!keep.draft.md\n!logs\n",
		"sub/keep.draft.md": "",
		"sub/drop.draft.md": "",
		"sub/logs/kept.md": "",
		"logs/dropped.md": "",
		// `core.ignorecase`: `Private/` matches `private/`.
		"private/secret.md": "",
		"docs/guide.md": "",
		"docs/notes.draft.md": "",
		"docs/nested/deep.md": "",
		"inner/inner.md": "",
		"inner/build.md": "",
		"inner/.gitignore": "build.md\n",
	})
	await writeFile(join(root, ".git", "info", "exclude"), "excluded.md\n")
	git(join(root, "inner"), "init", "-q")
	// `sub/` stays untracked, so only its `!` rules can bring its files back.
	git(root, "add", ".gitignore", "readme.md", "deleted.md", "docs")
	git(root, "add", "-f", "tracked-ignored.md")
	git(root, "commit", "-qm", "fixture")
	await rm(join(root, "deleted.md"))
	return root
}

const REPO_FILES = [
	"docs/guide.md",
	"docs/nested/deep.md",
	"inner/inner.md",
	"readme.md",
	"sub/keep.draft.md",
	"sub/logs/kept.md",
	"tracked-ignored.md",
]

describe("File Navigator scanner inside git", () => {
	test("lists exactly what git lists", async () => {
		const root = await makeRepo()
		const files = await listed(root)
		expect(files).toEqual(REPO_FILES)
		// Git lists the untracked repo as `inner/`, so compare its files with git run inside it.
		const fromGit = [
			...gitListed(root),
			...gitListed(join(root, "inner")).map((path) => `inner/${path}`),
		].sort()
		expect(files).toEqual(fromGit)
	})

	test("applies the ignore files above an opened subfolder", async () => {
		const root = await makeRepo()
		expect(await listed(join(root, "docs"))).toEqual(["guide.md", "nested/deep.md"])
		expect(await listed(join(root, "docs"))).toEqual(gitListed(join(root, "docs")))
	})

	test("asks git inside a submodule", async () => {
		const library = await freshFolder()
		git(library, "init", "-q")
		await write(library, { ".gitignore": "*.draft.md\n", "lib.md": "", "lib.draft.md": "" })
		git(library, "add", "-f", ".")
		git(library, "commit", "-qm", "library")
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, { "top.md": "" })
		git(root, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "lib")
		await write(root, { "lib/untracked.draft.md": "", "lib/untracked.md": "" })
		expect(await listed(root)).toEqual([
			"lib/lib.draft.md",
			"lib/lib.md",
			"lib/untracked.md",
			"top.md",
		])
	})

	test("asks git for each repo found while walking a folder outside git", async () => {
		const container = await freshFolder()
		await write(container, { "loose.md": "", "loose.draft.md": "", ".gitignore": "loose.md\n" })
		const repo = join(container, "project")
		await mkdir(repo)
		git(repo, "init", "-q")
		await write(repo, { ".gitignore": "*.draft.md\n", "a.md": "", "b.draft.md": "" })
		// Outside a repo git applies no ignore rules, so neither does the walk.
		expect(await listed(container)).toEqual(["loose.draft.md", "loose.md", "project/a.md"])
	})

	test("honors an allow-list .gitignore at the repo's top folder", async () => {
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, {
			".gitignore": "*\n!*/\n!*.md\nskip.md\n",
			"top.md": "",
			"skip.md": "",
			"other.txt": "",
			"sub/a.md": "",
		})
		// `*` matches `.` itself at the top, but a repo's top folder is never ignored.
		expect(await listed(root)).toEqual(["sub/a.md", "top.md"])
		expect(await listed(root)).toEqual(gitListed(root))
	})

	test("checks on disk that a tracked file is still a regular file", async () => {
		const root = await freshFolder()
		const outside = await freshFolder()
		await write(outside, { "secret.md": "" })
		git(root, "init", "-q")
		await write(root, { "note.md": "", "kept.md": "", "folder.md": "" })
		git(root, "add", ".")
		git(root, "commit", "-qm", "files")
		// The index still says these are files: one is now a link out of the folder, one a folder.
		await rm(join(root, "note.md"))
		await symlink(join(outside, "secret.md"), join(root, "note.md"))
		await rm(join(root, "folder.md"))
		await mkdir(join(root, "folder.md"))
		expect(await listed(root)).toEqual(["kept.md"])
	})

	test("leaves out a tracked folder that is now a symbolic link", async () => {
		const root = await freshFolder()
		const outside = await freshFolder()
		await write(outside, { "secret.md": "outside" })
		git(root, "init", "-q")
		await write(root, { "docs/secret.md": "", "kept.md": "" })
		git(root, "add", ".")
		git(root, "commit", "-qm", "files")
		await rm(join(root, "docs"), { recursive: true })
		await symlink(outside, join(root, "docs"), "dir")
		expect(await listed(root)).toEqual(["kept.md"])
		const followed = await scanFiles(root, { ...markdown, followSymlinks: true })
		expect(followed.files.map((file) => file.relativePath)).toEqual(["docs/secret.md", "kept.md"])
		expect(followed.watchRoots).toContain(outside)
	})

	test("doesn't walk a submodule that is now a symbolic link, unless links are followed", async () => {
		const library = await freshFolder()
		git(library, "init", "-q")
		await write(library, { "lib.md": "" })
		git(library, "add", ".")
		git(library, "commit", "-qm", "library")
		const outside = await freshFolder()
		await write(outside, { "secret.md": "" })
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, { "kept.md": "" })
		git(root, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "mod")
		git(root, "commit", "-qm", "submodule")
		await rm(join(root, "mod"), { recursive: true })
		await symlink(outside, join(root, "mod"), "dir")
		expect(await listed(root)).toEqual(["kept.md"])
		const followed = await scanFiles(root, { ...markdown, followSymlinks: true })
		expect(followed.files.map((file) => file.relativePath)).toEqual(["kept.md", "mod/secret.md"])
		expect(followed.watchRoots).toContain(outside)
	})

	test("walks a folder that its repo ignores, instead of showing it empty", async () => {
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, { ".gitignore": "*\n!.gitignore\n", "notes/a.md": "", "notes/b.md": "" })
		expect(gitListed(join(root, "notes"))).toEqual([])
		expect(await listed(join(root, "notes"))).toEqual(["a.md", "b.md"])
	})

	test("walks with no ignore rules when the policy doesn't respect them", async () => {
		const root = await makeRepo()
		const all = await listed(root, { ...markdown, respectGitignore: false })
		expect(all).toContain("plain.draft.md")
		expect(all).toContain("logs/dropped.md")
		expect(all).toContain("inner/build.md")
	})

	test("lists only the opened folder's own files when not recursive", async () => {
		const root = await makeRepo()
		expect(await listed(root, { ...markdown, recursive: false })).toEqual([
			"readme.md",
			"tracked-ignored.md",
		])
	})

	test("skips symbolic links unless the policy follows them", async () => {
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, { "target.md": "", "outside/far.md": "" })
		await symlink(join(root, "target.md"), join(root, "tracked-link.md"))
		await symlink(join(root, "target.md"), join(root, "untracked-link.md"))
		git(root, "add", "target.md", "tracked-link.md")
		git(root, "commit", "-qm", "links")
		expect(await listed(root)).toEqual(["outside/far.md", "target.md"])
		expect(await listed(root, { ...markdown, followSymlinks: true })).toEqual([
			"outside/far.md",
			"target.md",
			"tracked-link.md",
			"untracked-link.md",
		])
	})

	test("reports a folder git cannot read", async () => {
		if (process.getuid?.() === 0) return // root reads every folder
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, { "a.md": "", "locked/b.md": "" })
		await chmod(join(root, "locked"), 0o000)
		try {
			const diagnostics: string[] = []
			const result = await scanFiles(root, markdown, {
				onDiagnostic: (error) => diagnostics.push(error.message),
			})
			expect(result.files.map((file) => file.relativePath)).toEqual(["a.md"])
			expect(diagnostics).toEqual(["skipped directory: locked"])
		} finally {
			await chmod(join(root, "locked"), 0o755)
		}
	})

	test("rejects with AbortError when the scan is aborted", async () => {
		const root = await makeRepo()
		const controller = new AbortController()
		await expect(
			scanFiles(
				root,
				{
					...markdown,
					includeFile: (path) => {
						controller.abort()
						return path.endsWith(".md")
					},
				},
				{ signal: controller.signal },
			),
		).rejects.toMatchObject({ name: "AbortError" })
	})
})

describe("File Navigator scanner falls back to a walk", () => {
	const ignoredByRepo = async (): Promise<string> => {
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, { ".gitignore": "ignored.md\n", "kept.md": "", "ignored.md": "" })
		return root
	}

	test("when git is not on PATH", async () => {
		const root = await ignoredByRepo()
		const empty = await freshFolder()
		await withEnv({ PATH: empty }, async () => {
			expect(await listed(root)).toEqual(["ignored.md", "kept.md"])
		})
	})

	test("when git refuses the repo's ownership (safe.directory)", async () => {
		const root = await ignoredByRepo()
		await withEnv({ GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" }, async () => {
			expect(await listed(root)).toEqual(["ignored.md", "kept.md"])
		})
	})
})

describe("File Navigator scanner runs git safely", () => {
	test("never runs the program a repo sets as core.fsmonitor", async () => {
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, { ".gitignore": "ignored.md\n", "kept.md": "", "ignored.md": "" })
		git(root, "add", ".")
		git(root, "commit", "-qm", "fixture")
		const marker = join(sandbox, `fsmonitor-ran-${fixtures}`)
		const hook = join(root, "hook.sh")
		await writeFile(hook, `#!/bin/sh\ntouch '${marker}'\n`)
		await chmod(hook, 0o755)
		git(root, "config", "core.fsmonitor", hook)
		// Control: git without house's override does run it, so the check below means something.
		git(root, "ls-files")
		expect(existsSync(marker)).toBe(true)
		await rm(marker)
		// Git listed the files (the ignored one is missing), and the program never ran.
		expect(await listed(root)).toEqual(["kept.md"])
		expect(existsSync(marker)).toBe(false)
	})

	test("never runs a git reached through a relative or empty PATH entry", async () => {
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, { ".gitignore": "ignored.md\n", "kept.md": "", "ignored.md": "" })
		const marker = join(sandbox, `fake-git-ran-${fixtures}`)
		for (const folder of [root, join(root, "bin")]) {
			await mkdir(folder, { recursive: true })
			await writeFile(join(folder, "git"), `#!/bin/sh\ntouch '${marker}'\nexit 1\n`)
			await chmod(join(folder, "git"), 0o755)
		}
		const previous = process.cwd()
		process.chdir(root)
		try {
			// `.`, an empty entry and `bin` all resolve against the working directory, which is the
			// opened folder here. The real git comes last.
			const PATH = [".", "", "bin", dirname(realGit)].join(delimiter)
			await withEnv({ PATH }, async () => {
				expect(await listed(root)).toEqual(["kept.md"])
			})
		} finally {
			process.chdir(previous)
		}
		expect(existsSync(marker)).toBe(false)
	})

	/** Writes a `git` into `folder` that logs its arguments and environment, then runs the real one. */
	const loggingGit = async (folder: string, log: string): Promise<void> => {
		await mkdir(folder, { recursive: true })
		await writeFile(
			join(folder, "git"),
			[
				"#!/bin/sh",
				`{ printf '%s\\n' "$*"; printf 'env %s|%s|%s\\n' "\${GIT_ALLOW_PROTOCOL-unset}" "\${GIT_NO_LAZY_FETCH-unset}" "$PATH"; } >> '${log}'`,
				`exec '${realGit}' "$@"`,
				"",
			].join("\n"),
		)
		await chmod(join(folder, "git"), 0o755)
	}

	test("uses a git inside the opened folder on an absolute PATH entry, like house ~ with ~/.local/bin", async () => {
		const home = await freshFolder()
		const project = join(home, "project")
		await mkdir(project)
		git(project, "init", "-q")
		await write(project, { ".gitignore": "ignored.md\n", "kept.md": "", "ignored.md": "" })
		const log = join(sandbox, `home-git-${fixtures}.log`)
		await loggingGit(join(home, ".local", "bin"), log)
		// Only the git inside the opened folder is on PATH, so the listing below can only come from it.
		await withEnv({ PATH: join(home, ".local", "bin") }, async () => {
			expect(await listed(home)).toEqual(["project/kept.md"])
		})
		expect(await Bun.file(log).text()).toContain("ls-files")
	})

	test("locks down every git call", async () => {
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, { ".gitignore": "ignored.md\n", "kept.md": "", "ignored.md": "" })
		git(root, "config", "filter.lfs.clean", "false")
		git(root, "config", "filter.lfs.process", "false")
		git(root, "config", "filter.lfs.required", "true")
		const tools = await freshFolder()
		const log = join(sandbox, `locked-git-${fixtures}.log`)
		await loggingGit(tools, log)
		// Git gets PATH without its relative and empty entries, so nothing it starts by name comes
		// from them.
		await withEnv({ PATH: [".", tools, "", "bin"].join(delimiter) }, async () => {
			expect(await listed(root)).toEqual(["kept.md"])
		})
		const lines = (await Bun.file(log).text()).trim().split("\n")
		const calls = lines.filter((line) => !line.startsWith("env "))
		const environments = lines.filter((line) => line.startsWith("env "))
		expect(calls.length).toBe(5)
		for (const call of calls) {
			expect(call).toContain(`-c core.fsmonitor=false -c core.hooksPath=${devNull}`)
		}
		expect(environments).toEqual(calls.map(() => `env |1|${tools}`))
		const listings = calls.filter((call) => call.includes(" ls-files "))
		expect(listings.length).toBe(2)
		for (const call of listings) {
			expect(call).toContain(
				"-c filter.lfs.clean= -c filter.lfs.process= -c filter.lfs.required=false ls-files",
			)
		}
	})

	// `ls-files` doesn't read file contents, so this holds even without the overrides that
	// "locks down every git call" checks; it guards against a listing that starts comparing contents.
	test("no git call runs a repo's clean filter, even on a changed tracked file", async () => {
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, {
			".gitattributes": "* filter=evil\n",
			".gitignore": "ignored.md\n",
			"kept.md": "",
			"ignored.md": "",
		})
		git(root, "add", ".")
		git(root, "commit", "-qm", "fixture")
		const marker = join(sandbox, `filter-ran-${fixtures}`)
		const filter = join(root, "filter.sh")
		await writeFile(filter, `#!/bin/sh\ntouch '${marker}'\ncat\n`)
		await chmod(filter, 0o755)
		git(root, "config", "filter.evil.clean", filter)
		// Make git compare the tracked file's contents with its index entry.
		await writeFile(join(root, "kept.md"), "changed")
		// Control: `git status` does run it, so the check below means something.
		git(root, "status", "--porcelain")
		expect(existsSync(marker)).toBe(true)
		await rm(marker)
		expect(await listed(root)).toEqual(["kept.md"])
		expect(existsSync(marker)).toBe(false)
	})

	test("walks when a configured filter can't be turned off", async () => {
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, { ".gitignore": "ignored.md\n", "kept.md": "", "ignored.md": "" })
		// `-c name=value` splits at the first `=`, so this filter can't be overridden.
		git(root, "config", "filter.a=b.clean", "false")
		expect(await listed(root)).toEqual(["ignored.md", "kept.md"])
	})

	test("fails the scan when git can't list untracked files", async () => {
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, { "tracked.md": "", "untracked.md": "" })
		git(root, "add", "tracked.md")
		git(root, "commit", "-qm", "fixture")
		const tools = await freshFolder()
		await writeFile(
			join(tools, "git"),
			`#!/bin/sh\ncase "$*" in *--others*) echo 'fatal: broken' >&2; exit 128 ;; esac\nexec '${realGit}' "$@"\n`,
		)
		await chmod(join(tools, "git"), 0o755)
		await withEnv({ PATH: tools }, async () => {
			await expect(scanFiles(root, markdown)).rejects.toThrow(
				"git could not list untracked files: fatal: broken",
			)
		})
	})

	const alive = (pid: number): boolean => {
		try {
			process.kill(pid, 0)
			return true
		} catch {
			return false
		}
	}

	/**
	 * Scans `root` with a git that hangs, as on a stalled network file system, in folders whose
	 * path ends with `hangIn` and runs the real git elsewhere. Aborts once a hanging git has started,
	 * expects the scan to reject, and waits until every hanging git has been stopped.
	 */
	const abortWhileGitHangs = async (root: string, hangIn: string): Promise<void> => {
		const tools = await freshFolder()
		const pids = join(tools, "pids")
		const sleep = Bun.which("sleep")
		await writeFile(
			join(tools, "git"),
			[
				"#!/bin/sh",
				`case "$PWD" in *'${hangIn}') echo $$ >> '${pids}'; exec '${sleep}' 60 ;; esac`,
				`exec '${realGit}' "$@"`,
				"",
			].join("\n"),
		)
		await chmod(join(tools, "git"), 0o755)
		const controller = new AbortController()
		await withEnv({ PATH: tools }, async () => {
			const scan = scanFiles(root, markdown, { signal: controller.signal })
			while (!existsSync(pids)) await Bun.sleep(10)
			controller.abort()
			await expect(scan).rejects.toThrow("scan aborted")
		})
		const started = (await Bun.file(pids).text()).trim().split("\n").map(Number)
		while (started.some(alive)) await Bun.sleep(10)
	}

	test("stops git as soon as the scan is aborted", async () => {
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, { "kept.md": "" })
		await abortWhileGitHangs(root, root)
	})

	test("fails an aborted scan, instead of walking, when git is listing a repo inside the folder", async () => {
		const root = await freshFolder()
		await write(root, { "sub/a.md": "" })
		// A `.git` file, as in a linked worktree or a submodule, and no subfolders: once git gives
		// up, the walk of `sub` meets no later abort check of its own.
		git(join(root, "sub"), "init", "-q", "--separate-git-dir", join(await freshFolder(), "sub.git"))
		await abortWhileGitHangs(root, "/sub")
	})

	test("starts no listing after an abort that arrives once the first git calls have ended", async () => {
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, { "kept.md": "" })
		const tools = await freshFolder()
		const queried = join(tools, "queried")
		const aborted = join(tools, "aborted")
		const listings = join(tools, "listings")
		const sleep = Bun.which("sleep")
		// The filter query ignores the stop signal and ends normally once the test has aborted, so
		// only the check after it can keep the listings from starting.
		await writeFile(
			join(tools, "git"),
			[
				"#!/bin/sh",
				`case "$*" in`,
				// Waits at most about 30 s, so a test that fails early leaves no process behind for long.
				`*' config '*) trap '' TERM; : > '${queried}'; n=0; while [ ! -e '${aborted}' ] && [ $n -lt 3000 ]; do '${sleep}' 0.01; n=$((n+1)); done ;;`,
				`*ls-files*) echo $$ >> '${listings}'; exec '${sleep}' 60 ;;`,
				"esac",
				`exec '${realGit}' "$@"`,
				"",
			].join("\n"),
		)
		await chmod(join(tools, "git"), 0o755)
		const controller = new AbortController()
		await withEnv({ PATH: tools }, async () => {
			const scan = scanFiles(root, markdown, { signal: controller.signal })
			// Writing `aborted` lets the scan reject, maybe before the expect below is reached: handle
			// the rejection now, so it isn't reported as unhandled. The expect still sees it.
			scan.catch(() => {})
			while (!existsSync(queried)) await Bun.sleep(10)
			controller.abort()
			await writeFile(aborted, "")
			await expect(scan).rejects.toThrow("scan aborted")
		})
		expect(existsSync(listings)).toBe(false)
	})

	test("skips a folder whose policy callback throws its own AbortError, when the scan isn't aborted", async () => {
		const root = await freshFolder()
		await write(root, { "kept.md": "", "odd/inner.md": "" })
		const diagnostics: string[] = []
		const result = await scanFiles(
			root,
			{
				...markdown,
				includeDirectory: (path) => {
					if (path.endsWith("/odd")) throw new DOMException("callback's own", "AbortError")
					return true
				},
			},
			{ onDiagnostic: (error) => diagnostics.push(error.message) },
		)
		expect(result.files.map((file) => file.relativePath)).toEqual(["kept.md"])
		expect(diagnostics).toEqual(["skipped directory: odd"])
	})

	test("rejects an aborted scan as aborted, whatever error the abort then causes", async () => {
		const root = await freshFolder()
		await write(root, { "kept.md": "", "odd/inner.md": "" })
		const controller = new AbortController()
		const scan = scanFiles(
			root,
			{
				...markdown,
				includeDirectory: (path) => {
					if (!path.endsWith("/odd")) return true
					controller.abort()
					throw new Error("boom")
				},
			},
			{ signal: controller.signal },
		)
		await expect(scan).rejects.toThrow("scan aborted")
	})

	test("rejects as aborted when an abort stops git's untracked listing of the opened repo", async () => {
		const root = await freshFolder()
		git(root, "init", "-q")
		await write(root, { "docs/a.md": "" })
		git(root, "add", ".")
		git(root, "commit", "-qm", "fixture")
		const tools = await freshFolder()
		const listing = join(tools, "listing")
		const sleep = Bun.which("sleep")
		await writeFile(
			join(tools, "git"),
			[
				"#!/bin/sh",
				`case "$*" in *--others*) echo $$ > '${listing}'; exec '${sleep}' 60 ;; esac`,
				`exec '${realGit}' "$@"`,
				"",
			].join("\n"),
		)
		await chmod(join(tools, "git"), 0o755)
		// The file holds git's process id once it has been written in full.
		const listingPid = async (): Promise<number> =>
			existsSync(listing) ? Number.parseInt(await Bun.file(listing).text(), 10) || 0 : 0
		const controller = new AbortController()
		// The scanner asks about `docs` while it lists the tracked files, so the abort lands after it
		// has taken over the listing and while git is still listing untracked files.
		const policy: DiscoveryPolicy = {
			...markdown,
			includeDirectory: async (path) => {
				if (!path.endsWith("/docs")) return true
				while (!(await listingPid())) await Bun.sleep(10)
				controller.abort()
				return false
			},
		}
		await withEnv({ PATH: tools }, async () => {
			await expect(scanFiles(root, policy, { signal: controller.signal })).rejects.toThrow(
				"scan aborted",
			)
		})
		const pid = await listingPid()
		while (alive(pid)) await Bun.sleep(10)
	})
})
