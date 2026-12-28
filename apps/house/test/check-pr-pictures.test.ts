import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { hasPictures } from "../dev/check-pr-pictures.ts"

const upload = "https://github.com/user-attachments/assets/42efae50-1c2d-4b3e"
const repoFile = (path: string) => readFileSync(join(import.meta.dir, "../../..", path), "utf8")

describe("check-pr-pictures: the description", () => {
	test.each([
		["a Markdown image", `![after](${upload})`],
		[
			"an HTML img tag split over lines",
			`<img\n  width="600"\n  alt="after"\n  src="${upload}"\n/>`,
		],
		["a video tag", `<video src="${upload}" controls></video>`],
		["a bare link", `Here: ${upload}`],
		["a table", `| Before | After |\n| --- | --- |\n| ![a](${upload}) | ![b](${upload}) |`],
		[
			"a list, quote and details block",
			`- ![a](${upload})\n> ![b](${upload})\n<details>\n\n${upload}\n</details>`,
		],
		[
			"an older upload address",
			"![x](https://private-user-images.githubusercontent.com/1/2.png?jwt=x)",
		],
		["a repository asset", "![x](https://github.com/carlesandres/house/assets/1/5)"],
		["No visual change with a reason", "No visual change: only renames an internal function"],
		[
			"No visual change in bold, in a list, in any case",
			"- **no Visual CHANGE:** faster scan, same rows",
		],
		["No visual change with the colon after the bold", "**No visual change**: same rows"],
		["No visual change with the reason on the next line", "**No visual change:**\n\nsame rows"],
		["No visual changes, with odd spaces", "No  visual\u00a0changes: same rows"],
		["a reason in angle brackets", "No visual change: <Sidebar> keeps its layout"],
	])("accepts %s", (_, body) => expect(hasPictures(body)).toBe(true))

	test.each([
		["the untouched template", repoFile(".github/pull_request_template.md")],
		["no pictures", "## Summary\n\nThe sidebar scrolls to the selected file."],
		["a local file path only", '![after](./after.png)\n<img src="/Users/me/after.png">'],
		["an empty reason", "No visual change:"],
		["an empty reason in bold before a heading", "- **No visual change:**\n\n## Test plan"],
		["an upload inside an HTML comment", `<!--\n![after](${upload})\nNo visual change: none\n-->`],
		["an empty description", ""],
	])("refuses %s", (_, body) => expect(hasPictures(body)).toBe(false))
})

describe("check-pr-pictures: the script", () => {
	const script = join(import.meta.dir, "../dev/check-pr-pictures.ts")

	/** Runs the script on a pull request whose branch changes `files`, as the workflow does. */
	const run = (files: Record<string, string>, body: string | null) => {
		const dir = mkdtempSync(join(tmpdir(), "house-pr-pictures-"))
		try {
			const git = (...args: string[]) =>
				Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir })
					.stdout.toString()
					.trim()
			const commit = (content: Record<string, string>) => {
				for (const [path, text] of Object.entries(content)) {
					mkdirSync(dirname(join(dir, path)), { recursive: true })
					writeFileSync(join(dir, path), text)
				}
				git("add", "--all")
				git("commit", "--quiet", "--no-verify", "-m", "x")
				return git("rev-parse", "HEAD")
			}
			git("init", "--quiet")
			const base = commit({ "apps/house/src/Browser.tsx": "1", "README.md": "1" })
			const head = commit(files)
			const event = join(dir, ".git", "event.json")
			writeFileSync(
				event,
				JSON.stringify({
					pull_request: { number: 7, body, base: { sha: base }, head: { sha: head } },
				}),
			)
			const result = Bun.spawnSync(["bun", script, event], { cwd: dir })
			return { exitCode: result.exitCode, out: result.stdout.toString() + result.stderr.toString() }
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	}

	test("passes when no app code changed, even with an empty description", () => {
		const result = run(
			{
				"README.md": "2",
				"apps/house/src/theme/colors.test.ts": "2",
				"apps/house/dev/build-cli.ts": "2",
				"apps/house/package.json": "{}",
			},
			null,
		)
		expect(result.exitCode).toBe(0)
	})

	test("fails without pictures when app code changed, and never prints the description", () => {
		const result = run({ "packages/ui/src/Sidebar.tsx": "2" }, "::warning::injected")
		expect(result.exitCode).toBe(1)
		expect(result.out).toContain("::error::")
		expect(result.out).toContain("gh pr edit 7 --body-file body.md --attach ./after.png")
		expect(result.out).toContain("No visual change: ")
		expect(result.out).not.toContain("injected")
	})

	test("passes with pictures when app code changed", () => {
		expect(run({ "apps/house/src/Browser.tsx": "2" }, `![after](${upload})`).exitCode).toBe(0)
	})
})

test("check-pr-pictures: the workflow reads the event file with a read-only token", () => {
	const text = repoFile(".github/workflows/pr-pictures.yml")
	const workflow = Bun.YAML.parse(text) as {
		on: unknown
		permissions: unknown
		jobs: Record<string, { permissions?: unknown; steps: { uses?: string; run?: string }[] }>
	}
	expect(workflow.on).toEqual({
		pull_request: { types: ["opened", "reopened", "synchronize", "ready_for_review", "edited"] },
	})
	expect(workflow.permissions).toEqual({ contents: "read" })
	expect(Object.keys(workflow.jobs)).toEqual(["pr-pictures"])
	const steps = workflow.jobs["pr-pictures"]!.steps
	expect(workflow.jobs["pr-pictures"]!.permissions).toBeUndefined()
	for (const step of steps.filter((step) => step.uses))
		expect(step.uses).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/)
	expect(steps.filter((step) => step.run).map((step) => step.run!.trim())).toEqual([
		'bun apps/house/dev/check-pr-pictures.ts "${GITHUB_EVENT_PATH}"',
	])
	expect(text).not.toMatch(/secrets\.|github\.token|\$\{\{\s*github\.(event|head_ref|base_ref)/)
})

// HOU-328 proof: a code change. Do not merge.
