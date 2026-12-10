import type { MermaidEnhancement, MermaidTone } from "../markdown-html/browser.ts"

const metadata = (name: string): string | null =>
	document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? null

let reloadSource: EventSource | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let onVisibilityChange: (() => void) | null = null
let diagramEnhancement: MermaidEnhancement | null = null

const stopReload = () => {
	reloadSource?.close()
	reloadSource = null
	if (reconnectTimer !== null) clearTimeout(reconnectTimer)
	reconnectTimer = null
	if (onVisibilityChange !== null) {
		removeEventListener("visibilitychange", onVisibilityChange)
		onVisibilityChange = null
	}
}

const startReload = () => {
	stopReload()
	const expectedOrigin = metadata("house-preview-origin")
	const reloadPath = metadata("house-reload-path")
	if (
		expectedOrigin === null ||
		reloadPath === null ||
		expectedOrigin !== location.origin ||
		!/^https?:$/.test(location.protocol)
	) {
		return
	}
	// Events carry the current document's path. Follow it when the TUI has
	// retargeted the server; otherwise a `reload` just reloads in place.
	const follow = (data: string, reloadInPlace: boolean) => {
		const next = new URL(data, expectedOrigin)
		if (next.origin !== expectedOrigin) return
		if (next.pathname !== location.pathname) location.replace(next.pathname)
		else if (reloadInPlace) location.reload()
	}
	const connect = () => {
		if (reconnectTimer !== null) {
			clearTimeout(reconnectTimer)
			reconnectTimer = null
		}
		if (document.visibilityState === "hidden" || reloadSource !== null) return
		const events = new EventSource(new URL(reloadPath, expectedOrigin))
		reloadSource = events
		events.addEventListener("target", (event) =>
			follow((event as MessageEvent<string>).data, false),
		)
		events.addEventListener("reload", (event) => follow((event as MessageEvent<string>).data, true))
		events.onerror = () => {
			events.close()
			if (reloadSource === events) reloadSource = null
			if (document.visibilityState === "hidden") return
			reconnectTimer = setTimeout(connect, 500)
		}
	}
	onVisibilityChange = () => {
		if (document.visibilityState === "visible") connect()
	}
	addEventListener("visibilitychange", onVisibilityChange)
	connect()
}

const startDiagrams = async () => {
	const root = document.querySelector<HTMLElement>(".markdown-html")
	const asset = metadata("house-mermaid-asset")
	if (
		root === null ||
		asset === null ||
		root.querySelector('[data-markdown-html-mermaid="true"][data-mermaid-eligible="true"]') === null
	) {
		return
	}
	try {
		const module = (await import(asset)) as typeof import("../markdown-html/browser.ts")
		const tone: MermaidTone = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
		diagramEnhancement = module.enhanceMermaid(root, { tone })
		await diagramEnhancement.done
	} catch {
		const reload = document.createElement("button")
		reload.type = "button"
		reload.className = "markdown-html-diagram-error"
		reload.textContent = "Reload preview to try rendering diagrams again"
		reload.addEventListener("click", () => location.reload())
		root.append(reload)
	}
}

const teardown = () => {
	stopReload()
	diagramEnhancement?.cleanup()
	diagramEnhancement = null
}

addEventListener("pagehide", teardown)
addEventListener("pageshow", () => {
	startReload()
	void startDiagrams()
})
