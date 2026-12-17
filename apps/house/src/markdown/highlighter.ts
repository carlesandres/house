/**
 * Markdown highlighter checks.
 *
 * Since OpenTUI 0.9.0, `<markdown>` parses Markdown natively and uses
 * Tree-sitter only to colour fenced code blocks, which fall back to plain
 * text when it fails. So a broken Tree-sitter no longer stops house from
 * starting: the TUI checks it after the first screen and shows an error
 * Notice if it fails (HOU-300). Package builds still must not succeed unless
 * the wasm path OpenTUI imports resolves.
 */
import { createRequire } from "node:module"
import { getTreeSitterClient } from "@opentui/core"
import housePkg from "../../package.json" with { type: "json" }

/** Specifier OpenTUI imports from the tree-sitter worker. */
export const TREE_SITTER_WASM_SPECIFIER = "web-tree-sitter/tree-sitter.wasm"

const require = createRequire(import.meta.url)

export type HighlighterAssetOptions = {
	readonly resolveSpecifier?: (specifier: string) => string
	readonly houseWebTreeSitter?: string
	readonly opentuiPeerWebTreeSitter?: string
}

const highlighterUnavailable = (detail: string): Error =>
	new Error(`markdown highlighter unavailable: ${detail}`)

const readHouseWebTreeSitter = (): string => {
	const version = housePkg.dependencies["web-tree-sitter"]
	if (typeof version !== "string" || version.length === 0) {
		throw highlighterUnavailable("house does not declare a web-tree-sitter dependency")
	}
	return version
}

const readOpentuiPeerWebTreeSitter = (): string => {
	const pkg = require("@opentui/core/package.json") as {
		readonly peerDependencies?: { readonly "web-tree-sitter"?: string }
	}
	const peer = pkg.peerDependencies?.["web-tree-sitter"]
	if (typeof peer !== "string" || peer.length === 0) {
		throw highlighterUnavailable("@opentui/core does not declare a web-tree-sitter peer")
	}
	return peer
}

const defaultResolveSpecifier = (specifier: string): string => import.meta.resolve(specifier)

/**
 * Check the install shape OpenTUI needs: house's `web-tree-sitter` pin matches
 * `@opentui/core`'s peer, and `web-tree-sitter/tree-sitter.wasm` resolves.
 */
export const assertHighlighterAssets = (options: HighlighterAssetOptions = {}): void => {
	const resolveSpecifier = options.resolveSpecifier ?? defaultResolveSpecifier
	try {
		resolveSpecifier(TREE_SITTER_WASM_SPECIFIER)
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error)
		throw highlighterUnavailable(`cannot resolve ${TREE_SITTER_WASM_SPECIFIER}: ${detail}`)
	}

	const houseWebTreeSitter = options.houseWebTreeSitter ?? readHouseWebTreeSitter()
	const opentuiPeerWebTreeSitter =
		options.opentuiPeerWebTreeSitter ?? readOpentuiPeerWebTreeSitter()
	if (houseWebTreeSitter !== opentuiPeerWebTreeSitter) {
		throw highlighterUnavailable(
			`web-tree-sitter ${houseWebTreeSitter} does not match @opentui/core peer ${opentuiPeerWebTreeSitter}`,
		)
	}
}

const SMOKE_HIGHLIGHTS = [
	{ label: "markdown", content: "# Title\n", filetype: "markdown" },
	{ label: "typescript", content: "const x = 1\n", filetype: "typescript" },
] as const

/**
 * Initialize OpenTUI's TreeSitterClient and prove bundled parsers work.
 * Rejects with the reason when they don't. The TUI runs it after the first
 * screen (`Browser`'s `checkMarkdownHighlighter`), so nothing waits on it.
 * It does not call `assertHighlighterAssets`: a compiled binary embeds the
 * wasm and has no node_modules to resolve it from, so that check runs at
 * build time only.
 */
export const checkMarkdownHighlighter = async (): Promise<void> => {
	const client = getTreeSitterClient()
	try {
		await client.initialize()
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error)
		throw new Error(`tree-sitter failed to initialize: ${detail}`)
	}
	if (!client.isInitialized()) {
		throw new Error("tree-sitter initialized without becoming ready")
	}
	for (const sample of SMOKE_HIGHLIGHTS) {
		const result = await client.highlightOnce(sample.content, sample.filetype)
		if (result.error) {
			throw new Error(`${sample.label} highlight failed: ${result.error}`)
		}
		if (result.highlights === undefined || result.highlights.length === 0) {
			throw new Error(`${sample.label} highlight returned no tokens`)
		}
	}
}

/** The one-line error Notice for a failed `checkMarkdownHighlighter`. OpenTUI's worker can report
 *  a whole stack, so only its first line is kept. */
export const markdownHighlighterNotice = (error: unknown): string => {
	const detail = error instanceof Error ? error.message : String(error)
	return `code highlighting unavailable: ${detail.split("\n", 1)[0]!.trim()}`
}
