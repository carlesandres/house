import { realpath, stat } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import pkg from "../../package.json" with { type: "json" }
import { formatQuitNotice } from "../update/notice.ts"
import { startUpdateProbe, subscribeUpdateInfo } from "../update/runtime.ts"
import { openInBrowser } from "./openBrowser.ts"
import { startServer } from "./server.ts"
import { isInside } from "./static.ts"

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
 * the folder, by its path as typed (so a link inside the folder to a file elsewhere is inside) or
 * once links to folders are followed. The server compares paths as text, so for the second it gets
 * both with the links followed. Errors have no `house:` prefix.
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
	if (isInside(resolve(root), resolve(file))) return { path: file, root: resolve(root) }
	const realRoot = await realpath(root)
	const realFile = join(await realpath(dirname(resolve(file))), basename(file))
	if (isInside(realRoot, realFile)) return { path: realFile, root: realRoot }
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
