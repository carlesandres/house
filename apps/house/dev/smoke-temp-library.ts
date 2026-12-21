import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, resolve } from "node:path"
import { lockNativeLibraries, nativeLibraryLockPath } from "../src/native-library-lock.ts"

/** The native libraries in the binary: OpenTUI's and the file watcher's. */
const EMBEDDED_LIBRARIES = 2
/** How long a launch is watched while another holds the lock on loading the libraries. */
const LOCKED_MS = 2_000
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

/** TEMPORARY (HOU-362): rounds of two first launches at once, each with an empty temp folder. */
const RACE_ROUNDS = 400
/** TEMPORARY (HOU-362): stop starting rounds after this long, to stay inside the job's limit. */
const RACE_BUDGET_MS = 120_000

/** TEMPORARY (HOU-362): counts the rounds in which a launch fails to draw. Removed before review. */
const repeatRace = async (
	mode: string,
	binary: string,
	env: Record<string, string | undefined>,
): Promise<void> => {
	const base = await mkdtemp(resolve(tmpdir(), "house-race-"))
	const trace = resolve(base, "fs_usage.txt")
	const traced =
		process.platform === "darwin" && Bun.spawnSync(["sudo", "-n", "true"]).exitCode === 0
	const tracer = traced
		? Bun.spawn(["sudo", "-n", "fs_usage", "-w", "-f", "filesys", "house"], {
				stdout: Bun.file(trace),
				stderr: "ignore",
			})
		: undefined
	if (tracer) await Bun.sleep(2000)
	const failures: string[] = []
	const started = performance.now()
	let rounds = 0
	try {
		for (
			let round = 1;
			round <= RACE_ROUNDS && performance.now() - started < RACE_BUDGET_MS;
			round++
		) {
			rounds = round
			const directory = resolve(base, `round-${round}`)
			const root = resolve(directory, "root")
			const temporary = resolve(directory, "tmp")
			await mkdir(root, { recursive: true })
			await mkdir(temporary)
			await writeFile(resolve(root, "smoke.md"), `# ${HEADING}\n`)
			const once = () =>
				new Promise<string | null>((done) => {
					const decoder = new TextDecoder()
					let output = ""
					let settled = false
					const finish = (result: string | null) => {
						if (settled) return
						settled = true
						clearTimeout(timer)
						done(result)
					}
					const proc = Bun.spawn([binary, "--no-update-check", "--root", root], {
						cwd: root,
						env: { ...env, TERM: "xterm-256color", TMPDIR: temporary, BUN_TMPDIR: temporary },
						terminal: {
							cols: 120,
							rows: 24,
							data(_terminal, data) {
								output += decoder.decode(data, { stream: true })
								if (output.includes(HEADING)) {
									finish(null)
									try {
										process.kill(-proc.pid, "SIGKILL")
									} catch {}
								}
							},
						},
					})
					const timer = setTimeout(() => {
						finish(`did not draw\n${output.slice(-2000)}`)
						try {
							process.kill(-proc.pid, "SIGKILL")
						} catch {}
					}, LIMIT_MS)
					void proc.exited.then(() =>
						finish(`exited with ${proc.exitCode}\n${output.slice(-2000)}`),
					)
				})
			const results = await Promise.all([once(), once()])
			for (const result of results)
				if (result !== null) failures.push(`round ${round} (${directory}): ${result}`)
		}
	} finally {
		if (tracer) {
			Bun.spawnSync(["sudo", "-n", "pkill", "-INT", "fs_usage"])
			await tracer.exited
		}
	}
	console.log(
		`race repeat: ${mode} ${failures.length} failed launches in ${rounds} rounds of 2 at once` +
			(traced ? " (fs_usage traced)" : " (no fs_usage)"),
	)
	for (const failure of failures.slice(0, 3)) console.log(failure)
	if (tracer) {
		const lines = (await Bun.file(trace).text()).split("\n")
		const libraries = lines.filter((line) => /\.(node|dylib)\b/.test(line))
		console.log(`race repeat: fs_usage lines naming a library: ${libraries.length}`)
		const failedRounds = failures.map((failure) => failure.split(" ")[1])
		for (const line of libraries)
			if (failedRounds.some((round) => line.includes(`round-${round}/`)) || /\[\s*17\]/.test(line))
				console.log(`fs_usage: ${line}`)
		for (const line of libraries.slice(0, 12)) console.log(`fs_usage sample: ${line}`)
	}
	await rm(base, { recursive: true, force: true })
	if (failures.length > 0)
		throw new Error(`race repeat: ${mode} ${failures.length} failed launches in ${rounds}`)
}

/**
 * Fails if launches pile up files in the temp folder (HOU-356). Bun copies each embedded native
 * library there to load it, and Bun 1.3.14 left a new 5 MB copy of OpenTUI's on every launch. One
 * copy of each that all launches share is fine, so this compares the folder after two
 * launches at once, which start with it empty, with the folder after more, one of them killed.
 * House's lock file (HOU-362) is the one other file allowed there.
 *
 * Also fails if a launch copies a library or draws while another launch holds house's lock on
 * loading them: two launches that copy the same library at once can crash (HOU-362).
 */
export const checkTempLibraries = async (
	mode: string,
	binary: string,
	env: Record<string, string | undefined>,
): Promise<void> => {
	await repeatRace(mode, binary, env)
	const directory = await mkdtemp(resolve(tmpdir(), "house-temp-library-smoke-"))
	const running = new Set<Bun.Subprocess>()
	try {
		const root = resolve(directory, "root")
		const temporary = resolve(directory, "tmp")
		await mkdir(root)
		await mkdir(temporary)
		await writeFile(resolve(root, "smoke.md"), `# ${HEADING}\n`)

		const launch = async (folder = temporary) => {
			const decoder = new TextDecoder()
			const drawn = Promise.withResolvers<void>()
			let output = ""
			const proc = Bun.spawn([binary, "--no-update-check", "--root", root], {
				cwd: root,
				env: { ...env, TERM: "xterm-256color", TMPDIR: folder, BUN_TMPDIR: folder },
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
		if (first.length > EMBEDDED_LIBRARIES + 1 || last.join("\n") !== first.join("\n"))
			throw new Error(
				`temp library smoke: ${mode} launches leave files in the temp folder: ${summary}\n` +
					last.join("\n"),
			)
		console.log(`temp library smoke: ${mode} files in the temp folder: ${summary}`)

		const waiting = resolve(directory, "waiting")
		await mkdir(waiting)
		let locked = true
		const unlock = lockNativeLibraries(waiting)
		const waiter = launch(waiting).then((end) => ({ end, drewWhileLocked: locked }))
		waiter.catch(() => {})
		// A fixed wait, because it only shows that nothing happens while the lock is held.
		await Bun.sleep(LOCKED_MS)
		const lockFile = basename(nativeLibraryLockPath(waiting))
		const copied = (await readdir(waiting)).filter((name) => name !== lockFile)
		locked = false
		unlock()
		const { end, drewWhileLocked } = await waiter
		await end("quit")
		if (drewWhileLocked || copied.length > 0)
			throw new Error(
				`temp library smoke: ${mode} did not wait for another launch to load the libraries: ` +
					(drewWhileLocked ? "it drew the document" : `it copied ${copied.join(", ")}`),
			)
		console.log(`temp library smoke: ${mode} waited for another launch to load the libraries`)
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
