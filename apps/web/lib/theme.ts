// The browser bar's colour in each tone: the page's background, --background in app/globals.css.
// app/layout.tsx writes the theme-color tags with these, and the theme toggle updates them.

export type Tone = "dark" | "light"

export const THEME_COLOR: Record<Tone, string> = { light: "#ffffff", dark: "#080808" }
