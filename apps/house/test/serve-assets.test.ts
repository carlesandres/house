import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startServer, type ServerHandle } from "../src/serve/server.ts"
import { resolvePreviewAsset, type PreviewAssetRefusal } from "../src/serve/static.ts"

const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64")
const png = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
	"base64",
)

let base: string
let root: string
let outside: string

beforeAll(async () => {
	base = await realpath(await mkdtemp(join(tmpdir(), "house-serve-assets-")))
	root = join(base, "root")
	outside = join(base, "outside")
	await mkdir(join(root, "tape"), { recursive: true })
	await mkdir(join(root, "docs"), { recursive: true })
	await mkdir(join(root, "assets"), { recursive: true })
	await mkdir(join(root, ".git"), { recursive: true })
	await mkdir(join(root, "node_modules", "pkg"), { recursive: true })
	await mkdir(join(root, "folder.png"), { recursive: true })
	await mkdir(outside, { recursive: true })
	await writeFile(join(root, "README.md"), "# Demo\n\n![house demo](tape/house.gif)\n")
	await writeFile(join(root, "docs", "guide.md"), "# Guide\n\n![logo](../assets/logo.png)\n")
	await writeFile(join(root, "tape", "house.gif"), gif)
	await writeFile(join(root, "tape", "My Demo.gif"), gif)
	await writeFile(join(root, "assets", "logo.png"), png)
	await writeFile(join(root, ".git", "leak.png"), png)
	await writeFile(join(root, ".hidden.png"), png)
	await writeFile(join(root, "node_modules", "pkg", "icon.png"), png)
	for (const name of [
		"notes.svg",
		"page.html",
		"script.js",
		"style.css",
		"data.json",
		"font.woff",
		"font.woff2",
	]) {
		await writeFile(join(root, name), "<script>alert(1)</script>")
	}
	await writeFile(join(outside, "secret.png"), png)
	await symlink(join(outside, "secret.png"), join(root, "escape.png"))
	await symlink(outside, join(root, "outlink"))
	await symlink(join(root, ".git", "leak.png"), join(root, "sneaky.png"))
	await symlink(join(root, "assets", "logo.png"), join(root, "alias.png"))
})

afterAll(async () => {
	await rm(base, { recursive: true, force: true })
})

describe("resolvePreviewAsset", () => {
	const refusals: [string, string, PreviewAssetRefusal][] = [
		["parent segment", "../outside/secret.png", "hidden"],
		["encoded parent segment", "%2e%2e/outside/secret.png", "hidden"],
		["encoded parent with encoded slash", "%2e%2e%2foutside%2fsecret.png", "hidden"],
		["nested parent segment", "docs/../../outside/secret.png", "hidden"],
		["absolute path", "%2Fetc%2Fpasswd.png", "absolute"],
		["backslash", "..%5Coutside%5Csecret.png", "absolute"],
		["NUL byte", "tape/house.gif%00.png", "nul-byte"],
		["malformed encoding", "tape/%E0%A4%A.gif", "bad-encoding"],
		["dot directory", ".git/leak.png", "hidden"],
		["dotfile", ".hidden.png", "hidden"],
		["node_modules", "node_modules/pkg/icon.png", "hidden"],
		["node_modules in another case", "Node_Modules/pkg/icon.png", "hidden"],
		["double-encoded parent segment", "%252e%252e/outside/secret.png", "missing"],
		["overlong UTF-8 dot", "%c0%ae%c0%ae/outside/secret.png", "bad-encoding"],
		["svg", "notes.svg", "extension"],
		["html", "page.html", "extension"],
		["js", "script.js", "extension"],
		["css", "style.css", "extension"],
		["json", "data.json", "extension"],
		["woff font", "font.woff", "extension"],
		["woff2 font", "font.woff2", "extension"],
		["markdown", "docs/guide.md", "extension"],
		["no extension", "tape", "extension"],
		["symlinked file escaping the root", "escape.png", "outside-root"],
		["symlinked directory escaping the root", "outlink/secret.png", "outside-root"],
		["symlink into a dot directory", "sneaky.png", "hidden"],
		["missing file", "tape/missing.gif", "missing"],
		["directory with an allowed extension", "folder.png", "not-a-file"],
	]
	for (const [name, path, reason] of refusals) {
		test(`refuses ${name}`, async () => {
			expect(await resolvePreviewAsset(root, path)).toEqual({ ok: false, reason })
		})
	}

	test("resolves an allowed file inside the root", async () => {
		expect(await resolvePreviewAsset(root, "tape/My%20Demo.gif")).toEqual({
			ok: true,
			path: join(root, "tape", "My Demo.gif"),
			contentType: "image/gif",
			size: gif.length,
		})
	})

	test("follows a symlink that stays inside the root", async () => {
		const resolved = await resolvePreviewAsset(root, "alias.png")
		expect(resolved).toMatchObject({ ok: true, path: join(root, "assets", "logo.png") })
	})

	test("matches extensions case-insensitively", async () => {
		await writeFile(join(root, "assets", "UPPER.PNG"), png)
		expect(await resolvePreviewAsset(root, "assets/UPPER.PNG")).toMatchObject({
			ok: true,
			contentType: "image/png",
		})
	})
})

/**
 * Sends a request line as-is, so `..` and `%2e%2e` reach the server
 * unnormalized. Resolves on the status line and closes the socket itself
 * rather than waiting for the server to close the connection.
 */
const rawStatus = (port: string, path: string, host = `127.0.0.1:${port}`): Promise<number> =>
	new Promise((resolve, reject) => {
		const socket = connect(Number(port), "127.0.0.1")
		let response = ""
		socket.on("connect", () => {
			socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)
		})
		socket.on("data", (chunk) => {
			response += chunk.toString("latin1")
			const status = response.match(/^HTTP\/1\.1 (\d{3}) /)?.[1]
			if (status !== undefined) {
				socket.destroy()
				resolve(Number(status))
			}
		})
		socket.on("error", reject)
		socket.on("close", () => reject(new Error(`no status line in ${JSON.stringify(response)}`)))
	})

describe("preview server assets", () => {
	let handle: ServerHandle
	let port: string
	let prefix: string

	beforeAll(() => {
		handle = startServer({ path: join(root, "README.md"), root })
		const url = new URL(handle.url)
		port = url.port
		prefix = url.pathname
	})

	afterAll(async () => {
		await handle.stop()
	})

	test("opens at a per-session token that redirects to the document", async () => {
		expect(prefix).toMatch(/^\/[0-9a-f]{32}\/$/)
		const response = await fetch(handle.url, { redirect: "manual" })
		expect(response.status).toBe(302)
		expect(response.headers.get("location")).toBe(`${prefix}README.md`)
		const page = await fetch(handle.url)
		expect(page.status).toBe(200)
		expect(page.url).toBe(`${handle.url}README.md`)
		expect(await page.text()).toContain('src="tape/house.gif"')
	})

	test("serves the README's relative GIF with its type and nosniff", async () => {
		const page = await fetch(handle.url)
		const response = await fetch(new URL("tape/house.gif", page.url))
		expect(response.status).toBe(200)
		expect(response.headers.get("content-type")).toBe("image/gif")
		expect(response.headers.get("x-content-type-options")).toBe("nosniff")
		expect(response.headers.get("content-length")).toBe(String(gif.length))
		expect(Buffer.from(await response.arrayBuffer())).toEqual(gif)
	})

	test("answers HEAD without a body", async () => {
		const response = await fetch(`${handle.url}tape/house.gif`, { method: "HEAD" })
		expect(response.status).toBe(200)
		expect(response.headers.get("content-length")).toBe(String(gif.length))
		expect((await response.arrayBuffer()).byteLength).toBe(0)
	})

	test("resolves ../ from a document in a subfolder against the root", async () => {
		handle.setTarget(join(root, "docs", "guide.md"))
		try {
			const page = await fetch(handle.url)
			expect(page.url).toBe(`${handle.url}docs/guide.md`)
			expect(await page.text()).toContain('src="../assets/logo.png"')
			const response = await fetch(new URL("../assets/logo.png", page.url))
			expect(response.status).toBe(200)
			expect(response.headers.get("content-type")).toBe("image/png")
		} finally {
			handle.setTarget(join(root, "README.md"))
		}
	})

	// Paths are thunks because `outside` is only known once beforeAll runs.
	const refused: [string, () => string][] = [
		["a parent segment", () => "../outside/secret.png"],
		["an encoded parent segment", () => "%2e%2e/outside/secret.png"],
		["an encoded parent with encoded slash", () => "%2e%2e%2foutside%2fsecret.png"],
		["an absolute path", () => encodeURIComponent(join(outside, "secret.png"))],
		["a doubled-slash absolute path", () => `/${join(outside, "secret.png").slice(1)}`],
		["a symlinked file escaping the root", () => "escape.png"],
		["a symlinked directory escaping the root", () => "outlink/secret.png"],
		["a dot directory", () => ".git/leak.png"],
		["a dotfile", () => ".hidden.png"],
		["node_modules", () => "node_modules/pkg/icon.png"],
		["a symlink into a dot directory", () => "sneaky.png"],
		["svg", () => "notes.svg"],
		["html", () => "page.html"],
		["js", () => "script.js"],
		["css", () => "style.css"],
		["a NUL byte", () => "tape/house.gif%00.png"],
		["a missing file", () => "tape/missing.gif"],
		["a directory", () => "folder.png"],
	]
	for (const [name, path] of refused) {
		test(`404s ${name}`, async () => {
			expect(await rawStatus(port, `${prefix}${path()}`)).toBe(404)
		})
	}

	test("sends an earlier document's URL to the current document, and only that", async () => {
		handle.setTarget(join(root, "docs", "guide.md"))
		handle.setTarget(join(root, "README.md"))
		const response = await fetch(`${handle.url}docs/guide.md`, { redirect: "manual" })
		expect(response.status).toBe(302)
		expect(response.headers.get("location")).toBe(`${prefix}README.md`)
		// A link to a markdown file that was never the document stays a 404.
		await writeFile(join(root, "OTHER.md"), "# Other\n")
		expect((await fetch(`${handle.url}OTHER.md`, { redirect: "manual" })).status).toBe(404)
	})

	test("rejects a cross-origin Origin on the asset route", async () => {
		const response = await fetch(`${handle.url}tape/house.gif`, {
			headers: { Origin: "http://evil.example" },
		})
		expect(response.status).toBe(403)
	})

	test("404s files outside the token prefix", async () => {
		expect(await rawStatus(port, "/tape/house.gif")).toBe(404)
		expect(await rawStatus(port, `/${"0".repeat(32)}/tape/house.gif`)).toBe(404)
		expect(await rawStatus(port, "/")).toBe(404)
		expect(await rawStatus(port, `/__house/${"0".repeat(32)}/reload`)).toBe(404)
	})

	test("rejects a Host other than this server's loopback names on every route", async () => {
		const routes = [prefix, `${prefix}README.md`, `${prefix}tape/house.gif`, "/__house/assets/x"]
		for (const route of routes) {
			for (const host of [
				"evil.example",
				`evil.example:${port}`,
				`127.0.0.1:${Number(port) + 1}`,
				"localhost",
			]) {
				expect(await rawStatus(port, route, host)).toBe(403)
			}
		}
		expect(await rawStatus(port, `${prefix}tape/house.gif`, `localhost:${port}`)).toBe(200)
		expect(await rawStatus(port, `${prefix}tape/house.gif`, `127.0.0.1:${port}`)).toBe(200)
	})

	test("live reload announces the document path and follows setTarget", async () => {
		const page = await (await fetch(handle.url)).text()
		const reloadPath = page.match(/<meta name="house-reload-path" content="([^"]+)">/)?.[1]
		expect(reloadPath).toBe(`/__house/${prefix.slice(1, -1)}/reload`)
		const response = await fetch(new URL(reloadPath!, handle.url))
		const reader = response.body!.getReader()
		const decoder = new TextDecoder()
		let received = ""
		const readUntil = async (text: string) => {
			while (!received.includes(text)) {
				const chunk = await reader.read()
				if (chunk.done) throw new Error(`stream ended before ${text}`)
				received += decoder.decode(chunk.value, { stream: true })
			}
		}
		try {
			await readUntil(`event: target\ndata: ${prefix}README.md\n`)
			handle.setTarget(join(root, "docs", "guide.md"))
			await readUntil(`event: reload\ndata: ${prefix}docs/guide.md\n`)
		} finally {
			await reader.cancel()
			handle.setTarget(join(root, "README.md"))
		}
	})
})

describe("preview server root", () => {
	test("defaults to the document's directory", async () => {
		const handle = startServer({ path: join(root, "docs", "guide.md") })
		try {
			const page = await fetch(handle.url)
			expect(page.url).toBe(`${handle.url}guide.md`)
			// `../assets/logo.png` climbs out of the default root, so the
			// browser clamps it outside the token prefix.
			expect((await fetch(new URL("../assets/logo.png", page.url))).status).toBe(404)
		} finally {
			await handle.stop()
		}
	})

	test("falls back to the document's directory when it is outside the root", async () => {
		const handle = startServer({ path: join(root, "README.md"), root: join(root, "docs") })
		try {
			const page = await fetch(handle.url)
			expect(page.url).toBe(`${handle.url}README.md`)
			expect((await fetch(new URL("tape/house.gif", page.url))).status).toBe(200)
		} finally {
			await handle.stop()
		}
	})

	test("setTarget can move the root", async () => {
		const handle = startServer({ path: join(root, "docs", "guide.md") })
		try {
			handle.setTarget(join(root, "docs", "guide.md"), root)
			const page = await fetch(handle.url)
			expect(page.url).toBe(`${handle.url}docs/guide.md`)
			expect((await fetch(new URL("../assets/logo.png", page.url))).status).toBe(200)
		} finally {
			await handle.stop()
		}
	})
})
