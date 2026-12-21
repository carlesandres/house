#!/usr/bin/env bun
/**
 * `bun run test` for this package: every test file, several at a time.
 *
 * Bun's `--parallel` runs test files side by side, but each file in one process, so the
 * longest file sets the floor. `browser.test.tsx` alone takes about two minutes, nearly all
 * of it waiting, so it is also started SPLIT[file] times at once, each run with its own
 * HOUSE_TEST_SHARD, and `test/helpers/test-shard.ts` registers a different share of its tests
 * in each. Bun finds every other file itself, so a new test file always runs. SERIAL files run
 * alone once the rest has finished.
 *
 * Arguments are passed to a plain `bun test` instead, e.g. `bun run test test/cli.test.ts`.
 */
import { availableParallelism } from "node:os"
import { join } from "node:path"

// Measured on 8 cores: 4 shards take 33 s, 6 take 23 s, 8 take 18 s, 12 take 16 s, and the
// other files take 13 s. Each shard holds about 170 MB, so 8 is where more stops paying. The
// shards mostly wait, so the count doesn't follow the cores: 8 took the same time on 4 cores,
// and 23 s on 2.
const SPLIT: Readonly<Record<string, number>> = { "test/browser.test.tsx": 8 }
// Bun's own workers for the other files. Measured on 8 cores: 23 s with one, 14 s with four,
// 13 s with eight, so more than four buys little and costs a small machine its headroom.
const WORKERS = Math.max(1, Math.min(4, availableParallelism()))
// Files whose tests do processor-heavy work against Bun's 5 s test timeout. release.test.ts runs
// the workflows' shell steps, spawning hundreds of processes: a test that takes under 1.5 s in CI
// on its own took over 5 s beside the shards on CI's 4 cores.
const SERIAL: readonly string[] = ["test/release.test.ts"]

const packageDir = join(import.meta.dir, "..")
const args = process.argv.slice(2)
if (args.length > 0) {
	const child = Bun.spawn([process.execPath, "test", ...args], {
		cwd: packageDir,
		stdio: ["inherit", "inherit", "inherit"],
	})
	process.exit(await child.exited)
}

for (const file of Object.keys(SPLIT)) {
	const source = await Bun.file(join(packageDir, file)).text()
	// Bun's global test and it need no import and slip past this; they would run in every shard,
	// which the totals would show as duplicates.
	const fromBunTest = [...source.matchAll(/^import\s+([^"';]*?)\s+from\s*["']bun:test["']/gm)]
		.map((match) => match[1])
		.join(" ")
	if (!source.includes('from "./helpers/test-shard.ts"') || /\b(test|it)\b|\*/.test(fromBunTest)) {
		throw new Error(
			`${file} must take test from ./helpers/test-shard.ts, not bun:test (by name or as a namespace), or every shard runs all of it`,
		)
	}
}

type Job = { readonly label: string; readonly cmd: string[]; readonly env?: Record<string, string> }
const jobs: Job[] = [
	{
		label: `all other test files (--parallel=${WORKERS})`,
		cmd: [
			process.execPath,
			"test",
			`--parallel=${WORKERS}`,
			...[...Object.keys(SPLIT), ...SERIAL].map((file) => `--path-ignore-patterns=${file}`),
		],
	},
	...Object.entries(SPLIT).flatMap(([file, count]) =>
		Array.from({ length: count }, (_, i) => ({
			label: `${file} (shard ${i + 1}/${count})`,
			cmd: [process.execPath, "test", `./${file}`],
			env: { HOUSE_TEST_SHARD: `${i + 1}/${count}` },
		})),
	),
]
// With no files, `bun test` would run every test a second time, so an empty SERIAL means no job.
// The jobs name files as ./path: a bare path is a filter that matches any path containing it.
const serialJobs: Job[] =
	SERIAL.length > 0
		? [
				{
					label: `${SERIAL.join(", ")} (alone)`,
					cmd: [process.execPath, "test", ...SERIAL.map((file) => `./${file}`)],
				},
			]
		: []

const color = process.stdout.isTTY ? { FORCE_COLOR: "1" } : {}
const counts = { pass: 0, skip: 0, fail: 0 }
const failed: string[] = []
const started = performance.now()

// A job's output prints when it ends. If the run is stopped first, e.g. by a CI timeout, print
// what each unfinished job has written so far, so a stuck one is named.
const unfinished = new Map<string, { child: Bun.Subprocess; chunks: string[] }>()
let stopping = false
for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.once(signal, () => {
		stopping = true
		let report = ""
		for (const [label, { child, chunks }] of unfinished) {
			child.kill()
			report += `\n━━ ${label} (stopped before it finished)\n${chunks.join("")}`
		}
		// Exit once the write is through: exiting at once can cut off output in a pipe.
		process.stdout.write(report, () => process.exit(signal === "SIGINT" ? 130 : 143))
	})
}

const run = async (job: Job): Promise<void> => {
	const child = Bun.spawn(job.cmd, {
		cwd: packageDir,
		env: { ...process.env, ...color, ...job.env },
		stdout: "pipe",
		stderr: "pipe",
	})
	// Print a job's output whole, so jobs never interleave. Bun writes its results to stderr;
	// a test's own console output goes to stdout and may land apart from them.
	const chunks: string[] = []
	const stderr: string[] = []
	unfinished.set(job.label, { child, chunks })
	const collect = async (stream: ReadableStream<Uint8Array>, also?: string[]) => {
		const decoder = new TextDecoder()
		for await (const chunk of stream) {
			const text = decoder.decode(chunk, { stream: true })
			chunks.push(text)
			also?.push(text)
		}
		const rest = decoder.decode()
		if (rest) {
			chunks.push(rest)
			also?.push(rest)
		}
	}
	await Promise.all([collect(child.stdout), collect(child.stderr, stderr)])
	const exitCode = await child.exited
	if (stopping) return
	unfinished.delete(job.label)
	// Bun's summary is the last of these lines on stderr; a test's console output can't fake it.
	const summary = Bun.stripANSI(stderr.join(""))
	for (const kind of ["pass", "skip", "fail"] as const) {
		const matches = [...summary.matchAll(new RegExp(`^ *(\\d+) ${kind}$`, "gm"))]
		counts[kind] += Number(matches.at(-1)?.[1] ?? 0)
	}
	if (exitCode !== 0) failed.push(`${job.label}: exit code ${exitCode}`)
	process.stdout.write(`\n━━ ${job.label}\n${chunks.join("")}`)
}

await Promise.all(jobs.map(run))
for (const job of serialJobs) if (!stopping) await run(job)

// When stopped, the signal handler has printed the report and exits once it is written.
if (!stopping) {
	const seconds = ((performance.now() - started) / 1000).toFixed(1)
	console.log(
		`\n━━ ${counts.pass} pass, ${counts.skip} skip, ${counts.fail} fail across ${jobs.length + serialJobs.length} processes [${seconds}s]`,
	)
	if (failed.length > 0) {
		console.log(`Failed:\n${failed.map((line) => `  ${line}`).join("\n")}`)
		// Not process.exit: it can cut off output still on its way through a pipe.
		process.exitCode = 1
	}
}
