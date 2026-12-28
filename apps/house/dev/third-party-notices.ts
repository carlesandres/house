import { readFileSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { resolve } from "node:path"
import { noticeSection, thirdPartyNotices } from "./opentui-native.ts"

/**
 * Licence texts house ships in THIRD_PARTY_NOTICES that no build input carries: Bun's, the LGPL
 * texts of the libraries Bun links statically, the two uucode licences OpenTUI's copy leaves out,
 * and opencode's, for the themes and code that reach house through tui-kit.
 * dev/update-third-party-licenses.ts writes them, with sources.json recording where each one came
 * from and its SHA-256 (ADR 0006).
 */
export const VENDORED_LICENSES_DIR = resolve(import.meta.dir, "third-party-licenses")
export const VENDORED_SOURCES = "sources.json"

/** The Bun that runs the build, which `bun build --compile` puts into the binary. */
export interface BunRuntime {
	readonly version: string
	/** The commit of Bun's `bun-v<version>` tag. */
	readonly revision: string
	/** The oven-sh/WebKit commit, which holds JavaScriptCore, that this Bun is built from. */
	readonly webkit: string
	/** The oven-sh/tinycc commit this Bun is built from. */
	readonly tinycc: string
}

export interface VendoredSources {
	readonly bun: BunRuntime
	readonly uucode: { readonly opentui: string; readonly ghostty: string }
	readonly files: Readonly<Record<string, { readonly url: string; readonly sha256: string }>>
}

interface VendoredLicense {
	readonly file: string
	readonly component: string
	readonly url: (pins: Pick<VendoredSources, "bun" | "uucode">) => string
}

const raw = (repo: string, ref: string, path: string) =>
	`https://raw.githubusercontent.com/${repo}/${ref}/${path}`

export const BUN_LICENSES = [
	{
		file: "BUN-LICENSE.md",
		component: "Bun's LICENSE.md",
		url: ({ bun }) => raw("oven-sh/bun", `bun-v${bun.version}`, "LICENSE.md"),
	},
	{
		file: "LGPL-2.1",
		component: "GNU Lesser General Public License version 2.1, from TinyCC's COPYING",
		url: ({ bun }) => raw("oven-sh/tinycc", bun.tinycc, "COPYING"),
	},
	{
		file: "LGPL-2",
		component: "GNU Library General Public License version 2, from JavaScriptCore's COPYING.LIB",
		url: ({ bun }) => raw("oven-sh/WebKit", bun.webkit, "Source/JavaScriptCore/COPYING.LIB"),
	},
] as const satisfies readonly VendoredLicense[]

export const UUCODE_LICENSES = [
	{
		file: "UUCODE-LICENSE_unicode",
		component: "Unicode data in uucode, from uucode's licenses/LICENSE_unicode",
		url: ({ uucode }) => raw("jacobsandlund/uucode", uucode.opentui, "licenses/LICENSE_unicode"),
	},
	{
		file: "UUCODE-LICENSE_Bjoern_Hoehrmann",
		component: "UTF-8 decoder in uucode, from uucode's licenses/LICENSE_Bjoern_Hoehrmann",
		url: ({ uucode }) =>
			raw("jacobsandlund/uucode", uucode.opentui, "licenses/LICENSE_Bjoern_Hoehrmann"),
	},
] as const satisfies readonly VendoredLicense[]

/** The @opencode/theme release that tui-kit's themes and resolver code come from. */
const kitOpencodeVersion = (): string => {
	const kit = resolve(
		Bun.resolveSync("@carlesandres/tui-kit", import.meta.dir),
		"../../package.json",
	)
	const { dependencies } = JSON.parse(readFileSync(kit, "utf8")) as {
		dependencies: Record<string, string>
	}
	return dependencies["@opencode/theme"]!
}

/** Covers the bundled themes and the code that reads them, both opencode's, through tui-kit. */
export const OPENCODE_LICENSE = {
	file: "LICENSE-OPENCODE",
	component: "opencode: house's themes, and the code from @opencode/theme that reads them",
	url: () => raw("anomalyco/opencode", `v${kitOpencodeVersion()}`, "LICENSE"),
} as const satisfies VendoredLicense

export const VENDORED_LICENSES: readonly VendoredLicense[] = [
	...BUN_LICENSES,
	...UUCODE_LICENSES,
	OPENCODE_LICENSE,
]

export const sha256Hex = (text: string): string =>
	new Bun.CryptoHasher("sha256").update(text).digest("hex")

/** The Bun running this process. */
export const bunRuntime = (): BunRuntime => {
	const { webkit, tinycc } = process.versions as Record<string, string | undefined>
	if (webkit === undefined || tinycc === undefined)
		throw new Error(`Bun ${Bun.version} does not report its WebKit and TinyCC commits`)
	return { version: Bun.version, revision: Bun.revision, webkit, tinycc }
}

/**
 * Reads the vendored licences and checks each against sources.json: none missing, none unknown,
 * none changed by hand.
 */
export const loadVendoredLicenses = async (
	dir: string = VENDORED_LICENSES_DIR,
): Promise<{ readonly sources: VendoredSources; readonly texts: ReadonlyMap<string, string> }> => {
	const sources = (await Bun.file(resolve(dir, VENDORED_SOURCES)).json()) as VendoredSources
	const expected = VENDORED_LICENSES.map(({ file }) => file)
	const present = (await readdir(dir)).filter((file) => file !== VENDORED_SOURCES)
	const missing = expected.filter((file) => !present.includes(file))
	const unknown = present.filter((file) => !expected.includes(file))
	if (missing.length > 0 || unknown.length > 0)
		throw new Error(
			`${dir} does not match VENDORED_LICENSES ` +
				`(missing: ${missing.join(", ") || "none"}; unknown: ${unknown.join(", ") || "none"})`,
		)
	const texts = new Map<string, string>()
	for (const { file, url } of VENDORED_LICENSES) {
		const text = await Bun.file(resolve(dir, file)).text()
		const recorded = sources.files[file]
		if (recorded?.url !== url(sources) || recorded.sha256 !== sha256Hex(text))
			throw new Error(
				`${file} does not match ${VENDORED_SOURCES}; regenerate it with ` +
					"dev/update-third-party-licenses.ts instead of editing it",
			)
		texts.set(file, text)
	}
	return { sources, texts }
}

/** The vendored licences are Bun's: a build on another Bun would ship the wrong ones. */
export const assertBunMatchesNotices = (runtime: BunRuntime, sources: VendoredSources): void => {
	if (runtime.version !== sources.bun.version)
		throw new Error(
			`the Bun notices are for Bun ${sources.bun.version}, but this build runs Bun ` +
				`${runtime.version}. Build with the Bun in .bun-version, or after changing ` +
				".bun-version run dev/update-third-party-licenses.ts with the new Bun.",
		)
}

const rule = "=".repeat(78)
const part = (title: string) => `${rule}\n${title}\n${rule}\n`

/** Facts and source pointers for the Bun runtime in the binary, then its licence texts. */
export const bunNotices = (
	houseVersion: string,
	runtime: BunRuntime,
	texts: ReadonlyMap<string, string>,
): string => {
	const tag = `bun-v${runtime.version}`
	const sections = BUN_LICENSES.map(({ file, component }) =>
		noticeSection(component, file, texts.get(file)!),
	)
	return `${part("Part 1: the Bun runtime")}
house's binary is made with \`bun build --compile\`, which puts the Bun runtime into it:
Bun ${runtime.version} (tag ${tag}, commit ${runtime.revision}).

Bun is under the MIT licence. It statically links other libraries, which its LICENSE.md
below lists. Two of them are under the GNU Lesser General Public License (LGPL):

- JavaScriptCore and other code from WebKit, built from Bun's copy of WebKit. Bun's
  LICENSE.md gives its licence as LGPL-2; JavaScriptCore's COPYING.LIB is the GNU Library
  General Public License, version 2.
- TinyCC, built from Bun's copy of TinyCC, under the LGPL 2.1 (TinyCC's COPYING).

Both licence texts follow Bun's LICENSE.md below.

Source code

- Bun ${runtime.version}: https://github.com/oven-sh/bun/tree/${tag}
- WebKit, with JavaScriptCore, at the commit Bun ${runtime.version} is built from:
  https://github.com/oven-sh/WebKit/tree/${runtime.webkit}
- TinyCC at the commit Bun ${runtime.version} is built from:
  https://github.com/oven-sh/tinycc/tree/${runtime.tinycc}
- house ${houseVersion}: https://github.com/carlesandres/house/tree/v${houseVersion}

Rebuilding house's binary with a changed Bun, JavaScriptCore or TinyCC

1. Build Bun from the source above with your changes. Bun's CONTRIBUTING.md at ${tag}
   describes the build ("Building Bun", and "Building WebKit locally" for JavaScriptCore).
2. Check out house at v${houseVersion} and build the binary for your platform as its
   CONTRIBUTING.md describes, with your Bun first on PATH. \`bun run build:standalone\`
   puts the Bun that runs it into the binary, and refuses a Bun that does not report
   version ${runtime.version}.

${sections.join("\n")}`
}

/** The whole THIRD_PARTY_NOTICES file shipped beside `house`. */
export const releaseNotices = async (options: {
	readonly houseVersion: string
	readonly runtime: BunRuntime
	readonly opentuiLicensesDir: string
	readonly vendoredDir?: string
}): Promise<string> => {
	const { sources, texts } = await loadVendoredLicenses(options.vendoredDir)
	assertBunMatchesNotices(options.runtime, sources)
	const uucode = UUCODE_LICENSES.map(({ file, component }) => ({
		file,
		component,
		text: texts.get(file)!,
	}))
	const opentui = await thirdPartyNotices(options.opentuiLicensesDir, uucode)
	return `Third-party notices for house ${options.houseVersion}

house is under the MIT licence in LICENSE. This binary also holds the third-party code below,
under these notices.

${bunNotices(options.houseVersion, options.runtime, texts)}
${part("Part 2: OpenTUI's native library")}
${opentui}
${part("Part 3: opencode's themes")}
house's themes come from opencode (https://github.com/anomalyco/opencode), converted to its
newer theme format, and house reads them with code copied from opencode's @opencode/theme
package. Both reach house through @carlesandres/tui-kit, which is under the same MIT licence
and copyright as house (LICENSE).

${noticeSection(OPENCODE_LICENSE.component, OPENCODE_LICENSE.file, texts.get(OPENCODE_LICENSE.file)!)}`
}
