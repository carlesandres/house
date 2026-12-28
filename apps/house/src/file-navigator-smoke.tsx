import { mkdir, mkdtemp, rename, rm, utimes, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createTestRenderer } from "@opentui/core/testing"
import { createRoot } from "@opentui/react"
import { createRef } from "react"
import { FileNavigator } from "@house/ui/file-navigator"
import type {
	Diagnostic,
	FileNavigatorHandle,
	FileNavigatorSnapshot,
} from "@house/ui/file-navigator"
import { navigatorColors } from "./Sidebar.tsx"

const timeoutMs = 10_000

const names = (snapshot: FileNavigatorSnapshot): readonly string[] =>
	snapshot.files.map((file) => file.relativePath)

type TestSetup = Awaited<ReturnType<typeof createTestRenderer>>

const settle = async (setup: TestSetup): Promise<void> => {
	await setup.renderer.idle()
	await new Promise<void>((resolve) => setImmediate(resolve))
}

const waitFor = async (
	setup: TestSetup,
	handle: FileNavigatorHandle,
	predicate: (snapshot: FileNavigatorSnapshot) => boolean,
	description: string,
): Promise<FileNavigatorSnapshot> => {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		await settle(setup)
		const snapshot = handle.getSnapshot()
		if (predicate(snapshot)) return snapshot
	}
	throw new Error(
		`timed out waiting for ${description}; files=${JSON.stringify(names(handle.getSnapshot()))}`,
	)
}

const expectFiles = (snapshot: FileNavigatorSnapshot, expected: readonly string[]): void => {
	if (JSON.stringify(names(snapshot)) !== JSON.stringify(expected)) {
		throw new Error(`unexpected files: ${JSON.stringify(names(snapshot))}`)
	}
}

/** Mounts with `createRoot`, as the TUI does: the binary has React's production build, which has
 *  no `act`, so `testRender` can't run in it. */
export const runFileNavigatorSmoke = async (): Promise<void> => {
	const setup = await createTestRenderer({ width: 40, height: 10 })
	const root = await mkdtemp(join(tmpdir(), "house-file-navigator-smoke-"))
	const reactRoot = createRoot(setup.renderer)
	const handle = createRef<FileNavigatorHandle>()
	const diagnostics: Diagnostic[] = []
	let snapshotCount = 0
	try {
		await mkdir(join(root, "nested"))
		await writeFile(join(root, "initial.md"), "initial")
		await writeFile(join(root, "nested", "deep.md"), "deep")
		await writeFile(join(root, ".gitignore"), "ignored.md\n")
		// House asks git which files `.gitignore` leaves out, so the smoke folder must be a repo.
		const init = Bun.spawnSync(["git", "init", "-q"], { cwd: root, stderr: "pipe" })
		if (init.exitCode !== 0) throw new Error(`git init failed: ${init.stderr.toString()}`)

		reactRoot.render(
			<FileNavigator
				ref={handle}
				root={root}
				query=""
				watch
				policy={{ revision: 1, respectGitignore: true }}
				consistencyIntervalMs={25}
				width={40}
				height={10}
				active
				visible
				appearance={navigatorColors(true)}
				onSnapshot={() => snapshotCount++}
				onDiagnostic={(diagnostic) => diagnostics.push(diagnostic)}
			/>,
		)
		const mountDeadline = Date.now() + timeoutMs
		while (handle.current === null && Date.now() < mountDeadline) await settle(setup)
		const navigator = handle.current
		if (!navigator) throw new Error("FileNavigator did not expose its public handle")
		await waitFor(
			setup,
			navigator,
			(snapshot) =>
				!snapshot.scanning && names(snapshot).join("|") === ".gitignore|initial.md|nested/deep.md",
			"initial scan",
		)

		await writeFile(join(root, "created.md"), "created")
		await waitFor(
			setup,
			navigator,
			(snapshot) => names(snapshot).includes("created.md"),
			"created file",
		)

		await writeFile(join(root, "created.md"), "changed content")
		const changed = await waitFor(
			setup,
			navigator,
			(snapshot) => snapshot.files.find((file) => file.relativePath === "created.md")?.size === 15,
			"changed file",
		)
		if (changed.files.find((file) => file.relativePath === "created.md")?.size !== 15)
			throw new Error("changed file metadata was not published")

		await writeFile(join(root, "equal.md"), "123456")
		await waitFor(
			setup,
			navigator,
			(snapshot) => names(snapshot).includes("equal.md"),
			"equal-size file",
		)
		const equalBefore = navigator
			.getSnapshot()
			.files.find((file) => file.relativePath === "equal.md")
		await writeFile(join(root, "equal.md"), "abcdef")
		await utimes(join(root, "equal.md"), new Date(Date.now() + 2_000), new Date(Date.now() + 2_000))
		const equalAfter = await waitFor(
			setup,
			navigator,
			(snapshot) =>
				snapshot.files.find((file) => file.relativePath === "equal.md")?.mtimeMs !==
				equalBefore?.mtimeMs,
			"equal-size rewrite",
		)
		if (equalAfter.files.find((file) => file.relativePath === "equal.md")?.size !== 6)
			throw new Error("equal-size rewrite was not published")

		await writeFile(join(root, "atomic.md"), "old atomic")
		await waitFor(
			setup,
			navigator,
			(snapshot) => names(snapshot).includes("atomic.md"),
			"atomic file",
		)
		const atomicBefore = navigator
			.getSnapshot()
			.files.find((file) => file.relativePath === "atomic.md")
		await writeFile(join(root, "atomic.tmp"), "new atomic")
		await utimes(
			join(root, "atomic.tmp"),
			new Date(Date.now() + 4_000),
			new Date(Date.now() + 4_000),
		)
		await rename(join(root, "atomic.tmp"), join(root, "atomic.md"))
		await waitFor(
			setup,
			navigator,
			(snapshot) =>
				snapshot.files.find((file) => file.relativePath === "atomic.md")?.mtimeMs !==
				atomicBefore?.mtimeMs,
			"atomic replacement",
		)

		await mkdir(join(root, "new-directory"))
		await writeFile(join(root, "new-directory", "child.md"), "child")
		await waitFor(
			setup,
			navigator,
			(snapshot) => names(snapshot).includes("new-directory/child.md"),
			"immediate child",
		)
		const snapshotsBeforeIgnore = snapshotCount
		await writeFile(join(root, "ignored.md"), "ignored")
		await waitFor(
			setup,
			navigator,
			(snapshot) =>
				snapshotCount > snapshotsBeforeIgnore &&
				!names(snapshot).includes("ignored.md") &&
				!snapshot.scanning,
			"ignored file",
		)
		await writeFile(join(root, ".gitignore"), "")
		await waitFor(
			setup,
			navigator,
			(snapshot) => names(snapshot).includes("ignored.md"),
			"ignore removal",
		)
		await writeFile(join(root, ".gitignore"), "ignored.md\n")
		await waitFor(
			setup,
			navigator,
			(snapshot) => !names(snapshot).includes("ignored.md"),
			"ignore restoration",
		)

		await rm(join(root, "created.md"))
		const removed = await waitFor(
			setup,
			navigator,
			(snapshot) => !names(snapshot).includes("created.md"),
			"removed file",
		)
		expectFiles(removed, [
			".gitignore",
			"atomic.md",
			"equal.md",
			"initial.md",
			"nested/deep.md",
			"new-directory/child.md",
		])
		if (diagnostics.length > 0)
			throw new Error(
				`unexpected diagnostics: ${diagnostics.map((item) => item.error.message).join(", ")}`,
			)
		console.log("file-navigator smoke: mutation coverage passed")
	} finally {
		reactRoot.unmount()
		setup.renderer.destroy()
		await rm(root, { recursive: true, force: true })
	}
}
