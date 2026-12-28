import { describe, expect, setDefaultTimeout, test } from "bun:test"
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { releaseTargets } from "../dev/release-targets.ts"
import { compareStartup, SLOWDOWN_LIMIT } from "../dev/startup-limit.ts"

// Most tests here start several processes, which can take long on a busy machine.
setDefaultTimeout(60_000)

const repoFile = (path: string) =>
	readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8")

type Step = {
	id?: string
	name?: string
	if?: string
	uses?: string
	run?: string
	with?: Record<string, unknown>
	env?: Record<string, string>
}
type Workflow = {
	on: Record<string, { inputs?: Record<string, Record<string, unknown>> } | null>
	concurrency: { group: string; "cancel-in-progress": boolean }
	permissions: Record<string, string>
	jobs: Record<
		string,
		{
			if?: string
			uses?: string
			with?: Record<string, unknown>
			secrets?: unknown
			permissions?: Record<string, string>
			env?: Record<string, string>
			"continue-on-error"?: unknown
			steps: (Step & { "continue-on-error"?: unknown })[]
		}
	>
}
const workflow = (name: string) => Bun.YAML.parse(repoFile(`.github/workflows/${name}`)) as Workflow

const timing = () => workflow("startup-timing.yml")
const stepNamed = (name: string) => {
	const step = timing().jobs.time!.steps.find((candidate) => candidate.name === name)
	if (!step) throw new Error(`no step named ${name}`)
	return step
}

/**
 * 42 launches around `center` ms, spread evenly over ±`spread` ms in a fixed, mixed order. `step`
 * sets the order and must share no factor with 42. Two steps give two unrelated orders.
 */
const launches = (center: number, spread: number, step = 17): number[] =>
	Array.from({ length: 42 }, (_, round) => {
		const place = (round * step) % 42
		return center + spread * ((2 * place) / 41 - 1)
	})

describe("startup limit", () => {
	test("is 10% of the older version's median", () => {
		expect(SLOWDOWN_LIMIT).toBe(0.1)
	})

	test("passes the same speed, and a faster version", () => {
		const base = launches(150, 10)
		expect(compareStartup(base, base)).toMatchObject({ median: 0, low: 0, high: 0, tooSlow: false })
		expect(
			compareStartup(
				base,
				base.map((ms) => ms / 2),
			).tooSlow,
		).toBe(false)
	})

	test("passes noise far larger than a CI runner's", () => {
		const comparison = compareStartup(launches(150, 40), launches(155, 40, 25))
		expect(comparison.high).toBeGreaterThan(comparison.allowed)
		expect(comparison.tooSlow).toBe(false)
	})

	test("fails a clear slowdown, and only when the interval's lower end is over the limit", () => {
		const base = Array.from({ length: 42 }, () => 200)
		const slower = (ms: number) => compareStartup(base, launches(200 + ms, 8))
		expect(slower(60).tooSlow).toBe(true)
		// The median difference is over the limit of 20 ms, but the lower end isn't.
		const unsure = slower(21)
		expect(unsure.median).toBeGreaterThan(unsure.allowed)
		expect(unsure.low).toBeLessThan(unsure.allowed)
		expect(unsure.tooSlow).toBe(false)
		// Exactly the limit passes.
		expect(
			compareStartup(
				base,
				base.map((ms) => ms + 20),
			).tooSlow,
		).toBe(false)
		expect(
			compareStartup(
				base,
				base.map((ms) => ms + 20.1),
			).tooSlow,
		).toBe(true)
	})

	test("refuses missing or unreadable times instead of passing them", () => {
		const base = launches(150, 10)
		const cases: [number[], number[]][] = [
			[[], []],
			[base, []],
			[base, base.slice(1)],
			[base.slice(0, 5), base.slice(0, 5)],
			[base, [...base.slice(1), Number.NaN]],
			[[...base.slice(1), Number.POSITIVE_INFINITY], base],
			[[...base.slice(1), 0], base],
			[base, [...base.slice(1), undefined as unknown as number]],
		]
		for (const [older, newer] of cases) expect(() => compareStartup(older, newer)).toThrow()
	})
})

/** Runs the real benchmark on stand-ins for house that show their first screen after a delay. */
const runBench = (delays: Record<string, number | "broken">, ...options: string[]) => {
	const dir = mkdtempSync(join(tmpdir(), "house-bench-limit-"))
	try {
		const builds = Object.entries(delays).map(([label, delay]) => {
			const path = join(dir, label)
			writeFileSync(
				path,
				delay === "broken"
					? "#!/bin/sh\nexit 1\n"
					: `#!/bin/sh\nstty -icanon -echo\nsleep ${delay}\necho doc-001.md\necho Startup fixture heading\n` +
							"dd bs=1 count=1 >/dev/null 2>&1\n",
			)
			chmodSync(path, 0o755)
			return `${label}=${path}`
		})
		const result = Bun.spawnSync(
			[
				process.execPath,
				"run",
				new URL("../dev/bench-startup.ts", import.meta.url).pathname,
				...options,
				...builds,
			],
			{ cwd: dir },
		)
		return { exitCode: result.exitCode, stdout: result.stdout.toString() }
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

describe("bench-startup --limit", () => {
	test("refuses to run without enough rounds or a build to compare", () => {
		expect(runBench({ base: 0, head: 0 }, "--limit", "head", "--runs", "5").exitCode).toBe(2)
		expect(runBench({ base: 0, head: 0 }, "--limit", "other").exitCode).toBe(2)
		expect(runBench({ base: 0, head: 0 }, "--limit", "base").exitCode).toBe(2)
	})

	test("fails when a build never shows its first screen", () => {
		const result = runBench({ base: 0, head: "broken" }, "--limit", "head", "--runs", "6")
		expect(result.exitCode).not.toBe(0)
		expect(result.stdout).not.toContain("Within the limit")
	})

	test("fails a slower build only when asked to apply the limit", () => {
		const slower = { base: 0, head: 0.5 }
		// With 12 rounds, the interval leaves out the two lowest differences, so one or two stalled
		// launches of base can't hide the slowdown.
		const limited = runBench(slower, "--limit", "head", "--runs", "12")
		expect(limited.stdout).toContain("**Too slow**: the interval for head's first screen")
		expect(limited.exitCode).toBe(1)
		const faster = runBench({ base: 0.5, head: 0 }, "--limit", "head", "--runs", "6")
		expect(faster.stdout).toContain("Within the limit: the interval for head's first screen")
		expect(faster.exitCode).toBe(0)
		const reported = runBench(slower, "--runs", "6")
		expect(reported.stdout).not.toContain("limit")
		expect(reported.exitCode).toBe(0)
	})
})

describe("startup-timing.yml", () => {
	test("starts only by hand or from another workflow, with read access and no secrets", () => {
		const { on, permissions, jobs } = timing()
		expect(Object.keys(on).sort()).toEqual(["workflow_call", "workflow_dispatch"])
		expect(on.workflow_dispatch!.inputs!["compare-with"]).toMatchObject({
			type: "choice",
			options: ["merge-base", "last-release"],
			default: "merge-base",
		})
		// No default: a caller that forgets it fails instead of getting the comparison without a limit.
		expect(on.workflow_call).toEqual({
			inputs: { "compare-with": expect.objectContaining({ type: "string", required: true }) },
		})
		expect(permissions).toEqual({ contents: "read" })
		expect(Object.keys(jobs)).toEqual(["time"])
		expect(jobs.time!.permissions).toBeUndefined()
		const source = repoFile(".github/workflows/startup-timing.yml")
		expect(source).not.toMatch(/secrets\.|github\.token|GH_TOKEN/)
		// Restores caches, never saves one.
		expect(source).not.toMatch(/uses: actions\/cache(\/save)?@/)
		for (const step of jobs.time!.steps)
			if (step.uses?.startsWith("oven-sh/setup-bun@")) expect(step.with!["no-cache"]).toBe(true)
		expect(jobs.time!["continue-on-error"]).toBeUndefined()
		for (const step of jobs.time!.steps) expect(step["continue-on-error"]).toBeUndefined()
	})

	test("times every release target, on the runner that smokes it", () => {
		type Matrix = { strategy: { matrix: { include: { target: string; runner: string }[] } } }
		const timed = (timing().jobs.time as unknown as Matrix).strategy.matrix.include
		const smoked = (workflow("ci.yml").jobs["target-smoke"] as unknown as Matrix).strategy.matrix
			.include
		expect(timed.map((entry) => entry.target)).toEqual(releaseTargets.map((target) => target.id))
		expect(timed).toEqual(smoked)
	})

	test("keeps hand runs and ci.yml from cancelling a release's timing", () => {
		// A called workflow sees its caller's event, so only hand runs share a group per ref.
		expect(timing().concurrency).toEqual({
			group:
				"startup-timing-${{ github.event_name == 'workflow_dispatch' && " +
				"format('{0}-{1}', github.ref, inputs.compare-with) || github.run_id }}",
			"cancel-in-progress": true,
		})
	})

	test("builds the merge base or installs the last release, never both", () => {
		const steps = timing().jobs.time!.steps
		const only = (value: string) =>
			steps.filter((step) => step.if === `inputs.compare-with == '${value}'`)
		expect(only("merge-base").map((step) => step.name ?? step.uses!.split("@")[0])).toEqual([
			"Check out the merge base",
			"oven-sh/setup-bun",
			"Read base's pinned OpenTUI and Zig versions",
			"actions/cache/restore",
			"Build and install base",
		])
		expect(only("last-release").map((step) => step.name)).toEqual(["Install the last release"])
		expect(steps.filter((step) => step.if !== undefined)).toHaveLength(6)
	})

	// Runs the workflow's timing step with a stand-in for bun that logs its arguments.
	const runTimingStep = (compareWith: string, failing = "none") => {
		const dir = mkdtempSync(join(tmpdir(), "house-timing-step-"))
		try {
			const bin = join(dir, "bin")
			mkdirSync(bin)
			writeFileSync(
				join(bin, "bun"),
				'#!/bin/sh\necho "$*" >> "$CALLS"\necho table\ncase "$*" in *"$FAILING"*) exit 1 ;; esac\n',
			)
			chmodSync(join(bin, "bun"), 0o755)
			const calls = join(dir, "calls")
			const result = Bun.spawnSync(["bash", "-c", stepNamed("Time both versions").run!], {
				cwd: dir,
				env: {
					...process.env,
					PATH: `${bin}:${process.env.PATH}`,
					CALLS: calls,
					FAILING: failing,
					COMPARE_WITH: compareWith,
					TARGET: "linux-x64",
					// A file bash would read first could put the real bun back at the front of PATH.
					BASH_ENV: "",
					RUNNER_TEMP: "/tmp/runner",
					GITHUB_STEP_SUMMARY: join(dir, "summary.md"),
				},
			})
			return {
				exitCode: result.exitCode,
				calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [],
			}
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	}

	test("applies the limit to both installs, only against the last release", () => {
		const call = (limit: string, path: string) =>
			`run head/apps/house/dev/bench-startup.ts --runs 42${limit} base=/tmp/runner/base/${path} ` +
			`base-again=/tmp/runner/base/${path} head=/tmp/runner/head/${path}`
		expect(runTimingStep("last-release")).toEqual({
			exitCode: 0,
			calls: [call(" --limit head", "house"), call(" --limit head", "npm/bin/house")],
		})
		expect(runTimingStep("merge-base")).toEqual({
			exitCode: 0,
			calls: [call("", "house"), call("", "npm/bin/house")],
		})
	})

	test("fails when either timing fails, after running both", () => {
		for (const failing of ["head/house", "head/npm/bin/house"]) {
			const result = runTimingStep("last-release", failing)
			expect([failing, result.exitCode, result.calls.length]).toEqual([failing, 1, 2])
		}
	})

	test("refuses an unknown comparison", () => {
		const check = stepNamed("Check the comparison")
		const run = (value: string) =>
			Bun.spawnSync(["bash", "-c", check.run!], { env: { ...process.env, COMPARE_WITH: value } })
				.exitCode
		expect(["merge-base", "last-release", "", "previous"].map(run)).toEqual([0, 0, 1, 1])
		expect(timing().jobs.time!.steps[0]).toEqual(check)
	})
})

// A stand-in for npm: lists $LATEST as the newest version, and installs a house that reports
// $INSTALLED, with a platform package unless $PLATFORM is empty.
const fakeNpm = `#!/bin/sh
echo "$*" >> "$CALLS"
case "$1" in
view) [ -n "$LATEST" ] || { echo "npm error code E404" >&2; exit 1; }; echo "$LATEST" ;;
install)
  for arg; do prefix="$arg"; done
  mkdir -p "$prefix/bin"
  printf '#!/bin/sh\\necho %s\\n' "$INSTALLED" > "$prefix/bin/house"
  chmod 755 "$prefix/bin/house"
  [ -n "$PLATFORM" ] || exit 0
  native="$prefix/lib/node_modules/@carlesandres/house/node_modules/@carlesandres/house-$PLATFORM/bin"
  mkdir -p "$native"
  cp "$prefix/bin/house" "$native/house"
  ;;
esac
`

const installRelease = (env: Record<string, string> = {}) => {
	const dir = mkdtempSync(join(tmpdir(), "house-install-release-"))
	try {
		mkdirSync(join(dir, "bin"))
		writeFileSync(join(dir, "bin/npm"), fakeNpm)
		chmodSync(join(dir, "bin/npm"), 0o755)
		const out = join(dir, "out")
		const calls = join(dir, "calls")
		const result = Bun.spawnSync(
			["sh", new URL("../dev/ci-install-release.sh", import.meta.url).pathname, "linux-x64", out],
			{
				env: {
					...process.env,
					PATH: `${join(dir, "bin")}:${process.env.PATH}`,
					CALLS: calls,
					LATEST: "1.2.2",
					INSTALLED: "1.2.2",
					PLATFORM: "linux-x64",
					...env,
				},
			},
		)
		return {
			exitCode: result.exitCode,
			stdout: result.stdout.toString(),
			standalone: existsSync(join(out, "house")),
			calls: readFileSync(calls, "utf8").trim().replaceAll(out, "<out>").split("\n"),
		}
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

describe("ci-install-release.sh", () => {
	test("installs the version npm gives users, without running package scripts", () => {
		expect(installRelease()).toEqual({
			exitCode: 0,
			stdout: "1.2.2\n",
			standalone: true,
			calls: [
				"view @carlesandres/house version",
				"install -g --ignore-scripts @carlesandres/house@1.2.2 --prefix <out>/npm",
			],
		})
	})

	test("fails without a usable last release", () => {
		const cases: Record<string, Record<string, string>> = {
			"nothing published": { LATEST: "" },
			"not a stable version": { LATEST: "1.2.2-beta.1" },
			"more than a version": { LATEST: "1.2.2\nx=1.2.2" },
			"no platform package": { PLATFORM: "" },
			"platform package of another target": { PLATFORM: "linux-arm64" },
			"another version installed": { INSTALLED: "1.2.1" },
		}
		for (const [name, env] of Object.entries(cases)) {
			const { exitCode, stdout } = installRelease(env)
			expect({ name, failed: exitCode !== 0, stdout }).toEqual({ name, failed: true, stdout: "" })
		}
	})
})
