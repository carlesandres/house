/**
 * Build-time check of the Tree-sitter assets OpenTUI needs to colour fenced
 * code blocks: package builds must not succeed unless the wasm path OpenTUI
 * imports resolves. House runs no Tree-sitter check at runtime (HOU-300):
 * since OpenTUI 0.9.0, `<markdown>` parses Markdown natively, and code blocks
 * show plain when Tree-sitter fails. `dev/smoke-code-highlighting.ts` checks both
 * cases on the built binary.
 */
import { createRequire } from "node:module"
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
