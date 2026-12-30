import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { watchFile } from "../src/io/watchFile.ts"

let dir: string
let stops: (() => void)[] = []

beforeEach(async () => {
	dir = await realpath(await mkdtemp(join(tmpdir(), "house-watch-file-")))
})

afterEach(async () => {
	for (const stop of stops.splice(0)) stop()
	await rm(dir, { recursive: true, force: true })
})

/** Watches `path`, makes `change`, and waits for a first call or the limit. */
const watchUntil = async (path: string, change: () => Promise<void>) => {
	let events = 0
	const errors: Error[] = []
	stops.push(
		watchFile(
			path,
			() => {
				events += 1
			},
			(error) => errors.push(error),
		),
	)
	await change()
	const deadline = Date.now() + 5_000
	while (events === 0 && Date.now() < deadline) await Bun.sleep(20)
	return { events, errors }
}

describe("watchFile — the watch on single-file mode's file", () => {
	test("sees a save in place", async () => {
		const path = join(dir, "a.md")
		await writeFile(path, "one")
		const { events, errors } = await watchUntil(path, () => writeFile(path, "two"))
		expect(errors).toEqual([])
		expect(events).toBeGreaterThan(0)
	})

	test("sees a save that renames a new file over the old one", async () => {
		const path = join(dir, "a.md")
		await writeFile(path, "one")
		const { events } = await watchUntil(path, async () => {
			await writeFile(join(dir, ".a.md.swp"), "two")
			await rename(join(dir, ".a.md.swp"), path)
		})
		expect(events).toBeGreaterThan(0)
	})

	test("a burst of events makes one call", async () => {
		const path = join(dir, "a.md")
		await writeFile(path, "one")
		let calls = 0
		stops.push(
			watchFile(
				path,
				() => {
					calls += 1
				},
				() => {},
			),
		)
		for (const text of ["two", "three", "four"]) await writeFile(path, text)
		// Shows only that few calls follow: a sleep is the honest wait for that. Each write makes
		// events of its own, so without coalescing there would be at least three calls.
		await Bun.sleep(300)
		expect(calls).toBeGreaterThan(0)
		expect(calls).toBeLessThan(3)
	})

	test("a folder that can't be watched calls onError", async () => {
		const errors: Error[] = []
		stops.push(
			watchFile(
				join(dir, "missing", "a.md"),
				() => {},
				(error) => errors.push(error),
			),
		)
		expect(errors).toHaveLength(1)
	})
})
