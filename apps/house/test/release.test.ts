import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { generateStandaloneHost } from "../dev/standalone-host.ts"
import { releaseTargets } from "../dev/release-targets.ts"

const repoFile = (path: string) =>
	readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8")

type WorkflowStep = {
	name?: string
	if?: string
	uses?: string
	run?: string
	with?: Record<string, string>
}
type WorkflowJob = {
	name?: string
	if?: string
	permissions?: Record<string, string>
	env?: Record<string, string>
	steps: WorkflowStep[]
}

const publishJobs = () =>
	(
		Bun.YAML.parse(repoFile(".github/workflows/publish.yml")) as {
			permissions: Record<string, string>
			jobs: Record<string, WorkflowJob>
		}
	).jobs

const stepNamed = (job: WorkflowJob, name: string) => {
	const step = job.steps.find((candidate) => candidate.name === name)
	if (!step) throw new Error(`no step named ${name}`)
	return step
}

const sha256 = (data: string) => createHash("sha256").update(data).digest("hex")

// The publish job runs the manifest step on GNU coreutils. Elsewhere (macOS), stand in shasum.
const coreutilsPath = (dir: string) => {
	const native = Bun.which("sha256sum")
	if (native && Bun.spawnSync([native, "--version"]).stdout.toString().includes("GNU")) {
		return process.env.PATH!
	}
	const bin = join(dir, "bin")
	mkdirSync(bin)
	writeFileSync(join(bin, "sha256sum"), '#!/bin/sh\nexec shasum -a 256 "$@"\n')
	chmodSync(join(bin, "sha256sum"), 0o755)
	return `${bin}:${process.env.PATH}`
}

const runManifestStep = (arrange: (release: string) => void = () => {}) => {
	const run = stepNamed(publishJobs().publish!, "Build checksum manifest").run!
	const dir = mkdtempSync(join(tmpdir(), "house-release-manifest-"))
	try {
		for (const { id } of releaseTargets) {
			const artifact = join(dir, "release", `release-tarball-${id}`)
			mkdirSync(artifact, { recursive: true })
			writeFileSync(join(artifact, `house-${id}.tar.gz`), `archive ${id}`)
			writeFileSync(
				join(artifact, "checksums.txt"),
				`${sha256(`archive ${id}`)}  house-${id}.tar.gz\n`,
			)
		}
		arrange(join(dir, "release"))
		const result = Bun.spawnSync(["bash", "-c", run], {
			cwd: dir,
			env: { ...process.env, PATH: coreutilsPath(dir) },
		})
		const manifest = join(dir, "release-assets", "SHA256SUMS")
		return {
			exitCode: result.exitCode,
			stderr: result.stderr.toString(),
			manifest: existsSync(manifest) ? readFileSync(manifest, "utf8") : undefined,
			assets: existsSync(join(dir, "release-assets"))
				? readdirSync(join(dir, "release-assets")).sort()
				: [],
		}
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

// A stand-in for the npm registry, so the publish steps run for real without publishing. Per
// package (key: the spec with / and @ swapped for _), files in the state dir set what it does:
// `<key>.visible-from` holds the npm view call from which npm lists the version (absent: never),
// `<key>.no-tarball` makes its tarball fail to download, and `<key>.publish` holds `republish`
// (npm rejects it as already published), `fail` (any other publish error) or `fail-noisy` (another
// error, after packing a file whose name quotes the rejection).
const fakeNpm = `#!/bin/sh
key() { printf '%s' "$1" | tr '/@' '__'; }
cmd="$1"; shift
case "$cmd" in
view)
  for arg; do case "$arg" in @carlesandres/*) spec="$arg";; esac; field="$arg"; done
  k="$(key "$spec")"
  n=$(( $(cat "$FAKE_NPM/$k.views" 2>/dev/null || echo 0) + 1 ))
  echo "$n" > "$FAKE_NPM/$k.views"
  if [ ! -f "$FAKE_NPM/$k.visible-from" ] || [ "$n" -lt "$(cat "$FAKE_NPM/$k.visible-from")" ]; then
    echo "npm error code E404" >&2
    exit 1
  fi
  case "$field" in
  version) echo "\${spec##*@}" ;;
  dist.tarball) echo "https://registry.invalid/$k.tgz" ;;
  esac
  ;;
publish)
  for arg; do dir="$arg"; done
  target="\${dir##*/npm-binary-}"
  case "$dir" in */npm-main) name=@carlesandres/house ;; *) name="@carlesandres/house-$target" ;; esac
  echo "$name" >> "$FAKE_NPM/published"
  case "$(cat "$FAKE_NPM/$(key "$name@1.2.3").publish" 2>/dev/null)" in
  republish)
    echo "npm error code E403" >&2
    echo "npm error 403 403 Forbidden - PUT https://registry.npmjs.org/$name - You cannot publish over the previously published versions: 1.2.3." >&2
    exit 1 ;;
  fail-noisy)
    echo "npm notice 1.0kB cannot publish over the previously published versions.md"
    echo "npm error code E404" >&2
    echo "npm error 404 Not Found - PUT https://registry.npmjs.org/$name - Not found" >&2
    exit 1 ;;
  fail)
    echo "npm error code E404" >&2
    echo "npm error 404 Not Found - PUT https://registry.npmjs.org/$name - Not found" >&2
    exit 1 ;;
  esac
  echo "+ $name"
  ;;
*) exit 2 ;;
esac
`

const fakeCurl = `#!/bin/sh
for arg; do url="$arg"; done
k="\${url##*/}"
[ -f "$FAKE_NPM/\${k%.tgz}.no-tarball" ] && exit 22
exit 0
`

const platformPackages = releaseTargets.map(({ id }) => `@carlesandres/house-${id}`)
const npmKey = (name: string) => `${name}@1.2.3`.replace(/[/@]/g, "_")

const runPublishStep = (
	name: string,
	arrange: (state: string) => void,
	env: Record<string, string> = {},
) => {
	const run = stepNamed(publishJobs().publish!, name).run!
	const dir = mkdtempSync(join(tmpdir(), "house-release-publish-"))
	try {
		const state = join(dir, "state")
		const bin = join(dir, "bin")
		mkdirSync(state)
		mkdirSync(bin)
		writeFileSync(join(bin, "npm"), fakeNpm)
		writeFileSync(join(bin, "curl"), fakeCurl)
		chmodSync(join(bin, "npm"), 0o755)
		chmodSync(join(bin, "curl"), 0o755)
		const manifest = (pkg: string) => JSON.stringify({ name: pkg, version: "1.2.3" })
		mkdirSync(join(dir, "artifacts", "npm-main"), { recursive: true })
		writeFileSync(
			join(dir, "artifacts", "npm-main", "package.json"),
			manifest("@carlesandres/house"),
		)
		for (const { id } of releaseTargets) {
			const pkg = join(dir, "artifacts", `npm-binary-${id}`)
			mkdirSync(pkg)
			writeFileSync(join(pkg, "package.json"), manifest(`@carlesandres/house-${id}`))
		}
		arrange(state)
		const { npm_config_dry_run: _, ...inherited } = process.env
		const result = Bun.spawnSync(["bash", "-c", run], {
			cwd: dir,
			env: {
				...inherited,
				PATH: `${bin}:${process.env.PATH}`,
				FAKE_NPM: state,
				// sleep only moves bash's clock forward, so a 45-minute wait runs instantly.
				"BASH_FUNC_sleep%%": "() { SECONDS=$((SECONDS + $1)); }",
				...env,
			},
		})
		const published = join(state, "published")
		const viewCounts = Object.fromEntries(
			[...platformPackages, "@carlesandres/house"].map((pkg) => {
				const file = join(state, `${npmKey(pkg)}.views`)
				return [pkg, existsSync(file) ? Number(readFileSync(file, "utf8")) : 0]
			}),
		)
		const views = (pkg: string) => viewCounts[pkg]
		return {
			exitCode: result.exitCode,
			stdout: result.stdout.toString(),
			stderr: result.stderr.toString(),
			published: existsSync(published) ? readFileSync(published, "utf8").trim().split("\n") : [],
			views,
		}
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

const visibleFrom = (state: string, pkg: string, call: number) =>
	writeFileSync(join(state, `${npmKey(pkg)}.visible-from`), String(call))

const releaseJobs = () =>
	(
		Bun.YAML.parse(repoFile(".github/workflows/release.yml")) as {
			jobs: Record<string, WorkflowJob>
		}
	).jobs

type CiJob = WorkflowJob & {
	needs?: string | string[]
	outputs?: Record<string, string>
	uses?: string
	with?: Record<string, string>
	secrets?: unknown
	strategy?: { matrix: { "node-version"?: (string | number)[]; include?: { target: string }[] } }
}

const ciJobs = () =>
	(Bun.YAML.parse(repoFile(".github/workflows/ci.yml")) as { jobs: Record<string, CiJob> }).jobs

// The required checks in main's ruleset.
const requiredChecks = [
	"check",
	"npm-install-smoke (22.0.0)",
	"npm-install-smoke (26)",
	"smoke darwin-arm64",
	"smoke darwin-x64",
	"smoke linux-arm64",
	"smoke linux-x64",
]
const requiredJobs = ["check", "npm-install-smoke", "target-smoke"]

// True in every run except the version pull request's and a docs-only pull request's.
const fullRun =
	"needs.version-pr-scope.result == 'skipped' && needs.changes.outputs.code != 'false'"

const oneLine = (expression?: string) => expression?.replace(/\s+/g, " ").trim()

// ci.yml's condition for the push of a merged version pull request.
const versionCommit =
	"github.event_name == 'push' && " +
	"startsWith(github.event.head_commit.message, 'chore: version packages')"

// A stand-in for gh: `gh api <path> --jq <filter>` runs jq on the file in $FAKE_GH named after the
// path with every / ? & = as _ (absent: a 404). A file of that name ending in .error makes the call
// fail with its text instead. Every other call is logged to $FAKE_GH/calls.
const fakeGh = `#!/bin/sh
if [ "$1" = api ] && [ "$3" = --jq ]; then
  file="$FAKE_GH/$(printf '%s' "$2" | tr '/?&=' '____').json"
  [ ! -f "$file.error" ] || { cat "$file.error" >&2; exit 1; }
  [ -f "$file" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
  exec jq -r "$4" "$file"
fi
echo "$*" >> "$FAKE_GH/calls"
`

const writeFakeGh = (dir: string) => {
	const state = join(dir, "gh")
	const bin = join(dir, "bin")
	for (const path of [state, bin]) mkdirSync(path)
	writeFileSync(join(bin, "gh"), fakeGh)
	chmodSync(join(bin, "gh"), 0o755)
	const calls = join(state, "calls")
	return {
		state,
		env: { PATH: `${bin}:${process.env.PATH}`, FAKE_GH: state },
		calls: () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []),
	}
}

const oldChangelog = "# @carlesandres/house\n\n## 1.2.2\n\n- Old.\n"
const newChangelog = "# @carlesandres/house\n\n## 1.2.3\n\n- New.\n\n## 1.2.2\n\n- Old.\n"

// A repo whose main has 1.2.2 tagged and one pending changeset.
const createReleaseRepo = (repo: string) => {
	mkdirSync(repo)
	const git = (...args: string[]) => {
		const result = Bun.spawnSync(["git", ...args], {
			cwd: repo,
			env: {
				...process.env,
				GIT_AUTHOR_NAME: "t",
				GIT_AUTHOR_EMAIL: "t@example.com",
				GIT_COMMITTER_NAME: "t",
				GIT_COMMITTER_EMAIL: "t@example.com",
			},
		})
		if (result.exitCode !== 0) throw new Error(result.stderr.toString())
		return result.stdout.toString().trim()
	}
	const write = (path: string, content: string) => {
		mkdirSync(join(repo, path, ".."), { recursive: true })
		writeFileSync(join(repo, path), content)
	}
	const setVersion = (version: string, changelog: string) => {
		write(
			"apps/house/package.json",
			`{\n\t"name": "@carlesandres/house",\n\t"version": "${version}",\n\t"private": true\n}\n`,
		)
		write("apps/house/CHANGELOG.md", changelog)
	}
	const commitAll = (message: string) => {
		git("add", "-A")
		git("commit", "-q", "--no-verify", "-m", message)
		return git("rev-parse", "HEAD")
	}
	git("init", "-q", "-b", "main")
	setVersion("1.2.2", oldChangelog)
	write(".changeset/README.md", "# Changesets\n")
	write(".changeset/new-thing.md", "New.\n")
	commitAll("chore: version packages (#5)")
	git("tag", "v1.2.2")
	return { git, write, setVersion, commitAll }
}

type CiRun = {
	status: string
	conclusion: string | null
	jobs: { name: string; conclusion: string | null }[]
}

const passedRun: CiRun = {
	status: "completed",
	conclusion: "success",
	jobs: [
		{ name: "check", conclusion: "success" },
		{ name: "publish-dry-run", conclusion: "success" },
	],
}

// Runs release.yml's release step on a main whose version commit sets 1.2.3. `ci` is ci.yml's run
// for that commit (undefined: none), `laterMerge` adds another commit on top of it, and `listed`
// overrides what GitHub lists for the run.
const runReleaseStep = (
	ci: CiRun | undefined,
	{
		laterMerge = false,
		subject = "chore: version packages (#7)",
		listed = {},
	}: { laterMerge?: boolean; subject?: string; listed?: Record<string, unknown> | undefined } = {},
) => {
	const run = stepNamed(releaseJobs().release!, "Release a new package version").run!
	const dir = mkdtempSync(join(tmpdir(), "house-release-tag-"))
	try {
		const repo = join(dir, "repo")
		const { write, setVersion, commitAll } = createReleaseRepo(repo)
		setVersion("1.2.3", newChangelog)
		const target = commitAll(subject)
		if (laterMerge) {
			write("apps/house/src/later.ts", "export const later = true\n")
			commitAll("fix: merged after the version commit (#8)")
		}
		const gh = writeFakeGh(dir)
		const api = (path: string, body: unknown) =>
			writeFileSync(
				join(gh.state, `repos/carlesandres/house/actions/${path}.json`.replace(/[/?&=]/g, "_")),
				JSON.stringify(body),
			)
		const entry = { id: 42, head_sha: target, event: "push", head_branch: "main", ...listed }
		api(`workflows/ci.yml/runs?event=push&branch=main&head_sha=${target}`, {
			workflow_runs: ci ? [entry] : [],
		})
		if (ci) {
			api("runs/42", { status: ci.status, conclusion: ci.conclusion })
			api("runs/42/jobs?filter=all&per_page=100", {
				jobs: ci.jobs.map((job, index) => ({ id: index + 1, ...job })),
			})
		}
		const result = Bun.spawnSync(["bash", "-c", run], {
			cwd: repo,
			env: {
				...process.env,
				...gh.env,
				GITHUB_REPOSITORY: "carlesandres/house",
				GITHUB_RUN_ATTEMPT: "1",
				GITHUB_SERVER_URL: "https://github.com",
				GITHUB_STEP_SUMMARY: join(dir, "summary.md"),
				RUNNER_TEMP: dir,
			},
		})
		return {
			exitCode: result.exitCode,
			stdout: result.stdout.toString(),
			stderr: result.stderr.toString(),
			calls: gh.calls(),
			target,
			released: [
				`release create v1.2.3 --target ${target} --title v1.2.3 --notes-file ${join(dir, "release-notes.md")}`,
				"workflow run publish.yml --ref v1.2.3",
			],
		}
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

const mainGuard = "Verify main's version was released"

// Runs publish.yml's check of a dispatch from main, where 1.2.3 is tagged, released and followed by
// another merge. `change` then breaks one of those.
const runMainGuard = (
	change: (
		fixture: ReturnType<typeof createReleaseRepo> & {
			dir: string
			target: string
			releaseFile: string
		},
	) => void = () => {},
) => {
	const dir = mkdtempSync(join(tmpdir(), "house-publish-main-"))
	try {
		const repo = join(dir, "repo")
		const tools = createReleaseRepo(repo)
		tools.setVersion("1.2.3", newChangelog)
		const target = tools.commitAll("chore: version packages (#7)")
		tools.git("tag", "v1.2.3")
		tools.write(".github/workflows/publish.yml", "name: fixed\n")
		tools.commitAll("ci: fix publish.yml (#8)")
		const gh = writeFakeGh(dir)
		const releaseFile = join(gh.state, "repos_carlesandres_house_releases_tags_v1.2.3.json")
		writeFileSync(releaseFile, JSON.stringify({ tag_name: "v1.2.3", draft: false }))
		change({ ...tools, dir, target, releaseFile })
		const run = stepNamed(publishJobs().verify!, mainGuard).run!
		const result = Bun.spawnSync(["bash", "-c", run], {
			cwd: repo,
			env: { ...process.env, ...gh.env, GITHUB_REPOSITORY: "carlesandres/house" },
		})
		return {
			exitCode: result.exitCode,
			stdout: result.stdout.toString(),
			stderr: result.stderr.toString(),
			target,
		}
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

// Runs the version pull request's scope check on a commit made by `change` on top of main.
const runScopeCheck = (change: (repo: ReturnType<typeof createReleaseRepo>) => void) => {
	const dir = mkdtempSync(join(tmpdir(), "house-version-pr-scope-"))
	try {
		const repo = join(dir, "repo")
		const tools = createReleaseRepo(repo)
		tools.git("update-ref", "refs/remotes/origin/main", "HEAD")
		tools.git("rm", "-q", ".changeset/new-thing.md")
		tools.setVersion("1.2.3", newChangelog)
		change(tools)
		tools.commitAll("chore: version packages")
		const run = stepNamed(
			ciJobs()["version-pr-scope"]!,
			"Limit the version pull request to release files",
		).run!
		const result = Bun.spawnSync(["bash", "-c", run], { cwd: repo })
		return { exitCode: result.exitCode, stdout: result.stdout.toString() }
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

// Runs ci.yml's changes step on a pull request's merge commit, made by `change` on top of a base
// with a few files. Returns the step's exit code and what it wrote to $GITHUB_OUTPUT.
const runChangesStep = (change: (git: (...args: string[]) => void, repo: string) => void) => {
	const dir = mkdtempSync(join(tmpdir(), "house-ci-changes-"))
	try {
		const repo = join(dir, "repo")
		const output = join(dir, "output")
		mkdirSync(join(repo, "apps/house/src"), { recursive: true })
		mkdirSync(join(repo, "docs"))
		for (const path of ["DESIGN.md", "README.md", "docs/a.md", "apps/house/src/a.ts"])
			writeFileSync(join(repo, path), `${path}\n`)
		const git = (...args: string[]) => {
			const result = Bun.spawnSync(
				["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
				{ cwd: repo },
			)
			if (result.exitCode !== 0) throw new Error(result.stderr.toString())
		}
		git("init", "-q")
		git("add", "--all")
		git("commit", "-q", "--no-verify", "-m", "base")
		change(git, repo)
		git("add", "--all")
		git("commit", "-q", "--no-verify", "--allow-empty", "-m", "change")
		writeFileSync(output, "")
		const step = stepNamed(ciJobs().changes!, "Look for changes outside the docs")
		const result = Bun.spawnSync(["bash", "-c", step.run!], {
			cwd: repo,
			env: { ...process.env, GITHUB_OUTPUT: output },
		})
		return { exitCode: result.exitCode, output: readFileSync(output, "utf8") }
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

// Runs release-status's step for a run whose jobs ended with `conclusions` (null: no conclusion yet).
const runStatusStep = (conclusions: Record<string, string | null>) => {
	const job = ciJobs()["release-status"]!
	const dir = mkdtempSync(join(tmpdir(), "house-version-pr-status-"))
	try {
		const gh = writeFakeGh(dir)
		writeFileSync(
			join(
				gh.state,
				"repos_carlesandres_house_actions_runs_42_jobs_filter_latest_per_page_100.json",
			),
			JSON.stringify({
				jobs: Object.entries(conclusions).map(([name, conclusion], index) => ({
					name,
					conclusion,
					html_url: `https://github.com/job/${index}`,
				})),
			}),
		)
		const step = stepNamed(job, "Copy each required check's result to a commit status")
		const result = Bun.spawnSync(["bash", "-c", step.run!], {
			cwd: dir,
			env: {
				...process.env,
				...gh.env,
				...job.env,
				GITHUB_REPOSITORY: "carlesandres/house",
				GITHUB_RUN_ID: "42",
				GITHUB_SHA: "a".repeat(40),
			},
		})
		return { exitCode: result.exitCode, stdout: result.stdout.toString(), calls: gh.calls() }
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

type ChangelogFunctions = {
	getReleaseLine: (changeset: { summary: string }) => Promise<string>
	getDependencyReleaseLine: () => Promise<string>
}

describe("release", () => {
	test("maps every release target to its exact Parcel native package", () => {
		expect(releaseTargets.map((target) => target.parcelNativePackage)).toEqual([
			"@parcel/watcher-darwin-arm64",
			"@parcel/watcher-darwin-x64",
			"@parcel/watcher-linux-arm64-glibc",
			"@parcel/watcher-linux-x64-glibc",
		])
	})

	test("generates a Parcel host that loads the watcher under the lock, before importing House", () => {
		const source = generateStandaloneHost(releaseTargets[0]!)
		const lock = source.indexOf("lockNativeLibraries()")
		const binding = source.indexOf('await import("@parcel/watcher-darwin-arm64").finally(unlock)')
		expect(source).toContain('import { createWrapper } from "@parcel/watcher/wrapper"')
		expect(lock).toBeGreaterThan(-1)
		expect(binding).toBeGreaterThan(lock)
		expect(source.indexOf("createWrapper(binding.default)")).toBeGreaterThan(binding)
		expect(source.indexOf("createWrapper(binding.default)")).toBeLessThan(
			source.indexOf('await import("../../../src/standalone.ts")'),
		)
		expect(source).toContain("__house_file_navigator_watcher_factory__")
	})

	test("pins CI and publish jobs to the approved Bun runtime", () => {
		const ci = repoFile(".github/workflows/ci.yml")
		const publish = repoFile(".github/workflows/publish.yml")
		const release = repoFile(".github/workflows/release.yml")
		expect(repoFile(".bun-version").trim()).toBe("1.4.5")
		expect(ci.match(/bun-version-file: \.bun-version/g)).toHaveLength(3)
		expect(publish.match(/bun-version-file: \.bun-version/g)).toHaveLength(3)
		expect(release).not.toContain("oven-sh/setup-bun@")
		expect(`${ci}\n${publish}\n${release}`).not.toMatch(/bun-version:|bun install/)
	})

	test("installs CI and publish dependencies from the frozen pnpm lockfile", () => {
		for (const name of ["ci.yml", "publish.yml"]) {
			const workflow = repoFile(`.github/workflows/${name}`)
			const setups = workflow.match(/oven-sh\/setup-bun@/g)?.length ?? 0
			expect(workflow.match(/pnpm\/action-setup@/g)).toHaveLength(setups)
			expect(workflow.match(/- run: pnpm install --frozen-lockfile$/gm)).toHaveLength(setups)
		}
		const release = repoFile(".github/workflows/release.yml")
		expect(release.match(/pnpm\/action-setup@/g)).toHaveLength(1)
		expect(release).toContain("run: pnpm install --frozen-lockfile --ignore-scripts\n")
	})

	test("keeps the pnpm lockfile readable by GitHub's dependency graph", () => {
		const lockfile = repoFile("pnpm-lock.yaml")
		expect(lockfile).not.toMatch(/^---$/m)
		expect(lockfile).not.toContain("packageManagerDependencies")
	})

	test("releases from main through a Changesets version pull request", () => {
		const release = repoFile(".github/workflows/release.yml")
		expect(release).toContain("push:\n    branches: [main]")
		expect(release).toContain(
			"uses: changesets/action/version@ae32849d5ba541f9ae29e40e22a623bc13562f51 # v2.1.2",
		)
		expect(release).not.toContain("id-token")
		expect(release).toContain('--notes-file "${notes}"')
		expect(release).toContain('gh workflow run publish.yml --ref "${tag}"')
	})

	test("keeps the job token out of every checkout's git config", () => {
		for (const workflow of ["ci.yml", "publish.yml", "release.yml", "startup-timing.yml"]) {
			const steps = repoFile(`.github/workflows/${workflow}`).split(/\n(?= +- )/)
			const checkouts = steps.filter((step) => step.includes("uses: actions/checkout@"))
			expect(checkouts.length).toBeGreaterThan(0)
			for (const checkout of checkouts) expect(checkout).toContain("persist-credentials: false")
		}
	})

	test("sets a timeout on every job of every workflow", () => {
		for (const workflow of ["ci.yml", "publish.yml", "release.yml", "startup-timing.yml"]) {
			const { jobs } = Bun.YAML.parse(repoFile(`.github/workflows/${workflow}`)) as {
				jobs: Record<string, { "timeout-minutes"?: unknown; uses?: string }>
			}
			expect(Object.keys(jobs).length).toBeGreaterThan(0)
			for (const [id, job] of Object.entries(jobs)) {
				// GitHub allows no timeout on a job that calls a workflow. That workflow's jobs, checked
				// here too, set their own.
				if (job.uses === "./.github/workflows/startup-timing.yml") continue
				const minutes = job["timeout-minutes"]
				expect([`${workflow} ${id}`, typeof minutes]).toEqual([`${workflow} ${id}`, "number"])
				expect(minutes as number).toBeGreaterThan(0)
				expect(minutes as number).toBeLessThanOrEqual(70)
			}
		}
	})

	test("keeps installed dependencies away from the token that can dispatch publishing", () => {
		const release = repoFile(".github/workflows/release.yml")
		const jobs = release
			.slice(release.indexOf("\njobs:\n"))
			.split(/^ {2}(?=[a-z-]+:\n)/m)
			.slice(1)
		expect(jobs.map((job) => job.slice(0, job.indexOf(":")))).toEqual([
			"release",
			"version",
			"start-ci",
		])
		const [releaseJob, versionJob, startJob] = jobs as [string, string, string]
		expect(versionJob).not.toContain("actions: write")
		expect(versionJob).toContain("pnpm install --frozen-lockfile --ignore-scripts")
		expect(versionJob).toContain("changesets/action/version@")
		expect(releaseJob).toContain("actions: write")
		expect(startJob).toContain("gh workflow run ci.yml")
		expect(startJob).toContain("--ref changeset-release/main")
		for (const job of [releaseJob, startJob]) {
			expect(job).not.toMatch(/pnpm|npx|node_modules|setup-node|changesets\/action|actions\/cache/)
		}
	})

	test("publishes to npm from a job that runs no repo or dependency code", () => {
		const publish = repoFile(".github/workflows/publish.yml")
		const jobsAt = publish.indexOf("\njobs:\n")
		expect(publish.slice(0, jobsAt)).not.toContain("id-token")
		const jobs = publish
			.slice(jobsAt)
			.split(/^ {2}(?=[a-z-]+:\n)/m)
			.slice(1)
		const names = jobs.map((job) => job.slice(0, job.indexOf(":")))
		expect(names).toEqual([
			"verify",
			"opentui-native",
			"build-binary",
			"publish",
			"verify-published",
		])
		const tokenJobs = jobs.filter((job) => job.includes("id-token: write"))
		expect(tokenJobs.map((job) => job.slice(0, job.indexOf(":")))).toEqual(["publish"])
		const attestJobs = jobs.filter((job) => job.includes("attestations: write"))
		expect(attestJobs.map((job) => job.slice(0, job.indexOf(":")))).toEqual(["publish"])
		const publishJob = tokenJobs[0]!
		expect(publishJob).toContain("needs: [verify, build-binary]")
		expect(publishJob).not.toMatch(
			/actions\/checkout|setup-bun|pnpm|\bbunx?\b|node_modules|npx|\bnpm (ci|install|i|run|exec)\b|\bnode (?!-p)/,
		)
		expect(publishJob).toContain('contents/apps/house/package.json?ref=${GITHUB_SHA}"')
		// npm reads a path with one slash and no ./ (artifacts/npm-main) as a GitHub owner/repo.
		expect(publishJob.match(/npm publish.*/g)).toEqual([
			'npm publish --ignore-scripts "./${package_dir}" 2>&1 | tee "${log}"; then',
			'npm publish --ignore-scripts ./artifacts/npm-main 2>&1 | tee "${log}"; then',
		])
		const verifyJob = jobs[0]!
		expect(verifyJob).toContain("name: npm-main\n          path: apps/house/dist/npm/main/")
		expect(verifyJob.indexOf("run: bun run npm:pack")).toBeLessThan(
			verifyJob.indexOf("name: npm-main"),
		)
	})

	test("restores no cache in publish.yml or release.yml, Bun's included", () => {
		// Any job on main can save a cache that a tag run restores, and the contents aren't checked.
		const release = (
			Bun.YAML.parse(repoFile(".github/workflows/release.yml")) as {
				jobs: Record<string, WorkflowJob>
			}
		).jobs
		const setups: string[] = []
		for (const [id, job] of [...Object.entries(publishJobs()), ...Object.entries(release)]) {
			for (const step of job.steps) {
				const uses = step.uses ?? ""
				expect([id, uses.startsWith("actions/cache")]).toEqual([id, false])
				expect([id, uses, step.with?.cache]).toEqual([id, uses, undefined])
				if (uses.startsWith("oven-sh/setup-bun@")) {
					setups.push(id)
					// YAML reads `true` as a boolean, whatever WorkflowStep says.
					expect([id, step.with?.["no-cache"] as unknown]).toEqual([id, true])
				}
			}
		}
		expect(setups).toEqual(["verify", "build-binary", "verify-published"])
		// The parser keeps the last of two equal keys; GitHub refuses the file.
		expect(repoFile(".github/workflows/publish.yml").match(/no-cache:/g)).toHaveLength(3)
		// setup-node caches by itself when package.json's devEngines.packageManager or packageManager
		// names npm.
		const manifest = JSON.parse(repoFile("package.json"))
		expect(manifest.packageManager).toStartWith("pnpm@")
		expect(manifest.devEngines?.packageManager).toBeUndefined()
	})

	test("dry-runs publish.yml's exact npm publish steps on the version commit without a publish token", () => {
		type Job = WorkflowJob & {
			if?: string
			needs?: string[]
			environment?: unknown
			env?: Record<string, string>
		}
		const ci = Bun.YAML.parse(repoFile(".github/workflows/ci.yml")) as {
			permissions: Record<string, string>
			jobs: Record<string, Job>
		}
		const publish = publishJobs().publish!
		const dryRun = ci.jobs["publish-dry-run"]!
		expect(ci.permissions).toEqual({ contents: "read" })
		expect(dryRun.permissions).toEqual({ contents: "read" })
		expect(dryRun.environment).toBeUndefined()
		expect(dryRun.env).toEqual({ npm_config_dry_run: "true" })
		expect(dryRun.needs).toEqual(["check", "target-smoke", "startup-timing"])

		const publishSteps = [
			"Restore binary permissions",
			"Publish npm binary packages",
			"Wait for npm to serve the platform packages",
			"Publish main npm package",
		]
		for (const name of publishSteps) {
			expect([name, stepNamed(dryRun, name)]).toEqual([name, stepNamed(publish, name)])
		}
		for (const job of [dryRun, publish]) {
			const order = job.steps
				.map((step) => step.name)
				.filter((name) => publishSteps.includes(name ?? ""))
			expect(order).toEqual(publishSteps)
		}
		const setupNode = (job: WorkflowJob) =>
			job.steps.find((step) => step.uses?.startsWith("actions/setup-node@"))
		expect(setupNode(dryRun)).toEqual(setupNode(publish))
		expect(stepNamed(dryRun, "Download npm packages")).toEqual(
			stepNamed(publish, "Download npm packages"),
		)
		const names = dryRun.steps.map((step) => step.name)
		expect(names.indexOf("Require an unpublished version")).toBeLessThan(
			names.indexOf("Publish npm binary packages"),
		)

		expect(oneLine(dryRun.if)).toBe(
			`\${{ !cancelled() && ${versionCommit} && ` +
				"needs.check.result == 'success' && needs.target-smoke.result == 'success' && " +
				"needs.startup-timing.result == 'success' }}",
		)
		const upload = (job: Job, name: string) =>
			stepNamed(job, name) as WorkflowStep & { if?: string }
		for (const [job, publishJob, name] of [
			[ci.jobs.check!, publishJobs().verify!, "Upload main npm package"],
			[ci.jobs["target-smoke"]!, publishJobs()["build-binary"]!, "Upload npm binary package"],
		] as const) {
			expect(upload(job, name).with).toEqual(upload(publishJob, name).with)
			expect(upload(job, name).if).toBe("env.VERSION_COMMIT == 'true'")
		}
	})

	test("times startup against the last release, only on the version commit", () => {
		const jobs = ciJobs()
		const { if: condition, ...job } = jobs["startup-timing"]!
		expect(oneLine(condition)).toBe(versionCommit)
		// Nothing else: no secrets, no continue-on-error, and no needs that could skip it.
		expect(job as unknown).toEqual({
			uses: "./.github/workflows/startup-timing.yml",
			permissions: { contents: "read" },
			with: { "compare-with": "last-release" },
		})
		for (const [id, other] of Object.entries(jobs))
			if (id !== "startup-timing") expect([id, other.uses]).toEqual([id, undefined])
	})

	test("names only the published package in changesets", () => {
		const dir = new URL("../../../.changeset/", import.meta.url)
		const files = readdirSync(dir).filter((name) => name.endsWith(".md") && name !== "README.md")
		for (const name of files) {
			const frontmatter = readFileSync(new URL(name, dir), "utf8").split("---")[1] ?? ""
			const packages = [...frontmatter.matchAll(/^\s*["']?([^"':]+)["']?\s*:/gm)].map(
				(match) => match[1],
			)
			expect({ name, packages }).toEqual({ name, packages: ["@carlesandres/house"] })
		}
	})

	test("publishes only tags whose commit is on main and sets the package version", () => {
		const release = repoFile(".github/workflows/release.yml")
		const publish = repoFile(".github/workflows/publish.yml")
		expect(release).toContain("git log -1 --first-parent --diff-merges=first-parent")
		expect(release).toContain('[ "$(version_at "${target}")" != "${version}" ]')
		expect(release).toContain('[ "${tag_commit}" != "${target}" ]')
		expect(release).toContain('if ! gh release view "${tag}" >/dev/null; then')
		expect(release).toContain('[[ "${subject}" != "chore: version packages"* ]]')
		expect(publish).toContain('git/ref/heads/main" --jq .object.sha')
		expect(publish).toContain('compare/${main_sha}...${GITHUB_SHA}"')
		expect(publish.indexOf("Verify the ref is on main")).toBeLessThan(
			publish.indexOf("build-binary:"),
		)
	})

	test("publishes from main a version that the release job released", () => {
		const released = runMainGuard()
		expect(released.stderr).toBe("")
		expect(released.exitCode).toBe(0)
		expect(released.stdout).toBe(`v1.2.3 is released at ${released.target}.\n`)
	})

	// Each case builds a repo and runs the guard, which starts Node twice: one test per case.
	describe("refuses, in one line, to publish from main a version that was not released", () => {
		type Change = NonNullable<Parameters<typeof runMainGuard>[0]>
		const cases: {
			name: string
			version?: string
			change: Change
			reason: (target: string) => string | RegExp
		}[] = [
			{
				name: "tag missing",
				change: ({ git }) => git("tag", "-d", "v1.2.3"),
				reason: () => "tag v1.2.3 does not exist",
			},
			{
				name: "branch named like the missing tag",
				change: ({ git, target }) => {
					git("tag", "-d", "v1.2.3")
					git("branch", "v1.2.3", target)
				},
				reason: () => "tag v1.2.3 does not exist",
			},
			{
				name: "nested tag named like the missing tag",
				change: ({ git, target }) => {
					git("tag", "-d", "v1.2.3")
					git("update-ref", "refs/tags/refs/tags/v1.2.3", target)
				},
				reason: () => "tag v1.2.3 does not exist",
			},
			{
				name: "prerelease",
				version: "1.2.4-beta.1",
				change: ({ setVersion }) => setVersion("1.2.4-beta.1", newChangelog),
				reason: () => "it is not a stable version",
			},
			{
				// The lookup matches "version": only, so it misses the second commit's "version" : line.
				name: "version set by a commit the lookup misses",
				change: ({ write, commitAll }) => {
					for (const version of ["1.2.4", "1.2.3"]) {
						write("apps/house/package.json", `{\n\t"version" : "${version}"\n}\n`)
						commitAll(`chore: set ${version}`)
					}
				},
				reason: () => /^version commit [0-9a-f]{40} does not set it$/,
			},
			{
				name: "tag on a later commit",
				change: ({ git }) => git("tag", "-f", "v1.2.3", "HEAD"),
				reason: (target) =>
					new RegExp(
						`^tag v1\\.2\\.3 points at (?!${target})[0-9a-f]{40}, not ${target}, the commit on main that set it$`,
					),
			},
			{
				name: "tag without a release",
				change: ({ releaseFile }) => rmSync(releaseFile),
				reason: () => "tag v1.2.3 has no GitHub Release",
			},
			{
				name: "draft release",
				change: ({ releaseFile }) =>
					writeFileSync(releaseFile, JSON.stringify({ tag_name: "v1.2.3", draft: true })),
				reason: () => "could not read the GitHub Release of v1.2.3",
			},
			{
				name: "release lookup failure",
				change: ({ releaseFile }) =>
					writeFileSync(`${releaseFile}.error`, "gh: Bad Gateway (HTTP 502)\n"),
				reason: () => "could not look up the GitHub Release of v1.2.3 (gh: Bad Gateway (HTTP 502))",
			},
			{
				name: "history lookup failure",
				change: ({ dir }) => rmSync(join(dir, "repo/.git"), { recursive: true }),
				reason: () => "could not find the commit that set it",
			},
		]
		const after =
			". A version is published from main only after release.yml's release job has tagged it."
		test.each(cases)("$name", ({ name, version = "1.2.3", change, reason }) => {
			const before = `::error title=Publish refused::Not publishing ${version} from main: `
			const { exitCode, stdout, stderr, target } = runMainGuard(change)
			expect({ name, exitCode, stdout }).toEqual({ name, exitCode: 1, stdout: "" })
			const lines = stderr.split("\n").filter((line) => line && !line.startsWith("fatal: "))
			expect({ name, lines: lines.length }).toEqual({ name, lines: 1 })
			expect(lines[0]!.startsWith(before) && lines[0]!.endsWith(after)).toBe(true)
			const said = lines[0]!.slice(before.length, -after.length)
			const expected = reason(target)
			if (typeof expected === "string") expect(said).toBe(expected)
			else expect(said).toMatch(expected)
		})
	})

	test("checks only main dispatches for a release, before installing dependencies", () => {
		const mainDispatch =
			"github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'"
		const { steps, permissions } = publishJobs().verify!
		const guard = stepNamed(publishJobs().verify!, mainGuard)
		expect(guard.if).toBe(mainDispatch)
		expect(permissions).toBeUndefined()
		// The step needs main's history and tags. '0' is a string because 0 counts as false.
		const checkoutAt = steps.findIndex((step) => step.uses?.startsWith("actions/checkout@"))
		expect(String(steps[checkoutAt]!.with!["fetch-depth"])).toBe(
			`\${{ ${mainDispatch} && '0' || '1' }}`,
		)
		expect(steps[checkoutAt + 1]!.name).toBe(mainGuard)
	})

	test("finds the version commit the same way in publish.yml and release.yml", () => {
		const lookup = (run: string) => [
			run.match(/^version_at\(\) \{\n[\s\S]*?^\}$/m)?.[0],
			run.match(/^target="\$\(git log [\s\S]*? -- apps\/house\/package\.json\)"/m)?.[0],
		]
		const release = lookup(stepNamed(releaseJobs().release!, "Release a new package version").run!)
		for (const part of release) expect(part).toBeString()
		expect(lookup(stepNamed(publishJobs().verify!, mainGuard).run!)).toEqual(release)
	})

	test("tags a version only after ci.yml passed on the commit that set it", () => {
		const passed = runReleaseStep(passedRun)
		expect(passed.stderr).toBe("")
		expect(passed.exitCode).toBe(0)
		expect(passed.calls).toEqual(passed.released)

		// A later merge's run also releases a version whose own release run was lost.
		const later = runReleaseStep(passedRun, { laterMerge: true })
		expect(later.exitCode).toBe(0)
		expect(later.calls).toEqual(later.released)

		// A rerun of failed jobs keeps the same run: GitHub lists both attempts' jobs.
		const rerun = runReleaseStep({
			...passedRun,
			jobs: [{ name: "publish-dry-run", conclusion: "failure" }, ...passedRun.jobs],
		})
		expect(rerun.exitCode).toBe(0)
		expect(rerun.calls).toEqual(rerun.released)
	})

	// Each case builds a repo and runs the release step, which starts Node twice: one test per case.
	describe("refuses to tag, in one line, when ci.yml failed or did not run on the version commit", () => {
		const url = "https://github.com/carlesandres/house/actions/runs/42"
		const ended = (conclusion: string) => (target: string) =>
			`ci.yml ended with "${conclusion}" on ${target}; rerun it if the failure was temporary: ${url}`
		const noRun = (target: string) => `found no ci.yml run for the push of ${target}.`
		const cases: {
			name: string
			ci?: CiRun
			listed?: Record<string, unknown>
			reason: (target: string) => string
		}[] = [
			...["failure", "cancelled", "timed_out", "skipped"].map((conclusion) => ({
				name: conclusion,
				ci: { ...passedRun, conclusion },
				reason: ended(conclusion),
			})),
			{ name: "no run", reason: noRun },
			{ name: "other commit", ci: passedRun, listed: { head_sha: "0".repeat(40) }, reason: noRun },
			{ name: "pull request run", ci: passedRun, listed: { event: "pull_request" }, reason: noRun },
			{ name: "other branch", ci: passedRun, listed: { head_branch: "x" }, reason: noRun },
			{
				name: "unreadable run",
				ci: passedRun,
				listed: { id: 43 },
				reason: () => `could not read the result of ${url.replace("42", "43")}`,
			},
			{
				name: "unknown status",
				ci: { ...passedRun, status: "new" },
				reason: () => `could not read the result of ${url}`,
			},
			{
				name: "rehearsal skipped",
				ci: { ...passedRun, jobs: [{ name: "publish-dry-run", conclusion: "skipped" }] },
				reason: () => `publish-dry-run did not pass in ${url}`,
			},
		]
		test.each(cases)("$name", ({ name, ci, listed, reason }) => {
			const { exitCode, calls, stderr, target } = runReleaseStep(ci, { listed })
			expect({ name, exitCode, calls }).toEqual({ name, exitCode: 1, calls: [] })
			const lines = stderr.split("\n").filter((line) => line && !line.startsWith("gh: "))
			expect({ name, lines }).toEqual({
				name,
				lines: [`::error title=Release refused::Not releasing v1.2.3: ${reason(target)}`],
			})
		})
	})

	test("waits for a ci.yml run that has not finished on the version commit", () => {
		const running = runReleaseStep(
			{ status: "in_progress", conclusion: null, jobs: passedRun.jobs },
			{ laterMerge: true },
		)
		expect(running.exitCode).toBe(0)
		expect(running.calls).toEqual([])
		expect(running.stdout).toContain(
			`Not releasing v1.2.3 yet: ci.yml is still running on ${running.target}`,
		)
	})

	test("still refuses a version that the version pull request did not set", () => {
		const bumped = runReleaseStep(passedRun, { subject: "feat: bump by hand" })
		expect(bumped.exitCode).toBe(1)
		expect(bumped.calls).toEqual([])
		expect(bumped.stderr).toContain("not the version pull request")
	})

	test("starts the release job only from finished ci.yml runs of pushes to main", () => {
		const release = Bun.YAML.parse(repoFile(".github/workflows/release.yml")) as {
			on: Record<string, unknown>
			concurrency: { group: string; "cancel-in-progress": boolean }
			jobs: Record<string, WorkflowJob>
		}
		const ci = Bun.YAML.parse(repoFile(".github/workflows/ci.yml")) as {
			name: string
			concurrency: { group: string }
			env: Record<string, string>
		}
		expect(release.on).toEqual({
			push: { branches: ["main"] },
			workflow_run: { workflows: [ci.name], types: ["completed"], branches: ["main"] },
		})
		// A waiting run is cancelled by a newer one in its group, so the two events must not share one.
		expect(release.concurrency).toEqual({
			group: "release-${{ github.event_name }}-${{ github.event.workflow_run.event }}",
			"cancel-in-progress": false,
		})
		const job = release.jobs.release!
		expect(oneLine(job.if)).toBe(
			"github.event_name == 'workflow_run' && github.event.workflow_run.event == 'push' && " +
				"github.event.workflow_run.head_repository.full_name == github.repository",
		)
		expect(job.permissions).toEqual({ actions: "write", contents: "write" })
		expect(job.steps.map((step) => step.uses?.split("@")[0])).toEqual([
			"actions/checkout",
			undefined,
		])
		expect(job.steps[0]!.with!.ref).toBe("main")
		expect(release.jobs.version!.if).toBe("github.event_name == 'push'")

		// A later push to main must not cancel ci.yml's run on a version commit.
		expect(oneLine(ci.concurrency.group)).toBe(
			`ci-\${{ ${versionCommit} && github.sha || github.ref }}`,
		)
		expect(oneLine(ci.env.VERSION_COMMIT)).toBe(`\${{ ${versionCommit} }}`)
	})

	// Each case builds a repo and runs the scope check: one test per case.
	describe("limits the version pull request to release files", () => {
		test("accepts a version commit that changes only release files", () => {
			expect(runScopeCheck(() => {})).toEqual({ exitCode: 0, stdout: "" })
		})
		const cases: Record<string, (repo: ReturnType<typeof createReleaseRepo>) => void> = {
			"single commit": ({ commitAll, write }) => {
				commitAll("chore: version packages")
				write("apps/house/CHANGELOG.md", "# edited\n")
			},
			"outside the release": ({ write }) => write("apps/house/src/extra.ts", "export {}\n"),
			".changeset/README.md": ({ git }) => git("rm", "-q", ".changeset/README.md"),
			"may change only its version": ({ write }) =>
				write(
					"apps/house/package.json",
					'{\n\t"name": "@carlesandres/house",\n\t"version": "1.2.3",\n\t"private": false\n}\n',
				),
		}
		test.each(Object.entries(cases))("refuses: %s", (message, change) => {
			const { exitCode, stdout } = runScopeCheck(change)
			expect({ message, exitCode, stdout }).toEqual({
				message,
				exitCode: 1,
				stdout: expect.stringContaining(message),
			})
		})
	})

	test("smokes the standalone and installed binary on every release target", () => {
		type Job = {
			if?: string
			"continue-on-error"?: unknown
			"runs-on": string
			strategy: { matrix: { include: { target: string; runner: string }[] } }
			steps: { run?: string; env?: Record<string, string>; "continue-on-error"?: unknown }[]
		}
		const ci = Bun.YAML.parse(repoFile(".github/workflows/ci.yml")) as {
			jobs: Record<string, Job & { needs?: string[] }>
		}
		const publish = Bun.YAML.parse(repoFile(".github/workflows/publish.yml")) as {
			jobs: Record<string, Job>
		}
		const smoke = ci.jobs["target-smoke"]!
		const matrix = smoke.strategy.matrix.include
		expect(matrix.map((entry) => entry.target)).toEqual(releaseTargets.map((target) => target.id))
		expect(matrix).toEqual(publish.jobs["build-binary"]!.strategy.matrix.include)
		expect(oneLine(smoke["runs-on"])).toBe(`\${{ ${fullRun} && matrix.runner || 'ubuntu-latest' }}`)
		// Runs when opentui-native fails, so the required check fails instead of passing as skipped.
		expect(smoke.if).toBe("${{ !cancelled() }}")
		expect(smoke["continue-on-error"]).toBeUndefined()
		expect(smoke.steps.filter((step) => "continue-on-error" in step)).toEqual([])
		expect(smoke.steps.slice(2).flatMap((step) => step.run ?? [])).toEqual([
			"pnpm install --frozen-lockfile",
			'sh apps/house/dev/ci-unpack-opentui-native.sh "${TARGET}" \\\n' +
				'  "${RUNNER_TEMP}/opentui-native-download/opentui-native-${TARGET}.tar"\n',
			"bun run build:standalone ${{ matrix.target }}",
			"bun run --cwd apps/house smoke:file-navigator:standalone",
			"bun run build:npm-packages ${{ matrix.target }}",
			"bun run build:npm-main",
			"bun run --cwd apps/house smoke:file-navigator:installed",
		])
		// The installed smoke is also what runs the upgrade smoke test in these jobs.
		expect(repoFile("apps/house/dev/smoke-file-navigator.ts")).toContain(
			'run([process.execPath, "run", resolve(import.meta.dir, "smoke-upgrade.ts"), "prebuilt"])',
		)
	})

	test("blocks the version commit on advisories in shipped dependencies", () => {
		const ci = repoFile(".github/workflows/ci.yml")
		const check = ci.slice(ci.indexOf("\n  check:\n"), ci.indexOf("\n  npm-install-smoke:\n"))
		const step = check.slice(check.indexOf("- name: Audit shipped dependencies"))
		expect(step).toContain("HOUSE_AUDIT_BLOCKING: ${{ env.VERSION_COMMIT }}\n")
		expect(step).toContain("run: bun run --cwd apps/house audit:shipped\n")
		expect(step.slice(0, step.indexOf("run:"))).not.toContain("continue-on-error")
	})

	test("skips the slow work only on a pull request that changes nothing but docs", () => {
		const job = ciJobs().changes!
		// Never on a push, workflow_dispatch or the version pull request: no output runs everything.
		expect(job.if).toBe(
			"github.event_name == 'pull_request' && github.head_ref != 'changeset-release/main'",
		)
		expect(job.outputs).toEqual({ code: "${{ steps.diff.outputs.code }}" })

		const write = (repo: string, path: string) => {
			mkdirSync(join(repo, path, ".."), { recursive: true })
			writeFileSync(join(repo, path), "changed\n")
		}
		const writing =
			(...paths: string[]) =>
			(_: unknown, repo: string) => {
				for (const path of paths) write(repo, path)
			}
		const docsOnly = { exitCode: 0, output: "code=false\n" }
		const code = { exitCode: 0, output: "code=true\n" }

		const docs = [
			"DESIGN.md",
			"AGENTS.md",
			"CONTEXT.md",
			"CONTRIBUTING.md",
			"docs/a.md",
			"docs/adr/0009-new.md",
			"plans/010-next.md",
			".agents/skills/release-house/SKILL.md",
		]
		for (const path of docs) expect([path, runChangesStep(writing(path))]).toEqual([path, docsOnly])
		expect(runChangesStep(writing(...docs))).toEqual(docsOnly)
		expect(runChangesStep((git) => git("rm", "-q", "docs/a.md"))).toEqual(docsOnly)

		// Markdown that tests, builds or the release read, and paths that only look like docs.
		const notDocs = [
			"README.md",
			"CHANGELOG.md",
			"apps/house/CHANGELOG.md",
			".changeset/new-thing.md",
			".github/pull_request_template.md",
			"apps/house/test/fixtures/a.md",
			"apps/house/docs/a.md",
			"plans",
			"DESIGN.md.ts",
			".agents/skills/release-house/run.sh",
			"apps/house/src/a.ts",
		]
		for (const path of notDocs) expect([path, runChangesStep(writing(path))]).toEqual([path, code])
		expect(runChangesStep(writing("DESIGN.md", "apps/house/src/a.ts"))).toEqual(code)
		// A move into docs/ also deletes the file it moved.
		expect(runChangesStep((git) => git("mv", "apps/house/src/a.ts", "docs/a.ts"))).toEqual(code)
		expect(runChangesStep(() => {})).toEqual(code)
		// A diff that fails writes no output, so everything runs.
		const lonely = runChangesStep((git) => git("checkout", "-q", "--orphan", "lonely"))
		expect(lonely.exitCode).not.toBe(0)
		expect(lonely.output).toBe("")
	})

	test("runs every required check's job on the version pull request, with its work skipped", () => {
		const jobs = ciJobs()
		// Dispatched, or a pull request from this repo: a fork's branch of that name gets the full run.
		expect(oneLine(jobs["version-pr-scope"]!.if)).toBe(
			"(github.event_name == 'workflow_dispatch' && github.ref_name == 'changeset-release/main') || " +
				"(github.event_name == 'pull_request' && github.head_ref == 'changeset-release/main' && " +
				"github.event.pull_request.head.repo.full_name == github.repository)",
		)
		expect(oneLine(jobs["opentui-native"]!.if)).toBe(`\${{ !cancelled() && ${fullRun} }}`)
		expect(jobs["opentui-native"]!.needs).toEqual(["version-pr-scope", "changes"])

		// The names the jobs report under, matrix included.
		expect(requiredJobs.map((id) => jobs[id]!.name)).toEqual([
			undefined,
			undefined,
			"smoke ${{ matrix.target }}",
		])
		expect([
			"check",
			...jobs["npm-install-smoke"]!.strategy!.matrix["node-version"]!.map(
				(node) => `npm-install-smoke (${node})`,
			),
			...jobs["target-smoke"]!.strategy!.matrix.include!.map((entry) => `smoke ${entry.target}`),
		]).toEqual(requiredChecks)

		for (const id of requiredJobs) {
			const job = jobs[id]!
			expect([id, job.if]).toEqual([id, "${{ !cancelled() }}"])
			expect([id, job.needs]).toEqual([id, ["version-pr-scope", "changes", "opentui-native"]])
			const [gate, docsNote, ...work] = job.steps
			expect([id, docsNote!.if]).toEqual([id, "needs.changes.outputs.code == 'false'"])
			expect([id, docsNote!.uses]).toEqual([id, undefined])
			expect(gate!.if).toBe("needs.version-pr-scope.result != 'skipped'")
			const result = (scope: string) =>
				Bun.spawnSync(["bash", "-c", gate!.run!], {
					env: { ...process.env, SCOPE_RESULT: scope },
				}).exitCode
			expect(["success", "failure", "cancelled", ""].map(result)).toEqual([0, 1, 1, 1])
			expect(work.length).toBeGreaterThan(5)
			for (const step of work) {
				const label = `${id}: ${step.name ?? step.uses ?? step.run}`
				// VERSION_COMMIT is only true on a push, which never runs the scope check.
				const expected = step.name?.startsWith("Upload ") ? "env.VERSION_COMMIT == 'true'" : fullRun
				expect([label, step.if]).toEqual([label, expected])
			}
		}
	})

	test("copies each required check's real result to the version pull request", () => {
		const jobs = ciJobs()
		const job = jobs["release-status"]!
		expect(oneLine(job.if)).toBe(
			"${{ !cancelled() && github.event_name == 'workflow_dispatch' && " +
				"github.ref_name == 'changeset-release/main' }}",
		)
		expect(job.needs).toEqual(["version-pr-scope", ...requiredJobs])
		expect(job.permissions).toEqual({ actions: "read", statuses: "write" })
		expect(job.steps.filter((step) => step.uses)).toEqual([])
		expect(job.env!.RELEASE_REQUIRED_CHECKS!.split("\n")).toEqual(requiredChecks)
		// No other job can post a status.
		for (const [id, other] of Object.entries({ ...jobs, ...releaseJobs() })) {
			if (id !== "release-status")
				expect([id, other.permissions?.statuses]).toEqual([id, undefined])
		}

		const passed: Record<string, string | null> = {
			"version-pr-scope": "success",
			"opentui-native": "skipped",
			...Object.fromEntries(requiredChecks.map((name) => [name, "success"])),
		}
		const status = (name: string, state: string, conclusion: string) =>
			`api --method POST repos/carlesandres/house/statuses/${"a".repeat(40)} -f state=${state} ` +
			`-f context=${name} -f description=Job result: ${conclusion} ` +
			`-f target_url=https://github.com/job/${Object.keys(passed).indexOf(name)}`
		expect(runStatusStep(passed)).toEqual({
			exitCode: 0,
			stdout: "",
			calls: requiredChecks.map((name) => status(name, "success", "success")),
		})

		// Each status follows its own job.
		for (const conclusion of ["failure", "cancelled", "timed_out"]) {
			const mixed = runStatusStep({ ...passed, "smoke darwin-x64": conclusion })
			expect(mixed.exitCode).toBe(0)
			expect(mixed.calls).toEqual(
				requiredChecks.map((name) =>
					name === "smoke darwin-x64"
						? status(name, "failure", conclusion)
						: status(name, "success", "success"),
				),
			)
		}

		// A job that did not run gets no status, and the run shows why.
		const { check: _, ...withoutCheck } = passed
		const cases: [Record<string, string | null>, string][] = [
			[{ ...passed, check: "skipped" }, "skipped"],
			[{ ...passed, check: null }, "none"],
			[withoutCheck, "no such job"],
		]
		for (const [conclusions, reason] of cases) {
			const result = runStatusStep(conclusions)
			expect([reason, result.exitCode]).toEqual([reason, 1])
			expect(result.stdout).toBe(
				`::error::check has no result (${reason}), so no status was posted\n`,
			)
			expect(result.calls).toHaveLength(requiredChecks.length - 1)
			expect(result.calls.join("\n")).not.toContain("context=check")
		}
	})

	test("passes the picture check on the version pull request, where it never runs", () => {
		const job = ciJobs()["release-status"]!
		const step = stepNamed(
			job,
			"Pass the picture check: the version pull request changes no app code",
		)
		expect(step.if).toBe("needs.version-pr-scope.result == 'success'")
		// First, because the next step exits with an error when a required job has no result.
		expect(job.steps[0]).toBe(step)
		const workflow = Bun.YAML.parse(repoFile(".github/workflows/pr-pictures.yml")) as {
			jobs: Record<string, WorkflowJob>
		}
		const check = workflow.jobs["pr-pictures"]!.name ?? "pr-pictures"
		const dir = mkdtempSync(join(tmpdir(), "house-version-pr-pictures-"))
		try {
			const gh = writeFakeGh(dir)
			const result = Bun.spawnSync(["bash", "-c", step.run!], {
				cwd: dir,
				env: {
					...process.env,
					...gh.env,
					GITHUB_REPOSITORY: "carlesandres/house",
					GITHUB_SHA: "a".repeat(40),
				},
			})
			expect(result.exitCode).toBe(0)
			expect(gh.calls()).toEqual([
				`api --method POST repos/carlesandres/house/statuses/${"a".repeat(40)} -f state=success ` +
					`-f context=${check} -f description=The version pull request changes no app code`,
			])
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})

	test("writes changelog entries as plain bullets", async () => {
		const path = new URL("../../../.changeset/changelog.mjs", import.meta.url).href
		const changelog = ((await import(path)) as { default: ChangelogFunctions }).default
		expect(await changelog.getReleaseLine({ summary: "Fixed a thing.  \n\nMore detail." })).toBe(
			"- Fixed a thing.\n\n  More detail.",
		)
		expect(await changelog.getDependencyReleaseLine()).toBe("")
	})

	test("waits for npm, starts the installed TUI, and checks release assets in publish", () => {
		const publish = repoFile(".github/workflows/publish.yml")
		const verify = publish.slice(publish.indexOf("verify-published:"))
		expect(verify).toContain("@carlesandres/house-darwin-arm64")
		expect(verify).toContain("@carlesandres/house-darwin-x64")
		expect(verify).toContain("@carlesandres/house-linux-arm64")
		expect(verify).toContain("@carlesandres/house-linux-x64")
		expect(verify).toContain("deadline=$((SECONDS + 45 * 60))")
		expect(verify).toContain("timeout-minutes: 70")
		expect(verify).toContain("curl -fsIL --max-time 30")
		expect(verify).toContain("for attempt in 1 2 3 4 5")
		expect(verify).toContain("house-release-smoke/bin/house")
		expect(verify).toContain("smoke:file-navigator:installed")
		// The publish job's wait for the platform packages polls the same way, so a package one wait
		// accepts the other accepts too.
		const jobs = publishJobs()
		const waits = [
			stepNamed(jobs.publish!, "Wait for npm to serve the platform packages").run!,
			stepNamed(jobs["verify-published"]!, "Wait for npm to serve all packages").run!,
		]
		const between = (text: string, start: string, end: string) => {
			const from = text.indexOf(start)
			const to = text.indexOf(end, from)
			if (from < 0 || to < 0) throw new Error(`no ${start} … ${end} in wait step`)
			return text.slice(from, to)
		}
		const pollLines = (run: string) =>
			between(run, "deadline=", 'if [ "${#missing[@]}" -eq 0 ]') +
			between(run, 'echo "Waiting for npm', "done\n")
		expect(pollLines(waits[0]!)).toEqual(pollLines(waits[1]!))
		// The publish job needed 10 minutes before it waited for npm. The wait checks its 45-minute
		// deadline only after a full poll, which can add a 2-minute sleep and 4 minutes of timeouts,
		// so the step, not the job timeout, reports a package npm never serves.
		expect(waits[0]).toContain("deadline=$((SECONDS + 45 * 60))")
		const publishTimeout = (jobs.publish as { "timeout-minutes"?: number })["timeout-minutes"]
		expect(publishTimeout).toBeGreaterThanOrEqual(10 + 45 + 2 + 4)
		const assetsAt = publish.indexOf('gh release view "${GITHUB_REF_NAME}" --json assets')
		expect(assetsAt).toBeGreaterThan(publish.indexOf("\n  publish:"))
		expect(assetsAt).toBeLessThan(publish.indexOf("verify-published:"))
	})

	test("publishes a checksum manifest and provenance for every archive from the publish job", () => {
		const publish = repoFile(".github/workflows/publish.yml")
		const jobs = publishJobs()
		expect(
			(Bun.YAML.parse(publish) as { permissions: Record<string, string> }).permissions,
		).toEqual({ contents: "read" })
		expect(jobs.publish!.permissions).toEqual({
			attestations: "write",
			contents: "write",
			"id-token": "write",
		})
		expect(jobs["verify-published"]!.permissions).toEqual({
			attestations: "read",
			contents: "read",
		})

		const upload = stepNamed(jobs["build-binary"]!, "Upload release tarball and its checksum")
		expect(upload.with!.name).toBe("release-tarball-${{ matrix.target }}")
		expect(upload.with!.path!.trim().split("\n")).toEqual([
			"apps/house/dist/release/house-${{ matrix.target }}.tar.gz",
			"apps/house/dist/release/checksums.txt",
		])

		const steps = jobs.publish!.steps
		const at = (predicate: (step: WorkflowStep) => boolean) => {
			const index = steps.findIndex(predicate)
			expect(index).toBeGreaterThanOrEqual(0)
			return index
		}
		const download = at((step) => step.with?.pattern === "release-tarball-*")
		expect(steps[download]!.with!.path).toBe("release")
		expect(steps[download]!.with).not.toHaveProperty("merge-multiple")
		const manifest = at((step) => step.name === "Build checksum manifest")
		const attest = at((step) => step.uses?.startsWith("actions/attest-build-provenance@") ?? false)
		expect(steps[attest]!.uses).toBe(
			"actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8",
		)
		expect(publish).toContain(
			"uses: actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8 # v4.2.2",
		)
		expect(steps[attest]!.with).toEqual({ "subject-path": "release-assets/house-*.tar.gz" })
		const npmPublish = at((step) => step.run?.includes("npm publish") ?? false)
		const release = at((step) => step.run?.includes("gh release upload") ?? false)
		expect(download).toBeLessThan(manifest)
		expect(manifest).toBeLessThan(attest)
		expect(attest).toBeLessThan(npmPublish)
		expect(npmPublish).toBeLessThan(release)
		expect(steps[release]!.run).toContain("release-assets/house-*.tar.gz")
		expect(steps[release]!.run).toContain("release-assets/SHA256SUMS --clobber")
		const assets = stepNamed(jobs.publish!, "Verify GitHub Release assets").run!
		expect(assets).toContain("grep -Fxq SHA256SUMS")
		expect(assets).toContain("-eq 5")
		expect(assets).toContain("cmp - release-assets/SHA256SUMS")

		const verify = stepNamed(jobs["verify-published"]!, "Verify release checksums and provenance")
		expect(verify.run).toContain("sha256sum --check --strict SHA256SUMS")
		expect(verify.run).toContain('test "$(wc -l < SHA256SUMS)" -eq 4')
		expect(verify.run).toContain(
			'gh attestation verify "house-${target}.tar.gz" --repo carlesandres/house \\\n' +
				"    --signer-workflow carlesandres/house/.github/workflows/publish.yml",
		)
		expect(verify.run).toContain(
			'gh release download "${GITHUB_REF_NAME}" --dir "${dir}" \\\n' +
				"  --pattern 'house-*.tar.gz' --pattern SHA256SUMS",
		)
		// A main recovery dispatch publishes npm only, so every archive step must skip it.
		const tagOnly = "github.event_name == 'release' || startsWith(github.ref, 'refs/tags/v')"
		for (const step of [download, manifest, attest, release].map((index) => steps[index]!)) {
			expect({ step: step.name, if: (step as { if?: string }).if }).toEqual({
				step: step.name,
				if: tagOnly,
			})
		}
		expect((verify as { if?: string }).if).toBe(tagOnly)
		expect(verify.run).toContain("for target in darwin-arm64 darwin-x64 linux-arm64 linux-x64")
		const wait = stepNamed(jobs["verify-published"]!, "Wait for npm to serve all packages").run!
		expect(wait).toContain("dist.attestations.provenance.predicateType")
		expect(wait).toContain('!= "https://slsa.dev/provenance/v1"')
	})

	test("combines the per-target checksums into one manifest in target order", () => {
		const result = runManifestStep()
		expect(result.stderr).not.toContain("must")
		expect(result.exitCode).toBe(0)
		expect(result.manifest).toBe(
			releaseTargets.map(({ id }) => `${sha256(`archive ${id}`)}  house-${id}.tar.gz\n`).join(""),
		)
		expect(result.assets).toEqual(
			[...releaseTargets.map(({ id }) => `house-${id}.tar.gz`), "SHA256SUMS"].sort(),
		)
	})

	test("refuses to build the manifest from a missing, duplicated or corrupt archive", () => {
		const target = (release: string, id: string) => join(release, `release-tarball-${id}`)
		const cases: Record<string, (release: string) => void> = {
			"missing artifact": (release) => rmSync(target(release, "linux-arm64"), { recursive: true }),
			"missing archive": (release) =>
				rmSync(join(target(release, "darwin-x64"), "house-darwin-x64.tar.gz")),
			"missing checksum": (release) => rmSync(join(target(release, "darwin-x64"), "checksums.txt")),
			"extra artifact": (release) => mkdirSync(join(release, "release-tarball-linux-x64-musl")),
			"extra file": (release) =>
				writeFileSync(join(target(release, "linux-x64"), "house-darwin-x64.tar.gz"), "x"),
			"duplicated entry": (release) => {
				const file = join(target(release, "linux-x64"), "checksums.txt")
				writeFileSync(file, readFileSync(file, "utf8").repeat(2))
			},
			"entry for another archive": (release) =>
				writeFileSync(
					join(target(release, "linux-x64"), "checksums.txt"),
					`${sha256("archive linux-x64")}  house-linux-arm64.tar.gz\n`,
				),
			"checksum mismatch": (release) =>
				writeFileSync(join(target(release, "darwin-arm64"), "house-darwin-arm64.tar.gz"), "evil"),
		}
		for (const [name, arrange] of Object.entries(cases)) {
			const result = runManifestStep(arrange)
			expect({ name, failed: result.exitCode !== 0 }).toEqual({ name, failed: true })
			expect({ name, manifest: result.manifest }).toEqual({ name, manifest: undefined })
		}
	})

	// The stuck case runs about 26 polls of four packages, around 500 small programs, which can
	// take over 5 seconds on a busy CI runner.
	test("waits for npm to serve every platform package before publishing the main package", () => {
		const wait = "Wait for npm to serve the platform packages"
		const served = runPublishStep(wait, (state) => {
			for (const pkg of platformPackages) visibleFrom(state, pkg, 1)
		})
		expect(served.stderr).toBe("")
		expect(served.exitCode).toBe(0)
		expect(served.stdout).toContain("npm serves all platform packages at 1.2.3 after 0 min.")
		expect(served.stdout).not.toContain("Waiting")

		const late = runPublishStep(wait, (state) => {
			for (const pkg of platformPackages) visibleFrom(state, pkg, 1)
			visibleFrom(state, "@carlesandres/house-linux-arm64", 4)
		})
		expect(late.exitCode).toBe(0)
		expect(late.stdout.match(/^Waiting for npm.*$/gm)).toEqual([
			"Waiting for npm (0 min): @carlesandres/house-linux-arm64",
			"Waiting for npm (0 min): @carlesandres/house-linux-arm64",
			"Waiting for npm (0 min): @carlesandres/house-linux-arm64",
		])
		expect(late.views("@carlesandres/house-linux-arm64")).toBe(4)

		// npm lists the package, but its tarball does not download yet.
		const stuck = runPublishStep(wait, (state) => {
			for (const pkg of platformPackages) visibleFrom(state, pkg, 1)
			writeFileSync(join(state, `${npmKey("@carlesandres/house-darwin-x64")}.no-tarball`), "")
			visibleFrom(state, "@carlesandres/house-linux-x64", 1_000)
		})
		expect(stuck.exitCode).toBe(1)
		expect(stuck.stderr).toContain(
			"npm still does not serve 1.2.3 for: @carlesandres/house-darwin-x64 @carlesandres/house-linux-x64",
		)
		expect(stuck.stderr).toContain("The main package was not published.")
		expect(stuck.stderr).toContain("gh run rerun <run-id> --failed")
		expect(stuck.stdout).toMatch(/^Waiting for npm \(4[3-4] min\)/m)

		// The version commit's dry run reads the registry once and does not wait.
		const dryRun = runPublishStep(wait, () => {}, { npm_config_dry_run: "true" })
		expect(dryRun.exitCode).toBe(0)
		expect(dryRun.stdout).toContain(
			`Dry run: publishing would wait up to 45 min for: ${platformPackages.join(" ")}`,
		)
		for (const pkg of platformPackages) expect(dryRun.views(pkg)).toBe(1)
	}, 30_000)

	test("lets a rerun pass a package npm accepted earlier but does not list yet", () => {
		const republish = (state: string, pkg: string) =>
			writeFileSync(join(state, `${npmKey(pkg)}.publish`), "republish")
		const fail = (state: string, pkg: string) =>
			writeFileSync(join(state, `${npmKey(pkg)}.publish`), "fail")

		const binaries = "Publish npm binary packages"
		const rerun = runPublishStep(binaries, (state) => {
			visibleFrom(state, "@carlesandres/house-darwin-x64", 1)
			republish(state, "@carlesandres/house-linux-arm64")
		})
		expect(rerun.exitCode).toBe(0)
		expect(rerun.published).toEqual(
			platformPackages.filter((pkg) => pkg !== "@carlesandres/house-darwin-x64"),
		)
		expect(rerun.stdout).toContain("@carlesandres/house-darwin-x64@1.2.3 already published.")
		expect(rerun.stdout).toContain(
			"npm already has @carlesandres/house-linux-arm64@1.2.3: an earlier run published it.",
		)

		const broken = runPublishStep(binaries, (state) =>
			fail(state, "@carlesandres/house-darwin-x64"),
		)
		expect(broken.exitCode).toBe(1)
		expect(broken.published).toEqual([
			"@carlesandres/house-darwin-arm64",
			"@carlesandres/house-darwin-x64",
		])

		const noisy = runPublishStep(binaries, (state) =>
			writeFileSync(
				join(state, `${npmKey("@carlesandres/house-darwin-arm64")}.publish`),
				"fail-noisy",
			),
		)
		expect(noisy.exitCode).toBe(1)
		expect(noisy.published).toEqual(["@carlesandres/house-darwin-arm64"])

		const main = "Publish main npm package"
		const mainRerun = runPublishStep(main, (state) => republish(state, "@carlesandres/house"))
		expect(mainRerun.exitCode).toBe(0)
		expect(mainRerun.stdout).toContain(
			"npm already has @carlesandres/house@1.2.3: an earlier run published it.",
		)
		const mainBroken = runPublishStep(main, (state) => fail(state, "@carlesandres/house"))
		expect(mainBroken.exitCode).toBe(1)
		expect(mainBroken.published).toEqual(["@carlesandres/house"])
		// Only npm's own error line counts, not the same words elsewhere in its output.
		const mainNoisy = runPublishStep(main, (state) =>
			writeFileSync(join(state, `${npmKey("@carlesandres/house")}.publish`), "fail-noisy"),
		)
		expect(mainNoisy.exitCode).toBe(1)
		expect(mainNoisy.stdout).not.toContain("npm already has")
		const mainListed = runPublishStep(main, (state) => visibleFrom(state, "@carlesandres/house", 1))
		expect(mainListed.exitCode).toBe(0)
		expect(mainListed.published).toEqual([])
	})
})
