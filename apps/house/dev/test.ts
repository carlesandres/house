#!/usr/bin/env bun
/**
 * `bun run test` for this package: every test file, several at a time.
 *
 * Bun's `--parallel` runs test files side by side, but each file in one process, so the
 * longest file sets the floor. `browser.test.tsx` alone takes about two minutes, nearly all
 * of it waiting, so it is also started SPLIT[file] times at once, each run with its own
 * HOUSE_TEST_SHARD, and `test/helpers/test-shard.ts` registers a different share of its tests
 * in each. Bun finds every other file itself, so a new test file always runs.
 *
 * Arguments are passed to a plain `bun test` instead, e.g. `bun run test test/cli.test.ts`.
 */
import { availableParallelism } from "node:os"
import { join } from "node:path"

// Measured on 8 cores: 4 shards take 33 s, 6 take 23 s, 8 take 18 s, 12 take 16 s, and the
// other files take 13 s. Each shard holds about 170 MB, so 8 is where more stops paying.
const SPLIT: Readonly<Record<string, number>> = { "test/browser.test.tsx": 8 }
// Bun's own workers for the other files. Measured on 8 cores: 23 s with one, 14 s with four,
// 13 s with eight, so more than four buys little and costs a small machine its headroom.
const WORKERS = Math.max(1, Math.min(4, availableParallelism()))

const packageDir = join(import.meta.dir, "..")
const args = process.argv.slice(2)
if (args.length > 0) {
	const child = Bun.spawn(["bun", "test", ...args], {
		cwd: packageDir,
		stdio: ["inherit", "inherit", "inherit"],
	})
	process.exit(await child.exited)
}

for (const file of Object.keys(SPLIT)) {
	const source = await Bun.file(join(packageDir, file)).text()
	if (!source.includes('from "./helpers/test-shard.ts"')) {
		throw new Error(
			`${file} must import test from ./helpers/test-shard.ts, or every shard runs all of it`,
		)
	}
}

type Job = { readonly label: string; readonly cmd: string[]; readonly env?: Record<string, string> }
const jobs: Job[] = [
	{
		label: `all other test files (--parallel=${WORKERS})`,
		cmd: [
			"bun",
			"test",
			`--parallel=${WORKERS}`,
			...Object.keys(SPLIT).map((file) => `--path-ignore-patterns=${file}`),
		],
	},
	...Object.entries(SPLIT).flatMap(([file, count]) =>
		Array.from({ length: count }, (_, i) => ({
			label: `${file} (shard ${i + 1}/${count})`,
			cmd: ["bun", "test", file],
			env: { HOUSE_TEST_SHARD: `${i + 1}/${count}` },
		})),
	),
]

const color = process.stdout.isTTY ? { FORCE_COLOR: "1" } : {}
const counts = { pass: 0, skip: 0, fail: 0 }
const failed: string[] = []
const started = performance.now()

await Promise.all(
	jobs.map(async (job) => {
		const child = Bun.spawn(job.cmd, {
			cwd: packageDir,
			env: { ...process.env, ...color, ...job.env },
			stdout: "pipe",
			stderr: "pipe",
		})
		// Print a job's output whole, so jobs never interleave. Bun writes its results to stderr;
		// a test's own console output goes to stdout and may land apart from them.
		const chunks: string[] = []
		const collect = async (stream: ReadableStream<Uint8Array>) => {
			const decoder = new TextDecoder()
			for await (const chunk of stream) chunks.push(decoder.decode(chunk, { stream: true }))
		}
		await Promise.all([collect(child.stdout), collect(child.stderr)])
		const exitCode = await child.exited
		const output = chunks.join("")
		const plain = Bun.stripANSI(output)
		for (const kind of ["pass", "skip", "fail"] as const) {
			counts[kind] += Number(new RegExp(`^ *(\\d+) ${kind}$`, "m").exec(plain)?.[1] ?? 0)
		}
		if (exitCode !== 0) failed.push(`${job.label}: exit code ${exitCode}`)
		process.stdout.write(`\n━━ ${job.label}\n${output}`)
	}),
)

const seconds = ((performance.now() - started) / 1000).toFixed(1)
console.log(
	`\n━━ ${counts.pass} pass, ${counts.skip} skip, ${counts.fail} fail across ${jobs.length} processes [${seconds}s]`,
)
if (failed.length > 0) {
	console.log(`Failed:\n${failed.map((line) => `  ${line}`).join("\n")}`)
	process.exit(1)
}
