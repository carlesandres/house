// The bundled themes' files as text, by theme id. Loading a string costs almost nothing, so a launch
// parses only the themes it uses (loader.ts). This is JavaScript because TypeScript refuses
// `type: "text"` on a JSON file; theme-files.d.ts gives its type.
import auraJson from "./themes-v2/aura.json" with { type: "text" }
import ayuJson from "./themes-v2/ayu.json" with { type: "text" }
import carbonfoxJson from "./themes-v2/carbonfox.json" with { type: "text" }
import catppuccinJson from "./themes-v2/catppuccin.json" with { type: "text" }
import catppuccinFrappeJson from "./themes-v2/catppuccin-frappe.json" with { type: "text" }
import catppuccinMacchiatoJson from "./themes-v2/catppuccin-macchiato.json" with { type: "text" }
import cobalt2Json from "./themes-v2/cobalt2.json" with { type: "text" }
import cursorJson from "./themes-v2/cursor.json" with { type: "text" }
import draculaJson from "./themes-v2/dracula.json" with { type: "text" }
import everforestJson from "./themes-v2/everforest.json" with { type: "text" }
import flexokiJson from "./themes-v2/flexoki.json" with { type: "text" }
import githubJson from "./themes-v2/github.json" with { type: "text" }
import gruvboxJson from "./themes-v2/gruvbox.json" with { type: "text" }
import kanagawaJson from "./themes-v2/kanagawa.json" with { type: "text" }
import lucentOrngJson from "./themes-v2/lucent-orng.json" with { type: "text" }
import materialJson from "./themes-v2/material.json" with { type: "text" }
import matrixJson from "./themes-v2/matrix.json" with { type: "text" }
import mercuryJson from "./themes-v2/mercury.json" with { type: "text" }
import monokaiJson from "./themes-v2/monokai.json" with { type: "text" }
import nightowlJson from "./themes-v2/nightowl.json" with { type: "text" }
import nordJson from "./themes-v2/nord.json" with { type: "text" }
import oneDarkJson from "./themes-v2/one-dark.json" with { type: "text" }
import opencodeJson from "./themes-v2/opencode.json" with { type: "text" }
import orngJson from "./themes-v2/orng.json" with { type: "text" }
import osakaJadeJson from "./themes-v2/osaka-jade.json" with { type: "text" }
import palenightJson from "./themes-v2/palenight.json" with { type: "text" }
import rosepineJson from "./themes-v2/rosepine.json" with { type: "text" }
import solarizedJson from "./themes-v2/solarized.json" with { type: "text" }
import synthwave84Json from "./themes-v2/synthwave84.json" with { type: "text" }
import tokyonightJson from "./themes-v2/tokyonight.json" with { type: "text" }
import vercelJson from "./themes-v2/vercel.json" with { type: "text" }
import vesperJson from "./themes-v2/vesper.json" with { type: "text" }
import zenburnJson from "./themes-v2/zenburn.json" with { type: "text" }

export const themeFiles = {
	aura: auraJson,
	ayu: ayuJson,
	carbonfox: carbonfoxJson,
	catppuccin: catppuccinJson,
	"catppuccin-frappe": catppuccinFrappeJson,
	"catppuccin-macchiato": catppuccinMacchiatoJson,
	cobalt2: cobalt2Json,
	cursor: cursorJson,
	dracula: draculaJson,
	everforest: everforestJson,
	flexoki: flexokiJson,
	github: githubJson,
	gruvbox: gruvboxJson,
	kanagawa: kanagawaJson,
	"lucent-orng": lucentOrngJson,
	material: materialJson,
	matrix: matrixJson,
	mercury: mercuryJson,
	monokai: monokaiJson,
	nightowl: nightowlJson,
	nord: nordJson,
	"one-dark": oneDarkJson,
	opencode: opencodeJson,
	orng: orngJson,
	"osaka-jade": osakaJadeJson,
	palenight: palenightJson,
	rosepine: rosepineJson,
	solarized: solarizedJson,
	synthwave84: synthwave84Json,
	tokyonight: tokyonightJson,
	vercel: vercelJson,
	vesper: vesperJson,
	zenburn: zenburnJson,
}
