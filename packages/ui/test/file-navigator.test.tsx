import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { chmod, mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { TextRenderable } from "@opentui/core"
import { TestRecorder } from "@opentui/core/testing"
import { testRender } from "@opentui/react/test-utils"
import { act, createRef, startTransition, Suspense, useLayoutEffect, useState } from "react"
import { FileNavigator } from "../src/file-navigator/index.ts"
import type {
	FileNavigatorAppearance,
	FileNavigatorHandle,
	FileNavigatorSnapshot,
	ParcelEvent,
} from "../src/file-navigator/index.ts"
import type { BrowseOrder, FileRecord } from "../src/file-navigator/index.ts"
import { fileHeadings } from "../src/file-navigator/row.tsx"
import { frameLanded } from "./helpers/frame-landed.ts"
import { holdReaddir } from "./helpers/readdir-gate.ts"

const appearance: FileNavigatorAppearance = {
	borderColor: "#654321",
	backgroundColor: "#000000",
	panelColor: "#111111",
	textColor: "#cccccc",
	mutedTextColor: "#888888",
	selectedColor: "#123456",
	selectedTextColor: "#ffffff",
}

beforeAll(() => {
	// @ts-expect-error React's act environment flag is intentionally global.
	globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

let setup: Awaited<ReturnType<typeof testRender>> | null = null
let root: string | null = null
let releaseReaddir: (() => void) | null = null
const WATCHER_FACTORY_KEY = "__house_file_navigator_watcher_factory__"

class FakeWatcher {
	readonly callbacks = new Set<(error: Error | null, events: readonly ParcelEvent[]) => void>()
	activeSubscriptions = 0
	unsubscribeCalls = 0

	subscribe(
		_directory: string,
		callback: (error: Error | null, events: readonly ParcelEvent[]) => void,
	) {
		this.callbacks.add(callback)
		this.activeSubscriptions++
		return Promise.resolve({
			unsubscribe: async () => {
				if (!this.callbacks.delete(callback)) return
				this.activeSubscriptions--
				this.unsubscribeCalls++
			},
		})
	}

	emit(events: readonly ParcelEvent[]): void {
		for (const callback of this.callbacks) callback(null, events)
	}
}

const installFakeWatcher = (): FakeWatcher => {
	const watcher = new FakeWatcher()
	;(globalThis as Record<string, unknown>)[WATCHER_FACTORY_KEY] = () => watcher
	return watcher
}

afterEach(async () => {
	delete (globalThis as Record<string, unknown>)[WATCHER_FACTORY_KEY]
	releaseReaddir?.()
	releaseReaddir = null
	if (setup) {
		await act(async () => setup!.renderer.destroy())
		setup = null
	}
	if (root) {
		await rm(root, { recursive: true, force: true })
		root = null
	}
})

const createRoot = async (): Promise<string> => {
	root = await mkdtemp(join(tmpdir(), "house-file-navigator-ui-"))
	await mkdir(join(root, "docs"))
	await writeFile(join(root, "README.md"), "readme")
	await writeFile(join(root, "docs", "guide.md"), "guide")
	return root
}

const waitFor = async (predicate: () => boolean, label: string): Promise<void> => {
	for (let i = 0; i < 200; i++) {
		if (setup) await frameLanded(setup)
		if (predicate()) return
		await act(async () => {
			await new Promise<void>((resolve) => setTimeout(resolve, 10))
			await setup?.renderOnce()
		})
	}
	throw new Error(`timed out waiting for ${label}`)
}

describe("public FileNavigator", () => {
	test("composes static discovery into Sidebar and exposes selection actions", async () => {
		const directory = await createRoot()
		const handle = createRef<FileNavigatorHandle>()
		await act(async () => {
			setup = await testRender(
				<FileNavigator
					ref={handle}
					root={directory}
					query=""
					watch={false}
					width={32}
					height={8}
					active
					visible
					appearance={appearance}
				/>,
				{ width: 32, height: 8 },
			)
		})
		await waitFor(() => handle.current!.getSnapshot().files.length === 2, "initial scan")
		await act(async () => setup!.renderOnce())
		const snapshot = handle.current!.getSnapshot()
		expect(snapshot.files.map((file) => file.relativePath)).toEqual(["README.md", "docs/guide.md"])
		expect(snapshot.selectedFile?.relativePath).toBe("README.md")
		let selected: FileNavigatorSnapshot | null = null
		await act(async () => {
			selected = handle.current!.selectLast()
		})
		expect(selected!.selectedFile?.relativePath).toBe("docs/guide.md")
		await frameLanded(setup!)
		expect(setup!.captureCharFrame()).toContain("guide.md")
	})

	test("reports scanning until a slow first static scan finishes", async () => {
		const directory = await createRoot()
		const handle = createRef<FileNavigatorHandle>()
		const held = holdReaddir(directory)
		releaseReaddir = held.release
		await act(async () => {
			setup = await testRender(
				<FileNavigator
					ref={handle}
					root={directory}
					query=""
					watch={false}
					width={32}
					height={8}
					active
					visible
					appearance={appearance}
				/>,
				{ width: 32, height: 8 },
			)
		})
		await held.entered
		// The scan cannot finish while readdir is held, so every pending effect and promise
		// callback gets a chance to (wrongly) clear the scanning state before the assertions.
		await act(async () => {
			await new Promise<void>((resolve) => setTimeout(resolve, 50))
			await setup!.renderOnce()
		})
		expect(handle.current!.getSnapshot().scanning).toBe(true)
		expect(handle.current!.getSnapshot().files).toEqual([])
		await frameLanded(setup!)
		const during = setup!.captureCharFrame()
		expect(during).toContain("Scanning…")
		expect(during).not.toContain("No files found.")

		held.release()
		await waitFor(() => !handle.current!.getSnapshot().scanning, "first static scan to finish")
		await act(async () => setup!.renderOnce())
		expect(handle.current!.getSnapshot().files.map((file) => file.relativePath)).toEqual([
			"README.md",
			"docs/guide.md",
		])
		await frameLanded(setup!)
		const after = setup!.captureCharFrame()
		expect(after).toContain("README.md")
		expect(after).not.toContain("Scanning…")
	})

	// `a/` holds enough files for several scanner batches and is read before `z/`, so a scan held
	// at `z/` has found most files but not all.
	const createLargeRoot = async (directory: string): Promise<void> => {
		await mkdir(join(directory, "a"), { recursive: true })
		await mkdir(join(directory, "z"))
		for (let index = 0; index < 150; index++)
			await writeFile(join(directory, "a", `note-${String(index).padStart(3, "0")}.md`), "")
		await writeFile(join(directory, "z", "latest.md"), "")
	}

	test("shows no rows or selection from a partial first scan and selects only the initial file", async () => {
		installFakeWatcher()
		root = await realpath(await mkdtemp(join(tmpdir(), "house-file-navigator-ui-large-")))
		await createLargeRoot(root)
		const initial = join(root, "z", "latest.md")
		const handle = createRef<FileNavigatorHandle>()
		const selections: (string | null)[] = []
		const held = holdReaddir(join(root, "z"))
		releaseReaddir = held.release
		await act(async () => {
			setup = await testRender(
				<FileNavigator
					ref={handle}
					root={root!}
					query=""
					order="tree"
					initialSelectedPath={initial}
					width={32}
					height={8}
					active
					visible
					onSelectionChange={(file) => selections.push(file?.relativePath ?? null)}
					appearance={appearance}
				/>,
				{ width: 32, height: 8 },
			)
		})
		await held.entered
		await act(async () => setup!.renderOnce())
		const during = handle.current!.getSnapshot()
		expect(during.scanning).toBe(true)
		expect(during.files).toEqual([])
		expect(during.filteredFiles).toEqual([])
		expect(during.selectedFile).toBeNull()
		expect(selections).toEqual([])
		await frameLanded(setup!)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("Scanning…")
		expect(frame).not.toContain("No files found.")
		expect(frame).not.toContain("note-")

		held.release()
		await waitFor(() => !handle.current!.getSnapshot().scanning, "the first scan to finish")
		expect(handle.current!.getSnapshot().files).toHaveLength(151)
		expect(handle.current!.getSnapshot().selectedFile?.absolutePath).toBe(initial)
		expect(selections).toEqual(["z/latest.md"])
	})

	test("shows no rows from a partial first scan of a new root", async () => {
		installFakeWatcher()
		root = await realpath(await mkdtemp(join(tmpdir(), "house-file-navigator-ui-new-root-")))
		const first = join(root, "first")
		const second = join(root, "second")
		await mkdir(first)
		await writeFile(join(first, "old.md"), "old")
		await createLargeRoot(second)
		const handle = createRef<FileNavigatorHandle>()
		const selections: (string | null)[] = []
		let setRoot: ((root: string) => void) | null = null
		const Harness = () => {
			const [directory, updateRoot] = useState(first)
			setRoot = updateRoot
			return (
				<FileNavigator
					ref={handle}
					root={directory}
					query=""
					order="tree"
					width={32}
					height={8}
					active
					visible
					onSelectionChange={(file) => selections.push(file?.relativePath ?? null)}
					appearance={appearance}
				/>
			)
		}
		await act(async () => {
			setup = await testRender(<Harness />, { width: 32, height: 8 })
		})
		await waitFor(() => !handle.current!.getSnapshot().scanning, "the first root's scan")
		selections.length = 0
		const held = holdReaddir(join(second, "z"))
		releaseReaddir = held.release
		await act(async () => setRoot!(second))
		await held.entered
		await act(async () => setup!.renderOnce())
		const during = handle.current!.getSnapshot()
		expect(during.files).toEqual([])
		expect(during.selectedFile).toBeNull()
		expect(selections).toEqual([])
		await frameLanded(setup!)
		expect(setup!.captureCharFrame()).toContain("Scanning…")

		held.release()
		await waitFor(() => !handle.current!.getSnapshot().scanning, "the new root's scan")
		expect(handle.current!.getSnapshot().files).toHaveLength(151)
		expect(selections).toEqual(["a/note-000.md"])
	})

	// Root can read a mode-0 directory, so the scanner would not skip it.
	test.skipIf(process.getuid?.() === 0)(
		"keeps reporting scanning after a skipped directory until the scan finishes",
		async () => {
			const directory = await createRoot()
			// The scanner walks directories in name order, so it skips `a-locked` and then waits on
			// the held `docs` directory with the scan still running.
			const locked = join(directory, "a-locked")
			await mkdir(locked)
			await chmod(locked, 0)
			const diagnostics: string[] = []
			const handle = createRef<FileNavigatorHandle>()
			const held = holdReaddir(join(directory, "docs"))
			releaseReaddir = held.release
			try {
				await act(async () => {
					setup = await testRender(
						<FileNavigator
							ref={handle}
							root={directory}
							query=""
							watch={false}
							width={32}
							height={8}
							active
							visible
							onDiagnostic={(diagnostic) => diagnostics.push(diagnostic.error.message)}
							appearance={appearance}
						/>,
						{ width: 32, height: 8 },
					)
				})
				await held.entered
				await waitFor(() => diagnostics.length > 0, "the skipped-directory diagnostic")
				await act(async () => setup!.renderOnce())
				expect(diagnostics).toEqual(["skipped directory: a-locked"])
				const during = handle.current!.getSnapshot()
				expect(during.scanning).toBe(true)
				expect(during.error).toBeNull()

				held.release()
				await waitFor(() => !handle.current!.getSnapshot().scanning, "the scan to finish")
				expect(handle.current!.getSnapshot().files.map((file) => file.relativePath)).toEqual([
					"README.md",
					"docs/guide.md",
				])
			} finally {
				// Let the afterEach cleanup read the directory to remove it.
				await chmod(locked, 0o755)
			}
		},
	)

	test("applies initial and empty queries immediately and flushes a pending query", async () => {
		const directory = await createRoot()
		const handle = createRef<FileNavigatorHandle>()
		let setQuery: ((query: string) => void) | null = null
		const Harness = () => {
			const [query, update] = useState("guide")
			setQuery = update
			return (
				<FileNavigator
					ref={handle}
					root={directory}
					query={query}
					watch={false}
					width={32}
					height={8}
					active
					visible
					appearance={appearance}
				/>
			)
		}
		await act(async () => {
			setup = await testRender(<Harness />, { width: 32, height: 8 })
		})
		await waitFor(() => handle.current!.getSnapshot().files.length === 2, "initial scan")
		expect(handle.current!.getSnapshot().appliedQuery).toBe("guide")
		await act(async () => setQuery!(""))
		expect(handle.current!.getSnapshot().appliedQuery).toBe("")
		await act(async () => setQuery!("guide"))
		let flushed: FileNavigatorSnapshot | null = null
		await act(async () => {
			flushed = handle.current!.flushQuery("README")
		})
		expect(flushed!.appliedQuery).toBe("README")
		expect(flushed!.filteredFiles.map((file) => file.relativePath)).toEqual(["README.md"])
		await act(async () => new Promise((resolve) => setTimeout(resolve, 75)))
		expect(handle.current!.getSnapshot().appliedQuery).toBe("README")
	})

	test("keeps debounce deadlines stable and publishes the latest committed callback", async () => {
		const directory = await createRoot()
		const handle = createRef<FileNavigatorHandle>()
		const published: { revision: number; committed: number }[] = []
		let committedRevision = 0
		let setQuery: ((query: string) => void) | null = null
		let setRevision: ((revision: number) => void) | null = null
		const Harness = () => {
			const [query, updateQuery] = useState("")
			const [revision, updateRevision] = useState(0)
			setQuery = updateQuery
			setRevision = updateRevision
			useLayoutEffect(() => {
				committedRevision = revision
			})
			return (
				<FileNavigator
					ref={handle}
					root={directory}
					query={query}
					watch={false}
					debounceMs={80}
					onSelectionChange={() => published.push({ revision, committed: committedRevision })}
					width={32}
					height={8}
					active
					visible
					appearance={appearance}
				/>
			)
		}
		await act(async () => {
			setup = await testRender(<Harness />, { width: 32, height: 8 })
		})
		await waitFor(() => handle.current!.getSnapshot().files.length === 2, "initial scan")
		published.length = 0
		await act(async () => setQuery!("guide"))
		// Rerenders arrive faster than the debounce, so a deadline that restarted on each one
		// would never fire. A slow runner can only make this pass more easily, never fail.
		let latestRevision = 0
		while (handle.current!.getSnapshot().appliedQuery !== "guide") {
			if (latestRevision === 200) throw new Error("debounce deadline never fired")
			const revision = ++latestRevision
			await act(async () => {
				await new Promise<void>((resolve) => setTimeout(resolve, 10))
				setRevision!(revision)
			})
		}
		await waitFor(() => published.length > 0, "selection change")
		expect(published.at(-1)!.revision).toBe(published.at(-1)!.committed)

		const finalRevision = latestRevision + 1
		await act(async () => setRevision!(finalRevision))
		await act(async () => {
			handle.current!.flushQuery("")
			handle.current!.selectFirst()
		})
		expect(published.at(-1)!.revision).toBe(finalRevision)
	})

	test("applies synchronous selection actions against the preceding result", async () => {
		const directory = await createRoot()
		const handle = createRef<FileNavigatorHandle>()
		await act(async () => {
			setup = await testRender(
				<FileNavigator
					ref={handle}
					root={directory}
					query=""
					watch={false}
					width={32}
					height={8}
					active
					visible
					appearance={appearance}
				/>,
				{ width: 32, height: 8 },
			)
		})
		await waitFor(() => handle.current!.getSnapshot().files.length === 2, "selection action files")

		let selected: FileNavigatorSnapshot[] = []
		await act(async () => {
			selected = [
				handle.current!.selectLast(),
				handle.current!.moveBy(-1),
				handle.current!.selectIndex(99),
				handle.current!.selectFirst(),
			]
		})
		expect(selected.map((snapshot) => snapshot.selectedIndex)).toEqual([1, 0, 1, 0])
	})

	test("keeps the public handle operational after a root change", async () => {
		root = await mkdtemp(join(tmpdir(), "house-file-navigator-ui-roots-"))
		const first = join(root, "first")
		const second = join(root, "second")
		await mkdir(first)
		await mkdir(second)
		await writeFile(join(first, "old.md"), "old")
		await writeFile(join(second, "a.md"), "a")
		await writeFile(join(second, "b.md"), "b")
		const handle = createRef<FileNavigatorHandle>()
		let setRoot: ((root: string) => void) | null = null
		const Harness = () => {
			const [directory, updateRoot] = useState(first)
			setRoot = updateRoot
			return (
				<FileNavigator
					ref={handle}
					root={directory}
					query=""
					watch={false}
					width={32}
					height={8}
					active
					visible
					appearance={appearance}
				/>
			)
		}
		await act(async () => {
			setup = await testRender(<Harness />, { width: 32, height: 8 })
		})
		await waitFor(
			() => handle.current!.getSnapshot().files.some((file) => file.relativePath === "old.md"),
			"first root files",
		)
		expect(handle.current!.getSnapshot().files.map((file) => file.relativePath)).toEqual(["old.md"])

		// Hold the second scan, or it can finish before the pending state is read. The scanner reads
		// the real path, which on macOS differs from the temp folder's path.
		const held = holdReaddir(await realpath(second))
		releaseReaddir = held.release
		await act(async () => setRoot!(second))
		const pending = handle.current!.getSnapshot()
		expect(pending.root).toBe(second)
		expect(pending.files).toEqual([])
		held.release()
		await waitFor(() => handle.current!.getSnapshot().files.length === 2, "second root files")
		expect(handle.current!.getSnapshot().files.map((file) => file.relativePath)).toEqual([
			"a.md",
			"b.md",
		])
		let selected: FileNavigatorSnapshot | null = null
		await act(async () => {
			selected = handle.current!.selectLast()
		})
		expect(selected!.selectedFile?.relativePath).toBe("b.md")
	})

	test("keeps the committed handle isolated from an abandoned render", async () => {
		root = await mkdtemp(join(tmpdir(), "house-file-navigator-ui-suspend-"))
		const committedRoot = join(root, "committed")
		const candidateRoot = join(root, "candidate")
		await mkdir(committedRoot)
		await mkdir(candidateRoot)
		await writeFile(join(committedRoot, "a.md"), "a")
		await writeFile(join(committedRoot, "b.md"), "b")
		await writeFile(join(candidateRoot, "candidate.md"), "candidate")
		let committedHandle: FileNavigatorHandle | null = null
		let setCandidate: ((candidate: boolean) => void) | null = null
		let candidateAttempts = 0
		let release!: () => void
		const suspended = new Promise<void>((resolve) => {
			release = resolve
		})
		const BlockCandidate = ({ active }: { active: boolean }) => {
			if (active) {
				candidateAttempts++
				throw suspended
			}
			return null
		}
		const Harness = () => {
			const [candidate, updateCandidate] = useState(false)
			setCandidate = updateCandidate
			return (
				<Suspense fallback={<text content="candidate pending" />}>
					<FileNavigator
						ref={(handle) => {
							if (handle) committedHandle = handle
						}}
						root={candidate ? candidateRoot : committedRoot}
						query={candidate ? "candidate" : ""}
						watch={false}
						width={32}
						height={8}
						active
						visible
						appearance={appearance}
					/>
					<BlockCandidate active={candidate} />
				</Suspense>
			)
		}
		await act(async () => {
			setup = await testRender(<Harness />, { width: 32, height: 8 })
		})
		await waitFor(() => committedHandle!.getSnapshot().files.length === 2, "committed root files")
		expect(committedHandle!.getSnapshot().root).toBe(committedRoot)

		act(() => startTransition(() => setCandidate!(true)))
		await waitFor(() => candidateAttempts > 0, "suspended candidate render")
		let filtered: FileNavigatorSnapshot | null = null
		let selected: FileNavigatorSnapshot | null = null
		await act(async () => {
			filtered = committedHandle!.flushQuery("b")
			selected = committedHandle!.selectLast()
		})
		expect(filtered!.root).toBe(committedRoot)
		expect(filtered!.filteredFiles.map((file) => file.relativePath)).toEqual(["b.md"])
		expect(selected!.selectedFile?.relativePath).toBe("b.md")

		await act(async () => {
			startTransition(() => setCandidate!(false))
			release()
		})
		await act(async () => setup!.renderer.idle())
		expect(committedHandle!.getSnapshot().root).toBe(committedRoot)
	})

	test("closes replaced watcher generations and ignores their late callbacks", async () => {
		root = await mkdtemp(join(tmpdir(), "house-file-navigator-ui-watch-"))
		const first = join(root, "first")
		const second = join(root, "second")
		await mkdir(first)
		await mkdir(second)
		await writeFile(join(first, "a.md"), "a")
		await writeFile(join(second, "b.md"), "b")
		const watcher = installFakeWatcher()
		const invalidations: string[] = []
		let setRoot: ((root: string) => void) | null = null
		let setWatch: ((watch: boolean) => void) | null = null
		const Harness = () => {
			const [directory, updateRoot] = useState(first)
			const [watch, updateWatch] = useState(true)
			setRoot = updateRoot
			setWatch = updateWatch
			return (
				<FileNavigator
					root={directory}
					query=""
					watch={watch}
					onSelectedFileInvalidated={(file) => invalidations.push(file.relativePath)}
					width={32}
					height={8}
					active
					visible
					appearance={appearance}
				/>
			)
		}
		await act(async () => {
			setup = await testRender(<Harness />, { width: 32, height: 8 })
		})
		await waitFor(() => watcher.activeSubscriptions === 1, "initial watcher subscription")
		const staleCallback = [...watcher.callbacks][0]!

		await act(async () => setWatch!(false))
		await waitFor(() => watcher.activeSubscriptions === 0, "watcher unsubscribe")
		expect(watcher.unsubscribeCalls).toBe(1)
		staleCallback(null, [{ type: "update", path: join(first, "a.md") }])
		await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 30)))
		expect(invalidations).toEqual([])

		await act(async () => {
			setRoot!(second)
			setWatch!(true)
		})
		await waitFor(() => watcher.activeSubscriptions === 1, "replacement watcher subscription")
		expect(watcher.unsubscribeCalls).toBe(1)

		await act(async () => setup!.renderer.destroy())
		setup = null
		expect(watcher.activeSubscriptions).toBe(0)
		expect(watcher.unsubscribeCalls).toBe(2)
	})

	test("reports selected invalidation without reporting a selection change", async () => {
		const directory = await createRoot()
		const watcher = installFakeWatcher()
		const selections: Array<string | null> = []
		const invalidations: string[] = []
		await act(async () => {
			setup = await testRender(
				<FileNavigator
					root={directory}
					query=""
					watch
					onSelectionChange={(file) => selections.push(file?.relativePath ?? null)}
					onSelectedFileInvalidated={(file) => invalidations.push(file.relativePath)}
					width={32}
					height={8}
					active
					visible
					appearance={appearance}
				/>,
				{ width: 32, height: 8 },
			)
		})
		await waitFor(
			() => watcher.activeSubscriptions === 1 && selections.length > 0,
			"initial selection",
		)
		selections.length = 0
		const selectedPath = join(directory, "README.md")
		await writeFile(selectedPath, "updated")
		watcher.emit([{ type: "update", path: selectedPath }])
		await waitFor(() => invalidations.length === 1, "selected invalidation")
		expect(invalidations).toEqual(["README.md"])
		expect(selections).toEqual([])
	})

	test("forwards header, appearance, and custom row context", async () => {
		const directory = await createRoot()
		const rows: Array<{ path: string; selected: boolean; width: number }> = []
		await act(async () => {
			setup = await testRender(
				<FileNavigator
					root={directory}
					query=""
					watch={false}
					header={<text content="CUSTOM HEADER" />}
					appearance={appearance}
					renderFile={({ file, selected, width, appearance }) => {
						rows.push({ path: file.relativePath, selected, width })
						return (
							<text
								content={`custom:${file.relativePath}:${selected ? "selected" : "idle"}:${appearance.selectedColor}`}
							/>
						)
					}}
					width={40}
					height={8}
					active
					visible
				/>,
				{ width: 40, height: 8 },
			)
		})
		await waitFor(() => rows.some((row) => row.path === "README.md"), "custom file rows")
		await act(async () => setup!.renderOnce())
		await frameLanded(setup!)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("CUSTOM HEADER")
		expect(frame).toContain("custom:README.md:selected:#123456")
		expect(rows.some((row) => row.path === "README.md" && row.selected && row.width > 0)).toBe(true)
	})

	test("keeps the basename visible when the default row truncates parent context", async () => {
		root = await mkdtemp(join(tmpdir(), "house-file-navigator-ui-row-"))
		const parent = join(root, "very-long-parent-directory")
		await mkdir(parent)
		await writeFile(join(parent, "readme.md"), "readme")
		await act(async () => {
			setup = await testRender(
				<FileNavigator
					root={root!}
					query=""
					watch={false}
					width={18}
					height={6}
					active
					visible
					appearance={appearance}
				/>,
				{ width: 18, height: 6 },
			)
		})
		await waitFor(() => setup!.captureCharFrame().includes("readme.md"), "default file row")
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("readme.md")
		expect(frame).not.toContain("very-long-parent-directory")
	})

	test("reports scanning and no-files empty reasons", async () => {
		root = await mkdtemp(join(tmpdir(), "house-file-navigator-ui-empty-"))
		const reasons: string[] = []
		await act(async () => {
			setup = await testRender(
				<FileNavigator
					root={root!}
					query=""
					watch={false}
					renderEmpty={({ reason }) => {
						reasons.push(reason)
						return <text content={`empty:${reason}`} />
					}}
					width={32}
					height={8}
					active
					visible
					appearance={appearance}
				/>,
				{ width: 32, height: 8 },
			)
		})
		await waitFor(() => setup!.captureCharFrame().includes("empty:no-files"), "no-files state")
		expect(reasons).toContain("scanning")
		expect(reasons.at(-1)).toBe("no-files")
		expect(setup!.captureCharFrame()).toContain("empty:no-files")
	})

	test("reports no-results empty context with the applied query", async () => {
		const directory = await createRoot()
		const contexts: Array<{ reason: string; query: string }> = []
		await act(async () => {
			setup = await testRender(
				<FileNavigator
					root={directory}
					query="missing"
					watch={false}
					renderEmpty={({ reason, query }) => {
						contexts.push({ reason, query })
						return <text content={`empty:${reason}:${query}`} />
					}}
					width={32}
					height={8}
					active
					visible
					appearance={appearance}
				/>,
				{ width: 32, height: 8 },
			)
		})
		await waitFor(
			() => setup!.captureCharFrame().includes("empty:no-results:missing"),
			"no-results state",
		)
		expect(contexts.at(-1)).toEqual({ reason: "no-results", query: "missing" })
		expect(setup!.captureCharFrame()).toContain("empty:no-results:missing")
	})

	test("reports an error empty context for a missing root", async () => {
		root = await mkdtemp(join(tmpdir(), "house-file-navigator-ui-error-"))
		const missing = join(root, "missing")
		const contexts: Array<{ reason: string; error: Error | null }> = []
		await act(async () => {
			setup = await testRender(
				<FileNavigator
					root={missing}
					query=""
					watch={false}
					renderEmpty={({ reason, error }) => {
						contexts.push({ reason, error })
						return <text content={`empty:${reason}`} />
					}}
					width={32}
					height={8}
					active
					visible
					appearance={appearance}
				/>,
				{ width: 32, height: 8 },
			)
		})
		await waitFor(() => contexts.at(-1)?.reason === "error", "error empty state")
		await act(async () => setup!.renderOnce())
		expect(contexts.at(-1)?.error).toBeInstanceOf(Error)
		await frameLanded(setup!)
		expect(setup!.captureCharFrame()).toContain("empty:error")
	})

	test("restores absolute selection before notifying and redraws after refresh", async () => {
		const directory = await createRoot()
		const selected: Array<string | null> = []
		const handle = createRef<FileNavigatorHandle>()
		await act(async () => {
			setup = await testRender(
				<FileNavigator
					ref={handle}
					root={directory}
					query=""
					watch={false}
					initialSelectedPath={join(directory, "docs", "guide.md")}
					onSelectionChange={(file) => selected.push(file?.absolutePath ?? null)}
					width={32}
					height={8}
					active
					visible
					appearance={appearance}
				/>,
				{ width: 32, height: 8 },
			)
		})
		await waitFor(() => selected.length > 0, "initial selection")
		expect(selected).toEqual([join(directory, "docs", "guide.md")])
		expect(handle.current!.getSnapshot().selectedFile?.absolutePath).toBe(
			join(directory, "docs", "guide.md"),
		)

		await writeFile(join(directory, "new.md"), "new")
		await act(async () => {
			const refresh = handle.current!.refresh()
			expect(handle.current!.getSnapshot().scanning).toBe(true)
			await refresh
		})
		expect(handle.current!.getSnapshot().files.map((file) => file.relativePath)).toContain("new.md")
		let selectedNew: FileNavigatorSnapshot | null = null
		await act(async () => {
			selectedNew = handle.current!.selectPath(join(directory, "new.md"))
		})
		expect(selectedNew!.selectedFile?.absolutePath).toBe(join(directory, "new.md"))
	})
})

// Each file at a local calendar day before today (0 is today), at noon.
const writeFilesOnDays = async (files: Record<string, number>): Promise<string> => {
	root = await mkdtemp(join(tmpdir(), "house-file-navigator-headings-"))
	const now = new Date()
	for (const [path, daysBack] of Object.entries(files)) {
		await mkdir(join(root, dirname(path)), { recursive: true })
		await writeFile(join(root, path), path)
		const time = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBack, 12)
		await utimes(join(root, path), time, time)
	}
	return root
}

// The rows inside the navigator frame (no border on the left, padding of one).
const navigatorRows = (frame: string): string[] =>
	frame
		.split("\n")
		.filter((line) => line.startsWith(" ") || line.startsWith("│"))
		.map((line) => line.replace(/│$/, "").slice(1).trimEnd())
		.filter((line) => line !== "")

const waitForRows = async (expected: readonly string[]): Promise<void> => {
	let rows: string[] = []
	try {
		await waitFor(() => {
			rows = navigatorRows(setup!.captureCharFrame())
			return JSON.stringify(rows) === JSON.stringify(expected)
		}, "rows")
	} catch {
		expect(rows).toEqual([...expected])
	}
}

describe("FileNavigator headings", () => {
	const mount = async (
		directory: string,
		props: { order: BrowseOrder; query?: string; width?: number; height?: number },
	) => {
		await act(async () => {
			setup = await testRender(
				<FileNavigator
					root={directory}
					query={props.query ?? ""}
					order={props.order}
					watch={false}
					width={props.width ?? 30}
					height={props.height ?? 14}
					active
					visible
					appearance={{ ...appearance, border: ["top", "bottom", "right"] }}
				/>,
				{ width: props.width ?? 30, height: props.height ?? 14 },
			)
		})
	}

	test("tree order puts files under their folder's path, root files first with none", async () => {
		const directory = await writeFilesOnDays({
			"README.md": 0,
			"notes.md": 0,
			"docs/guide.md": 0,
			"docs/api/ref.md": 0,
			"docs/api/intro.md": 0,
			"zeta/z.md": 0,
		})
		await mount(directory, { order: "tree" })
		await waitForRows([
			"README.md",
			"notes.md",
			"docs",
			"  guide.md",
			"docs/api",
			"  intro.md",
			"  ref.md",
			"zeta",
			"  z.md",
		])
	})

	test("recently-modified order groups files by day and names only repeated files' folders", async () => {
		const directory = await writeFilesOnDays({
			"today.md": 0,
			"work/todo.md": 1,
			"home/todo.md": 3,
			"week.md": 6,
			"old/archive.md": 7,
		})
		await mount(directory, { order: "recently-modified" })
		await waitForRows([
			"Today",
			"  today.md",
			"Yesterday",
			"  todo.md work",
			"This week",
			"  todo.md home",
			"  week.md",
			"Older",
			"  archive.md",
		])
	})

	test("shows no headings and the usual rows while a filter is applied", async () => {
		const directory = await writeFilesOnDays({ "README.md": 0, "docs/guide.md": 2 })
		for (const order of ["tree", "recently-modified"] as const) {
			await mount(directory, { order, query: "guide" })
			await waitForRows(["guide.md docs"])
			await act(async () => setup!.renderer.destroy())
			setup = null
		}
	})

	test("shortens a very long folder heading in a narrow pane", async () => {
		const directory = await writeFilesOnDays({
			"projects/2026/a-very-long-folder-name-for-notes/plan.md": 0,
		})
		await mount(directory, { order: "tree", width: 20, height: 5 })
		await waitForRows(["projects/…or-notes", "  plan.md"])
	})

	test("switching order never shows headings of one order over the other's list", async () => {
		// In tree order these alternate between days, so day headings over that list would repeat.
		const directory = await writeFilesOnDays({
			"a/one.md": 0,
			"a/two.md": 9,
			"b/four.md": 9,
			"b/three.md": 0,
		})
		const tree = ["a", "  one.md", "  two.md", "b", "  four.md", "  three.md"]
		const recent = ["Today", "  one.md", "  three.md", "Older", "  two.md", "  four.md"]
		let setOrder: ((order: BrowseOrder) => void) | null = null
		// The text of every renderable right after each commit of the harness, before effects run:
		// this sees a render that never reaches the screen.
		const commits: string[][] = []
		const textsOf = (node: { getChildren(): unknown[] }): string[] =>
			node
				.getChildren()
				.flatMap((child) => [
					...(child instanceof TextRenderable ? [child.plainText] : []),
					...textsOf(child as { getChildren(): unknown[] }),
				])
		const CommitProbe = () => {
			useLayoutEffect(() => {
				if (setup) commits.push(textsOf(setup.renderer.root))
			})
			return null
		}
		const Harness = () => {
			const [order, setOrderState] = useState<BrowseOrder>("tree")
			setOrder = setOrderState
			return (
				<>
					<CommitProbe />
					<FileNavigator
						root={directory}
						query=""
						order={order}
						watch={false}
						width={30}
						height={10}
						active
						visible
						appearance={{ ...appearance, border: ["top", "bottom", "right"] }}
					/>
				</>
			)
		}
		await act(async () => {
			setup = await testRender(<Harness />, { width: 30, height: 10 })
		})
		await waitForRows(tree)
		const recorder = new TestRecorder(setup!.renderer)
		recorder.rec()
		for (const [order, rows] of [
			["recently-modified", recent],
			["tree", tree],
			["recently-modified", recent],
			["tree", tree],
		] as const) {
			await act(async () => setOrder!(order))
			await waitForRows(rows)
		}
		recorder.stop()
		for (const { frame } of recorder.recordedFrames) {
			const rows = navigatorRows(frame)
			expect([JSON.stringify(tree), JSON.stringify(recent)]).toContain(JSON.stringify(rows))
		}
		expect(commits.length).toBeGreaterThanOrEqual(4)
		for (const texts of commits) {
			const headings = texts.filter((text) => ["a", "b", "Today", "Older"].includes(text))
			expect(headings).toEqual([...new Set(headings)])
		}
	})
})

describe("fileHeadings", () => {
	const file = (relativePath: string, mtimeMs = 0): FileRecord =>
		({ relativePath, basename: relativePath.split("/").pop()!, mtimeMs }) as FileRecord

	test("tree order: the folder path, or none for a file in the root", () => {
		const heading = fileHeadings("tree", new Date())!
		expect(heading(file("README.md"))).toBeNull()
		expect(heading(file("docs/guide.md"))).toBe("docs")
		expect(heading(file("docs/api/ref.md"))).toBe("docs/api")
	})

	test("a custom order has no headings", () => {
		expect(fileHeadings({ id: "custom", compare: () => 0 }, new Date())).toBeUndefined()
	})

	const inZone = (zone: string, run: () => void) => {
		const previous = process.env.TZ
		process.env.TZ = zone
		try {
			run()
		} finally {
			if (previous === undefined) delete process.env.TZ
			else process.env.TZ = previous
		}
	}
	const dayOf = (now: Date, at: Date) =>
		fileHeadings("recently-modified", now)!(file("x.md", at.getTime()))

	test("recently-modified order: local calendar days around midnight, not 24-hour periods", () => {
		inZone("America/New_York", () => {
			const now = new Date(2026, 5, 10, 0, 5)
			expect(dayOf(now, new Date(2026, 5, 11, 9, 0))).toBe("Today")
			expect(dayOf(now, new Date(2026, 5, 10, 0, 0))).toBe("Today")
			expect(dayOf(now, new Date(2026, 5, 9, 23, 59))).toBe("Yesterday")
			expect(dayOf(now, new Date(2026, 5, 9, 0, 0))).toBe("Yesterday")
			expect(dayOf(now, new Date(2026, 5, 8, 23, 59))).toBe("This week")
			expect(dayOf(now, new Date(2026, 5, 4, 0, 0))).toBe("This week")
			expect(dayOf(now, new Date(2026, 5, 3, 23, 59))).toBe("Older")
			const lateNow = new Date(2026, 5, 10, 23, 55)
			expect(dayOf(lateNow, new Date(2026, 5, 10, 0, 1))).toBe("Today")
			expect(dayOf(lateNow, new Date(2026, 5, 9, 23, 59))).toBe("Yesterday")
		})
	})

	test("recently-modified order: days stay calendar days across a daylight saving change", () => {
		inZone("Europe/Madrid", () => {
			// 29 March 2026 has 23 hours, 25 October 2026 has 25.
			const afterSpring = new Date(2026, 2, 30, 0, 30)
			expect(dayOf(afterSpring, new Date(2026, 2, 29, 0, 10))).toBe("Yesterday")
			expect(dayOf(afterSpring, new Date(2026, 2, 28, 23, 50))).toBe("This week")
			expect(dayOf(afterSpring, new Date(2026, 2, 24, 0, 0))).toBe("This week")
			expect(dayOf(afterSpring, new Date(2026, 2, 23, 23, 59))).toBe("Older")
			const afterAutumn = new Date(2026, 9, 26, 0, 30)
			expect(dayOf(afterAutumn, new Date(2026, 9, 25, 0, 10))).toBe("Yesterday")
			expect(dayOf(afterAutumn, new Date(2026, 9, 24, 23, 50))).toBe("This week")
			expect(dayOf(afterAutumn, new Date(2026, 9, 20, 0, 0))).toBe("This week")
			expect(dayOf(afterAutumn, new Date(2026, 9, 19, 23, 59))).toBe("Older")
		})
	})
})
