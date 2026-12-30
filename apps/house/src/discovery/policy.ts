import { basename } from "node:path"
import type { DiscoveryPolicy } from "@house/ui/file-navigator"
import type { ShowCategory } from "./show.ts"

/** Folders house never lists anything from, whatever `--show` says. */
export const HARD_SKIPS: readonly string[] = ["node_modules", ".git", ".venv"]

/** Why house leaves a file out of the sidebar, apart from `.gitignore`. */
export type FileExclusion = "skipped-folder" | "hidden-file" | "hidden-folder" | "extension"

interface PolicyInputs {
	readonly show: readonly ShowCategory[]
	readonly extensions: readonly string[]
}

/** The file extensions house lists, each lowercased and starting with a dot. */
export const allowedExtensions = (extensions: readonly string[]): ReadonlySet<string> =>
	new Set([
		".md",
		".markdown",
		...extensions.map((ext) => (ext.startsWith(".") ? ext : `.${ext}`).toLowerCase()),
	])

const parts = (path: string): string[] => path.split(/[\\/]/)

/** True when any part of `path`, the last one included, starts with a dot. */
const hasHiddenPart = (path: string): boolean => parts(path).some((part) => part.startsWith("."))

const extensionOf = (name: string): string => {
	const dot = name.lastIndexOf(".")
	return dot === -1 ? "" : name.slice(dot).toLowerCase()
}

/** True when house reads files with the extension of the one at `path`. */
export const hasAllowedExtension = (extensions: readonly string[]): ((path: string) => boolean) => {
	const allowed = allowedExtensions(extensions)
	return (path) => allowed.has(extensionOf(basename(path)))
}

/**
 * Says why the scanner would leave out the file at a path, an absolute path, or null when it
 * lists it (unless `.gitignore` hides it). Every part of the path counts, even above the root.
 */
export const fileExclusion = ({
	show,
	extensions,
}: PolicyInputs): ((path: string) => FileExclusion | null) => {
	const allowed = allowedExtensions(extensions)
	const showHidden = show.includes("hidden")
	return (path) => {
		const name = basename(path)
		const pathParts = parts(path)
		if (pathParts.some((part) => HARD_SKIPS.includes(part))) return "skipped-folder"
		if (!showHidden) {
			if (name.startsWith(".")) return "hidden-file"
			if (pathParts.some((part) => part.startsWith("."))) return "hidden-folder"
		}
		return allowed.has(extensionOf(name)) ? null : "extension"
	}
}

export const buildDiscoveryPolicy = (
	show: readonly ShowCategory[],
	extensions: readonly string[],
): DiscoveryPolicy => {
	const showHidden = show.includes("hidden")
	const allowed = allowedExtensions(extensions)
	const exclusion = fileExclusion({ show, extensions })
	return {
		revision: `${show.join(",")}|${[...allowed].sort().join(",")}`,
		recursive: true,
		followSymlinks: false,
		respectGitignore: !show.includes("gitignored"),
		// The extension first: it rules out most files without splitting the path.
		includeFile: (path) => allowed.has(extensionOf(basename(path))) && exclusion(path) === null,
		includeDirectory: (path) =>
			!HARD_SKIPS.includes(basename(path)) && (showHidden || !hasHiddenPart(path)),
	}
}
