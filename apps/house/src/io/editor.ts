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
 * `vi` found on `PATH` → `null`. The fallback names are fixed here, never
 * built from input, and are all terminal editors (GUI editors don't work
 * with the suspend-and-resume hand-off, see #126). When a fallback is used
 * the caller names it in the footer along with how to choose another; when
 * nothing is found the caller shows a footer notice instead. `E` and `N`
 * both go through `resolveEditor`, so they always agree. See ADR 0002
 * (amended by HOU-329).
 */

export interface ResolvedEditor {
	readonly cmd: string
	readonly args: readonly string[]
	/** `env` when it came from `$VISUAL` / `$EDITOR`, `fallback` when House
	 *  picked it from {@link FALLBACK_EDITORS}. */
	readonly source: "env" | "fallback"
}

/**
 * Terminal editors tried, in order, when `$VISUAL` and `$EDITOR` are unset.
 * `vim` is the long-standing Unix default, `nano` shows its shortcuts on
 * screen, and plain `vi` is the POSIX last resort.
 */
export const FALLBACK_EDITORS = ["vim", "nano", "vi"] as const

/** Looks a program name up on `PATH`; returns its path or `null`. */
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

/**
 * Pick the user's editor. `$VISUAL` or `$EDITOR` wins when either is set
 * to a non-empty, non-whitespace value. Otherwise the first of
 * {@link FALLBACK_EDITORS} that `findExecutable` finds is used. Returns
 * `null` when nothing is available.
 *
 * `env` and `findExecutable` are parameterised so tests depend on neither
 * `process.env` nor what the machine has installed.
 */
export const resolveEditor = (
	env: Readonly<Record<string, string | undefined>>,
	findExecutable: FindExecutable = findOnPath,
): ResolvedEditor | null => {
	const raw = pickEnv(env["VISUAL"]) ?? pickEnv(env["EDITOR"])
	if (raw != null) {
		// A set variable is the user's choice, even when it doesn't parse to a
		// command (e.g. `VISUAL='""'`); don't silently swap in a fallback.
		const [cmd, ...args] = splitEditorString(raw)
		return cmd ? { cmd, args, source: "env" } : null
	}
	for (const name of FALLBACK_EDITORS) {
		if (findExecutable(name) != null) return { cmd: name, args: [], source: "fallback" }
	}
	return null
}

/** Footer notice shown when no editor could be resolved. */
export const NO_EDITOR_NOTICE = "no editor found · set $EDITOR or install vim or nano"

/** Footer notice shown after House used a fallback editor. */
export const fallbackEditorNotice = (editor: ResolvedEditor): string =>
	`opened in ${editor.cmd} · set $EDITOR to choose your editor`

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
			readonly reason: "spawn-failed" | "non-zero"
			readonly detail?: string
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
		return { ok: false, reason: "spawn-failed", detail: String(err) }
	}
}
