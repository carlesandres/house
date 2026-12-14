import { afterEach, beforeEach, expect, test } from "bun:test"
import {
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	readlink,
	rename,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { backUp, type Backup } from "../../src/update/backup.ts"
import { lockFolder } from "../../src/update/lock.ts"

let dir: string
let backup: Backup

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "house-backup-"))
	await mkdir(join(dir, "house/bin"), { recursive: true })
	await writeFile(join(dir, "house/bin/house"), "old", { mode: 0o755 })
	await symlink("house/bin/house", join(dir, "link"))
	backup = await backUp(["house", "link", "lockfile"].map((name) => join(dir, name)))
})
afterEach(async () => {
	await backup.remove()
	await rm(dir, { recursive: true, force: true })
})

test("puts back what changed, and removes what was not there", async () => {
	await rm(join(dir, "house"), { recursive: true })
	await rm(join(dir, "link"))
	await writeFile(join(dir, "link"), "not a link")
	await writeFile(join(dir, "lockfile"), "new")
	await mkdir(join(dir, ".house-LeftByNpm"))

	expect(await backup.restore()).toBe(true)
	expect(await readFile(join(dir, "house/bin/house"), "utf8")).toBe("old")
	expect((await lstat(join(dir, "house/bin/house"))).mode & 0o777).toBe(0o755)
	expect(await readlink(join(dir, "link"))).toBe("house/bin/house")
	expect((await readdir(dir)).sort()).toEqual(["house", "link"])
})

test("leaves files alone when the tool put them back itself", async () => {
	const before = await lstat(join(dir, "house/bin/house"))
	await rename(join(dir, "house"), join(dir, ".house-moved"))
	await rename(join(dir, ".house-moved"), join(dir, "house"))

	expect(await backup.restore()).toBe(false)
	expect((await lstat(join(dir, "house/bin/house"))).ino).toBe(before.ino)
})

test("only one process can lock a folder, and a killed one lets go", async () => {
	const script = `
		import { lockFolder } from ${JSON.stringify(new URL("../../src/update/lock.ts", import.meta.url).pathname)}
		console.log(lockFolder(${JSON.stringify(dir)}) === null ? "busy" : "locked")
		await Bun.stdin.text()
	`
	const child = Bun.spawn([process.execPath, "-e", script], { stdin: "pipe", stdout: "pipe" })
	try {
		const { value } = await child.stdout.getReader().read()
		expect(new TextDecoder().decode(value)).toBe("locked\n")
		expect(lockFolder(dir)).toBeNull()
	} finally {
		child.kill("SIGKILL")
		await child.exited
	}

	const unlock = lockFolder(dir)
	expect(unlock).not.toBeNull()
	expect(lockFolder(dir)).toBeNull()
	unlock?.()
	const unlockAgain = lockFolder(dir)
	expect(unlockAgain).not.toBeNull()
	unlockAgain?.()
})
