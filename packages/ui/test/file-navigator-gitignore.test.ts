import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { rebaseIgnorePatterns, scanFiles } from "../src/file-navigator/core/scanner.ts"

type Tree = Record<string, string>

interface Scenario {
	readonly name: string
	readonly tree: Tree
	readonly visible: readonly string[]
}

const git = Bun.which("git")

const writeTree = async (root: string, tree: Tree): Promise<void> => {
	for (const [path, content] of Object.entries(tree)) {
		await mkdir(dirname(join(root, path)), { recursive: true })
		await writeFile(join(root, path), content)
	}
}

const scanned = async (root: string): Promise<string[]> => {
	const result = await scanFiles(root, { revision: 1, ignoreFiles: [".gitignore"] })
	return result.files.map((file) => file.relativePath)
}

/** Files git would list as untracked and not ignored, without any user or system config. */
const gitVisible = (root: string): string[] => {
	const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }
	const run = (...args: string[]): string => {
		const result = Bun.spawnSync([git!, ...args], { cwd: root, env })
		if (result.exitCode !== 0) throw new Error(result.stderr.toString())
		return result.stdout.toString()
	}
	run("init", "-q")
	// Unset, core.excludesFile still defaults to $XDG_CONFIG_HOME/git/ignore.
	return run("-c", "core.excludesFile=/dev/null", "ls-files", "--others", "--exclude-standard")
		.split("\n")
		.filter((path) => path && !path.endsWith(".gitignore"))
		.sort()
}

// Each expectation was taken from git and is checked against git again below when it is
// installed. File and pattern casing always agree, so git's `core.ignorecase` doesn't matter.
const scenarios: readonly Scenario[] = [
	{
		name: "a child file negates a parent pattern",
		tree: {
			".gitignore": "*.md\n",
			"top.md": "",
			"sub/.gitignore": "!keep.md\n",
			"sub/keep.md": "",
			"sub/drop.md": "",
		},
		visible: ["sub/keep.md"],
	},
	{
		name: "a deeper file re-ignores what a middle file re-included",
		tree: {
			".gitignore": "*.md\n",
			"a/.gitignore": "!*.md\n",
			"a/x.md": "",
			"a/b/.gitignore": "x.md\n",
			"a/b/x.md": "",
			"a/b/y.md": "",
		},
		visible: ["a/b/y.md", "a/x.md"],
	},
	{
		name: "an anchored pattern in a nested file matches only in that directory",
		tree: {
			"sub/.gitignore": "/foo.md\n",
			"foo.md": "",
			"sub/foo.md": "",
			"sub/deep/foo.md": "",
		},
		visible: ["foo.md", "sub/deep/foo.md"],
	},
	{
		name: "a pattern with a middle slash in a nested file is anchored to that directory",
		tree: {
			"sub/.gitignore": "doc/a.md\n",
			"doc/a.md": "",
			"sub/doc/a.md": "",
			"sub/x/doc/a.md": "",
		},
		visible: ["doc/a.md", "sub/x/doc/a.md"],
	},
	{
		name: "directory patterns in a nested file match below that directory only",
		tree: {
			"sub/.gitignore": "build/\n/out/\n",
			"build/a.md": "",
			"out/a.md": "",
			"sub/build/a.md": "",
			"sub/x/build/a.md": "",
			"sub/out/a.md": "",
			"sub/x/out/a.md": "",
		},
		visible: ["build/a.md", "out/a.md", "sub/x/out/a.md"],
	},
	{
		name: "a file under an excluded directory cannot be re-included",
		tree: {
			".gitignore": "logs/\n!logs/keep.md\n",
			"logs/.gitignore": "!keep.md\n",
			"logs/keep.md": "",
			"a.md": "",
		},
		visible: ["a.md"],
	},
	{
		name: "a nested file can re-include a directory a parent pattern excluded",
		tree: {
			".gitignore": "logs\n",
			"logs/keep.md": "",
			"sub/.gitignore": "!logs\n",
			"sub/logs/k.md": "",
		},
		visible: ["sub/logs/k.md"],
	},
	{
		name: "glob characters in a nested directory's name are taken literally",
		tree: {
			"a[1]/.gitignore": "x.md\n\\#h.md\n\\!b.md\n",
			"a[1]/x.md": "",
			"a[1]/#h.md": "",
			"a[1]/!b.md": "",
			"a1/x.md": "",
			"s*t/.gitignore": "/y.md\n",
			"s*t/y.md": "",
			"sat/y.md": "",
		},
		visible: ["a1/x.md", "sat/y.md"],
	},
	{
		name: "a nested directory whose name starts with # or ! keeps its rules",
		tree: {
			"#d/.gitignore": "x.md\n",
			"#d/x.md": "",
			"#d/y.md": "",
			"!d/.gitignore": "x.md\n",
			"!d/x.md": "",
			"!d/y.md": "",
		},
		visible: ["!d/y.md", "#d/y.md"],
	},
	{
		name: "files below a re-included directory follow every level's rules, BOM included",
		tree: {
			".gitignore": "logs\n*.tmp\n",
			"sub/.gitignore": "!logs\n",
			"sub/logs/.gitignore": "\uFEFF*.md\n!k.md\n/inner/\n",
			"sub/logs/k.md": "",
			"sub/logs/x.md": "",
			"sub/logs/a.tmp": "",
			"sub/logs/inner/k.md": "",
			"sub/logs/deep/.gitignore": "!x.md\n",
			"sub/logs/deep/x.md": "",
			"sub/logs/deep/logs/k.md": "",
		},
		visible: ["sub/logs/deep/logs/k.md", "sub/logs/deep/x.md", "sub/logs/k.md"],
	},
	{
		name: "a nested file with CRLF line endings",
		tree: {
			".gitignore": "*.md\r\n",
			"sub/.gitignore": "!keep.md\r\n/top.md\r\n",
			"sub/keep.md": "",
			"sub/other.md": "",
		},
		visible: ["sub/keep.md"],
	},
	{
		name: "leading double stars and trailing spaces in a nested file",
		tree: {
			"sub/.gitignore": "**/gen/*.md\nbuild/  \n",
			"sub/a/gen/x.md": "",
			"sub/gen/y.md": "",
			"gen/z.md": "",
			"sub/q/build/k.md": "",
		},
		visible: ["gen/z.md"],
	},
]

const withTree = async (tree: Tree, run: (root: string) => Promise<void>): Promise<void> => {
	const root = await mkdtemp(join(tmpdir(), "house-gitignore-"))
	try {
		await writeTree(root, tree)
		await run(root)
	} finally {
		await rm(root, { recursive: true, force: true })
	}
}

describe("nested .gitignore files", () => {
	for (const scenario of scenarios) {
		test(scenario.name, async () => {
			await withTree(scenario.tree, async (root) => {
				expect(await scanned(root)).toEqual([...scenario.visible].sort())
			})
		})
	}

	test.skipIf(!git)("every scenario matches git ls-files", async () => {
		for (const scenario of scenarios) {
			await withTree(scenario.tree, async (root) => {
				const fromGit = gitVisible(root)
				expect({ scenario: scenario.name, visible: fromGit }).toEqual({
					scenario: scenario.name,
					visible: [...scenario.visible].sort(),
				})
				const files = await scanned(root)
				expect({
					scenario: scenario.name,
					visible: files.filter((p) => !p.startsWith(".git/")),
				}).toEqual({ scenario: scenario.name, visible: fromGit })
			})
		}
	})
})

describe("rebaseIgnorePatterns", () => {
	test("leaves root patterns alone and rebases nested ones as git reads them", () => {
		expect(rebaseIgnorePatterns("*.md\n/a\n", "")).toBe("*.md\n/a\n")
		expect(rebaseIgnorePatterns("# note\n\n*.md\n!keep.md\n/a.md\nb/c\nd/\n", "x/y")).toBe(
			"# note\n\nx/y/**/*.md\n!x/y/**/keep.md\nx/y/a.md\nx/y/b/c\nx/y/**/d/\n",
		)
		expect(rebaseIgnorePatterns("a\r\nb\r\n", "s")).toBe("s/**/a\ns/**/b\n")
		expect(rebaseIgnorePatterns("\uFEFF!a\n", "s")).toBe("!s/**/a\n")
		expect(rebaseIgnorePatterns("x\n", "a[1]/b*?")).toBe("a\\[1\\]/b\\*\\?/**/x\n")
	})
})
