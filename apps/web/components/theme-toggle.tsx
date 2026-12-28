"use client"

import { useSyncExternalStore } from "react"

import { Button } from "@/components/ui/button"
import { THEME_COLOR, type Tone } from "@/lib/theme"

// The page follows the system's dark or light setting. The toggle overrides it for this visit by
// setting data-theme on <html> (see app/globals.css) and the browser bar's colour; nothing is
// stored.

const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)")

const listeners = new Set<() => void>()

const currentTone = (): Tone => {
	const chosen = document.documentElement.dataset.theme
	if (chosen === "dark" || chosen === "light") return chosen
	return darkQuery().matches ? "dark" : "light"
}

const subscribe = (listener: () => void) => {
	listeners.add(listener)
	const query = darkQuery()
	query.addEventListener("change", listener)
	return () => {
		listeners.delete(listener)
		query.removeEventListener("change", listener)
	}
}

const setTone = (tone: Tone) => {
	document.documentElement.dataset.theme = tone
	// Both theme-color tags, the light one and the dark one, so the bar ignores the system's setting.
	for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
		meta.content = THEME_COLOR[tone]
	}
	for (const listener of listeners) listener()
}

export function ThemeToggle() {
	const tone = useSyncExternalStore(subscribe, currentTone, () => null)
	if (tone === null) return <span className="h-7 w-[11ch]" aria-hidden="true" />
	const next: Tone = tone === "dark" ? "light" : "dark"
	return (
		<Button
			variant="ghost"
			size="sm"
			onClick={() => setTone(next)}
			className="w-[11ch]"
			aria-label={`Switch to ${next} mode`}
		>
			{next === "dark" ? "dark mode" : "light mode"}
		</Button>
	)
}
