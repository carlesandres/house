#!/usr/bin/env bun
/**
 * Serves the static build in out/ (run `bun run build` first), as Vercel will: out/index.html at /,
 * and every other file at its own path. PORT picks the port; 0 or nothing lets the system choose.
 * HOST picks the address, 127.0.0.1 by default. It answers byte ranges, which Safari needs for video.
 */
import { existsSync, statSync } from "node:fs"
import { join, normalize, resolve, sep } from "node:path"

const root = resolve(import.meta.dir, "../out")
if (!existsSync(join(root, "index.html"))) {
	console.error("serve: out/index.html is missing; run `bun run build` first")
	process.exit(1)
}

const fileFor = (pathname: string): string | undefined => {
	let decoded: string
	try {
		decoded = decodeURIComponent(pathname)
	} catch {
		return undefined
	}
	const path = normalize(join(root, decoded))
	if (path !== root && !path.startsWith(root + sep)) return undefined
	for (const candidate of [path, join(path, "index.html"), `${path}.html`]) {
		if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
	}
	return undefined
}

/**
 * One range, `bytes=a-b`, `bytes=a-` or `bytes=-n`, as [start, end] inclusive. null if it is past the
 * end, undefined if the whole file should be sent.
 */
const parseRange = (header: string, size: number): [number, number] | null | undefined => {
	const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
	// Several ranges, or a unit other than bytes: send the whole file, as the standard allows.
	if (match === null || (match[1] === "" && match[2] === "")) return undefined
	const [, from = "", to = ""] = match
	if (from === "") {
		const length = Math.min(Number(to), size)
		return length > 0 ? [size - length, size - 1] : null
	}
	const start = Number(from)
	// A range that ends before it starts is invalid, so it is ignored.
	if (to !== "" && Number(to) < start) return undefined
	if (start >= size) return null
	return [start, to === "" ? size - 1 : Math.min(Number(to), size - 1)]
}

const serveFile = (path: string, request: Request): Response => {
	const file = Bun.file(path)
	const headers = { "Accept-Ranges": "bytes", "Content-Type": file.type }
	const header = request.headers.get("range")
	const range = header === null ? undefined : parseRange(header, file.size)
	if (range === undefined) return new Response(file, { headers })
	if (range === null) {
		return new Response(null, {
			status: 416,
			headers: { ...headers, "Content-Range": `bytes */${file.size}` },
		})
	}
	const [start, end] = range
	return new Response(file.slice(start, end + 1), {
		status: 206,
		headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${file.size}` },
	})
}

const server = Bun.serve({
	hostname: process.env.HOST || "127.0.0.1",
	port: Number(process.env.PORT ?? 0),
	fetch(request) {
		const file = fileFor(new URL(request.url).pathname)
		if (file !== undefined) return serveFile(file, request)
		const notFound = join(root, "404.html")
		return new Response(Bun.file(notFound), { status: 404 })
	},
})

console.log(`serving out/ at ${server.url}`)
