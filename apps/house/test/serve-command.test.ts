import { afterEach, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { createServer, type Server, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { Subprocess } from "bun"

/**
 * `house serve <file>` previews a file in the browser. These tests start the
 * real entry point. It runs the update probe too (HOU-106), and the first
 * tests check the three conditions that made lifting the
 * probe out of the TUI acceptable: the notice goes to stderr only, the probe
 * never holds up shutdown, and every opt-out still applies.
 *
 * A fresh cache entry stands in for the registry so the probe resolves
 * without network access. Stub `open`/`xdg-open` keep the preview from
 * launching a real browser, and create `opened` in the test's folder.
 */

const entry = fileURLToPath(new URL("../src/index.tsx", import.meta.url))
const NOTICE = "house 999.0.0 is available"
/** Each test runs a real process for its whole length; bun's 5 s default
 *  is too tight for a cold runner. `waitFor`'s limit stays below this so a
 *  stall reports what it was waiting for. */
const TEST_TIMEOUT_MS = 30_000

interface Running {
	readonly child: Subprocess<"ignore", "pipe", "pipe">
	readonly stdout: () => string
	readonly stderr: () => string
	/** Resolves with the exit code once the process exited and both
	 *  streams are drained. */
	readonly finished: () => Promise<number>
}

let dir: string | null = null
let running: Running | null = null
let proxy: Server | null = null
const proxySockets = new Set<Socket>()

afterEach(async () => {
	running?.child.kill("SIGKILL")
	await running?.child.exited
	running = null
	for (const socket of proxySockets) socket.destroy()
	proxySockets.clear()
	await new Promise<void>((done) => (proxy ? proxy.close(() => done()) : done()))
	proxy = null
	if (dir) await rm(dir, { recursive: true, force: true })
	dir = null
})

const collect = (stream: ReadableStream<Uint8Array>) => {
	let text = ""
	const decoder = new TextDecoder()
	const drained = (async () => {
		for await (const chunk of stream) text += decoder.decode(chunk, { stream: true })
		text += decoder.decode()
	})()
	return { text: () => text, drained }
}

const waitFor = async (check: () => boolean, what: string, limitMs = 20_000): Promise<void> => {
	const deadline = Date.now() + limitMs
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
		await Bun.sleep(20)
	}
}

const setup = async ({ freshCache }: { freshCache: boolean }): Promise<string> => {
	dir = await mkdtemp(join(tmpdir(), "house-serve-"))
	await writeFile(join(dir, "doc.md"), "# Doc\n")
	const bin = join(dir, "bin")
	await mkdir(bin)
	for (const name of ["open", "xdg-open"]) {
		await writeFile(join(bin, name), `#!/bin/sh\ntouch "${join(dir, "opened")}"\n`)
		await chmod(join(bin, name), 0o755)
	}
	if (freshCache) {
		await mkdir(join(dir, "cache", "house"), { recursive: true })
		await writeFile(
			join(dir, "cache", "house", "update-check.json"),
			JSON.stringify({ checkedAt: Date.now(), latestVersion: "999.0.0", tarballOk: true }),
		)
	}
	return dir
}

const startServe = (
	root: string,
	{
		file = "doc.md",
		before = [],
		args = [],
		env = {},
	}: { file?: string; before?: string[]; args?: string[]; env?: Record<string, string> } = {},
): Running => {
	const base = Object.fromEntries(
		Object.entries(process.env).filter(
			([key]) => !key.startsWith("HOUSE_") && key !== "CI" && key !== "NO_UPDATE_NOTIFIER",
		),
	)
	const child = Bun.spawn([process.execPath, entry, ...before, "serve", file, ...args], {
		cwd: root,
		env: {
			...base,
			PATH: `${join(root, "bin")}${delimiter}${process.env.PATH ?? ""}`,
			XDG_CONFIG_HOME: join(root, "config"),
			XDG_CACHE_HOME: join(root, "cache"),
			...env,
		},
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	})
	const stdout = collect(child.stdout)
	const stderr = collect(child.stderr)
	running = {
		child,
		stdout: stdout.text,
		stderr: stderr.text,
		finished: async () => {
			const code = await child.exited
			await Promise.all([stdout.drained, stderr.drained])
			return code
		},
	}
	return running
}

describe("house serve update notice", () => {
	test(
		"prints the notice to stderr only, and still exits cleanly",
		async () => {
			const root = await setup({ freshCache: true })
			const run = startServe(root)
			await waitFor(() => run.stderr().includes(NOTICE), "the update notice on stderr")
			expect(run.stderr()).toContain("npm install -g @carlesandres/house@latest")
			run.child.kill("SIGTERM")
			expect(await run.finished()).toBe(0)
			expect(run.stdout()).toContain("house serving doc.md at http://")
			expect(run.stdout()).not.toContain("is available")
			// Printed once, not again by an exit hook.
			expect(run.stderr().split(NOTICE).length - 1).toBe(1)
		},
		TEST_TIMEOUT_MS,
	)

	test(
		"exits cleanly on SIGTERM while the registry request is still in flight",
		async () => {
			// No cache, and a proxy that accepts the registry connection and
			// never answers: the probe is guaranteed to be pending at shutdown.
			const root = await setup({ freshCache: false })
			let connections = 0
			proxy = createServer((socket) => {
				connections += 1
				proxySockets.add(socket)
				socket.on("error", () => {})
			})
			await new Promise<void>((done) => proxy!.listen(0, "127.0.0.1", done))
			const address = proxy.address()
			if (address === null || typeof address === "string") throw new Error("no proxy port")
			const proxyUrl = `http://127.0.0.1:${address.port}`
			const run = startServe(root, {
				env: {
					HTTPS_PROXY: proxyUrl,
					https_proxy: proxyUrl,
					HTTP_PROXY: proxyUrl,
					http_proxy: proxyUrl,
					NO_PROXY: "",
					no_proxy: "",
				},
			})
			await waitFor(() => connections > 0, "the probe to reach the registry")
			run.child.kill("SIGTERM")
			expect(await run.finished()).toBe(0)
			expect(run.stderr()).not.toContain("is available")
			expect(run.stderr()).not.toContain("house:")
		},
		TEST_TIMEOUT_MS,
	)

	const optOuts: [string, { args?: string[]; env?: Record<string, string> }][] = [
		["--no-update-check", { args: ["--no-update-check"] }],
		["NO_UPDATE_NOTIFIER=1", { env: { NO_UPDATE_NOTIFIER: "1" } }],
		["CI=true", { env: { CI: "true" } }],
	]
	test.each(optOuts)(
		"%s suppresses the notice",
		async (_label, opts) => {
			const root = await setup({ freshCache: true })
			const run = startServe(root, opts)
			await waitFor(() => run.stdout().includes("press ctrl+c to stop"), "the server to start")
			// Negative assertion: give a fresh-cache probe ample time to have
			// printed if it were going to. Without the opt-out it prints within
			// milliseconds of startup (see the first test).
			await Bun.sleep(500)
			run.child.kill("SIGTERM")
			expect(await run.finished()).toBe(0)
			expect(run.stderr()).not.toContain("is available")
			expect(run.stdout()).not.toContain("is available")
		},
		TEST_TIMEOUT_MS,
	)
})

const freePort = async (): Promise<number> => {
	const server = createServer()
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
	const address = server.address()
	await new Promise<void>((done) => server.close(() => done()))
	if (address === null || typeof address === "string") throw new Error("no free port")
	return address.port
}

describe("house serve", () => {
	test(
		"serves the file on the --port it is given",
		async () => {
			const root = await setup({ freshCache: false })
			const port = await freePort()
			const run = startServe(root, { args: ["--port", String(port), "--no-update-check"] })
			await waitFor(() => run.stdout().includes("press ctrl+c to stop"), "the server to start")
			const url = run.stdout().match(/at (http:\/\/\S+)/)?.[1]
			expect(url).toStartWith(`http://localhost:${port}/`)
			const response = await fetch(url!)
			expect(response.status).toBe(200)
			expect(await response.text()).toContain("<h1")
			run.child.kill("SIGTERM")
			expect(await run.finished()).toBe(0)
		},
		TEST_TIMEOUT_MS,
	)

	test(
		"reads options given before the command word",
		async () => {
			const root = await setup({ freshCache: false })
			const port = await freePort()
			const run = startServe(root, { before: ["--port", String(port), "--no-update-check"] })
			await waitFor(() => run.stdout().includes("press ctrl+c to stop"), "the server to start")
			expect(run.stdout()).toContain(`at http://localhost:${port}/`)
			run.child.kill("SIGTERM")
			expect(await run.finished()).toBe(0)
		},
		TEST_TIMEOUT_MS,
	)

	test.each([
		[["--port", "65536"], "65536"],
		[["--port", "abc"], "abc"],
		[["--port=-1"], "-1"],
	])(
		"refuses %j",
		async (args, port) => {
			const root = await setup({ freshCache: false })
			const run = startServe(root, { args })
			await exitedOrStarted(run)
			expect(run.stdout()).toBe("")
			expect(await run.finished()).toBe(2)
			expect(run.stderr()).toBe(`house: --port must be 0-65535, got "${port}"\n`)
		},
		TEST_TIMEOUT_MS,
	)

	test(
		"serves images from the --root folder, not only the file's own folder",
		async () => {
			const root = await setup({ freshCache: false })
			await mkdir(join(root, "notes"))
			await writeFile(join(root, "notes", "page.md"), "# Page\n\n![logo](../logo.png)\n")
			await writeFile(join(root, "logo.png"), "not really a png")

			expect(await fetchLogo(root, "notes/page.md", [])).toBe(404)
			expect(await fetchLogo(root, "notes/page.md", ["--root", "."])).toBe(200)
		},
		TEST_TIMEOUT_MS,
	)
})

/** Serves `file` and returns the status of `logo.png`, at the path the page's `../logo.png` or
 *  `logo.png` points to. */
const fetchLogo = async (root: string, file: string, args: string[]): Promise<number> => {
	const run = startServe(root, { file, args: ["--no-update-check", ...args] })
	await waitFor(() => run.stdout().includes("press ctrl+c to stop"), "the server to start")
	const url = run.stdout().match(/at (http:\/\/\S+)/)![1]!
	// The page's own address, below the token, decides what its relative links reach.
	const page = new URL((await fetch(url, { redirect: "manual" })).headers.get("location")!, url)
	const markdown = await Bun.file(join(root, file)).text()
	const status = (await fetch(new URL(markdown.match(/\(([^)]+)\)/)![1]!, page))).status
	run.child.kill("SIGTERM")
	expect(await run.finished()).toBe(0)
	return status
}

/** A server that starts instead of refusing fails the test at once, not at its time limit. */
const exitedOrStarted = (run: Running): Promise<void> =>
	waitFor(
		() => run.child.exitCode !== null || run.stdout().includes("press ctrl+c to stop"),
		"house to exit or start",
	)

describe("house serve --root", () => {
	// The file is doc.md, in the folder the command runs in; notes/ is beside it.
	test.each([
		[
			["--root", "notes"],
			'house: --root "notes" does not contain "doc.md"; pass a folder that contains the file, or leave out --root to use the file\'s own folder',
			"doc.md",
		],
		[["--root", "missing"], 'house: --root "missing" does not exist', "doc.md"],
		[["--root", "doc.md/inner"], 'house: --root "doc.md/inner" does not exist', "doc.md"],
		[["--root", "doc.md"], 'house: --root "doc.md" is not a folder', "doc.md"],
		[["--root"], "house: --root requires a folder", "doc.md"],
		[["--root", ""], "house: --root requires a folder", "doc.md"],
		[["--root="], "house: --root requires a folder", "doc.md"],
		[["--root", "--no-update-check"], "house: --root requires a folder", "doc.md"],
		// notes/link/.. is the folder the link points to, not notes: the file is other/doc.md.
		[
			["--root", "notes"],
			'house: --root "notes" does not contain "notes/link/../doc.md"; pass a folder that contains the file, or leave out --root to use the file\'s own folder',
			"notes/link/../doc.md",
		],
	])(
		"refuses %j before the server starts",
		async (args, message, file) => {
			const root = await setup({ freshCache: false })
			await mkdir(join(root, "notes"))
			// For the case with "..": a decoy notes/doc.md, and the real file in other/.
			await mkdir(join(root, "other", "dir"), { recursive: true })
			await writeFile(join(root, "other", "doc.md"), "# Other\n")
			await writeFile(join(root, "notes", "doc.md"), "# Decoy\n")
			await symlink(join(root, "other", "dir"), join(root, "notes", "link"))
			const run = startServe(root, { file, args })
			await exitedOrStarted(run)
			expect(run.stdout()).toBe("")
			expect(await run.finished()).toBe(2)
			expect(run.stderr()).toBe(`${message}\n`)
			expect(existsSync(join(root, "opened"))).toBe(false)
		},
		TEST_TIMEOUT_MS,
	)

	// chmod doesn't stop root.
	test.skipIf(process.getuid?.() === 0)(
		"says when it cannot read the --root folder",
		async () => {
			const root = await setup({ freshCache: false })
			await mkdir(join(root, "locked", "inner"), { recursive: true })
			await chmod(join(root, "locked"), 0o000)
			try {
				const run = startServe(root, { args: ["--root", "locked/inner"] })
				await exitedOrStarted(run)
				expect(run.stdout()).toBe("")
				expect(await run.finished()).toBe(2)
				expect(run.stderr()).toBe('house: cannot read --root "locked/inner" (EACCES)\n')
			} finally {
				await chmod(join(root, "locked"), 0o755)
			}
		},
		TEST_TIMEOUT_MS,
	)

	test(
		"serves a file that is inside the folder once links are followed",
		async () => {
			const root = await setup({ freshCache: false })
			await mkdir(join(root, "real", "notes"), { recursive: true })
			await writeFile(join(root, "real", "notes", "page.md"), "# Page\n\n![logo](../logo.png)\n")
			await writeFile(join(root, "real", "logo.png"), "not really a png")
			await symlink(join(root, "real"), join(root, "link"))

			expect(await fetchLogo(root, "real/notes/page.md", ["--root", "link"])).toBe(200)
			expect(await fetchLogo(root, "link/notes/page.md", ["--root", "real"])).toBe(200)
			// A link to a folder below the one --root names, reached through another link to it.
			await mkdir(join(root, "elsewhere"))
			await writeFile(join(root, "elsewhere", "deep.md"), "# Deep\n\n![logo](../logo.png)\n")
			await symlink(join(root, "elsewhere"), join(root, "real", "out"))
			expect(await fetchLogo(root, "link/out/deep.md", ["--root", "real"])).toBe(200)
			// A link outside the folder to a file inside it is served as that file.
			await symlink(join(root, "real", "notes", "page.md"), join(root, "elsewhere", "page.md"))
			expect(await fetchLogo(root, "elsewhere/page.md", ["--root", "real"])).toBe(200)
			await waitFor(() => existsSync(join(root, "opened")), "the browser to open")
		},
		TEST_TIMEOUT_MS,
	)

	test(
		"still serves a file whose path is inside the folder, through a link that leaves it",
		async () => {
			const root = await setup({ freshCache: false })
			await mkdir(join(root, "notes"))
			await mkdir(join(root, "elsewhere"))
			await writeFile(join(root, "notes", "logo.png"), "not really a png")
			await writeFile(join(root, "elsewhere", "far.md"), "# Far\n\n![logo](logo.png)\n")
			await writeFile(join(root, "elsewhere", "deep.md"), "# Deep\n\n![logo](../logo.png)\n")
			// A link to a file elsewhere, and a link to a folder elsewhere.
			await symlink(join(root, "elsewhere", "far.md"), join(root, "notes", "far.md"))
			await symlink(join(root, "elsewhere"), join(root, "notes", "out"))

			expect(await fetchLogo(root, "notes/far.md", ["--root", "notes"])).toBe(200)
			expect(await fetchLogo(root, "notes/out/deep.md", ["--root", "notes"])).toBe(200)
		},
		TEST_TIMEOUT_MS,
	)
})
