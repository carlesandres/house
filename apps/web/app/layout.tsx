import type { Metadata, Viewport } from "next"
import type { ReactNode } from "react"

import { pageFont } from "@/app/font"
import { DEMO, SITE_URL, TAGLINE } from "@/content/site"
import { THEME_COLOR } from "@/lib/theme"

import "./globals.css"

export const metadata: Metadata = {
	metadataBase: new URL(SITE_URL),
	title: "house: a Markdown reader for the terminal",
	description: TAGLINE,
	alternates: { canonical: "/" },
	openGraph: {
		type: "website",
		url: "/",
		siteName: "house",
		title: "house: a Markdown reader for the terminal",
		description: TAGLINE,
		images: [
			{ url: DEMO.poster, width: DEMO.width, height: DEMO.height, alt: "house in a terminal" },
		],
	},
	twitter: { card: "summary_large_image" },
}

export const viewport: Viewport = {
	colorScheme: "light dark",
	themeColor: [
		{ media: "(prefers-color-scheme: light)", color: THEME_COLOR.light },
		{ media: "(prefers-color-scheme: dark)", color: THEME_COLOR.dark },
	],
}

export default function RootLayout({ children }: { children: ReactNode }) {
	return (
		<html lang="en" className={pageFont.variable}>
			<body>{children}</body>
		</html>
	)
}
