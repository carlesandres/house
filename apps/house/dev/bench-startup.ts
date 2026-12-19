#!/usr/bin/env bun
/**
 * Times a built house from launch to its first screen, for DESIGN.md §10.1's "Cold start to first
 * paint (200-file repo)". It starts each command in a 120×40 terminal on a generated git repo and
 * reads what the command writes. Nothing answers the terminal's capability queries, and the time a
 * real terminal takes to display the output is not included.
 */

import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { loadavg, tmpdir } from "node:os"
import { resolve } from "node:path"
import { parseArgs } from "node:util"
import { hostReleaseTarget } from "./release-targets.ts"
import {
	ascending,
	compareStartup,
	median,
	medianInterval,
	MIN_LIMIT_RUNS,
	SLOWDOWN_LIMIT,
} from "./startup-limit.ts"

const FILE_COUNT = 200
const TARGET_MS = 150
const WARM_UP_RUNS = 3
const RUN_LIMIT_MS = 15_000
const QUIT_LIMIT_MS = 10_000
const MAX_RUNS = 1_000

const usage = `usage: bun run dev/bench-startup.ts [options] [label=path ...]

Times each house executable from launch to its first screen. Give several to compare them: each
round launches every one, in a changing order, and the second table shows how far each is from the
first within the same round. Give the same path twice to see how large the noise is. Without one,
it times the host's dist/release/<target-id>/house. For the installed package, give the path of the
installed \`house\` command.

  --runs <n>           rounds, each with one timed launch of every executable (default 30)
  --pause <seconds>    wait this long before every launch, to time first launches after a pause
  --limit <label>      fail if this build's first screen is slower than the first build's by more
                       than dev/startup-limit.ts allows (needs at least ${MIN_LIMIT_RUNS} rounds)
  --help

Run it on an idle machine; it prints the load average before and after. On a busy one, only the
differences mean anything.`

const { values, positionals } = parseArgs({
	args: Bun.argv.slice(2),
	allowPositionals: true,
	options: {
		runs: { type: "string", default: "30" },
		pause: { type: "string", default: "0" },
		limit: { type: "string" },
		help: { type: "boolean", short: "h", default: false },
	},
})

const fail = (message: string): never => {
	console.error(`bench-startup: ${message}\n\n${usage}`)
	process.exit(2)
}

interface Build {
	readonly label: string
	readonly path: string
}

const buildsFromArgs = (): readonly Build[] => {
	if (positionals.length === 0) {
		const target = hostReleaseTarget()
		if (target === undefined) return fail(`unsupported host ${process.platform}-${process.arch}`)
		const path = resolve(import.meta.dir, "../dist/release", target.id, target.binaryName)
		return [{ label: "standalone", path }]
	}
	return positionals.map((spec) => {
		const at = spec.indexOf("=")
		if (at < 1) return fail(`expected label=path, got "${spec}"`)
		return { label: spec.slice(0, at), path: resolve(spec.slice(at + 1)) }
	})
}

const MARKS = ["first output", "first screen", "document shown"] as const
/** User and system time of the whole run, from launch to exit, including the launcher's child. */
const PROCESSOR = "processor time"
const MEASURES = [...MARKS, PROCESSOR] as const
type Measure = (typeof MEASURES)[number]
type Timing = Record<Measure, number>

/** A file row in the sidebar, then the heading of the document in the reader. */
const FILE_ROW = /doc-\d{3}\.md/
const HEADING = "Startup fixture heading"
const DOCUMENT = `# ${HEADING}

A paragraph with **bold words**, \`inline code\` and a [link](https://example.com).

- first item
- second item

\`\`\`ts
const answer: number = 42
\`\`\`
`

const createFixture = async (root: string): Promise<void> => {
	for (let index = 0; index < FILE_COUNT; index++) {
		const directory = resolve(root, `dir-${String(index % 10).padStart(2, "0")}`)
		await mkdir(directory, { recursive: true })
		await writeFile(resolve(directory, `doc-${String(index).padStart(3, "0")}.md`), DOCUMENT)
	}
	const git = Bun.spawnSync({ cmd: ["git", "init", "--quiet", root], stderr: "inherit" })
	if (!git.success) throw new Error("git init failed")
}

const withoutEscapes = (output: string): string =>
	output.replace(
		// oxlint-disable-next-line no-control-regex
		/\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\/g,
		"",
	)

/**
 * Quits with `q`, so the npm launcher's child exits with it and its processor time is counted. Kills
 * the terminal's group if that fails, and returns whether it quit by itself.
 */
const quit = async (proc: Bun.Subprocess): Promise<boolean> => {
	proc.terminal?.write("q")
	const exited = await Promise.race([
		proc.exited.then(() => true),
		Bun.sleep(QUIT_LIMIT_MS).then(() => false),
	])
	if (!exited) {
		process.kill(-proc.pid, "SIGKILL")
		await proc.exited
	}
	proc.terminal?.close()
	return exited
}

const launch = async (
	build: Build,
	root: string,
	env: Record<string, string | undefined> & { readonly TMPDIR: string },
): Promise<Timing> => {
	const timing: Partial<Timing> = {}
	const decoder = new TextDecoder()
	let output = ""
	const shown = Promise.withResolvers<void>()
	const started = performance.now()
	const proc = Bun.spawn([build.path, "--no-update-check", "--root", root], {
		cwd: root,
		env,
		terminal: {
			cols: 120,
			rows: 40,
			data(_terminal, data) {
				const now = performance.now() - started
				timing["first output"] ??= now
				if (timing["document shown"] !== undefined) return
				output += decoder.decode(data, { stream: true })
				const text = withoutEscapes(output)
				if (FILE_ROW.test(text)) timing["first screen"] ??= now
				if (text.includes(HEADING)) timing["document shown"] ??= now
				if (timing["first screen"] !== undefined && timing["document shown"] !== undefined)
					shown.resolve()
			},
		},
	})
	await Promise.race([shown.promise, proc.exited, Bun.sleep(RUN_LIMIT_MS)])
	const exitCode = proc.exitCode
	const quitItself = await quit(proc)
	for (const name of await readdir(env.TMPDIR))
		await rm(resolve(env.TMPDIR, name), { recursive: true, force: true })
	const missing = MARKS.filter((mark) => timing[mark] === undefined)
	if (missing.length > 0) {
		throw new Error(
			`${build.label}: no ${missing.join(", ")} (exit code ${exitCode ?? "none, still running"})\n` +
				withoutEscapes(output).slice(-2000),
		)
	}
	if (!quitItself) throw new Error(`${build.label}: did not quit within ${QUIT_LIMIT_MS} ms`)
	const usage = proc.resourceUsage()
	if (usage === undefined) throw new Error(`${build.label}: no resource usage`)
	return { ...timing, [PROCESSOR]: Number(usage.cpuTime.total) / 1000 } as Timing
}

/** Over a multiple of 2 × builds rounds, every build takes every place in a round equally often. */
const roundOrder = (builds: readonly Build[], round: number): readonly Build[] => {
	const first = Math.floor(round / 2) % builds.length
	const order = [...builds.slice(first), ...builds.slice(0, first)]
	return round % 2 === 0 ? order : order.reverse()
}

const percentile = (sorted: readonly number[], fraction: number): number =>
	sorted[Math.ceil(sorted.length * fraction) - 1]!

const printRow = (
	measure: Measure,
	label: string,
	values: readonly number[],
	...rest: readonly string[]
): void => {
	const cells = [measure, label, ...values.map((value) => value.toFixed(1)), ...rest]
	console.log(`| ${cells.join(" | ")} |`)
}

const load = (): string =>
	loadavg()
		.map((value) => value.toFixed(2))
		.join(" ")

const main = async (): Promise<void> => {
	if (values.help) {
		console.log(usage)
		return
	}
	const runs = Number(values.runs)
	const pause = Number(values.pause)
	if (!Number.isInteger(runs) || runs < 1 || runs > MAX_RUNS)
		fail(`--runs must be a whole number from 1 to ${MAX_RUNS}`)
	if (!Number.isFinite(pause) || pause < 0) fail("--pause must be a number of seconds")
	const builds = buildsFromArgs()
	if (new Set(builds.map(({ label }) => label)).size < builds.length) fail("labels must differ")
	const limited = values.limit
	if (limited !== undefined) {
		if (!builds.slice(1).some(({ label }) => label === limited))
			fail(`--limit must name a build after the first, got "${limited}"`)
		if (runs < MIN_LIMIT_RUNS) fail(`--limit needs --runs ${MIN_LIMIT_RUNS} or more`)
	}
	for (const { path } of builds) if (!(await Bun.file(path).exists())) fail(`no file at ${path}`)

	const directory = await mkdtemp(resolve(tmpdir(), "house-bench-startup-"))
	try {
		const root = resolve(directory, "root")
		await createFixture(root)
		const temporary = resolve(directory, "tmp")
		await mkdir(temporary)
		// Empty settings, so the machine's own house and git configuration can't change the result.
		const env = {
			...Object.fromEntries(
				Object.entries(process.env).filter(([name]) => !name.startsWith("HOUSE_")),
			),
			TERM: "xterm-256color",
			XDG_CONFIG_HOME: resolve(directory, "config"),
			XDG_CACHE_HOME: resolve(directory, "cache"),
			XDG_STATE_HOME: resolve(directory, "state"),
			GIT_CONFIG_GLOBAL: "/dev/null",
			// Bun copies the native libraries here; `launch` deletes them, so every launch writes them.
			TMPDIR: temporary,
		}
		const timings = new Map<string, Timing[]>(builds.map(({ label }) => [label, []]))
		const loadBefore = load()
		for (const build of builds)
			for (let run = 0; run < WARM_UP_RUNS; run++) await launch(build, root, env)
		for (let run = 0; run < runs; run++) {
			for (const build of roundOrder(builds, run)) {
				if (pause > 0) await Bun.sleep(pause * 1000)
				timings.get(build.label)!.push(await launch(build, root, env))
			}
		}

		console.log(
			`${process.platform}-${process.arch}, ${FILE_COUNT} files, ${runs} launches each, ` +
				`${pause > 0 ? `each after a ${pause} s pause` : "one after another"}`,
		)
		console.log(`load average: ${loadBefore} before, ${load()} after\n`)
		console.log("| ms | build | min | p25 | median | p75 | p90 | max |")
		console.log("| --- | --- | --- | --- | --- | --- | --- | --- |")
		for (const measure of MEASURES) {
			for (const { label } of builds) {
				const sorted = ascending(timings.get(label)!.map((timing) => timing[measure]))
				printRow(measure, label, [
					sorted[0]!,
					percentile(sorted, 0.25),
					median(sorted),
					percentile(sorted, 0.75),
					percentile(sorted, 0.9),
					sorted.at(-1)!,
				])
			}
		}

		const [baseline, ...others] = builds
		if (others.length > 0) {
			const baselineTimings = timings.get(baseline!.label)!
			console.log(`\nDifference from ${baseline!.label} in the same round; negative is faster.\n`)
			const { trim, coverage } = medianInterval(runs)
			const interval = `${(coverage * 100).toFixed(1)}% interval of the median`
			console.log(`| ms | build | p25 | median | p75 | ${interval} |`)
			console.log("| --- | --- | --- | --- | --- | --- |")
			for (const measure of MEASURES) {
				for (const { label } of others) {
					const differences = ascending(
						timings
							.get(label)!
							.map((timing, round) => timing[measure] - baselineTimings[round]![measure]),
					)
					const low = differences[trim]!
					const high = differences[runs - 1 - trim]!
					printRow(
						measure,
						label,
						[percentile(differences, 0.25), median(differences), percentile(differences, 0.75)],
						`${low.toFixed(1)} to ${high.toFixed(1)}`,
					)
				}
			}
		}
		console.log(`\ntarget for the first screen (DESIGN.md §10.1): under ${TARGET_MS} ms`)

		if (limited !== undefined) {
			const firstScreens = (label: string): readonly number[] =>
				timings.get(label)!.map((timing) => timing["first screen"])
			const { low, allowed, tooSlow } = compareStartup(
				firstScreens(baseline!.label),
				firstScreens(limited),
			)
			console.log(
				`\n${tooSlow ? "**Too slow**" : "Within the limit"}: the interval for ${limited}'s first screen ` +
					`starts at ${low.toFixed(1)} ms, and the limit is ${allowed.toFixed(1)} ms ` +
					`(${Number((SLOWDOWN_LIMIT * 100).toFixed(1))}% of ${baseline!.label}'s median).`,
			)
			if (tooSlow) process.exitCode = 1
		}
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
}

await main()
process.exit()
