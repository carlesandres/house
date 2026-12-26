// Everything the page says about house. It describes the released version on npm, not main:
// leave out a feature until the release that ships it. test/content.test.ts checks the install
// commands against README.md and every key against apps/house/src/keymap/browser.ts.
// Text in backticks shows as code.

/** The release the page describes. Bump it when the page is updated for a new release. */
export const RELEASED_VERSION = "0.17.0"

export const SITE_URL = "https://house.carlesandres.com"
export const REPO_URL = "https://github.com/carlesandres/house"
export const NPM_URL = "https://www.npmjs.com/package/@carlesandres/house"
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`
export const FONT_URL = "https://openmono.com"
/** The font's licence, served from public/. */
export const FONT_LICENSE_URL = "/fonts/OpenMono/OFL.txt"
export const CHANGELOG_URL = `${REPO_URL}/blob/main/apps/house/CHANGELOG.md`
/** The README as released: the one on main may already describe unreleased features. */
export const README_URL = `${REPO_URL}/tree/v${RELEASED_VERSION}#readme`

/** The opening line, under the name: what house does for the reader. Also the page's description. */
export const TAGLINE =
	"Browse the Markdown files in a folder and read them formatted, without leaving the terminal."

export const INSTALL = {
	npm: "npm install -g @carlesandres/house",
	bun: "bun add -g @carlesandres/house",
} as const

export type PackageManager = keyof typeof INSTALL

export const REQUIREMENTS =
	"For macOS and glibc Linux, on arm64 and x64. Needs Node 22 or newer, or Bun."

export interface Feature {
	readonly title: string
	readonly text: string
}

/** Only what sets house apart from opening the file in an editor, or with cat or a pager. */
export const FEATURES: readonly Feature[] = [
	{
		title: "The whole folder in one list",
		text: "A sidebar lists the Markdown files under the folder, most recently changed first or as a tree, and moving through it shows each file in the reader. Hidden and ignored files stay out unless you ask for them; inside a git repo, house lists what git lists.",
	},
	{
		title: "Find a file by typing",
		text: "Press `/` and type part of a name or path to narrow the list to the files that match, across nested folders.",
	},
	{
		title: "Formatted, not raw",
		text: "Headings, lists, tables, quotes and task lists are drawn as such, code blocks are coloured, and links can be clicked in terminals that support it.",
	},
	{
		title: "Keeps up with changes",
		text: "When another program changes the file you are reading, the footer says so and `r` loads the new text, keeping the same lines at the top of the screen.",
	},
	{
		title: "A browser preview on demand",
		text: "`O` opens a live preview of the file in your browser, with highlighted code, a table of contents and Mermaid diagrams, all served from your machine.",
	},
]

export interface KeyEntry {
	/** The binding's id in apps/house/src/keymap/browser.ts. */
	readonly binding: string
	/** Keys as house names them, each one of that binding's keys. */
	readonly keys: readonly string[]
	readonly action: string
}

/** The keys a first session needs. `?` in house and the README list the rest. */
export const KEYS: readonly KeyEntry[] = [
	{ binding: "filter.open", keys: ["/"], action: "Filter the file list" },
	{ binding: "sidebar.down", keys: ["j", "down"], action: "Next file" },
	{ binding: "sidebar.up", keys: ["k", "up"], action: "Previous file" },
	{ binding: "sidebar.open", keys: ["return"], action: "Open the file" },
	{ binding: "reader.back", keys: ["escape"], action: "Back to the list" },
	{ binding: "serve.current", keys: ["shift+o"], action: "Preview in the browser" },
	{ binding: "palette.open", keys: ["?"], action: "Every action, with its key" },
]

const KEY_NAMES: Readonly<Record<string, string>> = {
	down: "↓",
	up: "↑",
	left: "←",
	right: "→",
	return: "enter",
	escape: "esc",
}

/** How the page shows a key: shift+o as O, the way house's own README writes it. */
export const keyLabel = (key: string): string => {
	const shifted = /^shift\+([a-z])$/.exec(key)
	if (shifted) return shifted[1]!.toUpperCase()
	return KEY_NAMES[key] ?? key
}

export interface Usage {
	readonly command: string
	readonly text: string
}

export const USAGE: readonly Usage[] = [
	{ command: "house", text: "Browse the Markdown files under the current folder." },
	{ command: "house open docs", text: "Browse another folder." },
	{ command: "house open README.md", text: "Start with that file in the reader." },
	{
		command: "house serve README.md",
		text: "Preview a file in the browser, without the terminal interface.",
	},
]

/** What the recording shows, for anyone who can't watch it. Follows apps/house/recordings/house-demo.tape. */
export const DEMO_STEPS: readonly string[] = [
	"house starts in a folder of Markdown notes about coffee. The sidebar on the left lists the files under the heading Today, and the reader on the right shows README.md, with headings, a list, a quote and a table.",
	"Pressing / and typing pour narrows the list to two files, and the reader shows the first one, a pour-over recipe.",
	"Enter opens the recipe and hides the sidebar, so the text gets the full width. The arrow keys scroll down to a coloured code block.",
	"Pressing t twice switches to the Orng theme and then to Osaka Jade.",
	"Ctrl+P opens the command palette, which lists actions such as Filter files, Toggle sidebar, Open in browser and Next theme, each with its key.",
	"Escape closes it, and s shows the sidebar again, still filtered to the two files, then hides it.",
]

export const DEMO = {
	webm: "/house-demo.webm",
	mp4: "/house-demo.mp4",
	/** A still from the start of the recording, also the picture for links shared elsewhere. */
	poster: "/house-demo-poster.png",
	/** The size of the video and of the poster, in pixels. */
	width: 1866,
	height: 1262,
	/** The recording was made with this release, and its header shows it. */
	recordedWith: "0.17.0",
} as const
