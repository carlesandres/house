import localFont from "next/font/local"

// The page's only typeface, OpenMono, set on <html> by app/layout.tsx and read through --font-page
// in app/globals.css. This is the one place to change it.
//
// The files are openmono.com's Latin subsets; public/fonts/OpenMono/OFL.txt is their licence and
// must stay with them. A character outside the subset is drawn by the system monospace fonts below.
// adjustFontFallback is off because next/font would otherwise put Arial, a proportional font, first.
export const pageFont = localFont({
	src: [
		{ path: "./OpenMono-Regular-latin.woff2", weight: "400", style: "normal" },
		{ path: "./OpenMono-Bold-latin.woff2", weight: "700", style: "normal" },
	],
	variable: "--font-page",
	adjustFontFallback: false,
	fallback: [
		"ui-monospace",
		"SFMono-Regular",
		"Menlo",
		"Consolas",
		"Liberation Mono",
		"DejaVu Sans Mono",
		"monospace",
	],
})
