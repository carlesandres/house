#!/usr/bin/env bun

/**
 * The pr-pictures check (.github/workflows/pr-pictures.yml). A pull request that changes app code
 * must show before/after pictures in its description, or say on its own line why nothing a user
 * sees changed. The format is the one in CONTRIBUTING.md under "Pictures of what changed".
 *
 *   bun apps/house/dev/check-pr-pictures.ts "$GITHUB_EVENT_PATH"
 *
 * It reads the pull request from the event file and its commits from the checkout, which needs
 * fetch-depth 0. The description is untrusted: it is only parsed, and printed with workflow commands
 * turned off.
 */
import { appendFileSync, readFileSync } from "node:fs"

/** App code is the source that ships and can change a screen: `src/` of house and of the workspace packages bundled into it, without tests. */
const APP_CODE = /^(apps\/house|packages\/[^/]+)\/src\//
const TEST_FILE = /(\.test\.[cm]?[jt]sx?$|(^|\/)__tests__\/)/

export const isAppCode = (path: string): boolean => APP_CODE.test(path) && !TEST_FILE.test(path)

/** What the description says, outside HTML comments and code. */
export interface Description {
	/** Commit hashes, lowercased, or `none`. */
	readonly before: readonly string[]
	readonly after: readonly string[]
	/** Embedded images and videos uploaded to GitHub. */
	readonly images: readonly string[]
	/** Embedded images that point anywhere else, such as a file on someone's machine. */
	readonly notUploaded: readonly string[]
	/** The text after each `No visual change:`, possibly empty. */
	readonly noVisualChange: readonly string[]
	/** `Before` or `After` for each such line with no hash this can read. */
	readonly unreadable: readonly string[]
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const INDENTED_CODE = /^( {4}|\t)/
const LIST_ITEM = /^ {0,3}([-*+]|\d{1,9}[.)])\s/
const COMMIT_LABEL =
	/^\s*(?:[-*+]\s+)?(?:\*\*|__)?(before|after)(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*/i
/** A hash in backticks may have text after it; a bare one ends the line. */
const COMMIT_VALUE = /^(?:`([0-9a-f]{7,40}|none)`.*|([0-9a-f]{7,40}|none)\s*)$/i
const NO_VISUAL_CHANGE = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?no visual change\s*:\s*(?:\*\*|__)?(.*)$/i
const INLINE_CODE = /(`+).+?\1(?!`)/g
const MARKDOWN_IMAGE = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)/g
const HTML_IMAGE = /<img\b[^>]*?\bsrc\s*=\s*["']?([^"'\s>]+)/gi
const BARE_URL = /^\s*(https:\/\/\S+)\s*$/
/** Where `gh pr edit --attach` and dragging a file into the description put an upload. */
const UPLOADED =
	/^https:\/\/(github\.com\/user-attachments\/assets\/|github\.com\/[^/]+\/[^/]+\/assets\/|(private-)?user-images\.githubusercontent\.com\/)/

/** The lines a reader sees as text: no HTML comments, no fenced or indented code blocks. A line
 * indented inside a list item is part of the item, not code. */
const visibleLines = (body: string): string[] => {
	const lines: string[] = []
	let fence: string | undefined
	let inComment = false
	let previousBlank = true
	let inIndentedCode = false
	let inList = false
	for (const raw of body.replace(/\r\n?/g, "\n").split("\n")) {
		if (fence) {
			const close = FENCE.exec(raw)?.[1]
			if (
				close &&
				close[0] === fence[0] &&
				close.length >= fence.length &&
				!raw.slice(raw.indexOf(close) + close.length).trim()
			)
				fence = undefined
			continue
		}
		let line = raw
		if (inComment) {
			const end = line.indexOf("-->")
			if (end < 0) continue
			line = line.slice(end + 3)
			inComment = false
		}
		let start: number
		// `<!--` inside inline code is shown as text.
		const opener = () =>
			line.replace(INLINE_CODE, (code) => " ".repeat(code.length)).indexOf("<!--")
		while ((start = opener()) >= 0) {
			const end = line.indexOf("-->", start + 4)
			if (end < 0) {
				line = line.slice(0, start)
				inComment = true
				break
			}
			line = line.slice(0, start) + line.slice(end + 3)
		}
		const open = FENCE.exec(line)?.[1]
		if (open) {
			fence = open
			continue
		}
		if (LIST_ITEM.test(line)) inList = true
		else if (line.trim() && !INDENTED_CODE.test(line)) inList = false
		if (INDENTED_CODE.test(line) && line.trim() && !inList && (previousBlank || inIndentedCode)) {
			inIndentedCode = true
			continue
		}
		inIndentedCode = inIndentedCode && !line.trim()
		previousBlank = !line.trim()
		lines.push(line)
	}
	return lines
}

export const readDescription = (body: string): Description => {
	const before: string[] = []
	const after: string[] = []
	const images: string[] = []
	const notUploaded: string[] = []
	const noVisualChange: string[] = []
	const unreadable: string[] = []
	const embed = (url: string) => (UPLOADED.test(url) ? images : notUploaded).push(url)
	for (const line of visibleLines(body)) {
		const label = COMMIT_LABEL.exec(line)
		if (label) {
			const isBefore = label[1]!.toLowerCase() === "before"
			const match = COMMIT_VALUE.exec(line.slice(label[0].length))
			const value = (match?.[1] ?? match?.[2])?.toLowerCase()
			if (value && (isBefore || value !== "none")) (isBefore ? before : after).push(value)
			else unreadable.push(isBefore ? "Before" : "After")
			continue
		}
		const reason = NO_VISUAL_CHANGE.exec(line)?.[1]
		if (reason !== undefined) noVisualChange.push(reason.replace(/(\*\*|__)\s*$/, "").trim())
		const text = line.replace(INLINE_CODE, "")
		for (const match of text.matchAll(MARKDOWN_IMAGE)) embed(match[1]!)
		for (const match of text.matchAll(HTML_IMAGE)) embed(match[1]!)
		const bare = BARE_URL.exec(text)?.[1]
		if (bare && UPLOADED.test(bare)) images.push(bare)
	}
	return { before, after, images, notUploaded, noVisualChange, unreadable }
}

export interface PullRequest {
	readonly number: number
	readonly body: string
	/** The base branch's name. */
	readonly base: string
	/** The head commit's full hash. */
	readonly head: string
}

export interface Verdict {
	readonly pass: boolean
	readonly message: string
}

const git = (cwd: string, ...args: string[]) => {
	const result = Bun.spawnSync(["git", ...args], { cwd })
	return {
		code: result.exitCode,
		out: result.stdout.toString().trim(),
		err: result.stderr.toString(),
	}
}

const gitOut = (cwd: string, ...args: string[]): string => {
	const { code, out, err } = git(cwd, ...args)
	if (code !== 0) throw new Error(`git ${args.join(" ")} failed: ${err.trim()}`)
	return out
}

/** The full hash of `value`, or undefined when the checkout has no such commit. */
const resolveCommit = (cwd: string, value: string): string | undefined => {
	const { code, out } = git(cwd, "rev-parse", "--verify", "--quiet", `${value}^{commit}`)
	return code === 0 ? out : undefined
}

const isAncestor = (cwd: string, commit: string, of: string): boolean => {
	const { code, err } = git(cwd, "merge-base", "--is-ancestor", commit, of)
	if (code > 1) throw new Error(`git merge-base --is-ancestor failed: ${err.trim()}`)
	return code === 0
}

const changedAppCode = (cwd: string, from: string, to: string): string[] =>
	gitOut(cwd, "diff", "--name-only", "--no-renames", from, to, "--")
		.split("\n")
		.filter((path) => path && isAppCode(path))

/** At least three words once placeholders such as `<why>` are removed. */
const isRealReason = (reason: string): boolean =>
	reason
		.replace(/<[^>]*>/g, "")
		.split(/[\s`*_]+/)
		.filter((word) => /\p{L}/u.test(word)).length >= 3

/** A reason that is false whenever this check asks for one. */
const CLAIMS_NO_APP_CODE = /\bno (app|application) code\b/i

const short = (hash: string) => hash.slice(0, 7)

const listFiles = (files: readonly string[]) =>
	[...files.slice(0, 10), ...(files.length > 10 ? [`and ${files.length - 10} more`] : [])]
		.map((file) => `  ${file}`)
		.join("\n")

export const checkPullRequest = (pr: PullRequest, cwd: string): Verdict => {
	const baseRef = [`refs/remotes/origin/${pr.base}`, `refs/heads/${pr.base}`].find(
		(ref) => git(cwd, "rev-parse", "--verify", "--quiet", ref).code === 0,
	)
	if (!baseRef)
		throw new Error(`The checkout has no branch ${pr.base}: check out with fetch-depth 0.`)
	const base = gitOut(cwd, "rev-parse", baseRef)
	const head = resolveCommit(cwd, pr.head)
	if (!head) throw new Error(`The checkout has no commit ${pr.head}: check out with fetch-depth 0.`)
	const fork = gitOut(cwd, "merge-base", base, head)
	const appCode = changedAppCode(cwd, fork, head)
	if (appCode.length === 0)
		return { pass: true, message: "No app code changed, so no pictures are needed." }

	const description = readDescription(pr.body)
	const reason = description.noVisualChange.find(
		(text) => isRealReason(text) && !CLAIMS_NO_APP_CODE.test(text),
	)
	if (reason !== undefined) return { pass: true, message: `No visual change: ${reason}` }

	const problems: string[] = []
	for (const label of ["Before", "After"] as const)
		if (description[label === "Before" ? "before" : "after"].length === 0)
			problems.push(
				description.unreadable.includes(label)
					? `${label === "After" ? "An" : "A"} ${label} line is there, but it has no commit hash this check can read. Write the hash in backticks right after "${label}:", as in the example below.`
					: `There is no ${label} line with a commit hash.`,
			)
	for (const value of description.before) {
		if (value === "none") continue
		const commit = resolveCommit(cwd, value)
		if (!commit) problems.push(notInRepository("Before", value))
		else if (!isAncestor(cwd, commit, base))
			problems.push(
				`Before commit ${short(value)} is not on the base branch ${pr.base}. Before must show ${pr.base} without this pull request, so take the Before pictures on a commit of ${pr.base}, such as ${short(fork)}, where this pull request starts. A commit of an earlier version of this pull request is not a Before. If this pull request's base changed, take the Before pictures again on the new base.`,
			)
	}
	for (const value of description.after) {
		const commit = resolveCommit(cwd, value)
		if (!commit) problems.push(notInRepository("After", value))
		else if (!isAncestor(cwd, commit, head) || isAncestor(cwd, commit, base))
			problems.push(
				`After commit ${short(value)} is not a commit of this pull request. Take the After pictures on this pull request's latest commit, ${short(head)}.`,
			)
		else {
			const changed = changedAppCode(cwd, commit, head)
			if (changed.length > 0)
				problems.push(
					`The app code changed after the After commit ${short(value)}, so the pictures may not show what this pull request does now. Take the After pictures again on ${short(head)}. Changed since then:\n${listFiles(changed)}`,
				)
		}
	}
	if (description.images.length === 0)
		problems.push(
			[
				"No picture is embedded. Upload each picture to the pull request (see below) so the description shows it.",
				...(description.notUploaded.length > 0
					? [
							`These are not uploaded to GitHub, so a reviewer can't see them:\n${listFiles(description.notUploaded)}`,
							"A path to a file on some machine is not a picture.",
						]
					: []),
			].join(" "),
		)
	if (problems.length === 0)
		return {
			pass: true,
			message: `Pictures: Before ${description.before.map(short).join(", ")}, After ${description.after.map(short).join(", ")}, ${description.images.length} uploaded.`,
		}
	if (description.noVisualChange.some((text) => CLAIMS_NO_APP_CODE.test(text)))
		problems.unshift(
			'"No visual change:" says that no app code changed, but this pull request does change app code (listed above). Say why those changes show nothing new, or add pictures.',
		)
	else if (description.noVisualChange.length > 0)
		problems.unshift(
			'"No visual change:" needs a reason a reviewer can check, in a few words, such as "only renames an internal function".',
		)

	return {
		pass: false,
		message: `This pull request changes app code, so its description needs pictures of what changed, or a line that says why nothing a user sees changed.

App code changed in:
${listFiles(appCode)}

What is missing:
${problems.map((problem) => `- ${problem}`).join("\n")}

How to fix it, either:

1. Take the same pictures, with the same steps, sample files and window size, on a commit of ${pr.base} (Before) and on this pull request (After). Put these lines in the description, each on its own line, outside comments and code blocks:

   - **Before:** \`${short(fork)}\`
   - **After:** \`${short(head)}\`

   ![<what the picture shows>](./after.png)

   Write "none" as the Before commit for a new screen. Save the description in a file, say body.md, and upload the pictures with it:

   gh pr edit ${pr.number} --body-file body.md --attach ./before.png --attach ./after.png

   gh uploads each file and replaces ./before.png and ./after.png in the description with the uploaded pictures. This needs a gh whose "gh pr edit --help" lists --attach. You can also drag the pictures into the description on github.com.

2. If nothing a user sees changed, add this line instead, with the real reason:

   No visual change: <why, for example: only renames an internal function>

Editing the description runs this check again. CONTRIBUTING.md, under "Pictures of what changed", explains the rules.`,
	}
}

const notInRepository = (label: string, value: string) =>
	`${label} commit ${short(value)} is not in this repository. It may be from an earlier version of the branch that was rebased or amended, or from a commit that was never pushed, or the short hash may match more than one commit. Use a commit you pushed, with at least 7 characters of its hash.`

interface PullRequestEvent {
	readonly pull_request: {
		readonly number: number
		readonly body: string | null
		readonly base: { readonly ref: string }
		readonly head: { readonly sha: string }
	}
}

/** Prints `text`, which can quote the description, so that it is not read as workflow commands. */
const printQuoted = (text: string) => {
	const token = crypto.randomUUID()
	console.log(`::stop-commands::${token}`)
	console.log(text)
	console.log(`::${token}::`)
}

const main = (eventPath: string): number => {
	let verdict: Verdict
	try {
		const { pull_request: pr } = JSON.parse(readFileSync(eventPath, "utf8")) as PullRequestEvent
		verdict = checkPullRequest(
			{ number: pr.number, body: pr.body ?? "", base: pr.base.ref, head: pr.head.sha },
			process.cwd(),
		)
	} catch (error) {
		console.log("::error title=Check failed::The picture check could not run. The log says why.")
		printQuoted(error instanceof Error ? (error.stack ?? error.message) : String(error))
		return 2
	}
	if (!verdict.pass)
		console.log(
			"::error title=Pictures missing::The description needs before/after pictures or a No visual change line. The job summary says how to fix it.",
		)
	printQuoted(verdict.message)
	const summary = process.env.GITHUB_STEP_SUMMARY
	if (summary) {
		const fence = "`".repeat(
			Math.max(3, ...[...verdict.message.matchAll(/`+/g)].map((m) => m[0].length + 1)),
		)
		appendFileSync(summary, `## Pictures\n\n${fence}text\n${verdict.message}\n${fence}\n`)
	}
	return verdict.pass ? 0 : 1
}

if (import.meta.main) {
	const eventPath = process.argv[2]
	if (!eventPath) {
		console.error("Usage: bun apps/house/dev/check-pr-pictures.ts <event.json>")
		process.exit(2)
	}
	process.exit(main(eventPath))
}
