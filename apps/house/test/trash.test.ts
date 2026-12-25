import { describe, expect, test } from "bun:test"
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { moveToTrash, trashFailedNotice } from "../src/io/trash.ts"

// Every test gets its own data folder, so nothing ever reaches the machine's real trash.
const withDirs = async (run: (dir: string, dataHome: string) => Promise<void>) => {
	const dir = mkdtempSync(join(tmpdir(), "house-trash-"))
	const dataHome = join(dir, "data")
	mkdirSync(join(dir, "notes"))
	try {
		await run(join(dir, "notes"), dataHome)
	} finally {
		chmodSync(join(dir, "notes"), 0o700)
		rmSync(dir, { recursive: true, force: true })
	}
}

const linux = (dataHome: string) => ({
	platform: "linux" as const,
	env: { HOME: join(dataHome, "..", "home"), XDG_DATA_HOME: dataHome },
})

describe("moveToTrash on Linux (freedesktop.org home trash)", () => {
	test("moves the file into Trash/files and writes its trashinfo", async () => {
		await withDirs(async (dir, dataHome) => {
			const file = join(dir, "idea.md")
			writeFileSync(file, "body")
			expect(await moveToTrash(file, linux(dataHome))).toEqual({ ok: true })
			expect(existsSync(file)).toBe(false)
			expect(readFileSync(join(dataHome, "Trash/files/idea.md"), "utf8")).toBe("body")
			const info = readFileSync(join(dataHome, "Trash/info/idea.md.trashinfo"), "utf8")
			expect(info).toMatch(
				new RegExp(`^\\[Trash Info\\]\\nPath=${file}\\nDeletionDate=\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\n$`),
			)
			expect(statSync(join(dataHome, "Trash")).mode & 0o777).toBe(0o700)
		})
	})

	test("handles spaces, a leading dash, quotes and non-ASCII names", async () => {
		await withDirs(async (dir, dataHome) => {
			for (const name of ["my notes.md", "-rf.md", `say "hi" it's.md`, "café ñ 日本.md"]) {
				const file = join(dir, name)
				writeFileSync(file, name)
				expect(await moveToTrash(file, linux(dataHome))).toEqual({ ok: true })
				expect(existsSync(file)).toBe(false)
				expect(readFileSync(join(dataHome, "Trash/files", name), "utf8")).toBe(name)
				const info = readFileSync(join(dataHome, "Trash/info", `${name}.trashinfo`), "utf8")
				const path = info.split("\n")[1]!.slice("Path=".length)
				expect(decodeURIComponent(path)).toBe(file)
				expect(path).not.toContain(" ")
			}
		})
	})

	test("never overwrites a name already in the trash, with or without its info file", async () => {
		await withDirs(async (dir, dataHome) => {
			mkdirSync(join(dataHome, "Trash/files"), { recursive: true })
			mkdirSync(join(dataHome, "Trash/info"), { recursive: true })
			writeFileSync(join(dataHome, "Trash/files/a.md"), "older")
			writeFileSync(join(dataHome, "Trash/info/a.md.trashinfo"), "older info")
			// A file left in the trash without its info file.
			writeFileSync(join(dataHome, "Trash/files/a.2.md"), "orphan")
			const file = join(dir, "a.md")
			writeFileSync(file, "newer")
			expect(await moveToTrash(file, linux(dataHome))).toEqual({ ok: true })
			expect(readFileSync(join(dataHome, "Trash/files/a.md"), "utf8")).toBe("older")
			expect(readFileSync(join(dataHome, "Trash/info/a.md.trashinfo"), "utf8")).toBe("older info")
			expect(readFileSync(join(dataHome, "Trash/files/a.2.md"), "utf8")).toBe("orphan")
			expect(existsSync(join(dataHome, "Trash/info/a.2.md.trashinfo"))).toBe(false)
			expect(readFileSync(join(dataHome, "Trash/files/a.3.md"), "utf8")).toBe("newer")
			expect(existsSync(join(dataHome, "Trash/info/a.3.md.trashinfo"))).toBe(true)
		})
	})

	test("refuses a symbolic link and leaves the link and its target alone", async () => {
		await withDirs(async (dir, dataHome) => {
			const target = join(dir, "target.md")
			const link = join(dir, "link.md")
			writeFileSync(target, "target")
			symlinkSync(target, link)
			expect(await moveToTrash(link, linux(dataHome))).toEqual({ ok: false, reason: "not-a-file" })
			expect(lstatSync(link).isSymbolicLink()).toBe(true)
			expect(readlinkSync(link)).toBe(target)
			expect(readFileSync(target, "utf8")).toBe("target")
			expect(existsSync(join(dataHome, "Trash/files/link.md"))).toBe(false)
		})
	})

	test("refuses a folder, even an empty one", async () => {
		await withDirs(async (dir, dataHome) => {
			const folder = join(dir, "empty")
			mkdirSync(folder)
			expect(await moveToTrash(folder, linux(dataHome))).toEqual({ ok: false, reason: "not-a-file" })
			expect(statSync(folder).isDirectory()).toBe(true)
		})
	})

	test("reports a file that is already gone", async () => {
		await withDirs(async (dir, dataHome) => {
			expect(await moveToTrash(join(dir, "gone.md"), linux(dataHome))).toEqual({
				ok: false,
				reason: "missing",
			})
		})
	})

	test.skipIf(process.getuid?.() === 0)(
		"without permission the file stays and no trashinfo is left behind",
		async () => {
			await withDirs(async (dir, dataHome) => {
				const file = join(dir, "locked.md")
				writeFileSync(file, "keep")
				chmodSync(dir, 0o500)
				expect(await moveToTrash(file, linux(dataHome))).toEqual({
					ok: false,
					reason: "permission",
				})
				expect(readFileSync(file, "utf8")).toBe("keep")
				expect(readdirSync(join(dataHome, "Trash/info"))).toEqual([])
			})
		},
	)

	test("with no usable trash the file stays where it is", async () => {
		await withDirs(async (dir, dataHome) => {
			// The data folder is a file, so the trash can't be created.
			writeFileSync(dataHome, "")
			const file = join(dir, "stay.md")
			writeFileSync(file, "keep")
			expect(await moveToTrash(file, linux(dataHome))).toMatchObject({
				ok: false,
				reason: "no-trash",
			})
			expect(readFileSync(file, "utf8")).toBe("keep")
		})
	})

	const shmIsAnotherDrive =
		existsSync("/dev/shm") && statSync("/dev/shm").dev !== statSync(tmpdir()).dev
	test.skipIf(process.platform !== "linux" || !shmIsAnotherDrive)(
		"a file on another drive is not copied: it stays, with an error",
		async () => {
			await withDirs(async (_dir, dataHome) => {
				const other = mkdtempSync(join("/dev/shm", "house-trash-"))
				try {
					const file = join(other, "far.md")
					writeFileSync(file, "keep")
					expect(await moveToTrash(file, linux(dataHome))).toEqual({
						ok: false,
						reason: "no-trash",
						detail: "another drive",
					})
					expect(readFileSync(file, "utf8")).toBe("keep")
					expect(readdirSync(join(dataHome, "Trash/files"))).toEqual([])
					expect(readdirSync(join(dataHome, "Trash/info"))).toEqual([])
				} finally {
					rmSync(other, { recursive: true, force: true })
				}
			})
		},
	)
})

describe("moveToTrash on macOS (/usr/bin/trash)", () => {
	/** A stand-in for `/usr/bin/trash` that logs its arguments, one per line, then acts. */
	const fakeTrash = (dir: string, action: string): { command: string; log: string } => {
		const command = join(dir, "..", "trash")
		const log = join(dir, "..", "trash.log")
		writeFileSync(command, `#!/bin/sh\nprintf '%s\\n' "$#" "$@" >> '${log}'\n${action}\n`, {
			mode: 0o755,
		})
		return { command, log }
	}

	test("passes one absolute path as the only argument, whatever the name", async () => {
		await withDirs(async (dir) => {
			const bin = join(dir, "..", "bin")
			mkdirSync(bin)
			const { command, log } = fakeTrash(dir, `mv -- "$1" '${bin}/'`)
			const names = ["my notes.md", "-rf.md", `say "hi" it's.md`, "café ñ 日本.md"]
			for (const name of names) {
				writeFileSync(join(dir, name), name)
				expect(
					await moveToTrash(join(dir, name), { platform: "darwin", trashCommand: command }),
				).toEqual({ ok: true })
				expect(existsSync(join(dir, name))).toBe(false)
			}
			expect(readFileSync(log, "utf8")).toBe(names.map((name) => `1\n${join(dir, name)}\n`).join(""))
		})
	})

	test("a missing trash program means no trash, and the file stays", async () => {
		await withDirs(async (dir) => {
			const file = join(dir, "stay.md")
			writeFileSync(file, "keep")
			expect(
				await moveToTrash(file, { platform: "darwin", trashCommand: join(dir, "no-such-trash") }),
			).toEqual({ ok: false, reason: "no-trash" })
			expect(readFileSync(file, "utf8")).toBe("keep")
		})
	})

	/** What `/usr/bin/trash` on macOS 27.3 printed, on one line, for a missing file; it exited 5. */
	const realError =
		"2026-12-25 18:00:43.210 trash[29135:7185798] # Error attempting to move /Users/me/notes/a.md to the trash folder, Error Domain=NSCocoaErrorDomain Code=4 \"The file \u201ca.md\u201d doesn\u2019t exist.\" UserInfo={NSURL=file:///Users/me/notes/a.md, NSUserStringVariant=Trash, NSUnderlyingError=0x766ac9c2d0 {Error Domain=NSOSStatusErrorDomain Code=-43 \"fnfErr: File not found\"}}"
	const failLikeMacos = `printf '%s\\n' '${realError}' >&2; exit 5`

	test("a failing trash program is a short error, never its output, and the file stays", async () => {
		await withDirs(async (dir) => {
			const { command } = fakeTrash(dir, failLikeMacos)
			const file = join(dir, "stay.md")
			writeFileSync(file, "keep")
			const result = await moveToTrash(file, { platform: "darwin", trashCommand: command })
			expect(result).toEqual({
				ok: false,
				reason: "failed",
				detail: "the trash command failed · it stays where it is",
			})
			expect(trashFailedNotice("stay.md", result as Extract<typeof result, { ok: false }>)).toBe(
				"could not move stay.md to the trash: the trash command failed · it stays where it is",
			)
			expect(readFileSync(file, "utf8")).toBe("keep")
		})
	})

	test("a trash program that hangs times out, and the file stays", async () => {
		await withDirs(async (dir) => {
			const { command } = fakeTrash(dir, "exec sleep 30")
			const file = join(dir, "stay.md")
			writeFileSync(file, "keep")
			expect(
				await moveToTrash(file, { platform: "darwin", trashCommand: command, trashTimeoutMs: 200 }),
			).toEqual({
				ok: false,
				reason: "failed",
				detail: "the trash command timed out · it stays where it is",
			})
			expect(readFileSync(file, "utf8")).toBe("keep")
		})
	})

	test("a failure after the file went says it left its folder, never that it is in the trash", async () => {
		await withDirs(async (dir) => {
			const bin = join(dir, "..", "bin")
			mkdirSync(bin)
			const { command } = fakeTrash(dir, `mv -- "$1" '${bin}/'; ${failLikeMacos}`)
			const file = join(dir, "moved.md")
			writeFileSync(file, "body")
			expect(await moveToTrash(file, { platform: "darwin", trashCommand: command })).toEqual({
				ok: false,
				reason: "failed",
				detail: "the trash command failed · it is no longer in its folder",
			})
			expect(readFileSync(join(bin, "moved.md"), "utf8")).toBe("body")
		})
	})

	test.skipIf(process.getuid?.() === 0)(
		"a failure that leaves the folder unreadable says nothing about where the file is",
		async () => {
			await withDirs(async (dir) => {
				const { command } = fakeTrash(dir, `chmod 000 "$(dirname "$1")"; ${failLikeMacos}`)
				const file = join(dir, "stay.md")
				writeFileSync(file, "keep")
				expect(await moveToTrash(file, { platform: "darwin", trashCommand: command })).toEqual({
					ok: false,
					reason: "failed",
					detail: "the trash command failed",
				})
			})
		},
	)

	test.skipIf(process.getuid?.() === 0)(
		"success that leaves the folder unreadable says nothing about where the file is",
		async () => {
			await withDirs(async (dir) => {
				const { command } = fakeTrash(dir, `chmod 000 "$(dirname "$1")"; exit 0`)
				const file = join(dir, "stay.md")
				writeFileSync(file, "keep")
				expect(await moveToTrash(file, { platform: "darwin", trashCommand: command })).toEqual({
					ok: false,
					reason: "failed",
					detail: "house could not check that it left its folder",
				})
			})
		},
	)

	test("a hung trash program that moved the file says it left its folder", async () => {
		await withDirs(async (dir) => {
			const bin = join(dir, "..", "bin")
			mkdirSync(bin)
			const { command } = fakeTrash(dir, `mv -- "$1" '${bin}/'; exec sleep 30`)
			const file = join(dir, "moved.md")
			writeFileSync(file, "body")
			// The move must finish before the timeout; a slow machine gets a wide margin.
			expect(
				await moveToTrash(file, { platform: "darwin", trashCommand: command, trashTimeoutMs: 2000 }),
			).toEqual({
				ok: false,
				reason: "failed",
				detail: "the trash command timed out · it is no longer in its folder",
			})
		})
	})

	test("success that leaves the file in place is still an error", async () => {
		await withDirs(async (dir) => {
			const { command } = fakeTrash(dir, "exit 0")
			const file = join(dir, "stay.md")
			writeFileSync(file, "keep")
			expect(await moveToTrash(file, { platform: "darwin", trashCommand: command })).toMatchObject({
				ok: false,
				reason: "failed",
			})
		})
	})

	test("a symbolic link never reaches the trash program", async () => {
		await withDirs(async (dir) => {
			const { command, log } = fakeTrash(dir, `rm -f "$1"`)
			writeFileSync(join(dir, "target.md"), "target")
			symlinkSync(join(dir, "target.md"), join(dir, "link.md"))
			expect(
				await moveToTrash(join(dir, "link.md"), { platform: "darwin", trashCommand: command }),
			).toEqual({ ok: false, reason: "not-a-file" })
			expect(existsSync(log)).toBe(false)
			expect(readFileSync(join(dir, "target.md"), "utf8")).toBe("target")
		})
	})
})

describe("moveToTrash elsewhere", () => {
	test("no trash on other platforms, and the file stays", async () => {
		await withDirs(async (dir) => {
			const file = join(dir, "stay.md")
			writeFileSync(file, "keep")
			expect(await moveToTrash(file, { platform: "win32" })).toEqual({
				ok: false,
				reason: "no-trash",
			})
			expect(readFileSync(file, "utf8")).toBe("keep")
		})
	})
})

describe("trashFailedNotice", () => {
	test("says trash, never delete, and names the file", () => {
		const notices = [
			trashFailedNotice("a.md", { ok: false, reason: "missing" }),
			trashFailedNotice("a.md", { ok: false, reason: "permission" }),
			trashFailedNotice("a.md", { ok: false, reason: "no-trash" }),
			trashFailedNotice("a.md", { ok: false, reason: "no-trash", detail: "another drive" }),
			trashFailedNotice("a.md", { ok: false, reason: "not-a-file" }),
			trashFailedNotice("a.md", { ok: false, reason: "failed", detail: "boom" }),
		]
		expect(notices).toEqual([
			"a.md is already gone",
			"no permission to move a.md to the trash",
			"no trash available · a.md stays where it is",
			"no trash available for a.md on its drive · it stays where it is",
			"a.md is not a file · only files go to the trash",
			"could not move a.md to the trash: boom",
		])
		for (const notice of notices) expect(notice).not.toMatch(/delet/i)
	})
})
