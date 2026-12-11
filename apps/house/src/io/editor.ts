/**
 * Resolve `$VISUAL` / `$EDITOR` into a spawnable `{ cmd, args }`.
 *
 * The string is POSIX shell-split so users with values like
 * `code --wait` or `"/Applications/Sublime Text/subl" --wait` get the
 * expected argv. We deliberately do *not* shell out via `sh -c`: the
 * caller appends the file path as a separate argv element, which avoids
 * command-injection risk for paths containing shell metacharacters.
 *
 * Resolution order: `$VISUAL` → `$EDITOR` → the first of `vim`, `nano`,
 * `vi` found on `PATH`. See ADR 0002's amendment.
 */

import { basename } from "node:path"

export type EditorVariable = "VISUAL" | "EDITOR"

export interface ResolvedEditor {
	readonly cmd: string
	readonly args: readonly string[]
	readonly source: EditorVariable | "fallback"
}

export type EditorResolution =
	| { readonly ok: true; readonly editor: ResolvedEditor }
	| { readonly ok: false; readonly reason: "no-command"; readonly variable: EditorVariable }
	| { readonly ok: false; readonly reason: "none-found" }

export const FALLBACK_EDITORS = ["vim", "nano", "vi"] as const

export type FindExecutable = (name: string) => string | null

const findOnPath: FindExecutable = (name) => Bun.which(name)

/**
 * Split a command string the way `sh` would for the simple cases users
 * actually put in `$EDITOR`: single quotes (literal), double quotes
 * (with `\"`, `\\` escapes), backslash escapes outside quotes, and
 * whitespace separation. No variable expansion, no globbing, no command
 * substitution — by design. If the input is unbalanced (an unclosed
 * quote), the partial token is emitted as-is so the caller's spawn
 * surfaces a real error instead of us throwing.
 */
export const splitEditorString = (input: string): string[] => {
	const tokens: string[] = []
	let buf = ""
	let inSingle = false
	let inDouble = false
	let pendingToken = false

	for (let i = 0; i < input.length; i++) {
		const ch = input[i]!
		if (inSingle) {
			if (ch === "'") inSingle = false
			else buf += ch
			continue
		}
		if (inDouble) {
			if (ch === "\\" && i + 1 < input.length) {
				const next = input[i + 1]!
				// In double quotes, `sh` only treats `\` as an escape before
				// `$`, `` ` ``, `"`, `\`, or newline. Otherwise the backslash
				// is literal. We collapse it for `"` and `\` (the cases users
				// hit with Windows-style paths in double quotes) and keep it
				// literal otherwise.
				if (next === '"' || next === "\\") {
					buf += next
					i++
					continue
				}
			}
			if (ch === '"') {
				inDouble = false
				continue
			}
			buf += ch
			continue
		}
		if (ch === "'") {
			inSingle = true
			pendingToken = true
			continue
		}
		if (ch === '"') {
			inDouble = true
			pendingToken = true
			continue
		}
		if (ch === "\\" && i + 1 < input.length) {
			buf += input[i + 1]!
			i++
			pendingToken = true
			continue
		}
		if (ch === " " || ch === "\t") {
			if (pendingToken) {
				tokens.push(buf)
				buf = ""
				pendingToken = false
			}
			continue
		}
		buf += ch
		pendingToken = true
	}
	if (pendingToken) tokens.push(buf)
	return tokens
}

export const resolveEditor = (
	env: Readonly<Record<string, string | undefined>>,
	findExecutable: FindExecutable = findOnPath,
): EditorResolution => {
	for (const variable of ["VISUAL", "EDITOR"] as const) {
		const raw = pickEnv(env[variable])
		if (raw == null) continue
		const [cmd, ...args] = splitEditorString(raw)
		return cmd
			? { ok: true, editor: { cmd, args, source: variable } }
			: { ok: false, reason: "no-command", variable }
	}
	for (const name of FALLBACK_EDITORS) {
		if (findExecutable(name) != null) {
			return { ok: true, editor: { cmd: name, args: [], source: "fallback" } }
		}
	}
	return { ok: false, reason: "none-found" }
}

export const unresolvedEditorNotice = (
	resolution: Extract<EditorResolution, { ok: false }>,
): string =>
	resolution.reason === "no-command"
		? `$${resolution.variable} has no command in it`
		: "no editor found · set $EDITOR or install vim or nano"

const describeEditor = (editor: ResolvedEditor): string =>
	editor.source === "fallback"
		? `${editor.cmd} (fallback)`
		: `${editor.cmd} (from $${editor.source})`

/** Only the program's file name fits the footer (`subl`, not
 *  `/Applications/Sublime Text/subl`); Error Notices keep the full command. */
export const editorClosedNotice = (editor: ResolvedEditor): string =>
	editor.source === "fallback"
		? `opened in ${editor.cmd} · set $EDITOR to choose your editor`
		: `opened in ${basename(editor.cmd)}`

export const editorFailedNotice = (
	editor: ResolvedEditor,
	result: Extract<EditorRunResult, { ok: false }>,
): string => {
	switch (result.reason) {
		case "not-found":
			return editor.source === "fallback"
				? `${describeEditor(editor)} not found`
				: `$${editor.source} "${editor.cmd}" not found`
		case "spawn-failed":
			return `${describeEditor(editor)} could not start: ${result.detail}`
		case "non-zero":
			return `${describeEditor(editor)} exited ${result.detail}`
	}
}

const pickEnv = (value: string | undefined): string | null => {
	if (value == null) return null
	const trimmed = value.trim()
	return trimmed.length === 0 ? null : trimmed
}

/** Result of a launched editor session. Never throws — every failure is
 *  surfaced as a tagged value so the caller can decide UX. */
export type EditorRunResult =
	| { readonly ok: true; readonly exitCode: number }
	| {
			readonly ok: false
			readonly reason: "not-found" | "spawn-failed" | "non-zero"
			readonly detail: string
	  }

export interface OpenInEditorOptions {
	readonly editor: ResolvedEditor
	readonly filePath?: string
	readonly cwd?: string
}

export interface EditorLaunch {
	readonly argv: readonly string[]
	readonly cwd?: string
}

/** Build the spawn argv (and optional cwd) for an editor hand-off.
 *  A file path is appended only when given. */
export const planEditorLaunch = ({ editor, filePath, cwd }: OpenInEditorOptions): EditorLaunch => {
	const argv =
		filePath !== undefined ? [editor.cmd, ...editor.args, filePath] : [editor.cmd, ...editor.args]
	return cwd !== undefined ? { argv, cwd } : { argv }
}

/**
 * Launch the resolved editor, inheriting stdio so the editor takes over
 * the TTY. Caller is responsible for suspending / resuming the renderer
 * around this call (see Browser.tsx).
 *
 * The file path, when present, is passed as a separate argv element —
 * never interpolated into a shell string — so paths with shell
 * metacharacters can't be misinterpreted.
 *
 * Windows is unsupported (see #129). The PATHEXT gap that breaks `.cmd`
 * shims (`code.cmd`, `nvim.cmd`) is tracked specifically in #128.
 */
export const openInEditor = async (options: OpenInEditorOptions): Promise<EditorRunResult> => {
	const { argv, cwd } = planEditorLaunch(options)
	try {
		const proc = Bun.spawn([...argv], {
			stdin: "inherit",
			stdout: "inherit",
			stderr: "inherit",
			...(cwd !== undefined && { cwd }),
		})
		const exitCode = await proc.exited
		if (exitCode === 0) return { ok: true, exitCode }
		return { ok: false, reason: "non-zero", detail: String(exitCode) }
	} catch (err) {
		const code = (err as { code?: unknown } | null)?.code
		if (code === "ENOENT") return { ok: false, reason: "not-found", detail: "ENOENT" }
		const detail =
			typeof code === "string" ? code : err instanceof Error ? err.message : String(err)
		return { ok: false, reason: "spawn-failed", detail }
	}
}
