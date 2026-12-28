// Everything the page says about house. It describes the released version on npm, not main:
// leave out a feature until the release that ships it. test/content.test.ts checks the install
// commands against README.md and every key against apps/house/src/keymap/browser.ts.
// Text in backticks shows as code.

/** The release the page describes. Bump it when the page is updated for a new release. */
export const RELEASED_VERSION = "0.18.0"

export const SITE_URL = "https://house.carlesandres.com"
export const REPO_URL = "https://github.com/carlesandres/house"
export const NPM_URL = "https://www.npmjs.com/package/@carlesandres/house"
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`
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
		text: "A sidebar lists the Markdown files under the folder, most recently changed first or as a tree, and moving through it shows each file in the reader. Hidden and ignored files stay out unless you ask for them; inside a git repo, house lists what git lists. `D` moves a file to the trash, after asking.",
	},
	{
		title: "Find a file by typing",
		text: "Press `/` and type part of a name or path to narrow the list to the files that match, across nested folders.",
	},
	{
		title: "Formatted, not raw",
		text: "Headings, lists, tables, quotes and task lists are drawn as such, code blocks are coloured, and links can be clicked in terminals that support it. Drag over text to copy it.",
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

/** What the recording shows, for anyone who can't watch it: one step per headline in it. Follows SHOTS in apps/house/dev/demo-scenes.ts. */
export const DEMO_STEPS: readonly string[] = [
	"30+ themes: house shows a folder of Markdown notes about coffee, and pressing t switches its theme from opencode to Orng, Osaka Jade, Palenight, Rosepine and Solarized.",
	"Sorted by date: the sidebar lists the notes under the headings Today, Yesterday, This week and Older. Or as a tree: pressing o groups them under their folders instead.",
	"Find it fast: pressing / and typing pour narrows the list to pour-over.md, and Enter opens it.",
	"Formatted, not raw: the reader shows the recipe's headings, lists, quote and table, and scrolls down to a coloured code block.",
	"Copy with a drag: dragging the mouse over the code block highlights it, and the footer says copied the selection.",
	"Reload in place: another program ticks an item in a checklist, the footer says the file changed on disk, and pressing r shows the item ticked.",
	"Tidy up safely: with old-grinder.md selected, D opens a window asking to move it to the trash. Pressing y moves it, and it leaves the list.",
	"Command palette: ? lists every action with its key, and typing theme narrows the list to Next theme and Previous theme.",
	"Browser preview: the same recipe in a browser, scrolling past its headings, lists and table.",
	"It ends on the name house, the line Read Markdown in your terminal, and the install command.",
]

export const DEMO = {
	webm: "/house-demo.webm",
	mp4: "/house-demo.mp4",
	/** A still from the recording, also the picture for links shared elsewhere. */
	poster: "/house-demo-poster.png",
	/** The size of the video and of the poster, in pixels. */
	width: 1600,
	height: 900,
} as const
