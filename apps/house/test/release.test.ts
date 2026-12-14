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
		expect(names).toEqual(["verify", "build-binary", "publish", "verify-published"])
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
			'npm publish --ignore-scripts "./${package_dir}"',
			"npm publish --ignore-scripts ./artifacts/npm-main",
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

		for (const name of [
			"Restore binary permissions",
			"Publish npm binary packages",
			"Publish main npm package",
		]) {
			expect([name, stepNamed(dryRun, name)]).toEqual([name, stepNamed(publish, name)])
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

	test("limits the version pull request to release files", () => {
		const ci = repoFile(".github/workflows/ci.yml")
		expect(ci).toContain("version-pr-scope:")
		expect(ci).toContain("github.event.pull_request.head.repo.full_name == github.repository)")
		expect(ci).toContain('[ "$(git rev-list --count "${base}..HEAD")" != 1 ]')
		expect(ci).toContain("needs: version-pr-scope\n    if: ${{ !cancelled() }}")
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
		expect(smoke.if).toBeUndefined()
		expect(smoke["continue-on-error"]).toBeUndefined()
		expect(smoke.steps.filter((step) => "continue-on-error" in step)).toEqual([])
		expect(smoke.steps.map((step) => step.run).filter(Boolean)).toEqual([
			"pnpm install --frozen-lockfile",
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
})
