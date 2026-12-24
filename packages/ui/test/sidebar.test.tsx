import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { join, resolve } from "node:path"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { testRender } from "@opentui/react/test-utils"
import { act, useState } from "react"
import { Sidebar } from "../src/sidebar/index.ts"
import type { SidebarAppearance } from "../src/sidebar/index.ts"
import { frameLanded } from "./helpers/frame-landed.ts"

beforeAll(() => {
	// @ts-expect-error React's act environment flag is intentionally global.
	globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

let setup: Awaited<ReturnType<typeof testRender>> | null = null

afterEach(async () => {
	if (!setup) return
	await act(async () => {
		setup!.renderer.destroy()
		await Promise.resolve()
	})
	setup = null
})

const appearance: SidebarAppearance = {
	border: ["top", "right", "bottom", "left"],
	borderColor: "#123456",
	backgroundColor: "#234567",
	panelColor: "#345678",
	textColor: "#abcdef",
	mutedTextColor: "#89abcd",
	selectedColor: "#456789",
	selectedTextColor: "#fedcba",
	inactiveOpacity: 0.5,
	horizontalPadding: 1,
}

describe("Sidebar", () => {
	test("renders generic items and follows the selected identity", async () => {
		let select: ((id: string) => void) | null = null
		const Harness = () => {
			const [selectedId, setSelectedId] = useState<string | null>("a")
			select = setSelectedId
			return (
				<Sidebar
					items={[
						{ id: "a", label: "Alpha" },
						{ id: "b", label: "Beta" },
						{ id: "c", label: "Gamma" },
					]}
					selectedId={selectedId}
					getId={(item) => item.id}
					width={24}
					height={5}
					active
					visible
					appearance={appearance}
					renderItem={({ item, index, selected, width }) => (
						<text content={`${index}:${item.label}:${selected}:${width}`} />
					)}
				/>
			)
		}
		await act(async () => {
			setup = await testRender(<Harness />, { width: 24, height: 5 })
		})
		await act(async () => setup!.renderOnce())
		await frameLanded(setup!)
		expect(setup!.captureCharFrame()).toContain("0:Alpha:true")
		await act(async () => {
			select!("c")
		})
		await act(async () => setup!.renderOnce())
		await frameLanded(setup!)
		expect(setup!.captureCharFrame()).toContain("2:Gamma:true")
	})

	test("renders header, custom empty content, and the default fallback", async () => {
		const render = async (emptyState?: React.ReactNode) => {
			await act(async () => {
				setup = await testRender(
					<Sidebar
						items={[]}
						selectedId={null}
						getId={(item: string) => item}
						renderItem={() => <text content="unused" />}
						width={24}
						height={6}
						active
						visible
						appearance={appearance}
						header={<text content="HEADER" />}
						{...(emptyState === undefined ? {} : { emptyState })}
					/>,
					{ width: 24, height: 6 },
				)
			})
			await act(async () => setup!.renderOnce())
			await frameLanded(setup!)
		}
		await render()
		expect(setup!.captureCharFrame()).toContain("No results found.")
		await act(async () => {
			setup!.renderer.destroy()
			setup = null
		})
		await render(<text content="CUSTOM EMPTY" />)
		expect(setup!.captureCharFrame()).toContain("CUSTOM EMPTY")
	})

	test("supports configured appearance and hidden reveal", async () => {
		const Harness = ({ visible }: { readonly visible: boolean }) => (
			<Sidebar
				items={["one"]}
				selectedId="one"
				getId={(item) => item}
				renderItem={({ item }) => <text content={item} />}
				width={20}
				height={4}
				active={false}
				visible={visible}
				appearance={appearance}
			/>
		)
		await act(async () => {
			setup = await testRender(<Harness visible />, { width: 20, height: 4 })
		})
		await act(async () => setup!.renderOnce())
		await frameLanded(setup!)
		const frame = setup!.captureCharFrame()
		expect(frame).toContain("one")
		expect(frame).toContain("┌")
		expect(
			setup!.captureSpans().lines.some((line) => line.spans.some((span) => span.bg !== null)),
		).toBe(true)
	})
})

type GroupedItem = { readonly id: string; readonly group: string | null }

// The text of each row inside the frame, without the borders and the left padding.
const rowsOf = (frame: string): string[] =>
	frame
		.split("\n")
		.slice(1, -1)
		.filter((line) => line.startsWith("│"))
		.map((line) => line.slice(2, -1).trimEnd())

describe("Sidebar headings", () => {
	let select: ((id: string) => void) | null = null
	let setItems: ((items: readonly GroupedItem[]) => void) | null = null
	const Harness = ({
		initial,
		selected,
		width = 24,
		height,
	}: {
		readonly initial: readonly GroupedItem[]
		readonly selected: string
		readonly width?: number
		readonly height: number
	}) => {
		const [items, setItemsState] = useState(initial)
		const [selectedId, setSelectedId] = useState<string | null>(selected)
		select = setSelectedId
		setItems = setItemsState
		return (
			<Sidebar
				items={items}
				selectedId={selectedId}
				getId={(item) => item.id}
				getHeading={(item) => item.group}
				renderItem={({ item, width }) => <text content={`${item.id}:${width}`} />}
				width={width}
				height={height}
				active
				visible
				appearance={appearance}
			/>
		)
	}
	const mount = async (props: Parameters<typeof Harness>[0]) => {
		await act(async () => {
			setup = await testRender(<Harness {...props} />, {
				width: props.width ?? 24,
				height: props.height,
			})
		})
		await act(async () => setup!.renderOnce())
		await frameLanded(setup!)
	}
	const waitForRows = async (expected: readonly string[]): Promise<void> => {
		let rows: string[] = []
		for (let attempt = 0; attempt < 100; attempt++) {
			await act(async () => setup!.renderOnce())
			await frameLanded(setup!)
			rows = rowsOf(setup!.captureCharFrame())
			if (JSON.stringify(rows) === JSON.stringify(expected)) return
			await new Promise((resolve) => setTimeout(resolve, 10))
		}
		expect(rows).toEqual([...expected])
	}
	const items = (...groups: readonly (string | null)[]): GroupedItem[] =>
		groups.map((group, index) => ({ id: `i${index}`, group }))

	test("shows a heading above each run of items, indenting only the items under one", async () => {
		await mount({ initial: items(null, "A", "A", "B"), selected: "i0", height: 8 })
		await waitForRows(["i0:21", "A", "  i1:19", "  i2:19", "B", "  i3:19"])
	})

	test("draws headings in the muted colour", async () => {
		await mount({ initial: items("A"), selected: "i0", height: 4 })
		await waitForRows(["A", "  i0:19"])
		const heading = setup!
			.captureSpans()
			.lines.flatMap((line) => line.spans)
			.find((span) => span.text.trim() === "A")
		expect(heading?.fg.toInts().slice(0, 3)).toEqual([0x89, 0xab, 0xcd])
	})

	test("shows a heading again when it repeats after another one", async () => {
		await mount({ initial: items("A", "B", "A"), selected: "i0", height: 8 })
		await waitForRows(["A", "  i0:19", "B", "  i1:19", "A", "  i2:19"])
	})

	test("leaves no stale rows when the items and their headings change", async () => {
		await mount({ initial: items("A", "B", "A", "B"), selected: "i0", height: 10 })
		await waitForRows(["A", "  i0:19", "B", "  i1:19", "A", "  i2:19", "B", "  i3:19"])
		await act(async () => setItems!(items("A", "A", "B", "B")))
		await waitForRows(["A", "  i0:19", "  i1:19", "B", "  i2:19", "  i3:19", "", ""])
		await act(async () => setItems!(items(null, null, null, null)))
		await waitForRows(["i0:21", "i1:21", "i2:21", "i3:21", "", "", "", ""])
	})

	test("keeps the selection and the heading of the first item in view in both directions", async () => {
		// Five rows of list: headings A, B and C, each over three items.
		await mount({
			initial: items("A", "A", "A", "B", "B", "B", "C", "C", "C"),
			selected: "i0",
			height: 7,
		})
		await waitForRows(["A", "  i0:19", "  i1:19", "  i2:19", "B"])
		await act(async () => select!("i4"))
		await waitForRows(["  i1:19", "  i2:19", "B", "  i3:19", "  i4:19"])
		await act(async () => select!("i8"))
		await waitForRows(["  i5:19", "C", "  i6:19", "  i7:19", "  i8:19"])
		await act(async () => select!("i6"))
		await waitForRows(["  i5:19", "C", "  i6:19", "  i7:19", "  i8:19"])
		// Moving up onto the first item of a run brings its heading into view with it.
		await act(async () => select!("i3"))
		await waitForRows(["B", "  i3:19", "  i4:19", "  i5:19", "C"])
		await act(async () => select!("i1"))
		await waitForRows(["  i1:19", "  i2:19", "B", "  i3:19", "  i4:19"])
		await act(async () => select!("i0"))
		await waitForRows(["A", "  i0:19", "  i1:19", "  i2:19", "B"])
	})

	test("shows the selected item rather than its heading when only one row fits", async () => {
		await mount({ initial: items("A", "B"), selected: "i0", height: 3 })
		await waitForRows(["  i0:19"])
		await act(async () => select!("i1"))
		await waitForRows(["  i1:19"])
		await act(async () => select!("i0"))
		await waitForRows(["  i0:19"])
	})

	test("shortens a long heading in the middle to fit the row", async () => {
		await mount({
			initial: [{ id: "x", group: "projects/2026/a-very-long-folder-name/notes" }],
			selected: "x",
			width: 16,
			height: 4,
		})
		await waitForRows(["projec…/notes", "  x:11"])
	})
})

describe("sidebar isolation", () => {
	test("imports in a fresh process without filesystem edges", async () => {
		const child = Bun.spawn(["bun", "-e", 'import "@house/ui/sidebar"; console.log("success")'], {
			cwd: resolve(import.meta.dir, ".."),
			stdout: "pipe",
			stderr: "pipe",
		})
		const [stdout, stderr, code] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		])
		expect(code).toBe(0)
		expect(stdout.trim()).toBe("success")
		expect(stderr).not.toMatch(/node:fs|node:fs\/promises|parcel|watcher|file-navigator/i)
	})

	test("builds a clean Sidebar-only module graph", async () => {
		const root = await mkdtemp(join(tmpdir(), "house-ui-sidebar-test-"))
		try {
			const entry = join(root, "entry.ts")
			await writeFile(
				entry,
				`import { Sidebar } from ${JSON.stringify(resolve(import.meta.dir, "../src/sidebar/index.ts"))}; console.log(Sidebar.name)`,
			)
			const result = await Bun.build({
				entrypoints: [entry],
				outdir: join(root, "out"),
				metafile: true,
			})
			expect(result.success).toBe(true)
			const graph = JSON.stringify(result.metafile?.inputs ?? {})
			expect(graph).not.toMatch(/node:fs|node:fs\/promises|parcel|watcher|file-navigator/i)
			await readFile(entry)
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})
})
