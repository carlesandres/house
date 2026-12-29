/// <reference lib="dom" />
/**
 * Cuts the takes that dev/record-demo.ts recorded into the earlier, VHS-based demo video,
 * following SHOTS in dev/demo-scenes.ts. Chromium draws each frame: the take's frame, moved and
 * zoomed by the shot's camera, with the shot's headline on a panel over it, in OpenMono, the web
 * page's typeface. ffmpeg then encodes the frames into files named like the ones the web page and
 * the README use; copied over them, they would replace the published film, made outside this repo.
 */
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { chromium } from "playwright"
import { POSTER_AT, SHOTS, TERMINAL, type Caption, type Shot } from "./demo-scenes.ts"

const VIDEO = { width: 1600, height: 900 } as const
export const OUTPUTS = [
	"house-demo.mp4",
	"house-demo.webm",
	"house-demo-poster.png",
	"house-demo.webp",
] as const
/** Keeps the composed frames in out/frames/, for looking at them one by one. */
const KEEP_FRAMES_ENV = "HOUSE_DEMO_KEEP_FRAMES"

/** The README shows the image about 830 px wide. */
const WEBP = { width: 960, framerate: 12 } as const
/** The footage sits in a window with a small margin, about the terminal's shape. */
const WINDOW = { x: 24, y: 30, width: VIDEO.width - 48, height: VIDEO.height - 60 } as const
const TRANSITION = 0.4
const CAPTION_IN = 0.35
const CAPTION_OUT = 0.25

const fonts = resolve(import.meta.dir, "../../web/app")

const easeInOut = (p: number): number => (p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2)
const clamp01 = (p: number): number => Math.min(1, Math.max(0, p))

interface Footage {
	readonly src: string
	readonly width: number
	readonly height: number
}

interface LayerState {
	/** null for the closing card. */
	readonly footage: Footage | null
	readonly scale: number
	readonly x: number
	readonly y: number
	/** How far a transition has pushed the layer sideways, in pixels. */
	readonly offset: number
	readonly pointer: { readonly x: number; readonly y: number; readonly down: boolean } | null
	/** Seconds into the closing card, for its entrance. */
	readonly cardTime: number
	/** Draws a browser's bar over the top of the footage. */
	readonly chrome: boolean
}

interface CaptionState extends Caption {
	/** 0 to 1 while it enters, 1 to 2 while it leaves. */
	readonly phase: number
}

interface FrameState {
	readonly layers: readonly LayerState[]
	readonly caption: CaptionState | null
}

const duration = (shot: Shot): number => (shot.to - shot.from) / (shot.speed ?? 1)

const timeline = SHOTS.map((shot, index) => {
	const start = SHOTS.slice(0, index).reduce((sum, previous) => sum + duration(previous), 0)
	return { shot, start, end: start + duration(shot) }
})
const LENGTH = timeline.at(-1)!.end

/** The camera at a time in the shot: keyframes eased in and out, held before and after. */
const cameraAt = (shot: Shot, t: number): { zoom: number; x: number; y: number } => {
	const keys = shot.camera ?? [{ t: 0, zoom: 1, x: 0.5, y: 0.5 }]
	const next = keys.findIndex((key) => key.t > t)
	if (next === -1) return keys.at(-1)!
	if (next === 0) return keys[0]!
	const [a, b] = [keys[next - 1]!, keys[next]!]
	const p = easeInOut((t - a.t) / (b.t - a.t))
	return {
		zoom: a.zoom + (b.zoom - a.zoom) * p,
		x: a.x + (b.x - a.x) * p,
		y: a.y + (b.y - a.y) * p,
	}
}

/** The drawn mouse pointer, moving in a straight line between keyframes. */
const pointerAt = (shot: Shot, t: number) => {
	const keys = shot.pointer
	if (keys === undefined || t < keys[0]!.t || t > keys.at(-1)!.t) return null
	const next = Math.max(
		1,
		keys.findIndex((key) => key.t >= t),
	)
	const [a, b] = [keys[next - 1]!, keys[next]!]
	const p = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t)
	return { col: a.col + (b.col - a.col) * p, row: a.row + (b.row - a.row) * p, down: !!a.down }
}

const layerFor = (
	shot: Shot,
	t: number,
	offset: number,
	footage: (shot: Shot, t: number) => Footage,
): LayerState => {
	if (shot.take === "card") {
		return {
			footage: null,
			scale: 1,
			x: 0,
			y: 0,
			offset,
			pointer: null,
			cardTime: t,
			chrome: false,
		}
	}
	const frame = footage(shot, t)
	const camera = cameraAt(shot, t)
	// Cover the window at zoom 1, and never show past the footage's edges.
	const scale = Math.max(WINDOW.width / frame.width, WINDOW.height / frame.height) * camera.zoom
	const [width, height] = [frame.width * scale, frame.height * scale]
	const x = Math.min(0, Math.max(WINDOW.width - width, WINDOW.width / 2 - camera.x * width))
	const y = Math.min(0, Math.max(WINDOW.height - height, WINDOW.height / 2 - camera.y * height))
	const cell = pointerAt(shot, t)
	const pointer =
		cell === null
			? null
			: {
					x: x + (cell.col - 0.5) * (frame.width / TERMINAL.columns) * scale,
					y: y + (cell.row - 0.5) * (frame.height / TERMINAL.rows) * scale,
					down: cell.down,
				}
	const chrome = shot.take === "preview"
	return { footage: frame, scale, x, y, offset, pointer, cardTime: 0, chrome }
}

/** Consecutive shots with the same headline keep it up between them. */
const captionAt = (t: number): CaptionState | null => {
	const index = timeline.findIndex((entry) => t < entry.end)
	const caption = timeline[index]?.shot.caption
	if (caption === undefined) return null
	let [first, last] = [index, index]
	while (first > 0 && timeline[first - 1]!.shot.caption?.text === caption.text) first--
	while (last < timeline.length - 1 && timeline[last + 1]!.shot.caption?.text === caption.text)
		last++
	const [start, end] = [timeline[first]!.start + 0.15, timeline[last]!.end - TRANSITION / 2]
	if (t < start || t > end) return null
	const phase =
		t < end - CAPTION_OUT
			? clamp01((t - start) / CAPTION_IN)
			: 1 + clamp01((t - (end - CAPTION_OUT)) / CAPTION_OUT)
	return { ...caption, phase }
}

/**
 * The frame at time t. In the last TRANSITION seconds of a shot, the next one pushes it out to the
 * left, holding its own first frame; the last shot pushes in the first, so the video loops.
 */
const frameAt = (t: number, footage: (shot: Shot, t: number) => Footage): FrameState => {
	const index = timeline.findIndex((entry) => t < entry.end)
	const { shot, start, end } = timeline[index]!
	const next = SHOTS[(index + 1) % SHOTS.length]!
	const p = next.continues ? 0 : clamp01((t - (end - TRANSITION)) / TRANSITION)
	const push = easeInOut(p) * WINDOW.width
	const layers = [layerFor(shot, t - start, -push, footage)]
	if (p > 0) layers.push(layerFor(next, 0, WINDOW.width - push, footage))
	return { layers, caption: captionAt(t) }
}

const fontFace = (weight: number, file: string): string =>
	`@font-face { font-family: OpenMono; font-weight: ${weight}; src: url("${pathToFileURL(join(fonts, file)).href}") format("woff2"); }`

const LAYER = `<div class="layer"><img alt="">
	<div class="chrome"><i></i><i></i><i></i><span>localhost</span></div>
	<div class="card">
		<div class="name">⌂ house</div>
		<div class="tagline">Read Markdown in your terminal</div>
		<div class="install">npm install -g @carlesandres/house</div>
	</div>
	<svg class="pointer" viewBox="0 0 24 24"><path d="M3 2l17 10.5-7.5 1.6L9 21z" fill="#ffffff" stroke="#080808" stroke-width="1.6" stroke-linejoin="round"/></svg>
</div>`

/** Colours are the web page's: opencode's tokens. */
const page = (): string => `<!doctype html>
<html><head><meta charset="utf-8"><style>
${fontFace(400, "OpenMono-Regular-latin.woff2")}
${fontFace(700, "OpenMono-Bold-latin.woff2")}
html, body { margin: 0; width: ${VIDEO.width}px; height: ${VIDEO.height}px; overflow: hidden; }
body {
	font-family: OpenMono, monospace; background: #080808;
	background-image: radial-gradient(60% 80% at 10% 0%, #9d7cd833, transparent 70%),
		radial-gradient(60% 80% at 95% 100%, #23344b88, transparent 70%);
}
#window {
	position: absolute; left: ${WINDOW.x}px; top: ${WINDOW.y}px; width: ${WINDOW.width}px;
	height: ${WINDOW.height}px; overflow: hidden; border-radius: 14px; background: #080808;
	box-shadow: 0 0 0 1.5px #484848, 0 24px 70px #000a;
}
.layer { position: absolute; inset: 0; overflow: hidden; }
.layer img { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
.pointer { position: absolute; left: 0; top: 0; width: 46px; filter: drop-shadow(0 4px 8px #000c); }
.card {
	position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center;
	justify-content: center; gap: 44px; background: #080808; color: #eeeeee;
}
.card .name {
	font-size: 150px; font-weight: 700; line-height: 1; text-decoration: underline;
	text-decoration-color: #9d7cd8; text-decoration-thickness: 9px; text-underline-offset: 22px;
}
.card .tagline { font-size: 44px; color: #808080; margin-top: -12px; }
.chrome {
	position: absolute; left: 0; right: 0; top: 0; height: 52px; display: flex; align-items: center;
	gap: 10px; padding: 0 20px; background: #141414; border-bottom: 1.5px solid #484848;
}
.chrome i { width: 14px; height: 14px; border-radius: 50%; background: #484848; }
.chrome span {
	margin-left: 18px; padding: 4px 22px; border-radius: 8px; background: #202020;
	color: #808080; font-size: 22px;
}
.card .install {
	font-size: 40px; color: #7fd88f; background: #141414; border: 1.5px solid #484848;
	border-radius: 12px; padding: 18px 30px;
}
#caption {
	position: absolute; display: flex; align-items: center; gap: 24px; padding: 20px 30px 26px;
	background: #141414f2; border: 1.5px solid #484848; border-radius: 16px;
	box-shadow: 0 10px 28px #0009; white-space: nowrap;
}
#caption .text {
	position: relative; font-size: 68px; font-weight: 700; color: #eeeeee; line-height: 1.05;
}
#caption .text::after {
	content: ""; position: absolute; left: 0; bottom: -10px; height: 6px;
	width: calc(var(--line) * 100%); background: #9d7cd8; border-radius: 3px;
}
#caption .key {
	min-width: 64px; height: 64px; padding: 0 16px; box-sizing: border-box; display: flex;
	align-items: center; justify-content: center; border-radius: 12px; background: #202020;
	border: 2px solid #484848; border-bottom-width: 6px; color: #ffffff; font-size: 38px;
	font-weight: 700;
}
</style></head><body>
<div id="window">${LAYER}${LAYER}</div>
<div id="caption"><span class="text"></span><span class="key"></span></div>
</body></html>`

/** Runs in the page: draws one frame and waits until its images are decoded. */
const draw = async (state: FrameState): Promise<void> => {
	const ease = (p: number) => 1 - (1 - Math.min(1, Math.max(0, p))) ** 3
	// Overshoots a little before it settles, for the key cap.
	const back = (p: number) => {
		const q = Math.min(1, Math.max(0, p)) - 1
		return 1 + 2.7 * q ** 3 + 1.7 * q ** 2
	}
	const decoding: Promise<void>[] = []
	document.querySelectorAll<HTMLElement>(".layer").forEach((layer, index) => {
		const s = state.layers[index]
		layer.style.display = s === undefined ? "none" : "block"
		if (s === undefined) return
		layer.style.transform = `translateX(${s.offset}px)`
		const img = layer.querySelector("img")!
		const card = layer.querySelector<HTMLElement>(".card")!
		const pointer = layer.querySelector<SVGElement>(".pointer")!
		img.style.display = s.footage === null ? "none" : "block"
		card.style.display = s.footage === null ? "flex" : "none"
		layer.querySelector<HTMLElement>(".chrome")!.style.display = s.chrome ? "flex" : "none"
		if (s.footage === null) {
			// Whole as it slides in, then settling, so no frame of it is empty.
			card.style.transform = `scale(${0.96 + 0.04 * ease(s.cardTime / 0.8)})`
		} else {
			if (img.getAttribute("src") !== s.footage.src) {
				img.src = s.footage.src
				decoding.push(img.decode())
			}
			img.style.transform = `translate(${s.x}px, ${s.y}px) scale(${s.scale})`
		}
		pointer.style.display = s.pointer === null ? "none" : "block"
		if (s.pointer !== null) {
			const scale = s.pointer.down ? 0.88 : 1
			pointer.style.transform = `translate(${s.pointer.x - 6}px, ${s.pointer.y - 4}px) scale(${scale})`
		}
	})
	const caption = document.getElementById("caption")!
	const c = state.caption
	caption.style.display = c === null ? "none" : "flex"
	if (c !== null) {
		const [text, key] = [...caption.children] as HTMLElement[]
		text!.textContent = c.text
		key!.textContent = c.key ?? ""
		key!.style.display = c.key === undefined ? "none" : "flex"
		const enter = Math.min(c.phase, 1)
		const leave = Math.max(0, c.phase - 1)
		const right = c.anchor === "right"
		caption.style.left = right ? "" : `${c.x * 100}%`
		caption.style.right = right ? `${(1 - c.x) * 100}%` : ""
		caption.style.top = `${c.y * 100}%`
		// Whole from its first frame: it slides and fades in, then out.
		caption.style.opacity = String(ease(enter) * (1 - ease(leave)))
		caption.style.transform = `translateY(${24 * (1 - ease(enter)) - 16 * ease(leave)}px)`
		text!.style.setProperty("--line", String(ease((enter - 0.2) / 0.8)))
		key!.style.transform = `scale(${0.6 + 0.4 * back((enter - 0.2) / 0.8)})`
	}
	await Promise.all(decoding)
}

const ffmpeg = (args: readonly string[]): void => {
	const result = Bun.spawnSync(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", ...args], {
		stdout: "inherit",
		stderr: "inherit",
	})
	if (!result.success) throw new Error(`ffmpeg failed (${result.exitCode})`)
}

/** BT.709 throughout, and labelled so, so browsers show the theme colours as they are. */
const BT709 =
	"scale=out_color_matrix=bt709:out_range=tv,format=yuv420p," +
	"setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv"

const encode = (frames: string, out: string): void => {
	const input = ["-framerate", String(TERMINAL.framerate), "-i", join(frames, "%05d.png")]
	const video = [...input, "-vf", BT709, "-map_metadata", "-1", "-an", "-g", "300"]
	ffmpeg([
		...video,
		"-c:v",
		"libx264",
		"-preset",
		"veryslow",
		"-tune",
		"animation",
		"-crf",
		"27",
		// Drops the encoder's settings, which x264 writes into the video.
		"-bsf:v",
		"filter_units=remove_types=6",
		"-movflags",
		"+faststart",
		join(out, "house-demo.mp4"),
	])
	ffmpeg([
		...video,
		"-c:v",
		"libvpx-vp9",
		"-crf",
		"44",
		"-b:v",
		"0",
		"-row-mt",
		"1",
		"-cpu-used",
		"2",
		join(out, "house-demo.webm"),
	])
	const webp = `fps=${WEBP.framerate},scale=${WEBP.width}:-2:flags=lanczos`
	ffmpeg([
		...input,
		"-vf",
		webp,
		"-c:v",
		"libwebp_anim",
		"-quality",
		"75",
		"-compression_level",
		"6",
		"-loop",
		"0",
		join(out, "house-demo.webp"),
	])
	const poster = `${String(Math.round(POSTER_AT * TERMINAL.framerate) + 1).padStart(5, "0")}.png`
	ffmpeg([
		"-i",
		join(frames, poster),
		"-compression_level",
		"9",
		join(out, "house-demo-poster.png"),
	])
}

const imageSize = (path: string): { width: number; height: number } => {
	const probe = Bun.spawnSync(
		["ffprobe", "-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", path],
		{ stderr: "inherit" },
	)
	const [width, height] = probe.stdout.toString().trim().split(",").map(Number)
	if (!width || !height) throw new Error(`cannot read the size of ${path}`)
	return { width, height }
}

export const compose = async (takesDir: string, outDir: string): Promise<void> => {
	const takes = new Map<string, { count: number; width: number; height: number }>()
	for (const take of new Set(SHOTS.map((shot) => shot.take))) {
		if (take === "card" || take === "preview") continue
		const count = (await readdir(join(takesDir, take))).length
		takes.set(take, { count, ...imageSize(join(takesDir, take, "frame-text-00001.png")) })
	}
	const previewPath = join(takesDir, "preview.png")
	const preview = { src: pathToFileURL(previewPath).href, ...imageSize(previewPath) }
	const footage = (shot: Shot, t: number): Footage => {
		if (shot.take === "preview") return preview
		const { count, width, height } = takes.get(shot.take)!
		const index = Math.round((shot.from + t * (shot.speed ?? 1)) * TERMINAL.framerate) + 1
		const name = `frame-text-${String(Math.min(count, Math.max(1, index))).padStart(5, "0")}.png`
		const src = pathToFileURL(join(takesDir, shot.take, name)).href
		return { src, width, height }
	}

	const work = await mkdtemp(join(tmpdir(), "house-demo-compose-"))
	try {
		const html = join(work, "compose.html")
		await writeFile(html, page())
		const frames = join(work, "frames")
		await mkdir(frames)
		const browser = await chromium.launch()
		try {
			const tab = await browser.newPage({ viewport: VIDEO, deviceScaleFactor: 1 })
			await tab.goto(pathToFileURL(html).href)
			await tab.evaluate(() => document.fonts.ready.then(() => undefined))
			const total = Math.round(LENGTH * TERMINAL.framerate)
			for (let frame = 0; frame < total; frame++) {
				await tab.evaluate(draw, frameAt(frame / TERMINAL.framerate, footage))
				await tab.screenshot({ path: join(frames, `${String(frame + 1).padStart(5, "0")}.png`) })
				if (frame % 300 === 0) console.log(`demo-compose: frame ${frame} of ${total}`)
			}
		} finally {
			await browser.close()
		}
		encode(frames, outDir)
		if (process.env[KEEP_FRAMES_ENV]) {
			await rm(join(outDir, "frames"), { recursive: true, force: true })
			await cp(frames, join(outDir, "frames"), { recursive: true })
		}
	} finally {
		await rm(work, { recursive: true, force: true })
	}
}
