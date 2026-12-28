import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { act } from "react"
import { testRender } from "@opentui/react/test-utils"
import { StatusPopoverPanel } from "../src/StatusPopover.tsx"
import { frameLanded } from "../../../packages/ui/test/helpers/frame-landed.ts"
import { destroyTestRenderer } from "./helpers/opentui-test-cleanup.ts"

beforeAll(() => {
	// @ts-expect-error — globalThis.IS_REACT_ACT_ENVIRONMENT is a React internal
	globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

let setup: Awaited<ReturnType<typeof testRender>> | null = null

afterEach(async () => {
	await destroyTestRenderer(setup)
	setup = null
})

const VIEWPORT = { width: 60, height: 20 }

const stepFrame = async (renderOnce: () => Promise<void>) => {
	await act(async () => {
		await renderOnce()
		await new Promise<void>((resolve) => setTimeout(resolve, 1))
	})
	await frameLanded(setup!)
}

describe("StatusPopoverPanel", () => {
	test("wraps long lines and clips rendered content height", async () => {
		await act(async () => {
			setup = await testRender(
				<StatusPopoverPanel
					content={"abcdefghijklmnop\nthird-line"}
					minWidth={4}
					maxWidth={8}
					maxHeight={2}
				/>,
				VIEWPORT,
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()

		expect(frame).toContain("abcdefgh")
		expect(frame).toContain("ijklmnop")
		expect(frame).not.toContain("third-line")
	})

	test("panel clips content to small viewports", async () => {
		await act(async () => {
			setup = await testRender(
				<StatusPopoverPanel
					content={"line-one\nline-two\nline-three"}
					minWidth={4}
					maxWidth={20}
					maxHeight={10}
				/>,
				{ width: 12, height: 5 },
			)
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()

		expect(frame).toContain("line-one")
		expect(frame).not.toContain("line-two")
		expect(frame).not.toContain("line-three")
	})

	test("panel autosizes short content", async () => {
		await act(async () => {
			setup = await testRender(<StatusPopoverPanel content="xy" minWidth={1} maxWidth={20} />, {
				width: 30,
				height: 8,
			})
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()

		expect(frame).toContain("┌──┐")
		expect(frame).toContain("│xy│")
	})

	test("panel honors minWidth for short content", async () => {
		await act(async () => {
			setup = await testRender(<StatusPopoverPanel content="x" minWidth={10} maxWidth={20} />, {
				width: 30,
				height: 8,
			})
		})
		await stepFrame(setup!.renderOnce)
		const frame = setup!.captureCharFrame()

		expect(frame).toContain("┌──────────┐")
		expect(frame).toContain("│x         │")
	})
})
