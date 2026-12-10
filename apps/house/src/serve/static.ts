/**
 * Resolves preview requests for files next to the previewed markdown (images
 * and video) against the root house was launched with.
 *
 * Everything here exists to keep that handler from becoming a general file
 * server: only inert media types, nothing outside the root (after following
 * symlinks), no dotfile path components and no `node_modules`.
 */

import { realpath, stat } from "node:fs/promises"
import { extname, isAbsolute, relative, resolve, sep } from "node:path"

/**
 * Inert images and video only. No SVG (can carry script), HTML, JS or CSS:
 * those would run in, or style, the preview's origin. No fonts either: no
 * preview page can use them.
 */
export const previewAssetContentTypes: ReadonlyMap<string, string> = new Map([
	[".png", "image/png"],
	[".jpg", "image/jpeg"],
	[".jpeg", "image/jpeg"],
	[".gif", "image/gif"],
	[".webp", "image/webp"],
	[".avif", "image/avif"],
	[".mp4", "video/mp4"],
	[".webm", "video/webm"],
])

export type PreviewAssetRefusal =
	| "bad-encoding"
	| "nul-byte"
	| "absolute"
	| "hidden"
	| "extension"
	| "outside-root"
	| "missing"
	| "not-a-file"

export type PreviewAssetResolution =
	| {
			readonly ok: true
			readonly path: string
			readonly contentType: string
			readonly size: number
	  }
	| { readonly ok: false; readonly reason: PreviewAssetRefusal }

const refuse = (reason: PreviewAssetRefusal): PreviewAssetResolution => ({ ok: false, reason })

/** Checks a decoded, `/`-separated path relative to the root. */
const checkRelativePath = (
	path: string,
): { ok: true; contentType: string } | { ok: false; reason: PreviewAssetRefusal } => {
	const segments = path.split("/")
	for (const segment of segments) {
		// Covers `.`, `..`, `.git`, `.env`, … in one rule.
		if (segment.startsWith(".") || segment.toLowerCase() === "node_modules") {
			return { ok: false, reason: "hidden" }
		}
	}
	const contentType = previewAssetContentTypes.get(extname(segments.at(-1)!).toLowerCase())
	if (contentType === undefined) return { ok: false, reason: "extension" }
	return { ok: true, contentType }
}

const isInside = (root: string, path: string): boolean =>
	path.startsWith(root.endsWith(sep) ? root : root + sep)

/**
 * @param root Directory the request is confined to.
 * @param encodedPath URL path below the preview's file prefix, still
 *   percent-encoded and without a leading `/` (e.g. `tape/house.gif`).
 */
export const resolvePreviewAsset = async (
	root: string,
	encodedPath: string,
): Promise<PreviewAssetResolution> => {
	let decoded: string
	try {
		decoded = decodeURIComponent(encodedPath)
	} catch {
		return refuse("bad-encoding")
	}
	if (decoded.includes("\0")) return refuse("nul-byte")
	// Backslashes are separators on Windows; refuse them rather than reason
	// about them. A leading `/` comes from `%2F` or a doubled slash.
	if (decoded.includes("\\") || decoded.startsWith("/") || isAbsolute(decoded)) {
		return refuse("absolute")
	}
	const requested = checkRelativePath(decoded)
	if (!requested.ok) return refuse(requested.reason)

	const lexicalRoot = resolve(root)
	const candidate = resolve(lexicalRoot, decoded)
	if (!isInside(lexicalRoot, candidate)) return refuse("outside-root")

	let realRoot: string
	let realCandidate: string
	try {
		realRoot = await realpath(lexicalRoot)
		realCandidate = await realpath(candidate)
	} catch {
		return refuse("missing")
	}
	// Symlinks: re-check what the path really points at, not what it says.
	if (!isInside(realRoot, realCandidate)) return refuse("outside-root")
	const real = checkRelativePath(relative(realRoot, realCandidate).split(sep).join("/"))
	if (!real.ok) return refuse(real.reason)

	let size: number
	try {
		const stats = await stat(realCandidate)
		if (!stats.isFile()) return refuse("not-a-file")
		size = stats.size
	} catch {
		return refuse("missing")
	}
	return { ok: true, path: realCandidate, contentType: real.contentType, size }
}
