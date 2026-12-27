"use client"

import { useEffect, useRef, useState } from "react"
import { preload } from "react-dom"

import { DEMO, DEMO_STEPS } from "@/content/site"

// A video with the browser's own controls, so it plays without JavaScript too. With JavaScript, it
// starts by itself unless the visitor asked for reduced motion or less data, and turning reduced
// motion on pauses it. Pressing play always works.

// The video's description, which screen readers get instead of watching it.
const STEPS_ID = "demo-steps"

export function Demo() {
	// The poster is on the first screen, and a video element has no way to fetch it early.
	preload(DEMO.poster, { as: "image", fetchPriority: "high" })
	const video = useRef<HTMLVideoElement>(null)
	const [failed, setFailed] = useState(false)

	useEffect(() => {
		const element = video.current
		if (element === null) return
		// Every source may have failed before the page was ready to hear it.
		if (element.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) setFailed(true)
		const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)")
		const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData
		if (!reducedMotion.matches && !saveData) {
			// Browsers start a video by themselves only if it is muted, and React may not have set the
			// property from the muted attribute.
			element.muted = true
			// A browser may still refuse; its play button works all the same.
			element.play().catch(() => {})
		}
		const onMotionChange = () => {
			if (reducedMotion.matches) element.pause()
		}
		reducedMotion.addEventListener("change", onMotionChange)
		return () => reducedMotion.removeEventListener("change", onMotionChange)
	}, [])

	return (
		<div>
			{/* The recording is dark in both tones, so its frame keeps the dark tone's colours. */}
			<div
				style={{ aspectRatio: `${DEMO.width} / ${DEMO.height}` }}
				className="w-full overflow-hidden border border-border bg-[#080808]"
			>
				<video
					ref={video}
					aria-label="Recording of house in a terminal"
					aria-describedby={STEPS_ID}
					poster={DEMO.poster}
					width={DEMO.width}
					height={DEMO.height}
					muted
					loop
					playsInline
					controls
					preload="none"
					// React also hands it each source's error, and the next source may still play.
					onError={(event) => {
						if (event.target === event.currentTarget) setFailed(true)
					}}
					className="block h-full w-full object-contain"
				>
					<source src={DEMO.webm} type='video/webm; codecs="vp9"' />
					{/* The last source fails only once every source has. */}
					<source
						src={DEMO.mp4}
						type='video/mp4; codecs="avc1.640032"'
						onError={() => setFailed(true)}
					/>
					<p>This browser cannot play the recording.</p>
				</video>
			</div>
			<p id={STEPS_ID} hidden>
				{DEMO_STEPS.join(" ")}
			</p>
			{/* Always there, so screen readers announce the message; empty, it takes no space. */}
			<p role="status" className="mt-2 text-sm text-destructive empty:mt-0">
				{failed ? "The recording could not load. Check your connection and reload the page." : ""}
			</p>
		</div>
	)
}
