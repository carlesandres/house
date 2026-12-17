/**
 * Checks on a built house binary that fenced code blocks are coloured, and that a broken
 * Tree-sitter costs only those colours (HOU-300). House runs no Tree-sitter check of its own:
 * since OpenTUI 0.9, `<markdown>` parses Markdown natively and sends only fenced code blocks to
 * Tree-sitter, which show plain when it fails. These checks are the guard for both halves of that.
 * `smoke-file-navigator.ts` runs them, so CI runs them on all four targets.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { launchTerminal } from "tuistory"

type Session = Awaited<ReturnType<typeof launchTerminal>>

const DOCUMENT = [
	"# Highlight smoke",
	"",
	"Plain **bold words** and `inline code` here.",
	"",
	"- first item",
	"",
	"```ts",
	"const answer: number = 42",
	"```",
	"",
].join("\n")
const CODE = "const answer: number = 42"

/** OpenTUI's Tree-sitter client answers INIT with this worker's reply. It fails the way the real
 *  worker does when `tree-sitter.wasm` cannot load. */
const FAILING_WORKER = `self.onmessage = (event) => {
	if (event.data.type === "INIT") {
		self.postMessage({ type: "INIT_RESPONSE", error: "smoke: tree-sitter.wasm did not load" })
	}
}
`

const BOLD = 1

interface Cell {
	readonly char: string
	readonly fg: string | null
	readonly bold: boolean
}

/** The reader pane's rows (right of the sidebar's border), one Cell per character. */
const readerRows = (session: Session): Cell[][] =>
	session.getTerminalData().lines.map((line) => {
		const cells = line.spans.flatMap((span) =>
			Array.from(span.text, (char) => ({ char, fg: span.fg, bold: (span.flags & BOLD) !== 0 })),
		)
		const border = cells.findIndex((cell) => cell.char === "│")
		return border < 0 ? [] : cells.slice(border + 1)
	})

const text = (cells: readonly Cell[]): string => cells.map((cell) => cell.char).join("")

/** The cells showing `needle`, or undefined when no reader row shows it. */
const find = (rows: readonly Cell[][], needle: string): Cell[] | undefined => {
	for (const row of rows) {
		const at = text(row).indexOf(needle)
		if (at >= 0) return row.slice(at, at + needle.length)
	}
	return undefined
}

const colours = (cells: readonly Cell[]): Set<string | null> =>
	new Set(cells.filter((cell) => cell.char.trim() !== "").map((cell) => cell.fg))

/** What is wrong with the document's formatting on screen; empty when every check passes. */
const formattingProblems = (rows: readonly Cell[][]): string[] => {
	const problems: string[] = []
	const pane = rows.map(text).join("\n")
	for (const raw of ["#", "**", "`"]) {
		if (pane.includes(raw)) problems.push(`raw Markdown ${JSON.stringify(raw)} is on screen`)
	}
	const heading = find(rows, "Highlight smoke")
	if (!heading?.every((cell) => cell.bold)) problems.push("the heading is not bold")
	const bold = find(rows, "bold words")
	if (!bold?.every((cell) => cell.bold)) problems.push("**bold words** is not bold")
	const plain = find(rows, "Plain")
	const inline = find(rows, "inline code")
	if (!plain || !inline || colours(inline).has(plain[0]!.fg)) {
		problems.push("`inline code` has the paragraph's colour")
	}
	const itemRow = rows.find((row) => text(row).includes("first item"))
	const itemAt = itemRow ? text(itemRow).indexOf("first item") : -1
	const marker = itemRow ? itemRow.slice(0, itemAt).filter((cell) => cell.char.trim() !== "") : []
	const item = itemRow?.slice(itemAt, itemAt + "first item".length) ?? []
	if (marker.length === 0 || colours(marker).has(item[0]?.fg ?? null)) {
		problems.push("the list item has no marker in its own colour")
	}
	return problems
}

const codeProblems = (rows: readonly Cell[][], expect: "coloured" | "plain"): string[] => {
	const code = find(rows, CODE)
	if (!code) return ["the code block is not on screen"]
	const count = colours(code).size
	if (expect === "coloured" && count < 2) return ["the code block has one colour"]
	if (expect === "plain" && count !== 1) return [`the code block has ${count} colours`]
	return []
}

const problemsOn = (session: Session, code: "coloured" | "plain"): string[] => {
	const rows = readerRows(session)
	return [...formattingProblems(rows), ...codeProblems(rows, code)]
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/** Polls until the screen has no problems. The limit only decides when to give up. */
const waitForNoProblems = async (
	session: Session,
	code: "coloured" | "plain",
): Promise<string[]> => {
	const deadline = Date.now() + 15_000
	let problems = problemsOn(session, code)
	while (problems.length > 0 && !session.isDead && Date.now() < deadline) {
		await sleep(50)
		problems = problemsOn(session, code)
	}
	return problems
}

interface Case {
	readonly name: string
	readonly treeSitterWorker?: string
}

export const checkCodeHighlighting = async (
	label: string,
	binary: string,
	env: Record<string, string | undefined>,
): Promise<void> => {
	const directory = await mkdtemp(resolve(tmpdir(), "house-highlight-smoke-"))
	try {
		const root = resolve(directory, "root")
		await mkdir(root)
		await writeFile(resolve(root, "highlight-smoke.md"), DOCUMENT)
		const failingWorker = resolve(directory, "failing-worker.js")
		await writeFile(failingWorker, FAILING_WORKER)
		const cases: readonly Case[] = [
			{ name: "working Tree-sitter" },
			{ name: "Tree-sitter worker missing", treeSitterWorker: resolve(directory, "missing.js") },
			{ name: "Tree-sitter worker fails to start", treeSitterWorker: failingWorker },
		]
		for (const { name, treeSitterWorker } of cases) {
			const code = treeSitterWorker ? "plain" : "coloured"
			const caseEnv = { ...env }
			delete caseEnv.OTUI_TREE_SITTER_WORKER_PATH
			if (treeSitterWorker) caseEnv.OTUI_TREE_SITTER_WORKER_PATH = treeSitterWorker
			const session = await launchTerminal({
				command: binary,
				args: ["--no-update-check", "--root", root],
				cwd: root,
				cols: 100,
				rows: 20,
				env: caseEnv,
				waitForData: false,
			})
			try {
				let problems = await waitForNoProblems(session, code)
				if (problems.length === 0 && treeSitterWorker) {
					// A fixed wait only to show house does not exit and no colours arrive later.
					await sleep(1500)
					problems = session.isDead ? [] : problemsOn(session, code)
				}
				const exit = session.exitInfo
				if (exit) problems.unshift(`house exited with code ${exit.exitCode}`)
				if (problems.length > 0) {
					const screen = await session.text({ immediate: true, trimEnd: true }).catch(() => "")
					const output = session.readAll().trim().slice(-4000)
					throw new Error(
						`code-highlighting smoke: ${label} ${name}: ${problems.join("; ")}\n` +
							`screen:\n${screen}\noutput (stdout and stderr):\n${output || "<none>"}`,
					)
				}
				console.log(
					`code-highlighting smoke: ${label} ${name}: Markdown formatted, code block ${code}`,
				)
			} finally {
				session.close()
			}
		}
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
}
