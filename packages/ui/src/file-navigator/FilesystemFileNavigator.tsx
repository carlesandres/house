import type { ReactElement, ReactNode, Ref } from "react"
import {
	forwardRef,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useReducer,
	useRef,
} from "react"
import { Sidebar } from "../sidebar/index.ts"
import type { SidebarAppearance } from "../sidebar/index.ts"
import { FileNavigatorCore } from "./core/engine.ts"
import { fuzzySearch } from "./core/strategies.ts"
import type {
	BrowseOrder,
	Diagnostic,
	DiscoveryPolicy,
	FileRecord,
	ParcelEvent,
	SearchStrategy,
} from "./core/types.ts"
import { DefaultFileRow, fileHeadings } from "./row.tsx"
import { normalizeRoot } from "./core/scanner.ts"
import { getFileNavigatorWatcher } from "./watcher.ts"

export type { BrowseOrder, SearchStrategy } from "./core/types.ts"
export { fuzzySearch } from "./core/strategies.ts"
export type {
	BrowseStrategy,
	Diagnostic,
	DiscoveryPolicy,
	FileRecord,
	ParcelEvent,
} from "./core/types.ts"
/** Visual styling of the navigator frame and rows (same shape as `SidebarAppearance`). */
export type FileNavigatorAppearance = SidebarAppearance

/** Why the navigator has no rows to show. */
export type FileNavigatorEmptyReason = "scanning" | "no-files" | "no-results" | "error"

/** Navigator state at one moment: all and filtered files, applied query, selection, scan status. */
export interface FileNavigatorSnapshot {
	readonly root: string
	readonly files: readonly FileRecord[]
	readonly filteredFiles: readonly FileRecord[]
	readonly appliedQuery: string
	readonly selectedFile: FileRecord | null
	readonly selectedIndex: number | null
	readonly scanning: boolean
	readonly watching: boolean
	readonly error: Error | null
	readonly diagnostics: readonly Diagnostic[]
}

/** Imperative handle (via `ref`): query and selection methods return the new snapshot. */
export interface FileNavigatorHandle {
	readonly getSnapshot: () => FileNavigatorSnapshot
	readonly flushQuery: (query: string) => FileNavigatorSnapshot
	readonly selectIndex: (index: number) => FileNavigatorSnapshot
	readonly selectPath: (path: string) => FileNavigatorSnapshot
	readonly moveBy: (delta: number) => FileNavigatorSnapshot
	readonly selectFirst: () => FileNavigatorSnapshot
	readonly selectLast: () => FileNavigatorSnapshot
	readonly refresh: () => Promise<void>
}

/**
 * Passed to `renderFile` for each visible row. In `tree` and `recently-modified` order with no filter
 * applied, rows can sit under folder or day headings; a row under a heading gets a `width` already
 * reduced by its indent.
 */
export interface FileNavigatorRowContext {
	readonly file: FileRecord
	readonly index: number
	readonly selected: boolean
	readonly width: number
	readonly appearance: FileNavigatorAppearance
}

/** Passed to `renderEmpty` when there are no rows to show. */
export interface FileNavigatorEmptyContext {
	readonly reason: FileNavigatorEmptyReason
	readonly query: string
	readonly error: Error | null
}

/** Props for `FileNavigator`. The caller supplies the root, query, size, policy and callbacks. */
export interface FileNavigatorProps {
	readonly root: string
	readonly query: string
	readonly width: number
	readonly height: number
	readonly active: boolean
	readonly visible: boolean
	readonly watch?: boolean
	readonly policy?: DiscoveryPolicy
	readonly order?: BrowseOrder
	readonly search?: "fuzzy" | SearchStrategy
	readonly consistencyIntervalMs?: number | null
	readonly debounceMs?: number
	readonly initialSelectedPath?: string | null
	readonly onSelectionChange?: (file: FileRecord | null) => void
	readonly onSnapshot?: (files: readonly FileRecord[]) => void
	readonly onSelectedFileInvalidated?: (file: FileRecord, event?: ParcelEvent) => void
	readonly onDiagnostic?: (diagnostic: Diagnostic) => void
	readonly header?: ReactNode
	readonly renderFile?: (context: FileNavigatorRowContext) => ReactNode
	readonly renderEmpty?: (context: FileNavigatorEmptyContext) => ReactNode
	readonly appearance: FileNavigatorAppearance
	readonly ref?: Ref<FileNavigatorHandle>
}

const emptyPolicy: DiscoveryPolicy = Object.freeze({ revision: 0 })

// The scanner reports a directory it cannot read and keeps going, so this diagnostic is a
// warning: it neither fails the scan nor ends it.
const isSkippedDirectory = (diagnostic: Diagnostic): boolean =>
	diagnostic.error.message.startsWith("skipped directory:")

const snapshotOf = (
	core: FileNavigatorCore | null,
	root: string,
	scanning: boolean,
	error: Error | null,
): FileNavigatorSnapshot => ({
	root: core?.root ?? root,
	files: core?.files ?? Object.freeze([]),
	filteredFiles: core?.projection ?? Object.freeze([]),
	appliedQuery: core ? (currentQuery.get(core) ?? "") : "",
	selectedFile: core?.selected ?? null,
	selectedIndex: core?.selectedIndex ?? null,
	scanning,
	watching: core?.watching ?? false,
	error: core
		? ([...core.diagnostics].reverse().find((diagnostic) => !isSkippedDirectory(diagnostic))
				?.error ?? null)
		: error,
	diagnostics: core?.diagnostics ?? Object.freeze([]),
})

// The core deliberately keeps query private. The weak side table is component-owned and avoids
// widening the internal engine API just for presentation state.
const currentQuery = new WeakMap<FileNavigatorCore, string>()

const Component = (props: FileNavigatorProps, ref: Ref<FileNavigatorHandle>) => {
	const {
		root,
		query,
		width,
		height,
		active,
		visible,
		watch = true,
		policy = emptyPolicy,
		order = "tree",
		search = "fuzzy",
		consistencyIntervalMs,
		debounceMs = 50,
		initialSelectedPath,
		onSelectionChange,
		onSnapshot,
		onSelectedFileInvalidated,
		onDiagnostic,
		header,
		renderFile,
		renderEmpty,
		appearance,
	} = props
	const normalizedRoot = normalizeRoot(root)
	const activeRootRef = useRef(normalizedRoot)
	const engineRef = useRef<FileNavigatorCore | null>(null)
	const configRef = useRef<{
		root: string
		policyRevision: string | number
		recursive: boolean
		watch: boolean
		consistencyIntervalMs: number | null | undefined
	} | null>(null)
	const generationRef = useRef(0)
	const queryRef = useRef(query)
	const callbacks = useRef({
		onSelectionChange,
		onSelectedFileInvalidated,
		onDiagnostic,
		onSnapshot,
	})
	const [, render] = useReducer((value: number) => value + 1, 0)
	const scanningRef = useRef(true)
	// Engine calls (start, policy, watch, refresh) still in flight. Several can overlap: on mount
	// the policy and watch effects run while `start()` is scanning and return at once, so one
	// call settling must not report the scan as finished while another is still running.
	const pendingRef = useRef(0)
	const errorRef = useRef<Error | null>(null)
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	const redrawRef = useRef<() => void>(() => {})
	const flushQueryRef = useRef<(query: string) => FileNavigatorSnapshot>(() =>
		snapshotOf(null, normalizedRoot, true, null),
	)
	useLayoutEffect(() => {
		activeRootRef.current = normalizedRoot
		callbacks.current = { onSelectionChange, onSelectedFileInvalidated, onDiagnostic, onSnapshot }
	}, [normalizedRoot, onSelectionChange, onSelectedFileInvalidated, onDiagnostic, onSnapshot])

	const getSnapshotForRoot = (snapshotRoot: string): FileNavigatorSnapshot =>
		snapshotOf(
			currentEngineForRoot(snapshotRoot),
			snapshotRoot,
			scanningRef.current ||
				(currentEngineForRoot(snapshotRoot) === null &&
					(engineRef.current !== null || configRef.current === null)),
			errorRef.current,
		)
	const getSnapshot = (): FileNavigatorSnapshot => getSnapshotForRoot(activeRootRef.current)
	const redraw = (): void => render()
	redrawRef.current = redraw
	const beginWork = (): void => {
		pendingRef.current++
		scanningRef.current = true
	}
	const settleWork = (): void => {
		pendingRef.current = Math.max(0, pendingRef.current - 1)
		if (pendingRef.current === 0) scanningRef.current = false
		redraw()
	}
	const currentEngineForRoot = (snapshotRoot: string): FileNavigatorCore | null => {
		const engine = engineRef.current
		const config = configRef.current
		return engine && config?.root === snapshotRoot ? engine : null
	}
	const currentEngine = (): FileNavigatorCore | null => currentEngineForRoot(activeRootRef.current)
	const flushQuery = (next: string): FileNavigatorSnapshot => {
		if (timerRef.current !== null) clearTimeout(timerRef.current)
		timerRef.current = null
		queryRef.current = next
		const engine = currentEngine()
		if (engine) {
			currentQuery.set(engine, next)
			engine.setQuery(next)
		}
		redraw()
		return getSnapshot()
	}
	flushQueryRef.current = flushQuery
	const selectIndex = (index: number): FileNavigatorSnapshot => {
		currentEngine()?.selectIndex(index)
		redraw()
		return getSnapshot()
	}
	const selectPath = (path: string): FileNavigatorSnapshot => {
		currentEngine()?.selectPath(path)
		redraw()
		return getSnapshot()
	}
	const refresh = async (): Promise<void> => {
		const engine = currentEngine()
		if (!engine) return
		beginWork()
		errorRef.current = null
		redraw()
		try {
			await engine.refresh()
		} catch (error) {
			if (engineRef.current === engine)
				errorRef.current = error instanceof Error ? error : new Error(String(error))
		} finally {
			// A root change replaces the engine and resets the count; this call no longer counts.
			if (engineRef.current === engine) settleWork()
		}
	}
	useImperativeHandle(
		ref,
		() => ({
			getSnapshot,
			flushQuery,
			selectIndex,
			selectPath,
			moveBy: (delta) => selectIndex((getSnapshot().selectedIndex ?? 0) + delta),
			selectFirst: () => selectIndex(0),
			selectLast: () => selectIndex(getSnapshot().filteredFiles.length - 1),
			refresh,
		}),
		[],
	)

	useEffect(() => {
		const token = ++generationRef.current
		let cancelled = false
		// Calls made on the previous root's engine are dropped when they settle, so start over.
		pendingRef.current = 0
		beginWork()
		errorRef.current = null
		const selected = initialSelectedPath
		const start = async (): Promise<void> => {
			try {
				const watcher = watch ? await getFileNavigatorWatcher() : undefined
				if (cancelled || token !== generationRef.current) return
				const engine = new FileNavigatorCore(
					{
						root,
						policy: { ...policy, recursive: policy.recursive ?? true },
						watch,
						order,
						search: search === "fuzzy" ? fuzzySearch : search,
						...(selected === undefined ? {} : { initialSelectedPath: selected }),
						...(consistencyIntervalMs === undefined ? {} : { consistencyIntervalMs }),
						onSelectionChange: (file) => callbacks.current.onSelectionChange?.(file),
						onSnapshot: (files) => {
							callbacks.current.onSnapshot?.(files)
							scanningRef.current = true
							errorRef.current = null
							redrawRef.current()
						},
						onPublication: () => {
							scanningRef.current = false
							redrawRef.current()
						},
						onComplete: () => {
							scanningRef.current = false
							callbacks.current.onSnapshot?.(engine.files)
							redrawRef.current()
						},
						onSelectedInvalidation: (file, event) =>
							callbacks.current.onSelectedFileInvalidated?.(file, event),
						onDiagnostic: (diagnostic) => {
							if (!isSkippedDirectory(diagnostic)) {
								errorRef.current = diagnostic.error
								scanningRef.current = false
							}
							callbacks.current.onDiagnostic?.(diagnostic)
							redraw()
						},
					},
					watcher,
				)
				engineRef.current = engine
				configRef.current = {
					root: normalizedRoot,
					policyRevision: policy.revision,
					recursive: policy.recursive ?? true,
					watch,
					consistencyIntervalMs,
				}
				currentQuery.set(engine, queryRef.current)
				if (queryRef.current) engine.setQuery(queryRef.current)
				await engine.start()
				if (cancelled || token !== generationRef.current) return
				settleWork()
			} catch (error) {
				if (cancelled || token !== generationRef.current) return
				errorRef.current = error instanceof Error ? error : new Error(String(error))
				settleWork()
			}
		}
		void start()
		return () => {
			cancelled = true
			generationRef.current++
			if (timerRef.current !== null) clearTimeout(timerRef.current)
			timerRef.current = null
			const engine = engineRef.current
			engineRef.current = null
			configRef.current = null
			if (engine) void engine.close()
		}
	}, [root])

	useEffect(() => {
		const engine = engineRef.current
		if (!engine) return
		beginWork()
		redraw()
		void engine
			.updatePolicy({ ...policy, recursive: policy.recursive ?? true })
			.catch((error) => {
				errorRef.current = error instanceof Error ? error : new Error(String(error))
				redraw()
			})
			.then(() => {
				if (engineRef.current !== engine) return
				configRef.current = {
					...configRef.current!,
					policyRevision: policy.revision,
					recursive: policy.recursive ?? true,
				}
				settleWork()
			})
	}, [policy.revision, policy.recursive])

	useEffect(() => {
		const engine = engineRef.current
		if (!engine) return
		beginWork()
		redraw()
		void engine
			.setWatch(watch, consistencyIntervalMs)
			.catch((error) => {
				errorRef.current = error instanceof Error ? error : new Error(String(error))
				redraw()
			})
			.then(() => {
				if (engineRef.current !== engine) return
				configRef.current = {
					...configRef.current!,
					watch,
					consistencyIntervalMs,
				}
				settleWork()
			})
	}, [watch, consistencyIntervalMs])

	useEffect(() => {
		const engine = engineRef.current
		if (!engine) return
		engine.setOrder(order)
		engine.setSearch(search === "fuzzy" ? fuzzySearch : search)
		redraw()
	}, [order, search])

	useEffect(() => {
		if (queryRef.current === query) return
		if (query === "" || debounceMs === 0) {
			flushQuery(query)
			return
		}
		if (timerRef.current !== null) clearTimeout(timerRef.current)
		timerRef.current = setTimeout(() => flushQueryRef.current(query), debounceMs)
		return () => {
			if (timerRef.current !== null) clearTimeout(timerRef.current)
			timerRef.current = null
		}
	}, [query, debounceMs])

	const snapshot = getSnapshotForRoot(normalizedRoot)
	const emptyReason: FileNavigatorEmptyReason = snapshot.scanning
		? "scanning"
		: snapshot.error && snapshot.files.length === 0
			? "error"
			: snapshot.appliedQuery
				? "no-results"
				: "no-files"
	// The engine's order, not the prop: after a change the prop leads by one render, and headings
	// for one order over a list sorted in the other would repeat.
	const shownOrder = currentEngineForRoot(normalizedRoot)?.order
	const headingOf =
		snapshot.appliedQuery === "" && shownOrder !== undefined
			? fileHeadings(shownOrder, new Date())
			: undefined
	const names = new Set<string>()
	const repeatedNames = new Set<string>()
	if (headingOf && shownOrder === "recently-modified")
		for (const { basename } of snapshot.filteredFiles) {
			if (names.has(basename)) repeatedNames.add(basename)
			names.add(basename)
		}
	return (
		<Sidebar
			items={snapshot.filteredFiles}
			{...(headingOf === undefined ? {} : { getHeading: headingOf })}
			selectedId={snapshot.selectedFile?.absolutePath ?? null}
			getId={(file) => file.absolutePath}
			width={width}
			height={height}
			active={active}
			visible={visible}
			header={header}
			emptyState={
				renderEmpty ? (
					renderEmpty({ reason: emptyReason, query: snapshot.appliedQuery, error: snapshot.error })
				) : (
					<text
						selectable={false}
						content={
							{
								scanning: "Scanning…",
								"no-files": "No files found.",
								"no-results": "No results found.",
								error: "Unable to load files.",
							}[emptyReason]
						}
						style={{ fg: appearance.mutedTextColor }}
					/>
				)
			}
			renderItem={({ item, index, selected, width: rowWidth, appearance: resolved }) =>
				renderFile ? (
					renderFile({ file: item, index, selected, width: rowWidth, appearance: resolved })
				) : (
					<DefaultFileRow
						path={
							headingOf === undefined || repeatedNames.has(item.basename)
								? item.relativePath
								: item.basename
						}
						selected={selected}
						width={rowWidth}
						appearance={resolved}
					/>
				)
			}
			appearance={appearance}
		/>
	)
}

/**
 * Sidebar that scans `root` for files, keeps the list in sync with the filesystem, filters it by
 * `query` and tracks the selected file by path. House-specific policy comes in through props.
 */
export const FileNavigator = forwardRef(Component) as unknown as (
	props: FileNavigatorProps,
) => ReactElement | null
