import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"

/** The native libraries in the binary: OpenTUI's and the file watcher's. */
const EMBEDDED_LIBRARIES = 2
const HEADING = "Temp library smoke"
/** Last-resort limit for a binary that hangs without drawing or exiting. */
const LIMIT_MS = 15_000

const within = async <T>(promise: Promise<T>, failure: () => string): Promise<T> => {
	let timer: ReturnType<typeof setTimeout> | undefined
	const limit = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(failure())), LIMIT_MS)
	})
	try {
		return await Promise.race([promise, limit])
	} finally {
		clearTimeout(timer)
	}
}

/**
 * Fails if launches pile up files in the temp folder (HOU-356). Bun copies each embedded native
 * library there to load it, and on Linux Bun 1.3.14 left a new 5 MB copy of OpenTUI's on every
 * launch. One copy of each that all launches share is fine, so this compares the folder after two
 * launches at once, which start with it empty, with the folder after more, one of them killed.
 */
export const checkTempLibraries = async (
	mode: string,
	binary: string,
	env: Record<string, string | undefined>,
): Promise<void> => {
	const directory = await mkdtemp(resolve(tmpdir(), "house-temp-library-smoke-"))
	const running = new Set<Bun.Subprocess>()
	try {
		const root = resolve(directory, "root")
		const temporary = resolve(directory, "tmp")
		await mkdir(root)
		await mkdir(temporary)
		await writeFile(resolve(root, "smoke.md"), `# ${HEADING}\n`)

		const launch = async () => {
			const decoder = new TextDecoder()
			const drawn = Promise.withResolvers<void>()
			let output = ""
			const proc = Bun.spawn([binary, "--no-update-check", "--root", root], {
				cwd: root,
				env: { ...env, TERM: "xterm-256color", TMPDIR: temporary, BUN_TMPDIR: temporary },
				terminal: {
					cols: 120,
					rows: 24,
					data(_terminal, data) {
						output += decoder.decode(data, { stream: true })
						if (output.includes(HEADING)) drawn.resolve()
					},
				},
			})
			running.add(proc)
			const describe = (problem: string) =>
				`temp library smoke: ${mode} ${problem} (exit code ${proc.exitCode ?? "none"})\n` +
				output.slice(-4000)
			const exitedEarly = proc.exited.then(() => {
				throw new Error(describe("exited before it drew the document"))
			})
			await within(Promise.race([drawn.promise, exitedEarly]), () =>
				describe("did not draw the document"),
			)
			const end = async (how: "quit" | "SIGKILL"): Promise<void> => {
				if (how === "quit") proc.terminal?.write("q")
				// The whole group, so the npm launcher's child dies too.
				else process.kill(-proc.pid, how)
				await within(proc.exited, () => describe(`did not end after ${how}`))
				if (how === "quit" && proc.exitCode !== 0) throw new Error(describe("did not quit cleanly"))
				proc.terminal?.close()
				running.delete(proc)
			}
			return end
		}
		const files = async () => (await readdir(temporary)).sort()

		const together = await Promise.all([launch(), launch()])
		for (const end of together) await end("quit")
		const first = await files()
		await (
			await launch()
		)("quit")
		await (
			await launch()
		)("SIGKILL")
		await (
			await launch()
		)("quit")
		const last = await files()

		const summary = `${first.length} after 2 launches at once, ${last.length} after 5`
		if (first.length > EMBEDDED_LIBRARIES || last.join("\n") !== first.join("\n"))
			throw new Error(
				`temp library smoke: ${mode} launches leave files in the temp folder: ${summary}\n` +
					last.join("\n"),
			)
		console.log(`temp library smoke: ${mode} files in the temp folder: ${summary}`)
	} finally {
		for (const proc of running) {
			try {
				process.kill(-proc.pid, "SIGKILL")
				await proc.exited
			} catch {
				// Already gone.
			}
		}
		await rm(directory, { recursive: true, force: true })
	}
}
