// The built page's accessibility, in Chromium: an axe-core scan, what a screen reader is given (the
// browser's accessibility tree), keyboard use, and reduced motion. It serves out/, so build first;
// `bun run test:preview` at the root does. Its name keeps it out of plain `bun test`, which needs
// no browser.
/// <reference lib="dom" />
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright"

import { CHANGELOG_URL, DEMO_STEPS, INSTALL } from "../content/site"

const TIMEOUT = 30_000
const DESKTOP = 1280
const PHONE = 390

const server = Bun.spawn(["bun", "run", "dev/serve.ts"], {
	cwd: new URL("..", import.meta.url).pathname,
	env: { ...process.env, PORT: "0" },
	stdout: "pipe",
})
let url = ""
let browser: Browser

beforeAll(async () => {
	const reader = server.stdout.getReader()
	const { value } = await reader.read()
	reader.releaseLock()
	url = /at (http\S+)/.exec(new TextDecoder().decode(value))?.[1] ?? ""
	if (url === "") throw new Error("serve printed no address; run `bun run build` first")
	// AudioVideoTracks lets the test see that the recording has no sound to caption.
	browser = await chromium.launch({ args: ["--enable-blink-features=AudioVideoTracks"] })
})

afterAll(async () => {
	await browser?.close()
	server.kill()
})

const open = async (options: BrowserContextOptions & { width?: number } = {}): Promise<Page> => {
	const { width = DESKTOP, ...rest } = options
	const context = await browser.newContext({ viewport: { width, height: 900 }, ...rest })
	// Fail fast, well inside a test's own limit.
	context.setDefaultTimeout(5_000)
	const page = await context.newPage()
	await page.goto(url)
	// The copy button appears once the page has hydrated.
	await page.getByRole("button", { name: "Copy the install command" }).waitFor()
	return page
}

const close = (page: Page) => page.context().close()

/** Polls until check() is true, or fails after the limit. */
const waitFor = async (check: () => Promise<boolean>, what: string, limit = 10_000) => {
	const end = Date.now() + limit
	while (!(await check())) {
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
		await Bun.sleep(50)
	}
}

interface AXNode {
	role: string
	name: string
	description: string
	props: Record<string, unknown>
}

/** The accessibility tree Chromium gives assistive technology, without the nodes it ignores. */
const axTree = async (page: Page): Promise<AXNode[]> => {
	const cdp = await page.context().newCDPSession(page)
	const { nodes } = (await cdp.send("Accessibility.getFullAXTree")) as {
		nodes: {
			ignored: boolean
			role?: { value: string }
			name?: { value: string }
			description?: { value: string }
			properties?: { name: string; value: { value: unknown } }[]
		}[]
	}
	await cdp.detach()
	return nodes
		.filter((node) => !node.ignored)
		.map((node) => ({
			role: node.role?.value ?? "",
			name: node.name?.value ?? "",
			description: node.description?.value ?? "",
			props: Object.fromEntries((node.properties ?? []).map((p) => [p.name, p.value.value])),
		}))
}

const only = (nodes: AXNode[], role: string, name?: string): AXNode => {
	const found = nodes.filter(
		(node) => node.role === role && (name === undefined || node.name === name),
	)
	expect(found.map((node) => `${node.role} "${node.name}"`)).toEqual([
		`${role} "${name ?? found[0]?.name ?? ""}"`,
	])
	return found[0]!
}

/**
 * The contrast of an element's text colour, or its outline's, with the first opaque background
 * behind it, as WCAG computes it. An outline is drawn outside the element, so its background is the
 * parent's. Runs in the page.
 */
const contrastIn = (element: Element, of: "color" | "outlineColor"): number => {
	const parse = (value: string): number[] => {
		const match = /^rgba?\(([\d.]+),? ([\d.]+),? ([\d.]+)(?:,? \/? ?([\d.]+))?\)$/.exec(value)
		if (match === null) throw new Error(`unexpected colour ${value}`)
		return match.slice(1).map((part) => (part === undefined ? 1 : Number(part)))
	}
	const luminance = ([r = 0, g = 0, b = 0]: number[]) => {
		const linear = (c: number) => {
			const s = c / 255
			return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
		}
		return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
	}
	const color = parse(getComputedStyle(element)[of])
	if (color[3] !== 1) throw new Error(`${of} is not opaque: ${color.join(",")}`)
	let behind: Element | null = of === "outlineColor" ? element.parentElement : element
	let background: number[] = [255, 255, 255, 0]
	while (behind !== null && background[3] === 0) {
		background = parse(getComputedStyle(behind).backgroundColor)
		behind = behind.parentElement
	}
	if (background[3] !== 1) throw new Error(`background is not opaque: ${background.join(",")}`)
	const [lighter, darker] = [luminance(color), luminance(background)].sort((a, b) => b - a)
	return (lighter! + 0.05) / (darker! + 0.05)
}

describe("axe-core", () => {
	interface AxeNode {
		target: string[]
		html: string
		failureSummary?: string
		any: { data?: { messageKey?: string } | null }[]
	}
	interface AxeResult {
		id: string
		nodes: AxeNode[]
	}
	const axePath = Bun.resolveSync("axe-core/axe.min.js", import.meta.dir)

	for (const colorScheme of ["light", "dark"] as const) {
		for (const width of [DESKTOP, PHONE]) {
			test(
				`no violations, ${colorScheme}, ${width} px wide`,
				async () => {
					const page = await open({ colorScheme, width })
					// Make sure the tone is the one asked for, so the contrast is checked in it.
					expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
						colorScheme === "light" ? "rgb(255, 255, 255)" : "rgb(8, 8, 8)",
					)
					// Scan the demo's steps too.
					await page.getByText("What the recording shows").click()
					await page.addScriptTag({ path: axePath })
					const { violations, incomplete } = await page.evaluate(
						() =>
							(
								window as unknown as {
									axe: { run: (...args: unknown[]) => Promise<Record<string, AxeResult[]>> }
								}
							).axe.run(document, {
								runOnly: {
									type: "tag",
									values: [
										"wcag2a",
										"wcag2aa",
										"wcag21a",
										"wcag21aa",
										"wcag22a",
										"wcag22aa",
										"best-practice",
									],
								},
								resultTypes: ["violations", "incomplete"],
							}) as Promise<{ violations: AxeResult[]; incomplete: AxeResult[] }>,
					)
					const summary = (results: AxeResult[]) =>
						results.flatMap((result) =>
							result.nodes.map(
								(node) => `${result.id}: ${node.target.join(" ")}: ${node.failureSummary}`,
							),
						)
					// Known: on a wide screen the footer's Changelog link is a small target (WCAG 2.5.8),
					// too close to the line below it. Moving the lines apart changes the look, so it is left
					// for a decision. This fails once it is fixed, so the exception goes with it.
					const known = violations.filter(
						(result) =>
							width === DESKTOP &&
							result.id === "target-size" &&
							result.nodes.length === 1 &&
							result.nodes[0]!.html.includes(`href="${CHANGELOG_URL}"`),
					)
					const footerIssue = "footer Changelog link too small (drop the exception once fixed)"
					expect({ [footerIssue]: known.length }).toEqual({
						[footerIssue]: width === DESKTOP ? 1 : 0,
					})
					expect(summary(violations.filter((result) => !known.includes(result)))).toEqual([])

					// What axe can't decide, settled here. Anything else it can't decide fails, to be
					// settled with a check of its own.
					expect(
						incomplete
							.map((result) => result.id)
							.filter((id) => id !== "color-contrast" && id !== "video-caption"),
					).toEqual([])
					// color-contrast: axe skips text with no letters, such as ⌂, ↑ and ↓ ("nonBmp"), and
					// the check below measures it. Any other reason fails.
					const contrast = incomplete.find((result) => result.id === "color-contrast")
					for (const node of contrast?.nodes ?? []) {
						const selector = node.target.join(" ")
						const reasons = node.any.map((check) => check.data?.messageKey)
						expect({ selector, reasons }).toEqual({ selector, reasons: ["nonBmp"] })
						const ratio = await page.locator(selector).evaluate(contrastIn, "color" as const)
						expect({ selector, enough: ratio >= 4.5 }).toEqual({ selector, enough: true })
					}
					// video-caption is settled in "the recording has no sound, and is described".
					await close(page)
				},
				TIMEOUT,
			)
		}
	}
})

describe("what a screen reader is given", () => {
	test(
		"language, landmarks and headings",
		async () => {
			const page = await open()
			expect(await page.evaluate(() => document.documentElement.lang)).toBe("en")
			const nodes = await axTree(page)
			only(nodes, "banner")
			only(nodes, "main")
			only(nodes, "contentinfo")
			only(nodes, "navigation", "Project")

			const headings = nodes
				.filter((node) => node.role === "heading")
				.map((node) => ({ name: node.name, level: Number(node.props.level) }))
			expect(headings.filter((heading) => heading.level === 1)).toEqual([
				{ name: "house", level: 1 },
			])
			expect(headings[0]).toEqual({ name: "house", level: 1 })
			// Never skips a level on the way down.
			for (const [index, heading] of headings.entries()) {
				const previous = headings[index - 1]?.level ?? 0
				expect({ heading: heading.name, deeper: heading.level - previous <= 1 }).toEqual({
					heading: heading.name,
					deeper: true,
				})
			}
			await close(page)
		},
		TIMEOUT,
	)

	test(
		"every control has a useful name and role",
		async () => {
			const page = await open()
			const nodes = await axTree(page)
			const links = nodes.filter((node) => node.role === "link")
			expect(links.length).toBeGreaterThan(5)
			const targets = new Map<string, unknown>()
			for (const link of links) {
				expect(link.name).not.toMatch(/^\s*$|^(click here|here|link|more|read more)$/i)
				// The same name always goes to the same place.
				if (targets.has(link.name))
					expect({ [link.name]: link.props.url }).toEqual({ [link.name]: targets.get(link.name) })
				targets.set(link.name, link.props.url)
			}
			for (const button of nodes.filter((node) => node.role === "button")) {
				expect(button.name).not.toBe("")
			}
			only(nodes, "button", "Switch to dark mode")
			only(nodes, "button", "Copy the install command")
			only(nodes, "DisclosureTriangle", "What the recording shows")

			// The install choice: a named group of two radio buttons, npm chosen.
			only(nodes, "group", "Install with")
			const radios = nodes.filter((node) => node.role === "radio")
			expect(radios.map((radio) => [radio.name, radio.props.checked])).toEqual([
				["npm", "true"],
				["Bun", "false"],
			])
			await close(page)
		},
		TIMEOUT,
	)

	test(
		"the recording has no sound, and is described",
		async () => {
			const page = await open()
			// With the steps folded away, as the page starts.
			const video = only(await axTree(page), "Video", "Recording of house in a terminal")
			expect(video.description).toBe(DEMO_STEPS.join(" "))

			// A video with no sound needs no captions, only the description (WCAG 1.2.1).
			for (const source of await page
				.locator("video source")
				.evaluateAll((sources) => sources.map((source) => (source as HTMLSourceElement).src))) {
				const tracks = await page.evaluate(async (src) => {
					const element = document.createElement("video")
					element.preload = "metadata"
					element.src = src
					await new Promise((resolve, reject) => {
						element.onloadedmetadata = resolve
						element.onerror = () => reject(new Error(`cannot load ${src}`))
					})
					const media = element as HTMLVideoElement & {
						audioTracks: { length: number }
						videoTracks: { length: number }
					}
					return { audio: media.audioTracks.length, video: media.videoTracks.length }
				}, source)
				expect({ source, ...tracks }).toEqual({ source, audio: 0, video: 1 })
			}
			await close(page)
		},
		TIMEOUT,
	)
})

describe("keyboard", () => {
	interface Stop {
		label: string
		top: number
		bottom: number
		/** Contrast of the focus outline with what is behind it, or 0 for none. */
		outline: number
		width: number
		height: number
	}

	/** The focused control, labelled as controls() labels it. Runs in the page. */
	const focused = (): string | undefined => {
		const element = document.activeElement
		if (element === null || element === document.body) return undefined
		const label =
			element instanceof HTMLInputElement
				? `radio ${element.value}`
				: (element.getAttribute("aria-label") ?? (element as HTMLElement).innerText)
		return `${element.tagName.toLowerCase()} ${label.trim()}`
	}

	const stopHere = async (page: Page): Promise<Stop | undefined> => {
		const label = await page.evaluate(focused)
		if (label === undefined) return undefined
		// A radio button is hidden; its label shows the focus.
		const shown = await page.evaluateHandle(() => {
			const active = document.activeElement!
			return active.matches("input[type=radio]") ? active.closest("label")! : active
		})
		const box = await shown.evaluate((element) => {
			const rect = element.getBoundingClientRect()
			const style = getComputedStyle(element)
			return {
				top: rect.top + window.scrollY,
				bottom: rect.bottom + window.scrollY,
				width: rect.width,
				height: rect.height,
				outlined: style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) >= 2,
			}
		})
		const outline = box.outlined ? await shown.evaluate(contrastIn, "outlineColor" as const) : 0
		return { label, ...box, outline }
	}

	/** Every stop Tab makes, from the top of the page until focus leaves it again. */
	const tabThrough = async (page: Page, key = "Tab"): Promise<Stop[]> => {
		const stops: Stop[] = []
		for (let presses = 0; presses < 60; presses++) {
			await page.keyboard.press(key)
			const stop = await stopHere(page)
			if (stop === undefined) return stops
			// The video's own controls are several stops inside one element.
			if (stops.at(-1)?.label !== stop.label) stops.push(stop)
		}
		throw new Error(`focus never left the page: ${stops.map((stop) => stop.label).join(", ")}`)
	}

	/** Every control a visitor can use, in the page's order, as tabThrough labels them. */
	const controls = (page: Page) =>
		page.evaluate(() => {
			const seen = new Set<string>()
			const labels: string[] = []
			for (const element of document.querySelectorAll<HTMLElement>(
				"a[href], button, input, summary, video[controls], [tabindex]:not([tabindex='-1'])",
			)) {
				if (element instanceof HTMLInputElement) {
					// A radio group is one stop, at its checked button.
					if (seen.has(element.name)) continue
					seen.add(element.name)
					const checked = document.querySelector<HTMLInputElement>(
						`input[name="${element.name}"]:checked`,
					)!
					labels.push(`input radio ${checked.value}`)
					continue
				}
				const label = element.getAttribute("aria-label") ?? element.innerText
				labels.push(`${element.tagName.toLowerCase()} ${label.trim()}`)
			}
			return labels
		})

	for (const width of [DESKTOP, PHONE]) {
		test(
			`Tab reaches every control in order, with visible focus, and leaves the page; ${width} px`,
			async () => {
				const page = await open({ width, reducedMotion: "reduce" })
				const stops = await tabThrough(page)
				expect(stops.map((stop) => stop.label)).toEqual(await controls(page))
				for (const [index, stop] of stops.entries()) {
					// Visible: on screen, and outlined with enough contrast (WCAG 1.4.11, 2.4.7). The
					// video's controls are the browser's own, with its own focus ring.
					if (stop.label.startsWith("video")) continue
					expect({ stop: stop.label, big: stop.width >= 8 && stop.height >= 8 }).toEqual({
						stop: stop.label,
						big: true,
					})
					expect({ stop: stop.label, outlined: stop.outline >= 3 }).toEqual({
						stop: stop.label,
						outlined: true,
					})
					// Down the page, never back up it.
					const previous = stops[index - 1]
					if (previous !== undefined) {
						expect({ stop: stop.label, below: stop.bottom > previous.top }).toEqual({
							stop: stop.label,
							below: true,
						})
					}
				}
				// Shift+Tab goes back the same way.
				const back = await tabThrough(page, "Shift+Tab")
				expect(back.map((stop) => stop.label)).toEqual(stops.map((stop) => stop.label).reverse())
				await close(page)
			},
			TIMEOUT,
		)
	}

	const tabTo = async (page: Page, label: string) => {
		for (let presses = 0; presses < 60; presses++) {
			await page.keyboard.press("Tab")
			if ((await page.evaluate(focused)) === label) return
		}
		throw new Error(`Tab never reached ${label}`)
	}

	test(
		"the skip link, the install choice and the copy button work with keys",
		async () => {
			const page = await open({ reducedMotion: "reduce" })
			await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
			await tabTo(page, "a Skip to the content")
			await page.keyboard.press("Enter")
			expect(await page.evaluate(() => document.activeElement?.id)).toBe("main")

			const command = page.locator("fieldset pre")
			expect(await command.innerText()).toBe(`$ ${INSTALL.npm}`)
			await tabTo(page, "input radio npm")
			await page.keyboard.press("ArrowRight")
			expect(await command.innerText()).toBe(`$ ${INSTALL.bun}`)
			const radios = (await axTree(page)).filter((node) => node.role === "radio")
			expect(radios.map((radio) => [radio.name, radio.props.checked])).toEqual([
				["npm", "false"],
				["Bun", "true"],
			])

			// The message is announced: it appears in a live region that was there before it.
			const regions = await page.evaluateHandle(() => [
				...document.querySelectorAll(
					"[role=status], [role=alert], [role=log], [aria-live]:not([aria-live=off])",
				),
			])
			await page.keyboard.press("Tab")
			expect(await page.evaluate(focused)).toBe("button Copy the install command")
			await page.keyboard.press("Enter")
			await waitFor(
				() =>
					regions.evaluate((before) => before.some((region) => region.textContent === "Copied")),
				"Copied in a live region",
			)
			expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(INSTALL.bun)
			await close(page)
		},
		TIMEOUT,
	)

	test(
		"the theme toggle, the video and the steps work with keys",
		async () => {
			const page = await open({ reducedMotion: "reduce" })
			await tabTo(page, "button Switch to dark mode")
			await page.keyboard.press("Space")
			await waitFor(
				async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === "dark",
				"the dark tone",
			)
			expect(await page.evaluate(focused)).toBe("button Switch to light mode")

			const paused = () =>
				page.locator("video").evaluate((video) => (video as HTMLVideoElement).paused)
			expect(await paused()).toBe(true)
			await tabTo(page, "video Recording of house in a terminal")
			await page.keyboard.press("Space")
			await waitFor(async () => !(await paused()), "the video to play")
			await page.keyboard.press("Space")
			await waitFor(paused, "the video to pause")

			await tabTo(page, "summary What the recording shows")
			await page.keyboard.press("Enter")
			expect(
				await page.locator("details").evaluate((details) => (details as HTMLDetailsElement).open),
			).toBe(true)
			await close(page)
		},
		TIMEOUT,
	)
})

describe("reduced motion", () => {
	const playing = (page: Page) =>
		page.locator("video").evaluate((video) => {
			const element = video as HTMLVideoElement
			return !element.paused && element.currentTime > 0
		})

	test(
		"with it on, the video waits for play and nothing animates",
		async () => {
			const page = await open({ reducedMotion: "reduce" })
			// Give it time to start by itself, which it must not.
			await Bun.sleep(1000)
			expect(await playing(page)).toBe(false)
			expect(
				await page.locator("video").evaluate((video) => (video as HTMLVideoElement).autoplay),
			).toBe(false)
			// Nothing moves now, nor when something changes: no CSS animations or transitions, and
			// no smooth scrolling.
			await page.keyboard.press("Tab")
			await page.getByText("What the recording shows").click()
			const moving = await page.evaluate(() => [
				...document.getAnimations().map((animation) => `animation ${animation.constructor.name}`),
				...[...document.querySelectorAll("*")].flatMap((element) => {
					// What isn't drawn can't move.
					if (element.getClientRects().length === 0) return []
					const style = getComputedStyle(element)
					const moves =
						style.animationName !== "none" ||
						style.transitionDuration.split(",").some((d) => Number.parseFloat(d) > 0)
					return moves ? [`${element.tagName.toLowerCase()}.${element.className}`] : []
				}),
				...(getComputedStyle(document.documentElement).scrollBehavior === "smooth"
					? ["smooth scrolling"]
					: []),
			])
			expect(moving).toEqual([])
			await close(page)
		},
		TIMEOUT,
	)

	test(
		"without it, the video plays by itself, and turning it on pauses the video",
		async () => {
			// Shows that the test above would see the video start.
			const page = await open({ reducedMotion: "no-preference" })
			await waitFor(() => playing(page), "the video to start")
			await page.emulateMedia({ reducedMotion: "reduce" })
			await waitFor(
				() => page.locator("video").evaluate((video) => (video as HTMLVideoElement).paused),
				"the video to pause",
			)
			await close(page)
		},
		TIMEOUT,
	)
})
