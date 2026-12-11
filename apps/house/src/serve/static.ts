import { realpath, stat } from "node:fs/promises"
import { extname, isAbsolute, relative, resolve, sep } from "node:path"

// No fonts: sanitized Markdown can't carry the styles that would use them.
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

const allowedContentType = (path: string): string | null => {
	const segments = path.split("/")
	if (segments.some((s) => s.startsWith(".") || s.toLowerCase() === "node_modules")) return null
	return previewAssetContentTypes.get(extname(segments.at(-1)!).toLowerCase()) ?? null
}

export const isInside = (root: string, path: string): boolean =>
	path.startsWith(root.endsWith(sep) ? root : root + sep)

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
	// Backslashes are path separators on Windows.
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
		if (!isInside(realRoot, realCandidate)) return null
		const contentType = allowedContentType(relative(realRoot, realCandidate).split(sep).join("/"))
		if (contentType === null || !(await stat(realCandidate)).isFile()) return null
		return { path: realCandidate, contentType }
	} catch {
		return null
	}
}
