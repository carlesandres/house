import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { checkPullRequest, isAppCode, readDescription } from "../dev/check-pr-pictures.ts"

describe("check-pr-pictures: app code", () => {
	test("counts the shipped source of house and of the packages it bundles", () => {
		for (const path of [
			"apps/house/src/Browser.tsx",
			"apps/house/src/theme/themes-v2/opencode.json",
			"apps/house/src/serve/preview.css",
			"packages/ui/src/sidebar/Sidebar.tsx",
			"packages/options/src/index.ts",
		])
			expect([path, isAppCode(path)]).toEqual([path, true])
	})

	test("does not count tests, dev scripts, docs, workflows or release files", () => {
		for (const path of [
			"apps/house/test/browser.test.tsx",
			"apps/house/src/theme/colors.test.ts",
			"packages/ui/test/sidebar.test.tsx",
			"apps/house/dev/convert-themes.ts",
			"packages/ui/dev/evidence.ts",
			"apps/house/CHANGELOG.md",
			"apps/house/package.json",
			"pnpm-lock.yaml",
			"README.md",
			"DESIGN.md",
			".changeset/blue-cats.md",
			".github/workflows/ci.yml",
			"docs/adr/0005-build-opentui-native-without-ffmpeg.md",
		])
			expect([path, isAppCode(path)]).toEqual([path, false])
	})
})

const image = (id: string) => `https://github.com/user-attachments/assets/${id}`
const template = readFileSync(
	join(import.meta.dir, "../../../.github/pull_request_template.md"),
	"utf8",
)

describe("check-pr-pictures: reading the description", () => {
	test("reads the Before and After commits in the pr skill's format", () => {
		const body = [
			"## Evidence",
			"",
			"- **Before:** `1181610`",
			"- **After:** `C08497B0`",
			"",
			`![Default theme, dark](${image("42efae50")})`,
		].join("\n")
		expect(readDescription(body)).toMatchObject({
			before: ["1181610"],
			after: ["c08497b0"],
			images: [image("42efae50")],
		})
	})

	test("accepts the commit lines without bold, bullets or backticks, and none for a new screen", () => {
		expect(readDescription("Before: none\n**After:** 96cedcc\n")).toMatchObject({
			before: ["none"],
			after: ["96cedcc"],
		})
	})

	test("ignores a Before or After line whose value is not a commit hash", () => {
		const body = [
			"- **Before:** `<commit hash on the base branch, or none for a new screen>`",
			"- **After:** the image above, 1000 px wide",
			"- **Before:** `abc12`",
		].join("\n")
		expect(readDescription(body)).toMatchObject({ before: [], after: [] })
	})

	test("counts images uploaded to GitHub, as Markdown, HTML or a video link on its own line", () => {
		const body = [
			`![one](${image("1")} "title")`,
			`<img width="600" alt="two" src="${image("2")}" />`,
			image("3"),
			"![four](https://private-user-images.githubusercontent.com/1/4.png?jwt=x)",
			"![five](https://github.com/carlesandres/house/assets/1/5)",
		].join("\n\n")
		expect(readDescription(body).images).toEqual([
			image("1"),
			image("2"),
			image("3"),
			"https://private-user-images.githubusercontent.com/1/4.png?jwt=x",
			"https://github.com/carlesandres/house/assets/1/5",
		])
	})

	test("PR 496: a list of picture files on some machine is not an image", () => {
		const body = [
			"**Pictures.** I could not upload them from the sandbox. They are on the agent machine in",
			"`/Users/carlesdev/src/house.tui-16-switch-to-v2-themes/build/tui-16-rework/pictures/`:",
			"",
			"- the default theme: `opencode-dark-140.png`, `opencode-light-140.png`",
			"",
			"![before](./before.png)",
			"![after](/Users/carlesdev/pictures/after.png)",
			'<img src="file:///tmp/after.png">',
		].join("\n")
		expect(readDescription(body)).toMatchObject({
			images: [],
			notUploaded: ["./before.png", "/Users/carlesdev/pictures/after.png", "file:///tmp/after.png"],
		})
	})

	test("an image hosted outside GitHub does not count", () => {
		expect(readDescription("![x](https://example.com/after.png)")).toMatchObject({
			images: [],
			notUploaded: ["https://example.com/after.png"],
		})
	})

	test("a link to an upload, or a URL inside a sentence, is not an embedded image", () => {
		const body = `[see the picture](${image("1")})\n\nThe picture is at ${image("2")} now.`
		expect(readDescription(body).images).toEqual([])
	})

	test("ignores HTML comments, fenced and indented code blocks and inline code", () => {
		const body = [
			"<!--",
			"- **Before:** `1181610`",
			`![x](${image("1")})`,
			"No visual change: only renames an internal function",
			"-->",
			"```markdown",
			"- **After:** `c08497b`",
			`![x](${image("2")})`,
			"```",
			"~~~",
			"No visual change: only renames an internal function",
			"~~~",
			"",
			`    ![x](${image("3")})`,
			"    - **Before:** `1181610`",
			"",
			`Write \`![x](${image("4")})\` in the description. <!-- After: c08497b -->`,
			"<!-- an unclosed comment hides the rest",
			"- **After:** `c08497b`",
		].join("\n")
		expect(readDescription(body)).toEqual({
			before: [],
			after: [],
			images: [],
			notUploaded: [],
			noVisualChange: [],
			unreadable: [],
		})
	})

	test("reads lines indented inside a list item, which GitHub shows as part of the item", () => {
		const body = [
			"1. Open the app",
			"",
			`    ![a](${image("1")})`,
			"",
			"- Commits:",
			"",
			"    - **Before:** `1181610`",
		].join("\n")
		expect(readDescription(body)).toMatchObject({ before: ["1181610"], images: [image("1")] })
	})

	test("a comment opener inside inline code starts no comment", () => {
		const body = "Use `<!--` to hide text.\n- **Before:** `1181610`"
		expect(readDescription(body).before).toEqual(["1181610"])
	})

	test("allows text after a hash in backticks", () => {
		expect(
			readDescription("- **Before:** `1181610` (main)\n- **After:** `c08497b`, rebased").before,
		).toEqual(["1181610"])
		expect(readDescription("Before: none of this matters").before).toEqual([])
	})

	test("notes Before and After lines it cannot read", () => {
		expect(
			readDescription("- **Before:** main\n- **After:** [c08497b](https://x)").unreadable,
		).toEqual(["Before", "After"])
	})

	test("an unclosed code fence hides the rest of the description", () => {
		expect(
			readDescription("```\nNo visual change: only renames an internal function\n").noVisualChange,
		).toEqual([])
	})

	test("the untouched pull request template counts for nothing", () => {
		expect(readDescription(template)).toEqual({
			before: [],
			after: [],
			images: [],
			notUploaded: [],
			noVisualChange: [],
			unreadable: [],
		})
	})

	test("reads the reason after No visual change, with or without a bullet or bold", () => {
		const body = [
			"No visual change: only renames an internal function",
			"- **No visual change:** the scanner is faster, but shows the same rows",
		].join("\n")
		expect(readDescription(body).noVisualChange).toEqual([
			"only renames an internal function",
			"the scanner is faster, but shows the same rows",
		])
	})

	test("No visual change counts only at the start of a line", () => {
		expect(
			readDescription("There is No visual change: trust me on this one").noVisualChange,
		).toEqual([])
	})
})

/** A repository with `main`, as a GitHub checkout has it under `origin/`, and a pull request branch. */
const withRepo = (run: (repo: Repo) => void) => {
	const dir = mkdtempSync(join(tmpdir(), "house-pr-pictures-"))
	try {
		run(new Repo(dir))
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

class Repo {
	constructor(readonly dir: string) {
		this.git("init", "--quiet", "--initial-branch=main")
		this.commit("start", { "apps/house/src/Browser.tsx": "1", "README.md": "1" })
	}

	git(...args: string[]): string {
		const result = Bun.spawnSync(["git", ...args], {
			cwd: this.dir,
			env: {
				...process.env,
				GIT_AUTHOR_NAME: "test",
				GIT_AUTHOR_EMAIL: "test@example.com",
				GIT_COMMITTER_NAME: "test",
				GIT_COMMITTER_EMAIL: "test@example.com",
				GIT_CONFIG_GLOBAL: "/dev/null",
				GIT_CONFIG_NOSYSTEM: "1",
			},
		})
		if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`)
		return result.stdout.toString().trim()
	}

	/** Commits `files` on the current branch and returns the new commit's hash. */
	commit(message: string, files: Record<string, string>): string {
		for (const [path, content] of Object.entries(files)) {
			mkdirSync(dirname(join(this.dir, path)), { recursive: true })
			writeFileSync(join(this.dir, path), content)
		}
		this.git("add", "--all")
		this.git("commit", "--quiet", "--allow-empty", "-m", message)
		return this.git("rev-parse", "HEAD")
	}

	/** Copies the local branches to `origin/`, as actions/checkout with fetch-depth 0 leaves them. */
	publish() {
		for (const branch of this.git("branch", "--format=%(refname:short)").split("\n"))
			this.git("update-ref", `refs/remotes/origin/${branch}`, `refs/heads/${branch}`)
	}

	check(body: string, base = "main") {
		this.publish()
		return checkPullRequest(
			{ number: 7, body, base, head: this.git("rev-parse", "HEAD") },
			this.dir,
		)
	}
}

const evidence = (before: string, after: string, picture = `![After](${image("a")})`) =>
	[
		"## Evidence",
		"",
		`- **Before:** \`${before.slice(0, 7)}\``,
		`- **After:** \`${after.slice(0, 7)}\``,
		"",
		picture,
	].join("\n")

describe("check-pr-pictures: the check", () => {
	test("passes straight away when no app code changed, whatever the description", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "docs")
			repo.commit("docs", {
				"README.md": "2",
				"apps/house/test/browser.test.tsx": "2",
				"apps/house/dev/build-cli.ts": "2",
			})
			expect(repo.check("")).toMatchObject({
				pass: true,
				message: expect.stringContaining("No app code"),
			})
		}))

	test("the version pull request and Dependabot's updates change no app code", () =>
		withRepo((repo) => {
			repo.commit("add a changeset", { ".changeset/blue-cats.md": "x" })
			repo.git("switch", "--quiet", "-c", "changeset-release/main")
			repo.git("rm", "--quiet", ".changeset/blue-cats.md")
			repo.commit("chore: version packages", {
				"apps/house/CHANGELOG.md": "## 1.0.0",
				"apps/house/package.json": '{ "version": "1.0.0" }',
			})
			expect(repo.check("").pass).toBe(true)
			repo.git("switch", "--quiet", "-c", "dependabot/npm_and_yarn/marked-19.0.0", "main")
			repo.commit("build(deps): bump marked", {
				"apps/house/package.json": "{}",
				"pnpm-lock.yaml": "x",
			})
			expect(repo.check("Bumps marked from 18 to 19.").pass).toBe(true)
		}))

	test("fails when app code changed and the description says nothing about pictures", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "feature")
			repo.commit("feature", { "packages/ui/src/sidebar/Sidebar.tsx": "2" })
			const verdict = repo.check(template)
			expect(verdict.pass).toBe(false)
			expect(verdict.message).toContain("packages/ui/src/sidebar/Sidebar.tsx")
			expect(verdict.message).toContain("- **Before:** `")
			expect(verdict.message).toContain("gh pr edit 7 --body-file")
			expect(verdict.message).toContain("--attach ./before.png --attach ./after.png")
			expect(verdict.message).toContain("No visual change: ")
		}))

	test("passes with a Before commit on the base branch, an After commit of the pull request and a picture", () =>
		withRepo((repo) => {
			const before = repo.git("rev-parse", "HEAD")
			repo.git("switch", "--quiet", "-c", "feature")
			const after = repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			expect(repo.check(evidence(before, after))).toMatchObject({ pass: true })
		}))

	test("accepts any commit on the base branch as Before, also one newer than the pull request", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "feature")
			const after = repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			repo.git("switch", "--quiet", "main")
			const before = repo.commit("other", { "README.md": "2" })
			repo.git("switch", "--quiet", "feature")
			expect(repo.check(evidence(before, after)).pass).toBe(true)
		}))

	test("accepts Before: none for a new screen", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "feature")
			const after = repo.commit("feature", { "apps/house/src/NewScreen.tsx": "1" })
			expect(repo.check(evidence("none", after)).pass).toBe(true)
		}))

	test("PR 496: fails when Before is an earlier version of the same pull request", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "feature")
			const earlier = repo.commit("first version", { "apps/house/src/Browser.tsx": "2" })
			const after = repo.commit("rework", { "apps/house/src/Browser.tsx": "3" })
			const fork = repo.git("rev-parse", "--short=7", "main")
			const verdict = repo.check(evidence(earlier, after))
			expect(verdict.pass).toBe(false)
			expect(verdict.message).toContain(
				`Before commit ${earlier.slice(0, 7)} is not on the base branch main`,
			)
			expect(verdict.message).toContain(fork)
		}))

	test("PR 496: fails when the pictures are only file paths on some machine", () =>
		withRepo((repo) => {
			const before = repo.git("rev-parse", "HEAD")
			repo.git("switch", "--quiet", "-c", "feature")
			const after = repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			const paths =
				"They are on the agent machine in `/Users/carlesdev/pictures/`: `opencode-dark-140.png`"
			const verdict = repo.check(evidence(before, after, `${paths}\n\n![after](./after.png)`))
			expect(verdict.pass).toBe(false)
			expect(verdict.message).toContain("No picture is embedded")
			expect(verdict.message).toContain("./after.png")
		}))

	test("fails when a commit is not in the repository, such as one from a rewritten branch", () =>
		withRepo((repo) => {
			const before = repo.git("rev-parse", "HEAD")
			repo.git("switch", "--quiet", "-c", "feature")
			repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			const verdict = repo.check(evidence(before, "f".repeat(40)))
			expect(verdict.pass).toBe(false)
			expect(verdict.message).toContain("After commit fffffff is not in this repository")
		}))

	test("fails when After is not a commit of this pull request", () =>
		withRepo((repo) => {
			const before = repo.git("rev-parse", "HEAD")
			repo.git("switch", "--quiet", "-c", "other")
			const other = repo.commit("other", { "apps/house/src/Browser.tsx": "other" })
			repo.git("switch", "--quiet", "-c", "feature", "main")
			repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			const verdict = repo.check(evidence(before, other))
			expect(verdict.pass).toBe(false)
			expect(verdict.message).toContain(
				`After commit ${other.slice(0, 7)} is not a commit of this pull request`,
			)
			expect(repo.check(evidence(before, before)).message).toContain(
				`After commit ${before.slice(0, 7)} is not a commit of this pull request`,
			)
		}))

	test("later commits that only change tests or docs do not need new pictures", () =>
		withRepo((repo) => {
			const before = repo.git("rev-parse", "HEAD")
			repo.git("switch", "--quiet", "-c", "feature")
			const after = repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			repo.commit("tests", { "apps/house/test/browser.test.tsx": "2", "README.md": "2" })
			expect(repo.check(evidence(before, after)).pass).toBe(true)
		}))

	test("fails when app code changed after the After commit", () =>
		withRepo((repo) => {
			const before = repo.git("rev-parse", "HEAD")
			repo.git("switch", "--quiet", "-c", "feature")
			const after = repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			const head = repo.commit("more", { "packages/ui/src/sidebar/Sidebar.tsx": "2" })
			const verdict = repo.check(evidence(before, after))
			expect(verdict.pass).toBe(false)
			expect(verdict.message).toContain(
				`app code changed after the After commit ${after.slice(0, 7)}`,
			)
			expect(verdict.message).toContain("packages/ui/src/sidebar/Sidebar.tsx")
			expect(verdict.message).toContain(head.slice(0, 7))
		}))

	test("a stacked pull request takes Before from its base, and must take it again when the base becomes main", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "parent")
			const parent = repo.commit("parent", { "apps/house/src/Browser.tsx": "2" })
			repo.git("switch", "--quiet", "-c", "child")
			const after = repo.commit("child", { "apps/house/src/Footer.tsx": "2" })
			expect(repo.check(evidence(parent, after), "parent").pass).toBe(true)
			// The parent is squash-merged, so main gets a new commit and the child's base becomes main.
			repo.git("switch", "--quiet", "main")
			repo.commit("parent, squashed", { "apps/house/src/Browser.tsx": "2" })
			repo.git("switch", "--quiet", "child")
			const verdict = repo.check(evidence(parent, after))
			expect(verdict.pass).toBe(false)
			expect(verdict.message).toContain(
				`Before commit ${parent.slice(0, 7)} is not on the base branch main`,
			)
		}))

	test("passes with No visual change and a real reason", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "feature")
			repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			expect(repo.check("No visual change: only renames an internal function").pass).toBe(true)
		}))

	test("fails with No visual change and no real reason", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "feature")
			repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			for (const reason of [
				"",
				"n/a",
				"none",
				"TODO",
				"...",
				"<why>",
				"`<reason>`",
				"refactor",
				"no change",
			]) {
				const verdict = repo.check(`No visual change: ${reason}`)
				expect([reason, verdict.pass]).toEqual([reason, false])
				expect(verdict.message).toContain("needs a reason")
			}
		}))

	test("an empty No visual change line does not spoil good pictures", () =>
		withRepo((repo) => {
			const before = repo.git("rev-parse", "HEAD")
			repo.git("switch", "--quiet", "-c", "feature")
			const after = repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			expect(repo.check(`${evidence(before, after)}\n\nNo visual change: none`).pass).toBe(true)
		}))

	test("PR 497: a reason that says no app code changed fails when app code did", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "feature")
			repo.commit("feature", { "apps/house/src/theme/colors.ts": "2" })
			const verdict = repo.check("No visual change: no app code changes.")
			expect(verdict.pass).toBe(false)
			expect(verdict.message).toContain("this pull request does change app code")
		}))

	test("says when a Before or After line has no hash it can read", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "feature")
			repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			expect(repo.check("- **Before:** main").message).toContain(
				"A Before line is there, but it has no commit hash",
			)
			expect(repo.check("- **After:** main").message).toContain(
				"An After line is there, but it has no commit hash",
			)
		}))

	test("lists every problem at once", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "feature")
			repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			const verdict = repo.check("- **After:** `1234567`")
			expect(verdict.message).toContain("There is no Before line")
			expect(verdict.message).toContain("After commit 1234567 is not in this repository")
			expect(verdict.message).toContain("No picture is embedded")
		}))
})

describe("check-pr-pictures: the script", () => {
	const script = join(import.meta.dir, "../dev/check-pr-pictures.ts")

	/** Runs the script as the workflow does, on an event file for `body` and the repo's HEAD. */
	const runScript = (repo: Repo, body: string | null, headRef: string) => {
		repo.publish()
		const event = join(repo.dir, ".git", "event.json")
		const summary = join(repo.dir, ".git", "summary.md")
		writeFileSync(
			event,
			JSON.stringify({
				pull_request: {
					number: 7,
					body,
					base: { ref: "main" },
					head: { ref: headRef, sha: repo.git("rev-parse", "HEAD") },
				},
			}),
		)
		writeFileSync(summary, "")
		const result = Bun.spawnSync(["bun", script, event], {
			cwd: repo.dir,
			env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
		})
		return {
			exitCode: result.exitCode,
			stdout: result.stdout.toString(),
			summary: readFileSync(summary, "utf8"),
		}
	}

	test("fails with an error and the instructions in the log and the job summary", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "feature")
			repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			const result = runScript(repo, null, "feature")
			expect(result.exitCode).toBe(1)
			expect(result.stdout).toStartWith("::error title=Pictures missing::")
			expect(result.stdout).toContain("gh pr edit 7 --body-file body.md")
			expect(result.summary).toContain("gh pr edit 7 --body-file body.md")
		}))

	test("passes when the description is right", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "feature")
			repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			const result = runScript(
				repo,
				"No visual change: only renames an internal function",
				"feature",
			)
			expect(result).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("only renames") })
		}))

	test("a branch name does not skip the check", () =>
		withRepo((repo) => {
			for (const branch of ["changeset-release/main", "dependabot/npm_and_yarn/marked-19.0.0"]) {
				repo.git("switch", "--quiet", "-c", branch, "main")
				repo.commit(branch, { "apps/house/src/Browser.tsx": branch })
				expect([branch, runScript(repo, "", branch).exitCode]).toEqual([branch, 1])
			}
		}))

	test("an error is printed with workflow commands turned off", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "feature")
			repo.publish()
			const event = join(repo.dir, ".git", "event.json")
			const pr = {
				number: 7,
				body: "",
				base: { ref: "::error::injected" },
				head: { sha: repo.git("rev-parse", "HEAD") },
			}
			writeFileSync(event, JSON.stringify({ pull_request: pr }))
			const result = Bun.spawnSync(["bun", script, event], { cwd: repo.dir })
			const out = result.stdout.toString() + result.stderr.toString()
			expect(result.exitCode).toBe(2)
			expect(out.indexOf("injected")).toBeGreaterThan(out.indexOf("::stop-commands::"))
			expect(out).toContain("::error title=Check failed::")
		}))

	test("text from the description cannot run workflow commands", () =>
		withRepo((repo) => {
			repo.git("switch", "--quiet", "-c", "feature")
			repo.commit("feature", { "apps/house/src/Browser.tsx": "2" })
			const body = "No visual change: \n::warning::injected from the description, three words"
			const { stdout } = runScript(repo, `${body}\n![x](::error::injected)`, "feature")
			const lines = stdout.split("\n")
			const stop = lines.findIndex((line) => line.startsWith("::stop-commands::"))
			const resume = lines.findIndex((line, index) => index > stop && line.startsWith("::"))
			expect(stop).toBeGreaterThanOrEqual(0)
			expect(lines[resume]).toBe(`::${lines[stop]!.slice("::stop-commands::".length)}::`)
			expect(stdout.indexOf("injected")).toBeGreaterThan(stdout.indexOf("::stop-commands::"))
			expect(stdout.lastIndexOf("injected")).toBeLessThan(stdout.lastIndexOf(lines[resume]!))
		}))
})

describe("check-pr-pictures: the workflow", () => {
	const read = (name: string) =>
		readFileSync(join(import.meta.dir, `../../../.github/workflows/${name}`), "utf8")
	type Step = {
		name?: string
		uses?: string
		run?: string
		with?: Record<string, unknown>
		env?: unknown
	}
	type Workflow = {
		on: unknown
		permissions: unknown
		jobs: Record<string, { name?: string; permissions?: unknown; steps: Step[] }>
	}
	const text = read("pr-pictures.yml")
	const workflow = Bun.YAML.parse(text) as Workflow

	test("starts on every pull request change that can change the result, with no path filter", () => {
		expect(workflow.on).toEqual({
			pull_request: { types: ["opened", "reopened", "synchronize", "ready_for_review", "edited"] },
		})
	})

	test("can only read the repository, and uses no secret", () => {
		expect(workflow.permissions).toEqual({ contents: "read" })
		expect(Object.keys(workflow.jobs)).toEqual(["pr-pictures"])
		expect(workflow.jobs["pr-pictures"]!.permissions).toBeUndefined()
		expect(text).not.toContain("secrets.")
		expect(text).not.toContain("github.token")
		expect(text).not.toMatch(/pull_request_target|workflow_run/)
	})

	test("pins each action to a commit that ci.yml already uses", () => {
		const ci = read("ci.yml")
		const steps = workflow.jobs["pr-pictures"]!.steps
		for (const step of steps.filter((candidate) => candidate.uses)) {
			expect(step.uses).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/)
			expect(ci).toContain(`uses: ${step.uses}`)
		}
		const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"))!
		expect(checkout.with).toEqual({ "fetch-depth": 0, "persist-credentials": false })
	})

	test("passes nothing from the event into a run step through an expression", () => {
		const runs = workflow.jobs["pr-pictures"]!.steps.filter((step) => step.run)
		expect(runs.map((step) => step.run!.trim())).toEqual([
			'bun apps/house/dev/check-pr-pictures.ts "${GITHUB_EVENT_PATH}"',
		])
		for (const step of runs) expect(step.env).toBeUndefined()
		expect(text).not.toMatch(/\$\{\{\s*github\.(event|head_ref|base_ref)/)
	})
})
