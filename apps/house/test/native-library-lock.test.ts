import { afterEach, beforeEach, expect, test } from "bun:test"
import {
	access,
	link,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { lockNativeLibraries, nativeLibraryLockPath } from "../src/native-library-lock.ts"

let dir: string

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "house-native-lock-"))
})
afterEach(async () => {
	await rm(dir, { recursive: true, force: true })
})

test("keeps one empty lock file per user, readable only by that user", async () => {
	lockNativeLibraries(dir)()
	lockNativeLibraries(dir)()

	expect(await readdir(dir)).toEqual([`.house-${process.getuid!()}.lock`])
	const stat = await lstat(nativeLibraryLockPath(dir))
	expect(stat.isFile()).toBe(true)
	expect(stat.size).toBe(0)
	expect(stat.mode & 0o777).toBe(0o600)
})

test("a second launch waits until the first lets go", async () => {
	const unlock = lockNativeLibraries(dir)
	const script = `
		import { lockNativeLibraries } from ${JSON.stringify(new URL("../src/native-library-lock.ts", import.meta.url).pathname)}
		lockNativeLibraries(${JSON.stringify(dir)})
		console.log("locked")
	`
	const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe" })
	let locked = true
	try {
		const output = new Response(child.stdout).text()
		// A fixed wait, because it only shows that the child does not get the lock while it is held.
		expect(await Promise.race([output, Bun.sleep(500).then(() => "waiting")])).toBe("waiting")
		unlock()
		locked = false
		expect(await output).toBe("locked\n")
	} finally {
		if (locked) unlock()
		child.kill("SIGKILL")
		await child.exited
	}
})

test("does not follow a link planted at the lock's name", async () => {
	const target = join(dir, "elsewhere", "planted")
	await mkdir(join(dir, "elsewhere"))
	await symlink(target, nativeLibraryLockPath(dir))

	lockNativeLibraries(dir)()

	await expect(access(target)).rejects.toThrow()
	expect((await lstat(nativeLibraryLockPath(dir))).isSymbolicLink()).toBe(true)
})

test("does not wait on a hard link planted at the lock's name", async () => {
	// Another user can link the name to a file this user owns, such as a library copy, and lock it.
	const owned = join(dir, "owned")
	await writeFile(owned, "")
	await link(owned, nativeLibraryLockPath(dir))
	const script = `
		import { openSync } from "node:fs"
		import { flock, LOCK_EX } from ${JSON.stringify(new URL("../src/flock.ts", import.meta.url).pathname)}
		flock(openSync(${JSON.stringify(owned)}, "r"), LOCK_EX)
		console.log("holding")
		await Bun.stdin.text()
	`
	const holder = Bun.spawn([process.execPath, "-e", script], { stdin: "pipe", stdout: "pipe" })
	try {
		const { value } = await holder.stdout.getReader().read()
		expect(new TextDecoder().decode(value)).toBe("holding\n")
		const child = Bun.spawn(
			[
				process.execPath,
				"-e",
				`import { lockNativeLibraries } from ${JSON.stringify(new URL("../src/native-library-lock.ts", import.meta.url).pathname)}
			lockNativeLibraries(${JSON.stringify(dir)})()
			console.log("loaded")`,
			],
			{ stdout: "pipe" },
		)
		const output = new Response(child.stdout).text()
		// A fixed wait, because it only gives a hanging lock time to show itself.
		expect(await Promise.race([output, Bun.sleep(2000).then(() => "waiting")])).toBe("loaded\n")
		child.kill("SIGKILL")
	} finally {
		holder.kill("SIGKILL")
		await holder.exited
	}
})

test("loads without the lock when the name is not a regular file", async () => {
	await mkdir(nativeLibraryLockPath(dir))

	lockNativeLibraries(dir)()

	expect((await lstat(nativeLibraryLockPath(dir))).isDirectory()).toBe(true)
})

test("loads without the lock when the folder is missing", () => {
	lockNativeLibraries(join(dir, "missing"))()
})
