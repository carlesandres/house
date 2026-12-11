import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { FileNavigatorCore } from "../src/file-navigator/core/engine.ts"
import { filterPresentIgnoreFiles, scanFiles } from "../src/file-navigator/core/scanner.ts"
import {
	fuzzySearch,
	projectFiles,
	recentlyModifiedOrder,
} from "../src/file-navigator/core/strategies.ts"
import type { DiscoveryPolicy, FileRecord, ParcelEvent } from "../src/file-navigator/core/types.ts"
import {
	createParcelWatcherFromBinding,
	type InternalWatcher,
} from "../src/file-navigator/core/parcel-adapter.ts"

const withRoot = async <T>(run: (root: string) => Promise<T>): Promise<T> => {
	const root = await mkdtemp(join(tmpdir(), "house-file-navigator-core-"))
	try {
		return await run(root)
	} finally {
		await rm(root, { recursive: true, force: true })
	}
}

const policy = (overrides: Partial<DiscoveryPolicy> = {}): DiscoveryPolicy => ({
	revision: 1,
	...overrides,
})

describe("File Navigator core scanner", () => {
	test("prunes the root, streams files before directories, and cancels", async () => {
		await withRoot(async (root) => {
			await mkdir(join(root, "dir"))
			await writeFile(join(root, "z.txt"), "z")
			await writeFile(join(root, "a.txt"), "a")
			await writeFile(join(root, "dir", "nested.txt"), "n")
			const batches: string[] = []
			await scanFiles(root, policy(), {
				batchSize: 1,
				onBatch: (files) => {
					batches.push(...files.map((file) => file.relativePath))
				},
			})
			expect(batches).toEqual(["a.txt", "z.txt", "dir/nested.txt"])
			expect((await scanFiles(root, policy({ includeDirectory: () => false }))).files).toHaveLength(
				0,
			)
			const controller = new AbortController()
			await expect(
				scanFiles(root, policy(), {
					signal: controller.signal,
					barrier: async (phase, directory) => {
						if (phase === "before-read" && directory === root) controller.abort()
					},
				}),
			).rejects.toMatchObject({ name: "AbortError" })
		})
	})

	test("normalizes identity, preserves case, and exposes frozen metadata", async () => {
		await withRoot(async (root) => {
			await writeFile(join(root, "ReadMe.MD"), "hello")
			const result = await scanFiles(join(root, "."), policy())
			const file = result.files[0]!
			expect(file).toMatchObject({
				absolutePath: join(root, "ReadMe.MD"),
				relativePath: "ReadMe.MD",
				basename: "ReadMe.MD",
				extension: ".md",
				size: 5,
			})
			expect(Object.isFrozen(file)).toBe(true)
			expect(result.root).toBe(root)
		})
	})

	test("prunes directories, limits nonrecursive scans, and snapshots policy callbacks", async () => {
		await withRoot(async (root) => {
			await mkdir(join(root, "keep"))
			await mkdir(join(root, "drop"))
			await writeFile(join(root, "root.txt"), "root")
			await writeFile(join(root, "keep", "nested.txt"), "keep")
			await writeFile(join(root, "drop", "nested.txt"), "drop")
			const seen: string[] = []
			const result = await scanFiles(
				root,
				policy({
					includeDirectory: async (path: string) => {
						seen.push(path)
						return !path.endsWith("drop")
					},
					includeFile: (path: string) => !path.endsWith("root.txt"),
				}),
			)
			expect(result.files.map((file) => file.relativePath)).toEqual(["keep/nested.txt"])
			expect(seen).not.toContain(join(root, "drop", "nested.txt"))
			const shallow = await scanFiles(root, policy({ recursive: false }))
			expect(shallow.files.map((file) => file.relativePath)).toEqual(["root.txt"])
		})
	})

	test("applies nested ignore levels, negation, and mixed-case matching", async () => {
		await withRoot(async (root) => {
			await mkdir(join(root, "Docs"))
			await writeFile(join(root, ".gitignore"), "*.TMP\n")
			await writeFile(join(root, "Docs", ".gitignore"), "!Keep.tmp\n")
			await writeFile(join(root, "Docs", "Keep.tmp"), "keep")
			await writeFile(join(root, "Docs", "Drop.tmp"), "drop")
			const result = await scanFiles(root, policy({ ignoreFiles: [".gitignore"] }))
			expect(result.files.map((file) => file.relativePath)).toEqual(["Docs/Keep.tmp"])
			const pruned = await scanFiles(
				root,
				policy({
					ignoreFiles: [".gitignore"],
					includeDirectory: (path: string) => !path.endsWith("Docs"),
				}),
			)
			expect(pruned.files).toHaveLength(0)
		})
	})

	test("keeps case-variant ignore files eligible for case-insensitive filesystems", () => {
		expect(filterPresentIgnoreFiles([".gitignore"], new Set([".GITIGNORE"]))).toEqual([
			".gitignore",
		])
		expect(filterPresentIgnoreFiles([".gitignore"], new Set(["README.md"]))).toEqual([])
	})

	test("notifies extra watch roots before scanning followed symlink targets", async () => {
		await withRoot(async (container) => {
			const physical = join(container, "physical")
			const external = join(container, "external")
			const lexical = join(container, "chosen")
			await mkdir(physical)
			await mkdir(external)
			await writeFile(join(physical, "root.txt"), "root")
			await writeFile(join(external, "outside.txt"), "outside")
			await symlink(physical, lexical, "dir")
			await symlink(external, join(physical, "link"), "dir")
			const roots: string[] = []
			const batches: string[] = []
			const result = await scanFiles(lexical, policy({ followSymlinks: true }), {
				batchSize: 1,
				onWatchRoot: (path) => {
					roots.push(path)
				},
				onBatch: (files) => {
					batches.push(...files.map((file) => file.relativePath))
				},
			})
			expect(roots).toEqual([await realpath(external)])
			expect(batches.indexOf("root.txt")).toBeGreaterThanOrEqual(0)
			expect(batches.indexOf("link/outside.txt")).toBeGreaterThan(batches.indexOf("root.txt"))
			expect(result.watchRoots).toEqual([await realpath(lexical), await realpath(external)])
		})
	})

	test("follows nested external symlinks without replacing lexical identity or looping", async () => {
		await withRoot(async (container) => {
			const physical = join(container, "physical")
			const external = join(container, "external")
			const lexical = join(container, "chosen")
			await mkdir(physical)
			await mkdir(external)
			await writeFile(join(physical, "root.txt"), "root")
			await writeFile(join(external, "outside.txt"), "outside")
			await symlink(physical, lexical, "dir")
			await symlink(external, join(physical, "link"), "dir")
			await symlink(physical, join(external, "cycle"), "dir")
			const disabled = await scanFiles(lexical, policy({ followSymlinks: false }))
			expect(disabled.files[0]?.absolutePath).toBe(join(lexical, "root.txt"))
			const followed = await scanFiles(lexical, policy({ followSymlinks: true }))
			expect(followed.files.map((file) => file.relativePath)).toContain("link/outside.txt")
			expect(followed.files.some((file) => file.relativePath.includes("cycle/"))).toBe(false)
		})
	})

	test("withdraws streamed batches when a policy callback throws", async () => {
		await withRoot(async (root) => {
			await writeFile(join(root, "a.txt"), "a")
			await writeFile(join(root, "b.txt"), "b")
			const batches: FileRecord[][] = []
			await expect(
				scanFiles(
					root,
					policy({
						includeFile: (path: string) => {
							if (path.endsWith("b.txt")) throw new Error("policy failed")
							return true
						},
					}),
					{
						batchSize: 1,
						onBatch: (files) => {
							batches.push(files as FileRecord[])
						},
					},
				),
			).rejects.toThrow("policy failed")
			expect(batches.length).toBeGreaterThan(0)
		})
	})

	test("skips a file that disappears before its metadata is read", async () => {
		await withRoot(async (root) => {
			await writeFile(join(root, "kept.md"), "kept")
			await writeFile(join(root, "gone.tmp"), "gone")
			await writeFile(join(root, "gone-sync.tmp"), "gone")
			const diagnostics: Error[] = []
			const result = await scanFiles(root, policy(), {
				metadata: (path) => {
					if (path.endsWith("gone-sync.tmp"))
						throw Object.assign(new Error("ENOENT: gone-sync.tmp"), { code: "ENOENT" })
					return (async () => {
						if (path.endsWith("gone.tmp")) await rm(path)
						const value = await stat(path)
						return { size: value.size, mtimeMs: value.mtimeMs }
					})()
				},
				onDiagnostic: (error) => diagnostics.push(error),
			})
			expect(result.files.map((file) => file.relativePath)).toEqual(["kept.md"])
			expect(diagnostics).toEqual([])
			await expect(
				scanFiles(root, policy(), {
					metadata: () => {
						throw Object.assign(new Error("EACCES: denied"), { code: "EACCES" })
					},
				}),
			).rejects.toThrow("EACCES: denied")
			await expect(
				scanFiles(root, policy(), {
					metadata: () =>
						Promise.reject(Object.assign(new Error("EACCES: denied"), { code: "EACCES" })),
				}),
			).rejects.toThrow("EACCES: denied")
		})
	})
})

const record = (relativePath: string, mtimeMs: number): FileRecord =>
	Object.freeze({
		absolutePath: `/root/${relativePath}`,
		relativePath,
		basename: relativePath.split("/").at(-1)!,
		extension: ".md",
		size: 1,
		mtimeMs,
	})

describe("File Navigator projections", () => {
	test("orders structurally and recently modified with deterministic ties", () => {
		const files = [record("z/deep.md", 3), record("root.md", 2), record("a.md", 1)]
		expect(projectFiles(files, "")).toEqual([files[2]!, files[1]!, files[0]!])
		expect(projectFiles(files, "", "recently-modified")).toEqual([files[0]!, files[1]!, files[2]!])
		expect(projectFiles(files, "", recentlyModifiedOrder)).toEqual([
			files[0]!,
			files[1]!,
			files[2]!,
		])
	})

	test("searches relative paths, copies input, and preserves atomic projection on failure", () => {
		const files = [record("docs/readme.md", 1), record("README.md", 1)]
		const original = [...files]
		expect(projectFiles(files, "read", "tree", fuzzySearch)[0]?.relativePath).toBe("README.md")
		expect(files).toEqual(original)
		expect(() => projectFiles(files, "x", "tree", { id: "bad", score: () => Number.NaN })).toThrow()
	})

	test("ranks typical queries in a stable order", () => {
		const files = [
			"README.md",
			"CONTRIBUTING.md",
			"DESIGN.md",
			"docs/readme.md",
			"docs/design-notes.md",
			"docs/adr/0002-new-file-prompt.md",
			"docs/sidebar-auto-hide-plan.md",
			"plans/README.md",
			"plans/006-file-navigator-core.md",
			"notes/meeting-2024.md",
		].map((path) => record(path, 1))
		const search = (query: string) => projectFiles(files, query).map((file) => file.relativePath)
		expect(search("readme")).toEqual(["README.md", "docs/readme.md", "plans/README.md"])
		expect(search("rdm")).toEqual([
			"README.md",
			"docs/readme.md",
			"plans/README.md",
			"docs/sidebar-auto-hide-plan.md",
		])
		expect(search("design")).toEqual(["DESIGN.md", "docs/design-notes.md"])
		expect(search("plan")).toEqual([
			"plans/README.md",
			"docs/sidebar-auto-hide-plan.md",
			"plans/006-file-navigator-core.md",
		])
	})

	test("ranks a whole-word match above a match inside a longer word", () => {
		const files = [
			"docs/designs.md",
			"design/overview.md",
			"plans/006-core.md",
			"docs/footer-plan.md",
		].map((path) => record(path, 1))
		const search = (query: string) => projectFiles(files, query).map((file) => file.relativePath)
		expect(search("design")).toEqual(["design/overview.md", "docs/designs.md"])
		expect(search("plan")).toEqual(["docs/footer-plan.md", "plans/006-core.md"])
	})
})

class FakeWatcher implements InternalWatcher {
	readonly callbacks: Array<(error: Error | null, events: readonly ParcelEvent[]) => void> = []
	readonly directories: string[] = []
	activeSubscriptions = 0
	subscribe(
		directory: string,
		callback: (error: Error | null, events: readonly ParcelEvent[]) => void,
	) {
		this.directories.push(directory)
		this.callbacks.push(callback)
		this.activeSubscriptions++
		let unsubscribed = false
		return Promise.resolve({
			unsubscribe: async () => {
				if (unsubscribed) return
				unsubscribed = true
				this.activeSubscriptions--
			},
		})
	}
	emit(events: readonly ParcelEvent[]): void {
		for (const callback of this.callbacks) callback(null, events)
	}
}

describe("File Navigator synchronization", () => {
	test("requires an injected watcher before starting watch mode", async () => {
		await withRoot(async (root) => {
			const core = new FileNavigatorCore({ root, policy: policy() })
			await expect(core.start()).rejects.toThrow(
				"FileNavigatorCore requires an InternalWatcher when watch is enabled",
			)
			await core.close()
		})
	})

	test("names the phase of a failed start in its diagnostic", async () => {
		await withRoot(async (root) => {
			const failingWatcher: InternalWatcher = {
				subscribe: () => Promise.reject(new Error("Error starting FSEvents stream")),
			}
			const watchFailures: string[] = []
			const watchCore = new FileNavigatorCore(
				{
					root,
					policy: policy(),
					consistencyIntervalMs: null,
					onDiagnostic: (diagnostic) =>
						watchFailures.push(`${diagnostic.phase}: ${diagnostic.error.message}`),
				},
				failingWatcher,
			)
			await expect(watchCore.start()).rejects.toThrow("Error starting FSEvents stream")
			expect(watchFailures).toEqual(["watch: Error starting FSEvents stream"])
			await watchCore.close()

			const scanFailures: string[] = []
			const scanCore = new FileNavigatorCore(
				{
					root: join(root, "missing"),
					policy: policy(),
					consistencyIntervalMs: null,
					onDiagnostic: (diagnostic) => scanFailures.push(diagnostic.phase),
				},
				new FakeWatcher(),
			)
			await expect(scanCore.start()).rejects.toThrow("ENOENT")
			expect(scanFailures).toEqual(["scan"])
			await scanCore.close()
		})
	})

	test("publishes authoritative mutations, shares refresh, and ignores late generations", async () => {
		await withRoot(async (root) => {
			const selectedInvalidations: string[] = []
			const publications: unknown[] = []
			const watcher = new FakeWatcher()
			await writeFile(join(root, "selected.md"), "same")
			const core = new FileNavigatorCore(
				{
					root,
					policy: policy(),
					consistencyIntervalMs: null,
					metadata: async () => ({ size: 4, mtimeMs: 1 }),
					onPublication: (value) => publications.push(value),
					onSelectedInvalidation: (file) => selectedInvalidations.push(file.relativePath),
				},
				watcher,
			)
			await core.start()
			expect(core.watching).toBe(true)
			const path = join(root, "selected.md")
			watcher.emit([{ type: "update", path }])
			await core.refresh()
			expect(selectedInvalidations).toEqual(["selected.md"])
			await writeFile(join(root, "new.md"), "new")
			const first = core.refresh()
			const second = core.refresh()
			expect(first).toBe(second)
			await first
			expect(core.files.map((file) => file.relativePath)).toContain("new.md")
			expect(publications.length).toBeGreaterThan(0)
			await core.setWatch(false)
			expect(core.watching).toBe(false)
			await core.close()
		})
	})

	test("retains a valid collection on refresh failure and diagnoses in order", async () => {
		await withRoot(async (root) => {
			await writeFile(join(root, "valid.md"), "valid")
			const diagnostics: number[] = []
			const core = new FileNavigatorCore({
				root,
				policy: policy(),
				watch: false,
				onDiagnostic: (entry) => diagnostics.push(entry.sequence),
			})
			await core.start()
			await rm(root, { recursive: true, force: true })
			await expect(core.refresh()).rejects.toThrow()
			expect(core.files.map((file) => file.relativePath)).toEqual(["valid.md"])
			expect(diagnostics).toEqual([1])
			await core.close()
		})
	})

	test("clears a background re-scan failure once a later re-scan succeeds", async () => {
		await withRoot(async (root) => {
			await writeFile(join(root, "valid.md"), "valid")
			let failNextScan = false
			const diagnostics: string[] = []
			const core = new FileNavigatorCore(
				{
					root,
					policy: policy(),
					consistencyIntervalMs: null,
					barrier: async (phase, directory) => {
						if (failNextScan && phase === "before-read" && directory === root) {
							failNextScan = false
							throw new Error("EIO: i/o error, scandir")
						}
					},
					onDiagnostic: (entry) => diagnostics.push(`${entry.phase}: ${entry.error.message}`),
				},
				new FakeWatcher(),
			)
			await core.start()
			expect(core.watching).toBe(true)

			failNextScan = true
			await expect(core.refresh()).rejects.toThrow("EIO")
			expect(core.diagnostics.map((entry) => entry.phase)).toEqual(["scan"])

			await core.refresh()
			expect(core.diagnostics).toEqual([])
			expect(core.files.map((file) => file.relativePath)).toEqual(["valid.md"])

			failNextScan = true
			await expect(core.refresh()).rejects.toThrow("EIO")
			expect(diagnostics).toEqual([
				"scan: EIO: i/o error, scandir",
				"scan: EIO: i/o error, scandir",
			])
			await core.close()
		})
	})

	test("removes a known file that vanishes during a refresh without a diagnostic", async () => {
		await withRoot(async (root) => {
			await writeFile(join(root, "a.md"), "a")
			await writeFile(join(root, "b.md"), "b")
			let vanished = false
			const diagnostics: string[] = []
			const core = new FileNavigatorCore({
				root,
				policy: policy(),
				watch: false,
				metadata: async (path) => {
					if (vanished && path.endsWith("b.md"))
						throw Object.assign(new Error("ENOENT: b.md"), { code: "ENOENT" })
					return { size: 1, mtimeMs: 1 }
				},
				onDiagnostic: (entry) => diagnostics.push(entry.error.message),
			})
			await core.start()
			expect(core.files.map((file) => file.relativePath)).toEqual(["a.md", "b.md"])
			vanished = true
			await core.refresh()
			expect(core.files.map((file) => file.relativePath)).toEqual(["a.md"])
			expect(core.diagnostics).toEqual([])
			expect(diagnostics).toEqual([])
			await core.close()
		})
	})

	test("snapshots policy by revision and withdraws failed initial batches", async () => {
		await withRoot(async (root) => {
			await writeFile(join(root, "a.md"), "a")
			let currentPolicy: DiscoveryPolicy = policy({ includeFile: () => true })
			const core = new FileNavigatorCore({ root, policy: currentPolicy, watch: false })
			await core.start()
			await core.updatePolicy(policy({ includeFile: () => false }))
			await core.refresh()
			expect(core.files).toHaveLength(1)
			currentPolicy = policy({ revision: 2, includeFile: () => false })
			await core.updatePolicy(currentPolicy)
			expect(core.files).toHaveLength(0)
			await core.close()

			const withdrawn: boolean[] = []
			const failed = new FileNavigatorCore({
				root,
				watch: false,
				policy: policy({
					includeFile: (path) => {
						if (path.endsWith("a.md")) throw new Error("failed")
						return true
					},
				}),
				onBatch: (_files, _complete, wasWithdrawn) => {
					if (wasWithdrawn) withdrawn.push(true)
				},
			})
			await expect(failed.start()).rejects.toThrow("failed")
			expect(withdrawn).toEqual([true])
			await failed.close()
		})
	})

	test("maps external target events to lexical selected identity", async () => {
		await withRoot(async (container) => {
			const physical = join(container, "physical")
			const external = join(container, "external")
			const lexical = join(container, "root")
			await mkdir(physical)
			await mkdir(external)
			await writeFile(join(external, "outside.md"), "outside")
			await symlink(physical, lexical, "dir")
			await symlink(external, join(physical, "link"), "dir")
			const watcher = new FakeWatcher()
			const invalidations: [string, string | undefined][] = []
			const core = new FileNavigatorCore(
				{
					root: lexical,
					policy: policy({ followSymlinks: true }),
					consistencyIntervalMs: null,
					onSelectedInvalidation: (file, event) =>
						invalidations.push([file.relativePath, event?.path]),
				},
				watcher,
			)
			await core.start()
			core.setQuery("outside")
			expect(core.selected?.relativePath).toBe("link/outside.md")
			const physicalExternal = await realpath(external)
			watcher.emit([{ type: "update", path: join(physicalExternal, "outside.md") }])
			await core.refresh()
			expect(invalidations[0]).toEqual(["link/outside.md", join(physicalExternal, "outside.md")])
			await core.close()
		})
	})

	test("adds subscriptions for new directories and restarts watch transitions", async () => {
		await withRoot(async (root) => {
			const watcher = new FakeWatcher()
			const core = new FileNavigatorCore(
				{ root, policy: policy(), consistencyIntervalMs: null },
				watcher,
			)
			await core.start()
			await mkdir(join(root, "new"))
			await writeFile(join(root, "new", "file.md"), "file")
			watcher.emit([{ type: "create", path: join(root, "new") }])
			await core.refresh()
			expect(core.files.map((file) => file.relativePath)).toContain("new/file.md")
			expect(watcher.directories).toEqual([await realpath(root), await realpath(root)])
			const subscribed = watcher.directories.length
			await core.setWatch(true, 123)
			expect(watcher.directories.length).toBeGreaterThan(subscribed)
			await core.setWatch(false)
			expect(core.watching).toBe(false)
			await core.close()
		})
	})

	test("subscribes to one physical root and one external target root", async () => {
		await withRoot(async (root) => {
			const nested = join(root, "one", "two", "three")
			const external = await mkdtemp(join(tmpdir(), "house-file-navigator-external-"))
			try {
				await mkdir(nested, { recursive: true })
				await writeFile(join(nested, "nested.md"), "nested")
				await writeFile(join(external, "outside.md"), "outside")
				await symlink(external, join(root, "outside"), "dir")
				const watcher = new FakeWatcher()
				const core = new FileNavigatorCore(
					{
						root,
						policy: policy({ followSymlinks: true }),
						consistencyIntervalMs: null,
					},
					watcher,
				)
				await core.start()
				expect(watcher.directories).toEqual([await realpath(root), await realpath(external)])
				const nextExternal = await mkdtemp(join(tmpdir(), "house-file-navigator-external-next-"))
				try {
					await writeFile(join(nextExternal, "next.md"), "next")
					await symlink(nextExternal, join(root, "next-outside"), "dir")
					watcher.emit([{ type: "create", path: join(root, "next-outside") }])
					await core.refresh()
					expect(core.files.map((file) => file.relativePath)).toContain("next-outside/next.md")
					expect(watcher.activeSubscriptions).toBe(3)
				} finally {
					await rm(nextExternal, { recursive: true, force: true })
				}
				await core.close()
			} finally {
				await rm(external, { recursive: true, force: true })
			}
		})
	})

	test("buffers an event delivered during the initial authoritative scan", async () => {
		await withRoot(async (root) => {
			const watcher = new FakeWatcher()
			let emitted = false
			const core = new FileNavigatorCore(
				{
					root,
					policy: policy(),
					consistencyIntervalMs: null,
					barrier: async (phase, directory) => {
						if (!emitted && phase === "after-read" && directory === root) {
							emitted = true
							await writeFile(join(root, "during-scan.md"), "during")
							watcher.emit([{ type: "create", path: join(root, "during-scan.md") }])
						}
					},
				},
				watcher,
			)
			await core.start()
			expect(core.files.map((file) => file.relativePath)).toContain("during-scan.md")
			expect(new Set(core.files.map((file) => file.relativePath)).size).toBe(core.files.length)
			expect(core.watching).toBe(true)
			await core.close()
		})
	})

	test("drops overlapping root and policy candidates before any stale publication", async () => {
		await withRoot(async (root) => {
			const nextRoot = await mkdtemp(join(tmpdir(), "house-file-navigator-next-"))
			await writeFile(join(root, "old.md"), "old")
			await writeFile(join(nextRoot, "stale.md"), "stale")
			const watcher = new FakeWatcher()
			const gates: Array<{ release: () => void }> = []
			let started = false
			const snapshots: string[][] = []
			const publications: unknown[] = []
			const core = new FileNavigatorCore(
				{
					root,
					policy: policy(),
					consistencyIntervalMs: null,
					barrier: async (phase, directory) => {
						if (!started || phase !== "after-read" || directory !== nextRoot) return
						await new Promise<void>((resolve) => gates.push({ release: resolve }))
					},
					onSnapshot: (files) => snapshots.push(files.map((file) => file.relativePath)),
					onPublication: (value) => publications.push(value),
				},
				watcher,
			)
			await core.start()
			snapshots.length = 0
			publications.length = 0
			started = true
			const rootChange = core.updateRoot(nextRoot)
			while (gates.length < 1) await Bun.sleep(0)
			const policyChange = core.updatePolicy(policy({ revision: 2, includeFile: () => false }))
			while (gates.length < 2) await Bun.sleep(0)
			gates[0]!.release()
			await expect(rootChange).rejects.toThrow("stale generation")
			gates[1]!.release()
			await policyChange
			expect(core.files).toHaveLength(0)
			expect(snapshots).not.toContainEqual(["stale.md"])
			expect(publications.every((value: any) => !value.added.includes("stale.md"))).toBe(true)
			await core.close()
			await rm(nextRoot, { recursive: true, force: true })
		})
	})

	test("does not deliver batches from a superseded candidate", async () => {
		await withRoot(async (root) => {
			const nested = join(root, "nested")
			await mkdir(nested)
			await writeFile(join(root, "stale.md"), "stale")
			const watcher = new FakeWatcher()
			const gates: Array<{ release: () => void }> = []
			let blocked = false
			const batches: string[][] = []
			const withdrawals: boolean[] = []
			const core = new FileNavigatorCore(
				{
					root,
					policy: policy(),
					batchSize: 1,
					consistencyIntervalMs: null,
					barrier: async (phase, directory) => {
						if (phase !== "after-read" || directory !== nested) return
						blocked = true
						await new Promise<void>((resolve) => gates.push({ release: resolve }))
					},
					onBatch: (files, _complete, withdrawn) => {
						batches.push(files.map((file) => file.relativePath))
						if (withdrawn) withdrawals.push(true)
					},
				},
				watcher,
			)
			const initial = core.start()
			while (!blocked) await Bun.sleep(0)
			const replacement = core.updatePolicy(policy({ revision: 2, includeFile: () => false }))
			while (gates.length < 2) await Bun.sleep(0)
			gates[0]!.release()
			await expect(initial).rejects.toThrow("stale generation")
			gates[1]!.release()
			await replacement
			expect(batches).toContainEqual(["stale.md"])
			expect(withdrawals).toEqual([true])
			await core.close()
		})
	})

	test("subscribes before the first authoritative scan without a topology-only warmup", async () => {
		await withRoot(async (root) => {
			await mkdir(join(root, "nested"))
			await writeFile(join(root, "nested", "file.md"), "file")
			const watcher = new FakeWatcher()
			const reads: string[] = []
			const core = new FileNavigatorCore(
				{
					root,
					policy: policy(),
					consistencyIntervalMs: null,
					barrier: (phase, directory) => {
						if (phase === "before-read") reads.push(directory)
					},
				},
				watcher,
			)
			await core.start()
			expect(watcher.directories).toEqual([await realpath(root)])
			expect(reads).toEqual([root, join(root, "nested")])
			expect(core.files.map((file) => file.relativePath)).toEqual(["nested/file.md"])
			await core.close()
		})
	})

	test("streams the initial watch batch before readiness", async () => {
		await withRoot(async (root) => {
			await writeFile(join(root, "initial.md"), "initial")
			const watcher = new FakeWatcher()
			const observed: string[][] = []
			let ready = false
			const core = new FileNavigatorCore(
				{
					root,
					policy: policy(),
					batchSize: 1,
					consistencyIntervalMs: null,
					onBatch: (files) => {
						observed.push(files.map((file) => file.relativePath))
					},
					onSnapshot: (files) => {
						if (files.length) expect(ready).toBe(false)
					},
				},
				watcher,
			)
			const started = core.start()
			await started
			ready = true
			expect(observed[0]).toEqual(["initial.md"])
			expect(observed.at(-1)).toEqual([])
			expect(core.watching).toBe(true)
			await core.close()
		})
	})

	test("disabling watch during a blocked candidate prevents activation and closes subscriptions", async () => {
		await withRoot(async (root) => {
			const nextRoot = join(root, "candidate")
			await mkdir(nextRoot)
			await writeFile(join(root, "old.md"), "old")
			const watcher = new FakeWatcher()
			let release!: () => void
			let started = false
			let blocked = false
			const core = new FileNavigatorCore(
				{
					root,
					policy: policy(),
					consistencyIntervalMs: null,
					barrier: async (phase, directory) => {
						if (started && !blocked && phase === "after-read" && directory === nextRoot) {
							blocked = true
							await new Promise<void>((resolve) => (release = resolve))
						}
					},
				},
				watcher,
			)
			await core.start()
			started = true
			const replacement = core.updateRoot(nextRoot)
			while (!blocked) await Bun.sleep(0)
			await core.setWatch(false)
			release()
			await expect(replacement).rejects.toThrow("stale generation")
			expect(core.watching).toBe(false)
			expect(core.files.map((file) => file.relativePath)).toEqual(["old.md"])
			expect(watcher.activeSubscriptions).toBe(0)
			await core.close()
		})
	})
})

// Enough files that discovery streams several batches (the scanner's default batch is 64).
// Older files sit in `a/`, which the scanner walks first; the newest file is in `z/`, walked last.
const LARGE_ROOT_OLD_FILES = 150
const writeLargeRoot = async (root: string): Promise<void> => {
	await mkdir(join(root, "a"))
	await mkdir(join(root, "z"))
	for (let index = 0; index < LARGE_ROOT_OLD_FILES; index++)
		await writeFile(join(root, "a", `note-${String(index).padStart(3, "0")}.md`), "")
	await writeFile(join(root, "z", "latest.md"), "")
}
// Every file's mtime comes from its name, so "recently modified" never depends on write timing.
const largeRootMetadata = (path: string) => {
	const match = /note-(\d+)\.md$/.exec(path)
	return { size: 0, mtimeMs: match ? 1_000 + Number(match[1]) : 1_000_000 }
}

describe("File Navigator default selection", () => {
	for (const watch of [true, false]) {
		test(`selects the first row of the final list on a large root (${watch ? "watch" : "static"})`, async () => {
			await withRoot(async (root) => {
				await writeLargeRoot(root)
				const batches: number[] = []
				const announced: (string | null)[] = []
				const core = new FileNavigatorCore(
					{
						root,
						policy: policy(),
						watch,
						order: "recently-modified",
						consistencyIntervalMs: null,
						metadata: largeRootMetadata,
						onBatch: (files) => {
							if (files.length) batches.push(files.length)
						},
						onSelectionChange: (file) => announced.push(file?.relativePath ?? null),
					},
					watch ? new FakeWatcher() : undefined,
				)
				await core.start()
				expect(batches.length).toBeGreaterThan(1)
				expect(core.projection[0]?.relativePath).toBe("z/latest.md")
				expect(core.selectedIndex).toBe(0)
				expect(core.selected?.relativePath).toBe("z/latest.md")
				expect(announced).toEqual(["z/latest.md"])
				await core.close()
			})
		})
	}

	test("keeps following the first row when the filter re-selects it while files stream in", async () => {
		await withRoot(async (root) => {
			await writeLargeRoot(root)
			const core: FileNavigatorCore = new FileNavigatorCore(
				{
					root,
					policy: policy(),
					order: "recently-modified",
					consistencyIntervalMs: null,
					metadata: largeRootMetadata,
					// What Browser does on every filter keystroke.
					onBatch: () => core.selectIndex(0),
				},
				new FakeWatcher(),
			)
			await core.start()
			expect(core.selectedIndex).toBe(0)
			expect(core.selected?.relativePath).toBe("z/latest.md")
			await core.close()
		})
	})

	test("keeps the initial file selected from the moment it streams in", async () => {
		await withRoot(async (root) => {
			await writeLargeRoot(root)
			const initial = join(root, "a", "note-100.md")
			const afterListed: (string | null)[] = []
			const core: FileNavigatorCore = new FileNavigatorCore({
				root,
				policy: policy(),
				watch: false,
				order: "recently-modified",
				consistencyIntervalMs: null,
				metadata: largeRootMetadata,
				initialSelectedPath: initial,
				onSnapshot: (files) => {
					if (files.some((file) => file.absolutePath === initial))
						afterListed.push(core.selected?.relativePath ?? null)
				},
			})
			await core.start()
			expect(afterListed.length).toBeGreaterThan(1)
			expect(new Set(afterListed)).toEqual(new Set(["a/note-100.md"]))
			expect(core.selected?.absolutePath).toBe(initial)
			await core.close()
		})
	})

	test("restores the initial file when a policy change replaces the first scan", async () => {
		await withRoot(async (root) => {
			await writeLargeRoot(root)
			const initial = join(root, "a", "note-100.md")
			let replaced: Promise<void> | null = null
			const announced: (string | null)[] = []
			const core: FileNavigatorCore = new FileNavigatorCore(
				{
					root,
					policy: policy(),
					order: "recently-modified",
					consistencyIntervalMs: null,
					metadata: largeRootMetadata,
					initialSelectedPath: initial,
					onBatch: () => {
						replaced ??= core.updatePolicy(policy({ revision: 2 }))
					},
					onSelectionChange: (file) => announced.push(file?.relativePath ?? null),
				},
				new FakeWatcher(),
			)
			await core.start().catch(() => {})
			expect(replaced).not.toBeNull()
			await replaced
			expect(core.selected?.absolutePath).toBe(initial)
			expect(announced).toEqual(["a/note-100.md"])
			await core.close()
		})
	})

	for (const initialSelectedPath of [undefined, "a/note-100.md"]) {
		test(`keeps a file the user picks while files stream in (${initialSelectedPath ? "with" : "without"} an initial file)`, async () => {
			await withRoot(async (root) => {
				await writeLargeRoot(root)
				const picked = join(root, "a", "note-010.md")
				const core: FileNavigatorCore = new FileNavigatorCore(
					{
						root,
						policy: policy(),
						order: "recently-modified",
						consistencyIntervalMs: null,
						metadata: largeRootMetadata,
						initialSelectedPath: initialSelectedPath ? join(root, initialSelectedPath) : null,
						onBatch: () => {
							if (core.projection.some((file) => file.absolutePath === picked))
								core.selectPath(picked)
						},
					},
					new FakeWatcher(),
				)
				await core.start()
				expect(core.selected?.absolutePath).toBe(picked)
				await core.close()
			})
		})
	}
})

describe("Parcel binding adapter", () => {
	test("constructs a watcher through the static binding source factory", async () => {
		const binding = {} as Parameters<typeof createParcelWatcherFromBinding>[0]
		let received: unknown
		const watcher = createParcelWatcherFromBinding(binding, (value) => {
			received = value
			return {
				subscribe: async () => ({ unsubscribe: async () => {} }),
			}
		})
		await watcher.subscribe("relative", () => {})
		expect(received).toBe(binding)
	})
})
