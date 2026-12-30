import { realpath, stat } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import pkg from "../../package.json" with { type: "json" }
import { formatQuitNotice } from "../update/notice.ts"
import { startUpdateProbe, subscribeUpdateInfo } from "../update/runtime.ts"
import { openInBrowser } from "./openBrowser.ts"
import { startServer } from "./server.ts"

/** `house serve` counterpart of the TUI's update Info Notice. There is no footer
 *  to show it in and the terminal isn't in alternate-screen mode, so print the
 *  quit-time block to stderr as soon as the probe resolves; it stays in
 *  scrollback and stdout stays reserved for the URL lines. Fire and forget:
 *  shutdown calls `process.exit` without waiting on the probe. The
 *  `NO_UPDATE_NOTIFIER` and `CI` opt-outs apply inside `checkForUpdate`;
 *  the caller gates on `--no-update-check`. */
const startServeUpdateNotice = (): void => {
	subscribeUpdateInfo((info) => process.stderr.write(formatQuitNotice(info)))
	void startUpdateProbe(pkg.name, pkg.version)
}

/**
 * The file and folder to serve for `--root`, or the error that refuses them. The file must be inside
 * the folder: one of the folders above it is the `--root` folder on disk (device and inode, as
 * `house open` compares), so a link to a folder, or a path typed in another case, still matches. A
 * link inside the folder to a file elsewhere is inside; so is a link elsewhere to a file inside,
 * which is served as that file. The server compares paths as text, so it gets the file's path and
 * the folder above it that matched. Errors have no `house:` prefix.
 */
const servedWithRoot = async (
	file: string,
	root: string,
): Promise<{ readonly path: string; readonly root: string } | string> => {
	if (root === "") return "--root requires a folder"
	const folder = await stat(root).catch((error: NodeJS.ErrnoException) => error.code ?? "error")
	if (folder === "ENOENT" || folder === "ENOTDIR") return `--root "${root}" does not exist`
	if (typeof folder === "string") return `cannot read --root "${root}" (${folder})`
	if (!folder.isDirectory()) return `--root "${root}" is not a folder`
	const rootAbove = async (path: string): Promise<string | null> => {
		for (let current = dirname(path); ; current = dirname(current)) {
			const entry = await stat(current).catch(() => null)
			if (entry?.dev === folder.dev && entry.ino === folder.ino) return current
			if (dirname(current) === current) return null
		}
	}
	// After a link, ".." leaves the folder the link points to, not the one it sits in, but
	// `resolve` and Bun's `realpath` drop it first. So a path counts only when it names the same file.
	const entryOf = (path: string) => stat(path).catch(() => null)
	const fileEntry = await entryOf(file)
	for (const path of [resolve(file), await realpath(file).catch(() => null)]) {
		if (path === null) continue
		const entry = await entryOf(path)
		if (entry === null || entry.dev !== fileEntry?.dev || entry.ino !== fileEntry.ino) continue
		const above = await rootAbove(path)
		if (above !== null) return { path, root: above }
	}
	return `--root "${root}" does not contain "${file}"; pass a folder that contains the file, or leave out --root to use the file's own folder`
}

/** `house serve <file>`: previews `file` in the browser until ctrl+c. Never returns. */
export const serveFile = async ({
	file,
	port: portText,
	root,
	updateCheck,
}: {
	/** An existing file, as typed; fast-exit has checked it. */
	readonly file: string
	readonly port: string | null
	/** `--root`, relative to the working directory, and "" when it has no value. Without it, the
	 *  file's own folder. */
	readonly root: string | null
	readonly updateCheck: boolean
}): Promise<never> => {
	let port = 0
	if (portText !== null) {
		const n = Number.parseInt(portText, 10)
		if (!Number.isFinite(n) || n < 0 || n > 65535) {
			console.error(`house: --port must be 0-65535, got "${portText}"`)
			process.exit(2)
		}
		port = n
	}
	const served = root === null ? { path: file } : await servedWithRoot(file, root)
	if (typeof served === "string") {
		console.error(`house: ${served}`)
		process.exit(2)
	}
	const handle = startServer({ ...served, port })
	const shutdown = async () => {
		await handle.stop()
		process.exit(0)
	}
	// Before the URL is printed, so ctrl+c as soon as it shows still stops cleanly.
	process.on("SIGINT", shutdown)
	process.on("SIGTERM", shutdown)
	console.log(`house serving ${file} at ${handle.url}`)
	console.log("press ctrl+c to stop")
	openInBrowser(handle.url)
	if (updateCheck) startServeUpdateNotice()
	// Bun.serve keeps the process alive until shutdown exits it.
	return new Promise<never>(() => {})
}
