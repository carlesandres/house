/** `house upgrade`: installs the newest version with the tool that installed the running copy. */

import { constants } from "node:fs"
import { access, readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { Subprocess } from "bun"
import pkg from "../../package.json" with { type: "json" }
import { backUp, type Backup } from "./backup.ts"
import { fetchLatestRelease } from "./check.ts"
import { isNewer } from "./compare.ts"
import {
	detectInstall,
	installArgs,
	installCommand,
	manualSteps,
	type ToolInstall,
} from "./install.ts"
import { lockFolder } from "./lock.ts"

/** The user is waiting for this answer, unlike the background check, so allow a slow network. */
const REGISTRY_LIMIT_MS = 15_000
const START_LIMIT_MS = 30_000

const reasonOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error)

const fail = (message: string, steps: readonly string[]): 1 => {
	console.error(
		[`house: ${message}`, "To upgrade by hand:", ...steps.map((step) => `  ${step}`)].join("\n"),
	)
	return 1
}

/** Version of the files on disk, or null when the two packages are missing or don't match. */
const readInstalledVersion = async (install: ToolInstall): Promise<string | null> => {
	try {
		const [launcher, program] = await Promise.all(
			[install.launcherPackage, install.programPackage].map(
				async (folder) =>
					(JSON.parse(await readFile(join(folder, "package.json"), "utf8")) as { version: string })
						.version,
			),
		)
		return launcher !== undefined && launcher === program ? launcher : null
	} catch {
		return null
	}
}

const findReadOnlyFolder = async (install: ToolInstall): Promise<string | null> => {
	const folders = [
		install.modules,
		dirname(install.launcherPackage),
		install.launcherPackage,
		install.programPackage,
		// Where the tool keeps its records. npm does not write to the folder above node_modules, which
		// may well be read-only.
		...(install.kind === "npm" ? install.records.map(dirname) : [install.cwd]),
	]
	for (const folder of folders) {
		try {
			await access(folder, constants.W_OK | constants.X_OK)
		} catch {
			return folder
		}
	}
	return null
}

/**
 * Keeps a signal from ending house between the backup and the end of the upgrade, when only house
 * can put the old files back. The first one lets the tool stop by itself, the second one kills it.
 */
const holdSignals = () => {
	let tool: Subprocess | null = null
	let stopped = false
	const stop = (signal: NodeJS.Signals): void => {
		if (stopped) {
			tool?.kill("SIGKILL")
			return
		}
		stopped = true
		console.error("house: stopping the upgrade; press ctrl+c again to stop it right now.")
		// The terminal sends ctrl+c to the tool too. npm finishes its downloads before it stops.
		if (signal !== "SIGINT") tool?.kill(signal)
	}
	const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const
	for (const signal of signals) process.on(signal, stop)
	return {
		isStopped: () => stopped,
		setTool: (child: Subprocess) => {
			tool = child
		},
		release: () => {
			for (const signal of signals) process.off(signal, stop)
		},
	}
}

/** Runs the tool. Returns null when it reports success, or what went wrong. */
const runTool = async (
	install: ToolInstall,
	version: string,
	signals: ReturnType<typeof holdSignals>,
): Promise<string | null> => {
	if (signals.isStopped()) return "it was stopped"
	const child = Bun.spawn([install.tool, ...installArgs(install.kind, version)], {
		cwd: install.cwd,
		env: install.env,
		stdio: ["ignore", "inherit", "inherit"],
	})
	signals.setTool(child)
	const exitCode = await child.exited
	if (signals.isStopped()) return "it was stopped"
	if (child.signalCode !== null) return `${install.kind} was stopped by ${child.signalCode}`
	return exitCode === 0 ? null : `${install.kind} failed with exit code ${exitCode}`
}

/** Checks the files of the running copy, not whichever house comes first on PATH. */
const verify = async (install: ToolInstall, version: string): Promise<string | null> => {
	const installed = await readInstalledVersion(install)
	if (installed !== version) {
		const found = installed === null ? "its files are incomplete" : `it is still ${installed}`
		return `${install.kind} reported success, but this copy is not ${version}: ${found}`
	}
	const child = Bun.spawn([install.program, "--version"], {
		cwd: install.cwd,
		env: install.env,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "ignore",
		timeout: START_LIMIT_MS,
	})
	const reported = (await new Response(child.stdout).text()).trim()
	return (await child.exited) === 0 && reported === version
		? null
		: `the installed house ${version} does not start`
}

const installRelease = async (install: ToolInstall, version: string): Promise<number> => {
	const command = installCommand(install.kind, version)
	const readOnly = await findReadOnlyFolder(install)
	if (readOnly !== null) {
		return fail(
			`you don't have permission to change ${readOnly}, so nothing was changed. ` +
				`Use an account that can change that folder.`,
			[command],
		)
	}

	const signals = holdSignals()
	try {
		return await replaceFiles(install, version, command, signals)
	} finally {
		signals.release()
	}
}

const replaceFiles = async (
	install: ToolInstall,
	version: string,
	command: string,
	signals: ReturnType<typeof holdSignals>,
): Promise<number> => {
	let backup: Backup
	try {
		// npm keeps the platform package inside the main one.
		const folders = new Set([install.launcherPackage])
		if (install.kind === "Bun") folders.add(install.programPackage)
		backup = await backUp([...folders, ...install.records])
	} catch (error) {
		return fail(`could not back up this copy, so nothing was changed (${reasonOf(error)}).`, [
			command,
		])
	}

	console.log(`Upgrading house ${pkg.version} to ${version} with ${install.kind}.`)
	let problem: string | null
	try {
		problem = (await runTool(install, version, signals)) ?? (await verify(install, version))
	} catch (error) {
		problem = reasonOf(error)
	}
	if (problem === null) {
		await backup.remove()
		console.log(`house is now ${version}.`)
		return 0
	}

	try {
		const restored = await backup.restore()
		await backup.remove()
		return fail(
			`could not upgrade: ${problem}. house ${pkg.version} ${restored ? "was put back" : "is unchanged"}.`,
			[command],
		)
	} catch (error) {
		return fail(
			`could not upgrade: ${problem}. Putting house ${pkg.version} back failed too ` +
				`(${reasonOf(error)}); a copy of its files is in ${backup.directory}.`,
			[command],
		)
	}
}

/** Returns the exit code. Every failure leaves the running copy as it was. */
export const upgradeHouse = async (): Promise<number> => {
	const install = await detectInstall()
	if (install.kind === "standalone" || install.kind === "unknown") {
		return fail(
			install.kind === "standalone"
				? `this copy (${install.program}) is a standalone download, which house can't upgrade yet. Nothing was changed.`
				: `can't tell how this copy (${install.program}) was installed, so nothing was changed. ` +
						`Use the tool you installed it with.`,
			manualSteps(install.kind),
		)
	}

	const latest = await fetchLatestRelease(pkg.name, { timeoutMs: REGISTRY_LIMIT_MS })
	if ("problem" in latest) {
		return fail(`could not check npm for a new version (${latest.problem}). Nothing was changed.`, [
			installCommand(install.kind, "latest"),
		])
	}
	const { version } = latest
	if (!isNewer(version, pkg.version)) {
		console.log(`house ${pkg.version} is already up to date.`)
		return 0
	}
	if (!latest.tarballOk) {
		return fail(
			`house ${version} is published, but npm does not serve it yet. Nothing was changed; try again in a few minutes.`,
			[installCommand(install.kind, version)],
		)
	}

	let unlock: ReturnType<typeof lockFolder>
	try {
		unlock = lockFolder(install.modules)
	} catch (error) {
		return fail(`could not lock ${install.modules} (${reasonOf(error)}). Nothing was changed.`, [
			installCommand(install.kind, version),
		])
	}
	if (unlock === null) {
		console.error(
			"house: another upgrade of this copy is running, so this one changed nothing.\n" +
				`If you are sure that none is, run: ${installCommand(install.kind, version)}`,
		)
		return 1
	}
	try {
		// Another upgrade may have finished after this process started.
		const installed = await readInstalledVersion(install)
		if (installed === version) {
			console.log(`house ${version} is already installed.`)
			return 0
		}
		if (installed !== pkg.version) {
			return fail(`the files of this copy are not house ${pkg.version}, so nothing was changed.`, [
				installCommand(install.kind, version),
			])
		}
		return await installRelease(install, version)
	} finally {
		unlock()
	}
}
