#!/usr/bin/env bun
/**
 * Runs house in a pseudo-terminal of its own and passes everything through, for the demo
 * recordings. VHS can type but cannot drag the mouse or change a file while house runs, so each
 * Ctrl+] the tape types runs the take's next cue instead of reaching house: a drag is sent to
 * house as the mouse reports a terminal sends, and a file change is written to disk.
 *
 * Usage: demo-pty.ts <take> <command...>. record-demo.ts writes the `house` command that runs it.
 */
import { readFile, writeFile } from "node:fs/promises"
import { TAKES, type Cue } from "./demo-scenes.ts"

const CUE_KEY = 0x1d // Ctrl+]

const [takeName, ...command] = process.argv.slice(2)
const take = TAKES.find((candidate) => candidate.name === takeName)
if (take === undefined || command.length === 0) {
	console.error("usage: demo-pty.ts <take> <command...>")
	process.exit(2)
}
const cues = [...(take.cues ?? [])]

const terminal = new Bun.Terminal({
	cols: process.stdout.columns,
	rows: process.stdout.rows,
	name: process.env.TERM ?? "xterm-256color",
	data: (_terminal, data) => process.stdout.write(data),
})
const child = Bun.spawn(command, { terminal })
process.stdout.on("resize", () => terminal.resize(process.stdout.columns, process.stdout.rows))

/** SGR mouse report for the left button at a 1-based cell: press, drag (32) or release. */
const mouse = (kind: "press" | "drag" | "release", [col, row]: readonly [number, number]) =>
	`\x1b[<${kind === "drag" ? 32 : 0};${col};${row}${kind === "release" ? "m" : "M"}`

const runCue = async (cue: Cue): Promise<void> => {
	if (cue.kind === "edit") {
		const text = await readFile(cue.path, "utf8")
		if (!text.includes(cue.find)) throw new Error(`${cue.path} has no "${cue.find}"`)
		await writeFile(cue.path, text.replace(cue.find, cue.replace))
		return
	}
	// One report per cell along the line, spread over the drag's time, as a hand would move.
	const [from, to] = [cue.from, cue.to]
	const steps = Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1]), 1)
	terminal.write(mouse("press", from))
	for (let step = 1; step <= steps; step++) {
		await Bun.sleep(cue.ms / steps)
		const at = (a: number, b: number) => Math.round(a + ((b - a) * step) / steps)
		terminal.write(mouse("drag", [at(from[0], to[0]), at(from[1], to[1])]))
	}
	await Bun.sleep(120)
	terminal.write(mouse("release", to))
}

// Printing would draw over house: stop it instead, so the tape's next Wait fails.
let failed: Error | undefined
const fail = (error: unknown): void => {
	failed ??= error instanceof Error ? error : new Error(String(error))
	child.kill()
}
process.stdin.setRawMode(true)
process.stdin.on("data", (data: Buffer) => {
	let start = 0
	for (let i = 0; i < data.length; i++) {
		if (data[i] !== CUE_KEY) continue
		if (i > start) terminal.write(data.subarray(start, i))
		start = i + 1
		const cue = cues.shift()
		if (cue === undefined) fail("the tape has more Ctrl+] than the take has cues")
		else runCue(cue).catch(fail)
	}
	if (start < data.length) terminal.write(data.subarray(start))
})

const code = await child.exited
process.stdin.setRawMode(false)
if (failed !== undefined) console.error(`demo-pty: ${failed.message}`)
process.exit(failed === undefined ? code : 1)
