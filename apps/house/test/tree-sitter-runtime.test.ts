/**
 * Build-time highlighter checks: the build refuses to package house when the
 * Tree-sitter wasm OpenTUI imports cannot resolve. What a built binary shows
 * with a working or broken Tree-sitter is checked by
 * `dev/smoke-code-highlighting.ts`.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { TREE_SITTER_WASM_SPECIFIER, assertHighlighterAssets } from "../src/markdown/highlighter.ts"
import housePkg from "../package.json" with { type: "json" }

describe("highlighter assets", () => {
	test("resolves the wasm path OpenTUI imports and matches its peer", () => {
		expect(() => assertHighlighterAssets()).not.toThrow()
		expect(() => import.meta.resolve(TREE_SITTER_WASM_SPECIFIER)).not.toThrow()
		expect(housePkg.dependencies["web-tree-sitter"]).toBe("0.25.10")
		const workspace = Bun.YAML.parse(
			readFileSync(new URL("../../../pnpm-workspace.yaml", import.meta.url), "utf8"),
		) as { overrides: Record<string, string> }
		expect(workspace.overrides["web-tree-sitter"]).toBe(housePkg.dependencies["web-tree-sitter"])
	})

	test("fails when the wasm specifier cannot resolve", () => {
		expect(() =>
			assertHighlighterAssets({
				resolveSpecifier: () => {
					throw new Error("Cannot find module 'web-tree-sitter/tree-sitter.wasm'")
				},
			}),
		).toThrow(/cannot resolve web-tree-sitter\/tree-sitter\.wasm/)
	})

	test("fails when house's web-tree-sitter pin drifts from OpenTUI's peer", () => {
		expect(() =>
			assertHighlighterAssets({
				houseWebTreeSitter: "0.27.0",
				opentuiPeerWebTreeSitter: "0.25.10",
			}),
		).toThrow(/web-tree-sitter 0\.27\.0 does not match @opentui\/core peer 0\.25\.10/)
	})
})
