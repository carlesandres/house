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

export interface PreviewAsset {
	readonly path: string
	readonly contentType: string
}

/** Content type of a decoded, `/`-separated path relative to the root, or `null` if refused. */
const allowedContentType = (path: string): string | null => {
	const segments = path.split("/")
	// Covers `.`, `..`, `.git`, `.env`, … in one rule.
	if (segments.some((s) => s.startsWith(".") || s.toLowerCase() === "node_modules")) return null
	return previewAssetContentTypes.get(extname(segments.at(-1)!).toLowerCase()) ?? null
}

export const isInside = (root: string, path: string): boolean =>
	path.startsWith(root.endsWith(sep) ? root : root + sep)

/**
 * @param root Directory the request is confined to.
 * @param encodedPath URL path below the preview's file prefix, still
 *   percent-encoded and without a leading `/` (e.g. `tape/house.gif`).
 * @returns The file to serve, or `null` for any refusal or missing file.
 */
export const resolvePreviewAsset = async (
	root: string,
	encodedPath: string,
): Promise<PreviewAsset | null> => {
	let decoded: string
	try {
		decoded = decodeURIComponent(encodedPath)
	} catch {
		return null
	}
	// Backslashes are separators on Windows; refuse them rather than reason
	// about them. A leading `/` comes from `%2F` or a doubled slash.
	if (
		decoded.includes("\0") ||
		decoded.includes("\\") ||
		decoded.startsWith("/") ||
		isAbsolute(decoded) ||
		allowedContentType(decoded) === null
	) {
		return null
	}

	const lexicalRoot = resolve(root)
	const candidate = resolve(lexicalRoot, decoded)
	if (!isInside(lexicalRoot, candidate)) return null

	try {
		const realRoot = await realpath(lexicalRoot)
		const realCandidate = await realpath(candidate)
		// Symlinks: re-check what the path really points at, not what it says.
		if (!isInside(realRoot, realCandidate)) return null
		const contentType = allowedContentType(relative(realRoot, realCandidate).split(sep).join("/"))
		if (contentType === null || !(await stat(realCandidate)).isFile()) return null
		return { path: realCandidate, contentType }
	} catch {
		return null
	}
}
