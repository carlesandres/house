#!/usr/bin/env bun

/**
 * Downloads the licence texts in dev/third-party-licenses from the exact upstream commits and
 * records each one's URL and SHA-256 in its sources.json (ADR 0006). Run it with the Bun in
 * .bun-version after changing that file, after an OpenTUI upgrade changes the uucode pins in
 * dev/opentui-native.env, and after a tui-kit update changes the version of @opencode/theme it
 * depends on:
 *
 *   bun run --cwd apps/house dev/update-third-party-licenses.ts
 */

import { mkdir, readdir, rm, writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import {
	bunRuntime,
	sha256Hex,
	UUCODE_LICENSES,
	VENDORED_LICENSES,
	VENDORED_LICENSES_DIR,
	VENDORED_SOURCES,
	type VendoredSources,
} from "./third-party-notices.ts"

const repoRoot = resolve(import.meta.dir, "../../..")

const fail = (message: string): never => {
	console.error(`update-third-party-licenses: ${message}`)
	process.exit(1)
}

const pinned = (await Bun.file(resolve(repoRoot, ".bun-version")).text()).trim()
const bun = bunRuntime()
if (bun.version !== pinned)
	fail(`run this with Bun ${pinned} from .bun-version, not Bun ${bun.version}`)

const env = await Bun.file(resolve(import.meta.dir, "opentui-native.env")).text()
const pin = (name: string): string =>
	env.match(new RegExp(`^${name}=([0-9a-f]{40})$`, "m"))?.[1] ??
	fail(`${name} is missing from dev/opentui-native.env`)
const uucode = { opentui: pin("UUCODE_OPENTUI_COMMIT"), ghostty: pin("UUCODE_GHOSTTY_COMMIT") }

const download = async (url: string): Promise<string> => {
	const response = await fetch(url)
	if (!response.ok) fail(`${url} returned HTTP ${response.status}`)
	return response.text()
}

const files: Record<string, { url: string; sha256: string }> = {}
const texts = new Map<string, string>()
for (const { file, url } of VENDORED_LICENSES) {
	const from = url({ bun, uucode })
	const text = await download(from)
	files[file] = { url: from, sha256: sha256Hex(text) }
	texts.set(file, text)
	console.log(`${file} <- ${from}`)
}

// THIRD_PARTY_NOTICES names one set of uucode licences; refuse if Ghostty's copy differs.
for (const { file, url } of UUCODE_LICENSES) {
	const ghostty = url({ bun, uucode: { opentui: uucode.ghostty, ghostty: uucode.ghostty } })
	if ((await download(ghostty)) !== texts.get(file))
		fail(`${ghostty} differs from ${files[file]!.url}: ship both texts`)
}

await mkdir(VENDORED_LICENSES_DIR, { recursive: true })
for (const stale of await readdir(VENDORED_LICENSES_DIR))
	await rm(resolve(VENDORED_LICENSES_DIR, stale))
for (const [file, text] of texts) await writeFile(resolve(VENDORED_LICENSES_DIR, file), text)
const sources: VendoredSources = { bun, uucode, files }
await writeFile(
	resolve(VENDORED_LICENSES_DIR, VENDORED_SOURCES),
	`${JSON.stringify(sources, null, "\t")}\n`,
)
console.log(`wrote ${VENDORED_LICENSES_DIR}`)
