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

/**
 * Why the scanner would leave out the file at `path`, an absolute path, or null when it lists it
 * (unless `.gitignore` hides it). Every part of the path counts, even above the root.
 */
export const fileExclusion = (
	path: string,
	{ show, extensions }: PolicyInputs,
): FileExclusion | null => {
	const name = basename(path)
	if (parts(path).some((part) => HARD_SKIPS.includes(part))) return "skipped-folder"
	if (!show.includes("hidden")) {
		if (name.startsWith(".")) return "hidden-file"
		if (hasHiddenPart(path)) return "hidden-folder"
	}
	const dot = name.lastIndexOf(".")
	const extension = dot === -1 ? "" : name.slice(dot).toLowerCase()
	return allowedExtensions(extensions).has(extension) ? null : "extension"
}

export const buildDiscoveryPolicy = (
	show: readonly ShowCategory[],
	extensions: readonly string[],
): DiscoveryPolicy => {
	const showHidden = show.includes("hidden")
	return {
		revision: `${show.join(",")}|${[...allowedExtensions(extensions)].sort().join(",")}`,
		recursive: true,
		followSymlinks: false,
		respectGitignore: !show.includes("gitignored"),
		includeFile: (path) => fileExclusion(path, { show, extensions }) === null,
		includeDirectory: (path) =>
			!HARD_SKIPS.includes(basename(path)) && (showHidden || !hasHiddenPart(path)),
	}
}
