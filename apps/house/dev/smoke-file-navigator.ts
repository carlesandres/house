#!/usr/bin/env bun

import { access, chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { delimiter, dirname, resolve } from "node:path"
import { launchTerminal } from "tuistory"
import pkg from "../package.json" with { type: "json" }
import { resolveBinaryPath } from "../src/cli/npm-bin.js"
import { hostReleaseTarget } from "./release-targets.ts"
import { checkCodeHighlighting } from "./smoke-code-highlighting.ts"
import { checkOpenCommand } from "./smoke-open-command.ts"
import { checkTempLibraries } from "./smoke-temp-library.ts"

const mode = Bun.argv[2]
if (mode !== "standalone" && mode !== "installed") {
	console.error("usage: bun run dev/smoke-file-navigator.ts standalone|installed")
	process.exit(2)
}

const appRoot = resolve(import.meta.dir, "..")
const target = hostReleaseTarget()
if (!target) throw new Error(`unsupported host ${process.platform}-${process.arch}`)

const run = (cmd: readonly string[]): void => {
	const result = Bun.spawnSync({ cmd: [...cmd], stderr: "inherit", stdout: "inherit" })
	if (!result.success) throw new Error(`command failed (${result.exitCode}): ${cmd.join(" ")}`)
}

const capture = (cmd: readonly string[]): string => {
	const result = Bun.spawnSync({ cmd: [...cmd], stderr: "inherit", stdout: "pipe" })
	if (!result.success) throw new Error(`command failed (${result.exitCode}): ${cmd.join(" ")}`)
	return new TextDecoder().decode(result.stdout).trim()
}

let installRoot: string | null = null
let binary = process.env.HOUSE_FILE_NAVIGATOR_SMOKE_BINARY
if (!binary && mode === "installed") {
	installRoot = await mkdtemp(resolve(tmpdir(), "house-file-navigator-installed-"))
	try {
		const prefix = resolve(installRoot, "prefix")
		const binaryTarball = capture([
			"npm",
			"pack",
			resolve(appRoot, "dist/npm/binaries", target.id),
			"--pack-destination",
			installRoot,
		])
		const mainTarball = capture([
			"npm",
			"pack",
			resolve(appRoot, "dist/npm/main"),
			"--pack-destination",
			installRoot,
		])
		run([
			"npm",
			"install",
			"-g",
			resolve(installRoot, binaryTarball),
			resolve(installRoot, mainTarball),
			"--omit=optional",
			"--prefix",
			prefix,
		])
		binary = resolve(prefix, "bin/house")
	} catch (error) {
		await rm(installRoot, { recursive: true, force: true })
		installRoot = null
		throw error
	}
}
binary ??= resolve(appRoot, "dist/release", target.id, "house")

try {
	await access(binary)
	if (mode === "installed" && target.os === "darwin") {
		const shim = await realpath(binary)
		const program = resolveBinaryPath(`${pkg.name}-${target.id}`, createRequire(shim).resolve)
		run(["codesign", "--verify", "--strict", "--verbose=2", program])
	}
	const sanitizedPath = [
		dirname(binary),
		...(process.env.PATH ?? "")
			.split(delimiter)
			.filter(
				(entry) =>
					entry.length > 0 && entry !== dirname(process.execPath) && !entry.includes(".bun"),
			),
	].join(delimiter)
	const artifactEnv = { ...process.env, PATH: sanitizedPath }
	const version = Bun.spawnSync({
		cmd: [binary, "--version"],
		env: artifactEnv,
		stderr: "pipe",
		stdout: "pipe",
	})
	const versionStdout = new TextDecoder().decode(version.stdout).trim()
	const versionStderr = new TextDecoder().decode(version.stderr).trim()
	if (!version.success || versionStdout !== pkg.version || versionStderr !== "") {
		throw new Error(
			`file-navigator smoke: ${mode} startup failed: exit=${version.exitCode} ` +
				`stdout=${JSON.stringify(versionStdout)} stderr=${JSON.stringify(versionStderr)}`,
		)
	}

	// The internal smoke below skips the TUI boot path, so start the real reader too.
	const startupDirectory = await mkdtemp(resolve(tmpdir(), "house-startup-smoke-"))
	try {
		const startupRoot = resolve(startupDirectory, "root")
		const launcherDirectory = resolve(startupDirectory, "bin")
		await mkdir(startupRoot)
		await mkdir(launcherDirectory)
		await writeFile(resolve(startupRoot, "startup-smoke.md"), "# Startup smoke\n")
		const noopBrowserLauncher = resolve(launcherDirectory, process.platform === "darwin" ? "open" : "xdg-open")
		await writeFile(noopBrowserLauncher, "#!/bin/sh\nexit 0\n")
		await chmod(noopBrowserLauncher, 0o755)
		// The binary writes nothing to the PTY until it has loaded the TUI code and created the
		// renderer (`runTui` in src/index.tsx). By default launchTerminal first waits for any
		// output with its own 5 s limit, which a slow runner can miss, so skip that and wait only
		// for the reader to draw the file name.
		// waitForText returns early with the exit code if the process exits first.
		const session = await launchTerminal({
			command: binary,
			args: ["--no-update-check", "open", startupRoot],
			cwd: startupRoot,
			cols: 120,
			rows: 24,
			env: { ...artifactEnv, PATH: [launcherDirectory, sanitizedPath].join(delimiter) },
			waitForData: false,
		})
		let step = 'TUI did not draw "Startup smoke"'
		try {
			// Last-resort limit for a binary that hangs without drawing or exiting.
			await session.waitForText(/Startup smoke/, { timeout: 15_000 })

			step = "TUI did not serve the preview"
			await session.press(["shift", "o"])
			const screen = await session.waitForText(
				/serving at http:\/\/localhost:\d+\/[0-9a-f]+\/|serve failed/,
				{ timeout: 15_000 },
			)
			const url = screen.match(/http:\/\/localhost:\d+\/[0-9a-f]+\//)?.[0]
			if (url === undefined) throw new Error("the footer reported a failure")
			const urlForIpv4OnlyServer = url.replace("localhost", "127.0.0.1")
			const response = await fetch(urlForIpv4OnlyServer, {
				signal: AbortSignal.timeout(15_000),
			})
			const html = await response.text()
			if (response.status !== 200 || !html.includes("Startup smoke")) {
				throw new Error(`${url} returned ${response.status} without the file's heading`)
			}
			console.log(`file-navigator smoke: ${mode} TUI served the preview`)
		} catch (error) {
			const screen = await session.text({ immediate: true, trimEnd: true }).catch(() => "")
			const exit = session.exitInfo
			const state = exit
				? `exited with code ${exit.exitCode}${exit.signal ? ` (signal ${exit.signal})` : ""}`
				: "still running"
			// The PTY carries stdout and stderr together, so this includes any error the binary printed.
			const output = session.readAll().trim().slice(-4000)
			throw new Error(
				`file-navigator smoke: ${mode} ${step} (process ${state})\n` +
					`screen:\n${screen}\noutput (stdout and stderr):\n${output || "<none>"}`,
				{ cause: error },
			)
		} finally {
			session.close()
		}
	} finally {
		await rm(startupDirectory, { recursive: true, force: true })
	}

	await checkCodeHighlighting(mode, binary, artifactEnv)
	await checkTempLibraries(mode, binary, artifactEnv)
	await checkOpenCommand(mode, binary, artifactEnv)

	const smoke = Bun.spawnSync({
		cmd: [binary],
		env: { ...artifactEnv, HOUSE_INTERNAL_FILE_NAVIGATOR_SMOKE: "1" },
		stderr: "pipe",
		stdout: "pipe",
	})
	const smokeStdout = new TextDecoder().decode(smoke.stdout)
	const smokeStderr = new TextDecoder().decode(smoke.stderr)
	if (smokeStdout) process.stdout.write(smokeStdout)
	if (smokeStderr) process.stderr.write(smokeStderr)
	if (!smoke.success || !smokeStdout.includes("file-navigator smoke: mutation coverage passed")) {
		throw new Error(`file-navigator smoke: ${mode} artifact failed: exit=${smoke.exitCode}`)
	}

	// Only when this script packed dist/npm itself: the caller that passes an installed house has
	// no packages here to upgrade between. CI's `smoke <target>` jobs get the upgrade test this way.
	if (installRoot) {
		run([process.execPath, "run", resolve(import.meta.dir, "smoke-upgrade.ts"), "prebuilt"])
	}
} finally {
	if (installRoot) await rm(installRoot, { recursive: true, force: true })
}

// The PTY session keeps the event loop alive on Linux after close().
process.exit(0)
