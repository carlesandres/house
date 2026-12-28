import type { TestRendererSetup } from "@opentui/core/testing"

/**
 * Waits until no frame is on its way to the screen. Await it right before `captureCharFrame` or
 * `captureSpans`.
 *
 * OpenTUI sends a frame over several event-loop turns. A capture between those turns throws
 * `OutputBusy`. `act()` can return in the middle of a frame, because it gives the event loop a turn
 * before it resolves, so call this after `act()`, not inside it.
 *
 * `waitForFrame` joins a frame that is being sent before it reads the screen. The predicate accepts
 * any frame, so this waits for nothing else: to wait for content, poll for that content.
 */
export const frameLanded = async (
	setup: Pick<TestRendererSetup, "waitForFrame">,
): Promise<void> => {
	await setup.waitForFrame(() => true)
}
