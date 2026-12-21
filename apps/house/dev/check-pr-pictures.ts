#!/usr/bin/env bun

/**
 * The pr-pictures check (.github/workflows/pr-pictures.yml). A pull request that changes app code
 * must have a picture or video uploaded to GitHub in its description, or a `No visual change:` line
 * with a reason (CONTRIBUTING.md, "Pictures of what changed"). When unsure, it accepts.
 *
 *   bun apps/house/dev/check-pr-pictures.ts "$GITHUB_EVENT_PATH"
 *
 * The description is untrusted: it is only searched, never printed.
 */
import { readFileSync } from "node:fs"

/** The source that ships: `src/` of house and of the packages bundled into it, without tests. */
const APP_CODE = /^(apps\/house|packages\/[^/]+)\/src\//
const TEST_FILE = /(\.test\.[cm]?[jt]sx?$|(^|\/)__tests__\/)/
/** Where `gh pr edit --attach` and dragging a file into the description put an upload. */
const UPLOAD =
	/https?:\/\/(github\.com\/user-attachments\/|github\.com\/[\w.-]+\/[\w.-]+\/assets\/|(private-)?user-images\.githubusercontent\.com\/)/i
/** The reason may start on the next line, but a heading there means there is none. */
const NO_VISUAL_CHANGE = /no\s+visual\s+changes?[\s*_]*:[ \t*_]*(?:\r?\n[\s*_]*(?=[^\s#]))?(.*)/gi

export const hasPictures = (body: string): boolean => {
	const text = body.replace(/<!--[\s\S]*?-->/g, "")
	if (UPLOAD.test(text)) return true
	return [...text.matchAll(NO_VISUAL_CHANGE)].some((match) => /[\p{L}\p{N}]/u.test(match[1]!))
}

if (import.meta.main) {
	const { pull_request: pr } = JSON.parse(readFileSync(process.argv[2]!, "utf8"))
	const diff = Bun.spawnSync(["git", "diff", "--name-only", `${pr.base.sha}...${pr.head.sha}`])
	if (diff.exitCode !== 0) {
		console.log("::error::git diff failed: check out with fetch-depth 0.")
		process.exit(2)
	}
	const appCode = diff.stdout
		.toString()
		.split("\n")
		.some((path) => APP_CODE.test(path) && !TEST_FILE.test(path))
	if (!appCode || hasPictures(pr.body ?? "")) process.exit(0)
	console.log(`::error::This pull request changes app code, so its description needs a picture of what changed.
Either upload a picture or video: write ![what it shows](./after.png) in the description, save it in body.md and run
  gh pr edit ${Number(pr.number)} --body-file body.md --attach ./after.png
or drag the file into the description on github.com.
Or, if nothing a user sees changed, add a line with the reason, such as
  No visual change: only renames an internal function
Editing the description runs this check again. See CONTRIBUTING.md, "Pictures of what changed".`)
	process.exit(1)
}
