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

type WorkflowStep = { name?: string; uses?: string; run?: string; with?: Record<string, string> }
type WorkflowJob = { permissions?: Record<string, string>; steps: WorkflowStep[] }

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

// A stand-in for gh: `gh api <path> --jq <filter>` runs jq on $FAKE_GH/<path with / as _>.json
// (absent: an HTTP error), and every other call is logged to $FAKE_GH/calls.
const fakeGh = `#!/bin/sh
if [ "$1" = api ]; then
  file="$FAKE_GH/$(printf '%s' "$2" | tr / _).json"
  [ -f "$file" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
  exec jq -r "$4" "$file"
fi
echo "$*" >> "$FAKE_GH/calls"
`

type VersionPull = { number: number; merged: boolean; mergeSha: string; headSha: string; fork?: boolean }

// Runs release.yml's release step in a repo whose origin serves the version PR's head as
// refs/pull/7/head. `racedPr` merges another change into main before the version PR's squash.
const runReleaseStep = ({
	racedPr = false,
	listsPull = true,
	squashSubject = "chore: version packages (#7)",
	pull = (it: VersionPull) => it,
}: {
	racedPr?: boolean
	listsPull?: boolean
	squashSubject?: string
	pull?: (pull: VersionPull) => VersionPull
}) => {
	const { jobs } = Bun.YAML.parse(repoFile(".github/workflows/release.yml")) as {
		jobs: Record<string, WorkflowJob>
	}
	const run = stepNamed(jobs.release!, "Release a new package version").run!
	const dir = mkdtempSync(join(tmpdir(), "house-release-tag-"))
	try {
		const repo = join(dir, "repo")
		const origin = join(dir, "origin.git")
		const state = join(dir, "gh")
		const bin = join(dir, "bin")
		for (const path of [repo, state, bin]) mkdirSync(path)
		writeFileSync(join(bin, "gh"), fakeGh)
		chmodSync(join(bin, "gh"), 0o755)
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
		const setVersion = (version: string, notes: string) => {
			write("apps/house/package.json", `{\n\t"name": "@carlesandres/house",\n\t"version": "${version}"\n}\n`)
			write("apps/house/CHANGELOG.md", notes)
		}
		const commitAll = (message: string) => {
			git("add", "-A")
			git("commit", "-q", "--no-verify", "-m", message)
			return git("rev-parse", "HEAD")
		}
		const released = "# @carlesandres/house\n\n## 1.2.2\n\n- Old.\n"
		const releasing = "# @carlesandres/house\n\n## 1.2.3\n\n- New.\n\n## 1.2.2\n\n- Old.\n"
		git("init", "-q", "-b", "main")
		git("init", "-q", "--bare", origin)
		git("remote", "add", "origin", origin)
		setVersion("1.2.2", released)
		commitAll("chore: version packages (#5)")
		git("tag", "v1.2.2")
		// The version PR, as CI tested it.
		git("checkout", "-q", "-b", "changeset-release/main")
		setVersion("1.2.3", releasing)
		const headSha = commitAll("chore: version packages")
		git("push", "-q", "origin", "HEAD:refs/pull/7/head")
		git("checkout", "-q", "main")
		git("branch", "-q", "-D", "changeset-release/main")
		if (racedPr) {
			write("apps/house/src/raced.ts", "export const raced = true\n")
			commitAll("fix: merged after the version PR's CI ran (#8)")
		}
		setVersion("1.2.3", releasing)
		const mergeSha = commitAll(squashSubject)
		// Like a fresh checkout, the repo has the version PR's head only once it fetches it.
		git("reflog", "expire", "--expire=now", "--all")
		git("gc", "-q", "--prune=now")

		const { number, merged, mergeSha: merge, headSha: head, fork } = pull({
			number: 7,
			merged: true,
			mergeSha,
			headSha,
		})
		const response = {
			number,
			merged_at: merged ? "2026-12-17T17:18:26Z" : null,
			merge_commit_sha: merge,
			head: {
				ref: "changeset-release/main",
				sha: head,
				repo: { full_name: fork ? "someone/house" : "carlesandres/house" },
			},
		}
		const api = (path: string, body: unknown) =>
			writeFileSync(join(state, `${path.replaceAll("/", "_")}.json`), JSON.stringify(body))
		api(`repos/carlesandres/house/commits/${mergeSha}/pulls`, listsPull ? [response] : [])
		api(`repos/carlesandres/house/pulls/${number}`, response)

		const result = Bun.spawnSync(["bash", "-c", run], {
			cwd: repo,
			env: {
				...process.env,
				PATH: `${bin}:${process.env.PATH}`,
				FAKE_GH: state,
				GITHUB_REPOSITORY: "carlesandres/house",
				GITHUB_RUN_ATTEMPT: "1",
				GITHUB_STEP_SUMMARY: join(dir, "summary.md"),
				RUNNER_TEMP: dir,
			},
		})
		const calls = join(state, "calls")
		return {
			exitCode: result.exitCode,
			stdout: result.stdout.toString(),
			stderr: result.stderr.toString(),
			calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [],
			mergeSha,
			headSha,
			notes: join(dir, "release-notes.md"),
		}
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

	test("generates a static Parcel host before importing House", () => {
		const source = generateStandaloneHost(releaseTargets[0]!)
		expect(source).toContain('import binding from "@parcel/watcher-darwin-arm64"')
		expect(source).toContain('import { createWrapper } from "@parcel/watcher/wrapper"')
		expect(source.indexOf("createWrapper")).toBeLessThan(source.indexOf("await import"))
		expect(source).toContain("__house_file_navigator_watcher_factory__")
	})

	test("pins CI and publish jobs to the approved Bun runtime", () => {
		const ci = repoFile(".github/workflows/ci.yml")
		const publish = repoFile(".github/workflows/publish.yml")
		const release = repoFile(".github/workflows/release.yml")
		expect(repoFile(".bun-version").trim()).toBe("1.3.14")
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
		expect(release).toContain("gh workflow run ci.yml")
		expect(release).toContain("--ref changeset-release/main")
	})

	test("keeps the job token out of every checkout's git config", () => {
		for (const workflow of ["ci.yml", "publish.yml", "release.yml"]) {
			const steps = repoFile(`.github/workflows/${workflow}`).split(/\n(?= +- )/)
			const checkouts = steps.filter((step) => step.includes("uses: actions/checkout@"))
			expect(checkouts.length).toBeGreaterThan(0)
			for (const checkout of checkouts) expect(checkout).toContain("persist-credentials: false")
		}
	})

	test("sets a timeout on every CI, release and publish job", () => {
		for (const workflow of ["ci.yml", "publish.yml", "release.yml"]) {
			const { jobs } = Bun.YAML.parse(repoFile(`.github/workflows/${workflow}`)) as {
				jobs: Record<string, { "timeout-minutes"?: unknown }>
			}
			expect(Object.keys(jobs).length).toBeGreaterThan(2)
			for (const [id, job] of Object.entries(jobs)) {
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
		const [releaseJob, versionJob, startCiJob] = jobs as [string, string, string]
		expect(versionJob).not.toContain("actions: write")
		expect(versionJob).toContain("pnpm install --frozen-lockfile --ignore-scripts")
		expect(versionJob).toContain("changesets/action/version@")
		for (const job of [releaseJob, startCiJob]) {
			expect(job).toContain("actions: write")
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

	test("dry-runs publish.yml's exact npm publish steps on the version PR without a publish token", () => {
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
		expect(dryRun.needs).toEqual(["check", "target-smoke"])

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

		const versionPr =
			"github.ref_name == 'changeset-release/main' || github.head_ref == 'changeset-release/main'"
		const oneLine = (expression?: string) => expression?.replace(/\s+/g, " ").trim()
		expect(oneLine(dryRun.if)).toBe(
			`\${{ !cancelled() && (${versionPr}) && ` +
				"needs.check.result == 'success' && needs.target-smoke.result == 'success' }}",
		)
		const upload = (job: Job, name: string) =>
			stepNamed(job, name) as WorkflowStep & { if?: string }
		for (const [job, publishJob, name] of [
			[ci.jobs.check!, publishJobs().verify!, "Upload main npm package"],
			[ci.jobs["target-smoke"]!, publishJobs()["build-binary"]!, "Upload npm binary package"],
		] as const) {
			expect(upload(job, name).with).toEqual(upload(publishJob, name).with)
			expect(oneLine(upload(job, name).if)).toBe(versionPr)
		}
		expect(ci.jobs["release-status"]!.needs).toContain("publish-dry-run")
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

	test("tags a version only when the merged commit has the tree CI tested on the version PR", () => {
		const tested = runReleaseStep({})
		expect(tested.stderr).toBe("")
		expect(tested.exitCode).toBe(0)
		expect(tested.stdout).toContain(
			`${tested.mergeSha} has the same tree as ${tested.headSha}, the head CI tested on #7.`,
		)
		expect(tested.calls).toEqual([
			`release create v1.2.3 --target ${tested.mergeSha} --title v1.2.3 --notes-file ${tested.notes}`,
			"workflow run publish.yml --ref v1.2.3",
		])

		// Another PR merged after the version PR's CI ran, so the squash commit was never tested.
		const raced = runReleaseStep({ racedPr: true })
		expect(raced.exitCode).toBe(1)
		expect(raced.calls).toEqual([])
		expect(raced.stderr.trim()).toBe(
			`::error title=Release refused::Not releasing v1.2.3: ${raced.mergeSha} differs from ${raced.headSha}, the head CI tested on #7, because main changed after CI ran; merge the next version pull request once its CI passes.`,
		)

		// The commit's pull requests are not listed yet: the squash subject's (#7) finds it.
		const unlisted = runReleaseStep({ listsPull: false })
		expect(unlisted.exitCode).toBe(0)
		expect(unlisted.calls).toHaveLength(2)
	})

	test("refuses to tag when it cannot find the version PR or the head CI tested", () => {
		const cases: Record<string, { pull: (pull: VersionPull) => VersionPull; error: string }> = {
			"unknown PR": {
				pull: (pull) => pull,
				error: "no merged version pull request found for",
			},
			"unmerged PR": {
				pull: (pull) => ({ ...pull, merged: false }),
				error: "#7 is not the version pull request merged as",
			},
			"other merge commit": {
				pull: (pull) => ({ ...pull, mergeSha: pull.headSha }),
				error: "#7 is not the version pull request merged as",
			},
			"fork branch": {
				pull: (pull) => ({ ...pull, fork: true }),
				error: "#7 is not the version pull request merged as",
			},
			"missing head": {
				pull: (pull) => ({ ...pull, headSha: "0".repeat(40) }),
				error: `cannot fetch ${"0".repeat(40)}, the head CI tested on #7.`,
			},
		}
		for (const [name, { pull, error }] of Object.entries(cases)) {
			// Without a listed PR or a (#N) in the squash subject, there is no PR to check.
			const result = runReleaseStep(
				name === "unknown PR"
					? { listsPull: false, squashSubject: "chore: version packages" }
					: { pull },
			)
			expect({ name, exitCode: result.exitCode, calls: result.calls }).toEqual({
				name,
				exitCode: 1,
				calls: [],
			})
			expect({ name, stderr: result.stderr }).toEqual({
				name,
				stderr: expect.stringContaining(`Not releasing v1.2.3: ${error}`),
			})
		}
	})

	test("limits the version pull request to release files", () => {
		const ci = repoFile(".github/workflows/ci.yml")
		expect(ci).toContain("version-pr-scope:")
		expect(ci).toContain("github.event.pull_request.head.repo.full_name == github.repository)")
		expect(ci).toContain('[ "$(git rev-list --count "${base}..HEAD")" != 1 ]')
		expect(ci).toContain("needs: [version-pr-scope, opentui-native]\n    if: ${{ !cancelled() }}")
		expect(ci).toContain("if: needs.version-pr-scope.result == 'failure'")
		expect(ci).toContain(
			"needs: [version-pr-scope, check, npm-install-smoke, target-smoke, publish-dry-run]",
		)
		expect(ci).toContain('[ "${SCOPE_RESULT}" = "success" ]')
	})

	test("smokes the standalone and installed binary on every release target before the version PR merges", () => {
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
		expect(smoke["runs-on"]).toBe("${{ matrix.runner }}")
		// Runs when opentui-native fails, so the required check fails instead of passing as skipped.
		expect(smoke.if).toBe("${{ !cancelled() }}")
		expect(smoke["continue-on-error"]).toBeUndefined()
		expect(smoke.steps.filter((step) => "continue-on-error" in step)).toEqual([])
		expect(smoke.steps.map((step) => step.run).filter(Boolean)).toEqual([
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
		const status = ci.jobs["release-status"]!
		expect(status.needs).toContain("target-smoke")
		expect(status.steps[0]!.env!.TARGET_RESULT).toBe("${{ needs.target-smoke.result }}")
		expect(repoFile(".github/workflows/ci.yml")).toContain(
			'[ "${SCOPE_RESULT}" = "success" ] && [ "${TARGET_RESULT}" = "success" ]',
		)
	})

	test("blocks the version pull request on advisories in shipped dependencies", () => {
		const ci = repoFile(".github/workflows/ci.yml")
		const check = ci.slice(ci.indexOf("\n  check:\n"), ci.indexOf("\n  npm-install-smoke:\n"))
		const step = check.slice(check.indexOf("- name: Audit shipped dependencies"))
		const blocking = step.slice(step.indexOf("HOUSE_AUDIT_BLOCKING:"), step.indexOf("run:"))
		expect(blocking.replace(/\s+/g, " ")).toBe(
			"HOUSE_AUDIT_BLOCKING: >- ${{ github.ref_name == 'changeset-release/main' || " +
				"github.head_ref == 'changeset-release/main' }} ",
		)
		expect(step).toContain("run: bun run --cwd apps/house audit:shipped\n")
		expect(step.slice(0, step.indexOf("run:"))).not.toContain("continue-on-error")
	})

	test("reports every required check on the workflow-created version pull request", () => {
		const source = repoFile(".github/workflows/ci.yml")
		const ci = Bun.YAML.parse(source) as {
			env: { RELEASE_REQUIRED_CHECKS: string }
			jobs: Record<
				string,
				{
					name?: string
					needs?: string[]
					permissions?: Record<string, string>
					steps: { uses?: string; run?: string }[]
					strategy?: {
						matrix: { "node-version"?: (string | number)[]; include?: { target: string }[] }
					}
				}
			>
		}
		const install = ci.jobs["npm-install-smoke"]!
		const smoke = ci.jobs["target-smoke"]!
		expect(ci.jobs.check!.name).toBeUndefined()
		expect(install.name).toBeUndefined()
		expect(smoke.name).toBe("smoke ${{ matrix.target }}")
		expect(ci.env.RELEASE_REQUIRED_CHECKS.split("\n")).toEqual([
			"check",
			...install.strategy!.matrix["node-version"]!.map((node) => `npm-install-smoke (${node})`),
			...smoke.strategy!.matrix.include!.map((entry) => `smoke ${entry.target}`),
		])

		const statusJobs = ["release-status-pending", "release-status"]
		for (const name of statusJobs) {
			const job = ci.jobs[name]!
			expect(job.permissions).toEqual({ statuses: "write" })
			expect(job.steps.filter((step) => step.uses)).toEqual([])
			const run = job.steps.at(-1)!.run!
			expect(run).toContain('mapfile -t contexts <<< "${RELEASE_REQUIRED_CHECKS}"')
			expect(run).toContain('-f context="${context}"')
		}
		expect(Object.keys(ci.jobs).filter((name) => ci.jobs[name]!.permissions?.statuses)).toEqual(
			statusJobs,
		)
		expect(ci.jobs["release-status"]!.needs).toEqual([
			"version-pr-scope",
			"check",
			"npm-install-smoke",
			"target-smoke",
			"publish-dry-run",
		])
		expect(source).not.toContain("context=check")
		expect(source.match(/github\.ref_name == 'changeset-release\/main'/g)).toHaveLength(7)
		expect(source).not.toContain("release/v")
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

		// The version PR's dry run reads the registry once and does not wait.
		const dryRun = runPublishStep(wait, () => {}, { npm_config_dry_run: "true" })
		expect(dryRun.exitCode).toBe(0)
		expect(dryRun.stdout).toContain(
			`Dry run: publishing would wait up to 45 min for: ${platformPackages.join(" ")}`,
		)
		for (const pkg of platformPackages) expect(dryRun.views(pkg)).toBe(1)
	})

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
