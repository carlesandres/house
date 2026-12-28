/**
 * Move one file to the system trash. Never deletes: when no trash can take the file, it stays
 * where it is and the result says why. Only regular files; a folder or a symbolic link is refused,
 * so a link's target is never touched.
 *
 * - macOS: `/usr/bin/trash`, run without a shell.
 * - Linux: the home trash of the freedesktop.org Trash specification,
 *   https://specifications.freedesktop.org/trash-spec/latest/
 * - Anything else: no trash.
 */

import { execFile } from "node:child_process"
import { constants } from "node:fs"
import { access, lstat, mkdir, open, rename, stat, unlink } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, extname, isAbsolute, join } from "node:path"

export type TrashFailureReason = "missing" | "not-a-file" | "permission" | "no-trash" | "failed"

export type TrashResult =
	| { readonly ok: true }
	| { readonly ok: false; readonly reason: TrashFailureReason; readonly detail?: string }

export type TrashFile = (absolutePath: string) => Promise<TrashResult>

export interface TrashOptions {
	readonly platform?: NodeJS.Platform
	readonly env?: NodeJS.ProcessEnv
	/** macOS: the trash program, and how long it may run. */
	readonly trashCommand?: string
	readonly trashTimeoutMs?: number
}

const MACOS_TRASH = "/usr/bin/trash"

const errorCode = (err: unknown): string | undefined => (err as { code?: string } | null)?.code

const failureFromError = (err: unknown): TrashResult => {
	const code = errorCode(err)
	if (code === "ENOENT") return { ok: false, reason: "missing" }
	if (code === "EACCES" || code === "EPERM" || code === "EROFS")
		return { ok: false, reason: "permission" }
	if (code === "EXDEV") return { ok: false, reason: "no-trash", detail: "another drive" }
	return { ok: false, reason: "failed", detail: err instanceof Error ? err.message : String(err) }
}

const exists = async (path: string): Promise<boolean> => {
	try {
		await lstat(path)
		return true
	} catch (err) {
		if (errorCode(err) === "ENOENT") return false
		throw err
	}
}

/** `Path=` holds the original location escaped as in a URI; `/` stays as is. */
const trashInfo = (path: string, now: Date): string => {
	const pad = (n: number) => String(n).padStart(2, "0")
	const date =
		`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
		`T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
	const escaped = path.split("/").map(encodeURIComponent).join("/")
	return `[Trash Info]\nPath=${escaped}\nDeletionDate=${date}\n`
}

const trashOnLinux = async (path: string, env: NodeJS.ProcessEnv): Promise<TrashResult> => {
	const home = env.HOME || homedir()
	const dataHome =
		env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME)
			? env.XDG_DATA_HOME
			: home
				? join(home, ".local", "share")
				: null
	if (dataHome === null) return { ok: false, reason: "no-trash" }
	const trashDir = join(dataHome, "Trash")
	const filesDir = join(trashDir, "files")
	const infoDir = join(trashDir, "info")
	try {
		await mkdir(filesDir, { recursive: true, mode: 0o700 })
		await mkdir(infoDir, { recursive: true, mode: 0o700 })
	} catch (err) {
		return {
			ok: false,
			reason: "no-trash",
			detail: err instanceof Error ? err.message : String(err),
		}
	}
	// Only the home trash is supported, and a file on another drive can't be moved there without
	// copying it, so refuse before reserving a name.
	try {
		if ((await stat(dirname(path))).dev !== (await stat(trashDir)).dev)
			return { ok: false, reason: "no-trash", detail: "another drive" }
	} catch (err) {
		return failureFromError(err)
	}
	const name = basename(path)
	const extension = extname(name)
	const stem = name.slice(0, name.length - extension.length)
	for (let n = 1; n <= 1000; n++) {
		const candidate = n === 1 ? name : `${stem}.${n}${extension}`
		const infoPath = join(infoDir, `${candidate}.trashinfo`)
		// The info file is created exclusively first: it reserves the name against other programs
		// that follow the specification.
		let handle
		try {
			handle = await open(infoPath, "wx", 0o600)
		} catch (err) {
			if (errorCode(err) === "EEXIST") continue
			return {
				ok: false,
				reason: "no-trash",
				detail: err instanceof Error ? err.message : String(err),
			}
		}
		const destination = join(filesDir, candidate)
		try {
			try {
				await handle.writeFile(trashInfo(path, new Date()))
			} finally {
				await handle.close()
			}
			// A file left in the trash without its info file still owns its name: `rename` would
			// replace it. A program that ignores the specification could still create this name
			// between the check and the rename; Node has no rename that refuses to replace, and
			// link-then-unlink could unlink a different file swapped in at the source path.
			if (await exists(destination)) {
				await unlink(infoPath)
				continue
			}
			await rename(path, destination)
			return { ok: true }
		} catch (err) {
			await unlink(infoPath).catch(() => {})
			return failureFromError(err)
		}
	}
	return { ok: false, reason: "failed", detail: "too many files with that name in the trash" }
}

const trashOnMacos = async (
	path: string,
	command: string,
	timeoutMs: number,
): Promise<TrashResult> => {
	try {
		await access(command, constants.X_OK)
	} catch {
		return { ok: false, reason: "no-trash" }
	}
	try {
		await access(dirname(path), constants.W_OK)
	} catch (err) {
		return failureFromError(err)
	}
	// The path is absolute, so it starts with `/` and can't be read as an option.
	const error = await new Promise<Error | null>((resolve) => {
		// A trash that never answers would keep `D` waiting forever.
		execFile(command, [path], { shell: false, timeout: timeoutMs }, (err) => resolve(err))
	})
	// Undefined when the folder can't be looked at again.
	const left = await exists(path).catch(() => undefined)
	if (error !== null) {
		// Its error output is a raw system log line, so the user gets a fixed message instead.
		const why = (error as { killed?: boolean }).killed
			? "the trash command timed out"
			: "the trash command failed"
		// It failed, yet the file may have gone, and where to is unknown.
		return {
			ok: false,
			reason: "failed",
			detail:
				left === undefined
					? why
					: left
						? `${why} · it stays where it is`
						: `${why} · it is no longer in its folder`,
		}
	}
	if (left === undefined)
		return { ok: false, reason: "failed", detail: "house could not check that it left its folder" }
	if (left) return { ok: false, reason: "failed", detail: "the file is still there" }
	return { ok: true }
}

export const moveToTrash = async (
	absolutePath: string,
	options: TrashOptions = {},
): Promise<TrashResult> => {
	if (!isAbsolute(absolutePath))
		return { ok: false, reason: "failed", detail: "not an absolute path" }
	try {
		const entry = await lstat(absolutePath)
		if (!entry.isFile()) return { ok: false, reason: "not-a-file" }
	} catch (err) {
		return failureFromError(err)
	}
	const platform = options.platform ?? process.platform
	if (platform === "darwin")
		return trashOnMacos(
			absolutePath,
			options.trashCommand ?? MACOS_TRASH,
			options.trashTimeoutMs ?? 60_000,
		)
	if (platform === "linux") return trashOnLinux(absolutePath, options.env ?? process.env)
	return { ok: false, reason: "no-trash" }
}

/**
 * The Error Notice for a file that did not go to the trash. It says where the file is only when that
 * is known: no trash available says it stays, and a failed macOS trash command says whether the file
 * stayed or left its folder when house could look again. It never claims the file is in the trash.
 */
export const trashFailedNotice = (
	relativePath: string,
	failure: Extract<TrashResult, { ok: false }>,
): string => {
	switch (failure.reason) {
		case "missing":
			return `${relativePath} is already gone`
		case "not-a-file":
			return `${relativePath} is not a file · only files go to the trash`
		case "permission":
			return `no permission to move ${relativePath} to the trash`
		case "no-trash":
			return failure.detail === "another drive"
				? `no trash available for ${relativePath} on its drive · it stays where it is`
				: `no trash available · ${relativePath} stays where it is`
		case "failed":
			return `could not move ${relativePath} to the trash: ${failure.detail ?? "unknown error"}`
	}
}
