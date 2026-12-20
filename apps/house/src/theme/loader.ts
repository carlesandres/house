/**
 * The bundled themes, in opencode's V2 format. They come from opencode's own V1 themes (MIT, see
 * dev/third-party-licenses/LICENSE-OPENCODE), converted once with `migrateV1` from @opencode/theme.
 * To add one, save its V2 file in `themes/` and list it here.
 */
import auraJson from "./themes/aura.json" with { type: "json" }
import ayuJson from "./themes/ayu.json" with { type: "json" }
import carbonfoxJson from "./themes/carbonfox.json" with { type: "json" }
import catppuccinJson from "./themes/catppuccin.json" with { type: "json" }
import catppuccinFrappeJson from "./themes/catppuccin-frappe.json" with { type: "json" }
import catppuccinMacchiatoJson from "./themes/catppuccin-macchiato.json" with { type: "json" }
import cobalt2Json from "./themes/cobalt2.json" with { type: "json" }
import cursorJson from "./themes/cursor.json" with { type: "json" }
import draculaJson from "./themes/dracula.json" with { type: "json" }
import everforestJson from "./themes/everforest.json" with { type: "json" }
import flexokiJson from "./themes/flexoki.json" with { type: "json" }
import githubJson from "./themes/github.json" with { type: "json" }
import gruvboxJson from "./themes/gruvbox.json" with { type: "json" }
import kanagawaJson from "./themes/kanagawa.json" with { type: "json" }
import lucentOrngJson from "./themes/lucent-orng.json" with { type: "json" }
import materialJson from "./themes/material.json" with { type: "json" }
import matrixJson from "./themes/matrix.json" with { type: "json" }
import mercuryJson from "./themes/mercury.json" with { type: "json" }
import monokaiJson from "./themes/monokai.json" with { type: "json" }
import nightowlJson from "./themes/nightowl.json" with { type: "json" }
import nordJson from "./themes/nord.json" with { type: "json" }
import oneDarkJson from "./themes/one-dark.json" with { type: "json" }
import opencodeJson from "./themes/opencode.json" with { type: "json" }
import orngJson from "./themes/orng.json" with { type: "json" }
import osakaJadeJson from "./themes/osaka-jade.json" with { type: "json" }
import palenightJson from "./themes/palenight.json" with { type: "json" }
import rosepineJson from "./themes/rosepine.json" with { type: "json" }
import solarizedJson from "./themes/solarized.json" with { type: "json" }
import synthwave84Json from "./themes/synthwave84.json" with { type: "json" }
import tokyonightJson from "./themes/tokyonight.json" with { type: "json" }
import vercelJson from "./themes/vercel.json" with { type: "json" }
import vesperJson from "./themes/vesper.json" with { type: "json" }
import zenburnJson from "./themes/zenburn.json" with { type: "json" }
import type { ThemeDocument } from "@opencode/theme/tui"
import type { ThemeDefinition } from "./types.ts"

interface BundledEntry {
	readonly id: string
	readonly name: string
	/** Not parsed here, which would slow every launch; theme.test.ts checks every file instead. */
	readonly json: unknown
}

const bundled: readonly BundledEntry[] = [
	{ id: "aura", name: "Aura", json: auraJson },
	{ id: "ayu", name: "Ayu", json: ayuJson },
	{ id: "carbonfox", name: "Carbonfox", json: carbonfoxJson },
	{ id: "catppuccin", name: "Catppuccin", json: catppuccinJson },
	{ id: "catppuccin-frappe", name: "Catppuccin Frappe", json: catppuccinFrappeJson },
	{ id: "catppuccin-macchiato", name: "Catppuccin Macchiato", json: catppuccinMacchiatoJson },
	{ id: "cobalt2", name: "Cobalt2", json: cobalt2Json },
	{ id: "cursor", name: "Cursor", json: cursorJson },
	{ id: "dracula", name: "Dracula", json: draculaJson },
	{ id: "everforest", name: "Everforest", json: everforestJson },
	{ id: "flexoki", name: "Flexoki", json: flexokiJson },
	{ id: "github", name: "Github", json: githubJson },
	{ id: "gruvbox", name: "Gruvbox", json: gruvboxJson },
	{ id: "kanagawa", name: "Kanagawa", json: kanagawaJson },
	{ id: "lucent-orng", name: "Lucent Orng", json: lucentOrngJson },
	{ id: "material", name: "Material", json: materialJson },
	{ id: "matrix", name: "Matrix", json: matrixJson },
	{ id: "mercury", name: "Mercury", json: mercuryJson },
	{ id: "monokai", name: "Monokai", json: monokaiJson },
	{ id: "nightowl", name: "Nightowl", json: nightowlJson },
	{ id: "nord", name: "Nord", json: nordJson },
	{ id: "one-dark", name: "One Dark", json: oneDarkJson },
	{ id: "opencode", name: "Opencode", json: opencodeJson },
	{ id: "orng", name: "Orng", json: orngJson },
	{ id: "osaka-jade", name: "Osaka Jade", json: osakaJadeJson },
	{ id: "palenight", name: "Palenight", json: palenightJson },
	{ id: "rosepine", name: "Rosepine", json: rosepineJson },
	{ id: "solarized", name: "Solarized", json: solarizedJson },
	{ id: "synthwave84", name: "Synthwave84", json: synthwave84Json },
	{ id: "tokyonight", name: "Tokyonight", json: tokyonightJson },
	{ id: "vercel", name: "Vercel", json: vercelJson },
	{ id: "vesper", name: "Vesper", json: vesperJson },
	{ id: "zenburn", name: "Zenburn", json: zenburnJson },
]

/** Load all bundled themes, indexed by id. */
export const loadBundledThemes = (): Map<string, ThemeDefinition> =>
	new Map(bundled.map(({ id, name, json }) => [id, { id, name, document: json as ThemeDocument }]))

/**
 * Stub for user-supplied themes. A future release will load these from the
 * XDG config dir and from project-local `.house/themes/`. Until then,
 * returns an empty map.
 */
export const loadUserThemes = async (): Promise<Map<string, ThemeDefinition>> => {
	return new Map()
}

/** Bundled + user themes merged. User themes override built-ins by id. */
export const loadAllThemes = async (): Promise<Map<string, ThemeDefinition>> => {
	const all = loadBundledThemes()
	for (const [id, def] of await loadUserThemes()) all.set(id, def)
	return all
}
