import type { ThemeDocument } from "@opencode/theme/tui"

/** Light or dark mode selector. Some themes only have one of the two, and use it for both. */
export type Tone = "dark" | "light"

/** Registry entry for a theme; what the loader returns. */
export interface ThemeDefinition {
	readonly id: string
	readonly name: string
	/** The theme in opencode's V2 format, as saved in `themes-v2/`. */
	readonly document: ThemeDocument
}
