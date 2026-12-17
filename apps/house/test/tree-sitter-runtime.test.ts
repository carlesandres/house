/**
 * Highlighter checks. The build refuses to package house when the Tree-sitter
 * wasm OpenTUI imports cannot resolve, and the TUI's after-first-screen check
 * passes on a working install. What a broken Tree-sitter looks like at
 * runtime is covered in `markdown-broken-highlighter.test.tsx`,
 * `browser.test.tsx` and `pty/broken-highlighter.test.ts`.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { getTreeSitterClient } from "@opentui/core"
import {
	TREE_SITTER_WASM_SPECIFIER,
	assertHighlighterAssets,
	checkMarkdownHighlighter,
	markdownHighlighterNotice,
} from "../src/markdown/highlighter.ts"
import { resetOpenTuiSingletons } from "./helpers/opentui-test-cleanup.ts"
import housePkg from "../package.json" with { type: "json" }

afterEach(async () => {
	const client = getTreeSitterClient()
	await client.destroy()
	resetOpenTuiSingletons()
})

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

describe("checkMarkdownHighlighter", () => {
	test("initializes tree-sitter and highlights bundled markdown and typescript", async () => {
		await checkMarkdownHighlighter()
	})
})

test("the highlighter Notice names the failure", () => {
	expect(markdownHighlighterNotice(new Error("tree-sitter failed to initialize: boom"))).toBe(
		"code highlighting unavailable: tree-sitter failed to initialize: boom",
	)
})
