#!/usr/bin/env bun

/**
 * Upgrade smoke test: installs this checkout's house with npm and with Bun, publishes a higher
 * version to a fake npm registry on this machine, runs `house upgrade` with and without things going
 * wrong, and checks the installed programs. See "Upgrade smoke test" in CONTRIBUTING.md.
 */

import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { createReadStream, rmSync } from "node:fs"
import {
	chmod,
	cp,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	readlink,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { delimiter, dirname, resolve } from "node:path"
import pkg from "../package.json" with { type: "json" }
import { startFakeNpmRegistry, type FakePackage } from "./fake-npm-registry.ts"
import { createPublicPackageManifest } from "./public-package-manifest.ts"
import { hostReleaseTarget, releaseTargets } from "./release-targets.ts"

const NEW_VERSION = "99.0.0"
/** Last-resort limits for something that hangs; a passing run never waits for them. */
const COMMAND_LIMIT_MS = 120_000
const NOTICE_LIMIT_MS = 30_000

const mode = Bun.argv[2]
if (Bun.argv.length > 3 || (mode !== undefined && mode !== "prebuilt")) {
	console.error(`usage: bun run dev/smoke-upgrade.ts [prebuilt]

prebuilt: test the packages already in dist/npm instead of building them first.`)
	process.exit(2)
}

const appRoot = resolve(import.meta.dir, "..")
const target = hostReleaseTarget()
if (!target) throw new Error(`unsupported host ${process.platform}-${process.arch}`)

type Env = Readonly<Record<string, string | undefined>>

/** Stops the command that is running now, so that an interrupted test leaves nothing behind. */
let stopCommand = (): void => {}

interface Result {
	readonly exitCode: number
	readonly stdout: string
	readonly stderr: string
}

/** Waits without blocking: the fake registry runs in this process and has to keep answering. */
const attempt = async (cmd: readonly string[], cwd: string, env: Env): Promise<Result> => {
	const child = Bun.spawn([...cmd], {
		cwd,
		env,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
		timeout: COMMAND_LIMIT_MS,
		killSignal: "SIGKILL",
	})
	stopCommand = () => child.kill("SIGKILL")
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	])
	return { exitCode, stdout, stderr }
}

const run = async (cmd: readonly string[], cwd: string, env: Env): Promise<string> => {
	const { exitCode, stdout, stderr } = await attempt(cmd, cwd, env)
	if (exitCode !== 0) {
		throw new Error(`command failed (${exitCode}): ${cmd.join(" ")}\n${stdout}${stderr}`)
	}
	return stdout.trim()
}

const expectResult = (
	what: string,
	result: Result,
	exitCode: number,
	texts: readonly string[],
): void => {
	const output = `${result.stdout}${result.stderr}`
	const missing = texts.filter((text) => !output.includes(text))
	if (result.exitCode === exitCode && missing.length === 0) return
	throw new Error(
		`${what}: expected exit code ${exitCode}, got ${result.exitCode}` +
			`${missing.map((text) => `\nmissing: ${text}`).join("")}\noutput:\n${output}`,
	)
}

const build = async (script: string, ...args: string[]): Promise<void> => {
	console.log(`upgrade smoke: ${[script, ...args].join(" ")}`)
	await run(
		[process.execPath, "run", resolve(appRoot, "dev", script), ...args],
		appRoot,
		process.env,
	)
}

const sha256 = async (path: string): Promise<string> => {
	const hash = createHash("sha256")
	for await (const chunk of createReadStream(path)) hash.update(chunk)
	return hash.digest("hex")
}

/**
 * A home folder of its own, so that no command reads or writes the developer's npm, Bun or house
 * files. The environment lists what the commands get, instead of removing what they must not:
 * `bun run`, CI and the developer's shell all set variables that redirect installs.
 */
const createHome = async (home: string) => {
	const npmPrefix = resolve(home, "npm-global")
	const bunInstall = resolve(home, ".bun")
	const launchers = resolve(home, "launchers")
	const work = resolve(home, "work")
	const temporary = resolve(home, "tmp")
	for (const directory of [launchers, work, temporary]) {
		await mkdir(directory, { recursive: true })
	}
	await writeFile(resolve(work, "doc.md"), "# Upgrade smoke\n")
	// Without this file, Bun 1.3 uses the first package.json it finds in a parent folder, so a
	// global install would change files outside this home.
	await mkdir(resolve(bunInstall, "install/global"), { recursive: true })
	await writeFile(resolve(bunInstall, "install/global/package.json"), "{}\n")
	// house looks for `bun` on PATH; give it the Bun that runs this test.
	await symlink(process.execPath, resolve(launchers, "bun"))
	// `house --serve` opens the preview; keep it from starting a real browser.
	for (const name of ["open", "xdg-open"]) {
		await writeFile(resolve(launchers, name), "#!/bin/sh\nexit 0\n")
		await chmod(resolve(launchers, name), 0o755)
	}
	return {
		npmPrefix,
		bunInstall,
		work,
		env: {
			PATH: [launchers, process.env.PATH ?? ""].join(delimiter),
			HOME: home,
			TMPDIR: temporary,
			XDG_CACHE_HOME: resolve(home, ".cache"),
			XDG_CONFIG_HOME: resolve(home, ".config"),
			XDG_DATA_HOME: resolve(home, ".local/share"),
			XDG_STATE_HOME: resolve(home, ".local/state"),
			BUN_INSTALL: bunInstall,
			NPM_CONFIG_PREFIX: npmPrefix,
			NPM_CONFIG_USERCONFIG: resolve(home, ".npmrc"),
			NPM_CONFIG_GLOBALCONFIG: resolve(home, "global-npmrc"),
			// npm downloads a damaged package again after waiting 10 and 60 seconds.
			NPM_CONFIG_FETCH_RETRIES: "0",
		},
	}
}

interface Release {
	readonly version: string
	readonly binaryHash: string
	readonly packages: readonly FakePackage[]
}

/** Packs the packages in dist/npm as `version`, with `binary` as the native program. */
const packRelease = async (
	version: string,
	binary: string,
	directory: string,
	env: Env,
): Promise<Release> => {
	const pack = async (staged: string, name: string): Promise<FakePackage> => {
		const source = resolve(directory, name)
		await cp(resolve(appRoot, "dist/npm", staged), source, { recursive: true })
		if (name === "binary") await cp(binary, resolve(source, "bin", target.binaryName))
		const manifestPath = resolve(source, "package.json")
		let manifest = JSON.parse(await readFile(manifestPath, "utf8")) as FakePackage["manifest"]
		// Leave this checkout's own packages exactly as staged: they are what the test is about.
		if (version !== pkg.version) {
			manifest = createPublicPackageManifest({ ...manifest, version })
			await writeFile(manifestPath, JSON.stringify(manifest))
		}
		const filename = await run(["npm", "pack", "--ignore-scripts"], source, env)
		return { manifest, tarball: resolve(source, filename) }
	}
	return {
		version,
		binaryHash: await sha256(binary),
		packages: [
			await pack("main", "main"),
			await pack(`binaries/${target.id}`, "binary"),
			// The other platforms' packages, which an install on this machine looks up and skips.
			...releaseTargets
				.filter((other) => other.id !== target.id)
				.map(({ id, os, arch }) => ({
					manifest: { name: `${pkg.name}-${id}`, version, os: [os], cpu: [arch] },
				})),
		],
	}
}

/** One line per file, link and folder below `directory`, with its permissions and content. */
const snapshot = async (directory: string): Promise<readonly string[]> => {
	const entries = await readdir(directory, { recursive: true })
	return Promise.all(
		entries.sort().map(async (entry) => {
			const path = resolve(directory, entry)
			const stats = await lstat(path)
			const content = stats.isSymbolicLink()
				? `-> ${await readlink(path)}`
				: stats.isFile()
					? await sha256(path)
					: "other"
			return `${entry} ${stats.mode.toString(8)} ${content}`
		}),
	)
}

const killGroup = (leader: number): void => {
	try {
		process.kill(-leader, "SIGKILL")
	} catch {
		// Every process in the group has already exited.
	}
}

/** Starts the installed house and waits until it reports the higher version. */
const expectUpdateNotice = async (
	house: string,
	from: Release,
	to: Release,
	cwd: string,
	env: Env,
): Promise<void> => {
	// npm's house command starts the native program as a child and does not pass signals on, so
	// give them their own process group and stop that.
	const child = spawn(house, ["--serve", "doc.md"], {
		cwd,
		env: env as NodeJS.ProcessEnv,
		detached: true,
		stdio: ["ignore", "pipe", "pipe"],
	})
	const notice = `house ${to.version} is available (you have ${from.version}).\n  house upgrade\n`
	let output = ""
	const closed = new Promise<void>((done) => child.once("close", () => done()))
	if (child.pid !== undefined) stopCommand = killGroup.bind(null, child.pid)
	let timer: Timer | undefined
	try {
		await new Promise<void>((found, fail) => {
			timer = setTimeout(
				() => fail(new Error(`no "${notice}" after ${NOTICE_LIMIT_MS} ms:\n${output}`)),
				NOTICE_LIMIT_MS,
			)
			const read = (chunk: Buffer): void => {
				output += chunk.toString()
				if (output.includes(notice)) found()
			}
			child.stdout.on("data", read)
			child.stderr.on("data", read)
			child.once("error", fail)
			void closed.then(() => fail(new Error(`house exited without "${notice}":\n${output}`)))
		})
	} finally {
		clearTimeout(timer)
		if (child.pid !== undefined) {
			killGroup(child.pid)
			await closed
		}
	}
}

/** A PATH whose npm or Bun writes down the installs it is asked for, and reports success. */
const createIdleTool = async (tool: "npm" | "Bun", directory: string, path: string) => {
	const name = tool === "npm" ? "npm" : "bun"
	const log = resolve(directory, "installs.log")
	await mkdir(directory)
	await writeFile(log, "")
	await writeFile(
		resolve(directory, name),
		`#!/bin/sh
case "$1" in
install | add) echo "$*" >>"${log}" ;;
*) exec "${Bun.which(name, { PATH: path })}" "$@" ;;
esac
`,
	)
	await chmod(resolve(directory, name), 0o755)
	return {
		path: [directory, path].join(delimiter),
		installs: () => readFile(log, "utf8"),
	}
}

/** A downloaded house must refuse, say where to get the new one, and leave its files alone. */
const checkStandalone = async (binary: string, directory: string): Promise<void> => {
	const home = await createHome(resolve(directory, "home"))
	const folder = resolve(directory, "download")
	await mkdir(folder)
	await cp(binary, resolve(folder, "house"))
	const before = await snapshot(folder)
	const result = await attempt([resolve(folder, "house"), "upgrade"], home.work, home.env)
	expectResult("standalone copy", result, 1, [
		"standalone download",
		"https://github.com/carlesandres/house/releases/latest",
	])
	if ((await snapshot(folder)).join("\n") !== before.join("\n")) {
		throw new Error("house upgrade changed a standalone copy")
	}
	console.log("upgrade smoke: a standalone copy is unchanged and says how to upgrade by hand")
}

/** Runs `house upgrade` and presses ctrl+c twice once `started` resolves. */
const interruptUpgrade = async (
	house: string,
	started: Promise<void>,
	cwd: string,
	env: Env,
): Promise<Result> => {
	// A terminal sends ctrl+c to every process in the group: the launcher, house and the tool.
	const child = spawn(house, ["upgrade"], {
		cwd,
		env: env as NodeJS.ProcessEnv,
		detached: true,
		stdio: ["ignore", "pipe", "pipe"],
		timeout: COMMAND_LIMIT_MS,
		killSignal: "SIGKILL",
	})
	const group = child.pid
	if (group === undefined) throw new Error(`could not start ${house}`)
	stopCommand = killGroup.bind(null, group)
	let stdout = ""
	let stderr = ""
	const acknowledged = Promise.withResolvers<void>()
	child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()))
	child.stderr.on("data", (chunk: Buffer) => {
		stderr += chunk.toString()
		if (stderr.includes("house: stopping")) acknowledged.resolve()
	})
	const closed = new Promise<number>((done) => child.once("close", (code) => done(code ?? -1)))
	const interrupt = (): void => {
		try {
			process.kill(-group, "SIGINT")
		} catch {
			// Every process in the group has already exited.
		}
	}
	await Promise.race([started, closed])
	interrupt()
	await Promise.race([acknowledged.promise, closed])
	interrupt()
	return { exitCode: await closed, stdout, stderr }
}

/** Installs house with both tools, upgrades it with one, and checks both copies. */
const checkUpgrade = async (
	tool: "npm" | "Bun",
	from: Release,
	to: Release,
	directory: string,
): Promise<void> => {
	const home = await createHome(resolve(directory, "home"))
	const registry = await startFakeNpmRegistry(resolve(directory, "registry"))
	const env = { ...home.env, ...registry.env }
	const copies = {
		npm: {
			root: home.npmPrefix,
			install: ["npm", "install", "-g", pkg.name],
		},
		Bun: {
			root: home.bunInstall,
			install: [process.execPath, "add", "-g", pkg.name],
		},
	}
	const upgraded = copies[tool]
	const other = copies[tool === "npm" ? "Bun" : "npm"]

	const expectRelease = async (root: string, release: Release): Promise<void> => {
		// Check the files before running them, so a failure tells a bad install from a program that
		// does not start. This also rules out the house with this version on the real registry.
		const requireFromLauncher = createRequire(await realpath(resolve(root, "bin/house")))
		// Read, not required: require would return what this path held before the upgrade.
		const launcher = JSON.parse(
			await readFile(requireFromLauncher.resolve("../package.json"), "utf8"),
		) as { version: string }
		if (launcher.version !== release.version) {
			throw new Error(`${root} has ${pkg.name} ${launcher.version}, expected ${release.version}`)
		}
		const binary = requireFromLauncher.resolve(`${pkg.name}-${target.id}/bin/${target.binaryName}`)
		if ((await sha256(binary)) !== release.binaryHash) {
			throw new Error(`${binary} is not the program built for ${release.version}`)
		}
		const version = await run([resolve(root, "bin/house"), "--version"], home.work, env)
		if (version !== release.version) {
			throw new Error(`${root}/bin/house reports ${version}, expected ${release.version}`)
		}
	}

	try {
		await registry.publish(from.packages)
		for (const { install, root } of [upgraded, other]) {
			await run(install, home.work, env)
			await expectRelease(root, from)
		}

		await registry.publish(to.packages)
		await expectUpdateNotice(resolve(upgraded.root, "bin/house"), from, to, home.work, env)
		const otherBefore = await snapshot(other.root)
		const house = resolve(upgraded.root, "bin/house")
		const upgrade = (overrides: Env = {}): Promise<Result> =>
			attempt([house, "upgrade"], home.work, { ...env, ...overrides })
		const byHand =
			tool === "npm"
				? `npm install -g ${pkg.name}@${to.version}`
				: `bun add -g ${pkg.name}@${to.version}`
		const expectFailure = async (
			what: string,
			result: Result,
			texts: readonly string[],
		): Promise<void> => {
			expectResult(what, result, 1, texts)
			await expectRelease(upgraded.root, from)
			console.log(`upgrade smoke: ${tool}: ${what}: the old house still runs`)
		}

		registry.faults.offline = true
		await expectFailure("registry unreachable", await upgrade(), [
			"could not check npm for a new version",
			byHand.replace(to.version, "latest"),
		])
		delete registry.faults.offline

		const modules = resolve(
			upgraded.root,
			tool === "npm" ? "lib/node_modules" : "install/global/node_modules",
		)
		const readOnly = dirname(resolve(modules, pkg.name))
		await chmod(readOnly, 0o555)
		try {
			await expectFailure("install folder not writable", await upgrade(), [
				`you don't have permission to change ${readOnly}`,
				byHand,
			])
		} finally {
			await chmod(readOnly, 0o755)
		}

		const idle = await createIdleTool(tool, resolve(directory, "idle"), env.PATH)
		await expectFailure("install tool changes nothing", await upgrade({ PATH: idle.path }), [
			`${tool} reported success, but this copy is not ${to.version}`,
			byHand,
		])
		const installs = await idle.installs()
		if (!installs.endsWith(` ${pkg.name}@${to.version}\n`)) {
			throw new Error(`house did not ask ${tool} for version ${to.version}: ${installs}`)
		}

		// The program, not the launcher: npm skips a damaged optional package and reports success.
		const tarball = `/${pkg.name}-${target.id}/-/house-${target.id}-${to.version}.tgz`
		let damagedDownloads = 0
		registry.faults.intercept = async (method, path) => {
			if (method !== "GET" || path !== tarball) return undefined
			damagedDownloads += 1
			return new Response("damaged")
		}
		await expectFailure("damaged package", await upgrade(), [
			"could not upgrade",
			`house ${from.version} was put back`,
			byHand,
		])
		// Also proves that the tool looked for the new version, although it had just downloaded a
		// package list without it.
		if (damagedDownloads === 0) throw new Error(`${tool} did not download ${tarball}`)

		// npm has moved the old copy aside by the time it downloads the program.
		const downloading = Promise.withResolvers<void>()
		const interrupted = Promise.withResolvers<void>()
		registry.faults.intercept = async (method, path) => {
			if (method !== "GET" || path !== tarball) return undefined
			downloading.resolve()
			await interrupted.promise
			return undefined
		}
		const stopped = await interruptUpgrade(house, downloading.promise, home.work, env)
		interrupted.resolve()
		await expectFailure("interrupted with ctrl+c", stopped, ["could not upgrade", byHand])

		// Holds the first upgrade at the install tool's first request, until the second one is done.
		const reached = Promise.withResolvers<void>()
		const held = Promise.withResolvers<void>()
		registry.faults.intercept = async (method, path) => {
			if (method !== "GET" || path.endsWith("/latest")) return undefined
			reached.resolve()
			await held.promise
			return undefined
		}
		// npm must not need this folder, which often belongs to root (/usr/local/lib).
		const npmLib = resolve(home.npmPrefix, "lib")
		await chmod(npmLib, 0o555)
		const first = upgrade()
		try {
			const early = await Promise.race([reached.promise, first])
			if (early) expectResult("first of two upgrades ended early", early, 0, ["<a request>"])
			await expectFailure("two upgrades at once", await upgrade(), [
				"another upgrade of this copy is running",
			])
		} finally {
			held.resolve()
			await first
			await chmod(npmLib, 0o755)
		}
		expectResult("upgrade", await first, 0, [`house is now ${to.version}.`])
		await expectRelease(upgraded.root, to)
		delete registry.faults.intercept

		expectResult("second upgrade", await upgrade({ PATH: idle.path }), 0, ["already up to date"])
		if ((await idle.installs()) !== installs) {
			throw new Error(`house ran ${tool} although it was up to date`)
		}

		const otherAfter = await snapshot(other.root)
		const changes = [
			...otherBefore.filter((file) => !otherAfter.includes(file)).map((file) => `- ${file}`),
			...otherAfter.filter((file) => !otherBefore.includes(file)).map((file) => `+ ${file}`),
		]
		if (changes.length > 0) {
			throw new Error(`the copy in ${other.root} changed too:\n${changes.join("\n")}`)
		}
		await expectRelease(other.root, from)
	} catch (error) {
		throw new Error(
			`upgrade smoke: ${tool} upgrade failed: ${error instanceof Error ? error.message : error}\n` +
				`registry log:\n${registry.log.join("\n") || "<empty>"}`,
			{ cause: error },
		)
	} finally {
		await registry.close()
	}
	console.log(
		`upgrade smoke: ${tool} upgraded house ${from.version} to ${to.version}; the other copy is unchanged`,
	)
}

if (mode !== "prebuilt") {
	await build("build-standalone.ts", target.id)
	await build("build-npm-packages.ts", target.id)
	await build("build-cli.ts")
	await build("build-npm-main.ts")
}
await build("build-standalone.ts", target.id, "--test-version", NEW_VERSION)

const directory = await realpath(await mkdtemp(resolve(tmpdir(), "house-upgrade-smoke-")))
for (const [signal, exitCode] of [
	["SIGINT", 130],
	["SIGTERM", 143],
] as const) {
	process.on(signal, () => {
		stopCommand()
		rmSync(directory, { recursive: true, force: true })
		process.exit(exitCode)
	})
}
try {
	const home = await createHome(resolve(directory, "pack/home"))
	// npm checks the registry for a newer npm whatever command it runs, so packing needs one too.
	const registry = await startFakeNpmRegistry(resolve(directory, "pack/registry"))
	const env = { ...home.env, ...registry.env }
	const binary = (root: string): string => resolve(appRoot, root, target.binaryName)
	const from = await packRelease(
		pkg.version,
		binary(`dist/npm/binaries/${target.id}/bin`),
		resolve(directory, "pack/from"),
		env,
	)
	const to = await packRelease(
		NEW_VERSION,
		binary(`dist/test-release/${target.id}`),
		resolve(directory, "pack/to"),
		env,
	)
	await registry.close()
	const standalone = resolve(directory, "standalone")
	await checkStandalone(binary(`dist/npm/binaries/${target.id}/bin`), standalone)
	await rm(standalone, { recursive: true })
	for (const tool of ["npm", "Bun"] as const) {
		const toolDirectory = resolve(directory, tool)
		await checkUpgrade(tool, from, to, toolDirectory)
		// Each round installs several copies of a large program; don't keep both rounds on disk.
		await rm(toolDirectory, { recursive: true })
	}
} finally {
	await rm(directory, { recursive: true, force: true })
}
