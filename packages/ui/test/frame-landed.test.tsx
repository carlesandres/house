import { afterEach, expect, test } from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { frameLanded } from "./helpers/frame-landed.ts"

let setup: Awaited<ReturnType<typeof testRender>> | null = null

afterEach(async () => {
	if (!setup) return
	await act(async () => setup!.renderer.destroy())
	setup = null
})

test("a capture works once a frame that was being sent has landed", async () => {
	await act(async () => {
		setup = await testRender(<text content="hello" />, { width: 20, height: 2 })
	})
	const capture = () => setup!.captureCharFrame()
	const isBusy = () => {
		try {
			capture()
			return false
		} catch (error) {
			if (String(error).includes("OutputBusy")) return true
			throw error
		}
	}
	// Stop in the middle of the first frame. If this never happens, OpenTUI has changed and
	// `frameLanded` may no longer be needed.
	let busy = isBusy()
	for (let turn = 0; turn < 50 && !busy; turn++) {
		await new Promise<void>((resolve) => setImmediate(resolve))
		busy = isBusy()
	}
	expect(busy).toBe(true)

	await frameLanded(setup!)
	expect(capture()).toContain("hello")
	expect(setup!.captureSpans().lines[0]!.spans[0]!.text).toContain("hello")
})
