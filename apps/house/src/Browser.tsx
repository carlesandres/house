/**
 * Browser — the terminal interface. In folder mode: the file sidebar (left) and the reader (right).
 * In single-file mode (`house open <file>`): only the reader, with no sidebar and no scan.
 */

import { basename, extname, join, relative } from "node:path"
import { getThemeDefinition, themeDefinitions } from "@carlesandres/tui-kit"
import { SyntaxStyle } from "@opentui/core"
import type {
	BorderSides,
	CliRenderer,
	KeyEvent,
	MarkdownRenderable,
	ScrollBoxRenderable,
} from "@opentui/core"
import {
	type BrowseOrder,
	type DiscoveryPolicy,
	type Diagnostic,
	type FileNavigatorHandle,
	type FileNavigatorSnapshot,
} from "@house/ui/file-navigator"
import {
	useKeyboard,
	usePaste,
	useRenderer,
	useSelectionHandler,
	useTerminalDimensions,
} from "@opentui/react"
import { useAtomValue, useAtomSet } from "@effect/atom-react"
import { Effect } from "effect"
import {
	useEffect,
	useLayoutEffect,
	useMemo,
	useReducer,
	useRef,
	useState,
	useSyncExternalStore,
} from "react"
import { buildCommands } from "./commands/buildCommands.ts"
import { formatFatalDiscoveryStatus, formatLiveUpdateStatus } from "./discovery/status.ts"
import { clampSelectedIndex, filterCommands } from "./commands/score.ts"
import { CommandPalette, orderCommandsForPalette } from "./CommandPalette.tsx"
import { ConfirmModal } from "./ConfirmModal.tsx"
import { PromptModal, type PromptStatus } from "./PromptModal.tsx"
import { parseFrontmatter } from "./markdown/frontmatter.ts"
import { BRAND, BRAND_NAME } from "./brand.ts"
import { Footer, type FooterProps } from "./Footer.tsx"
import {
	createNotify,
	READER_FILE_NOTICE_DISPLAY_MS,
	UPDATE_NOTICE_DISPLAY_MS,
	type Notice,
} from "./notice.ts"
import { Header } from "./Header.tsx"
import { notifyReaderFileChange, type ReaderFileChange } from "./readerFileChange.ts"
import { readerPlace, restoreReaderPlace, type ReaderPlace } from "./readerPlace.ts"
import { createCopyText, type CopyOutcome, type CopyText } from "./io/clipboard.ts"
import { createEmptyFileExclusive, type CreateEmptyFileResult } from "./io/createFile.ts"
import { watchFile as defaultWatchFile, type WatchFile } from "./io/watchFile.ts"
import type { LaunchWarning } from "./discovery/openTarget.ts"
import {
	editorClosedNotice,
	editorFailedNotice,
	unresolvedEditorNotice,
	openInEditor,
	resolveEditor,
	type EditorRunResult,
	type FindExecutable,
	type OpenInEditorOptions,
} from "./io/editor.ts"
import { isMissingFileError, readFileText } from "./io/readFile.ts"
import {
	renameMarkdownFile,
	type RenameFileRequest,
	type RenameFileResult,
} from "./io/renameFile.ts"
import { moveToTrash, trashFailedNotice, type TrashFile } from "./io/trash.ts"
import { queryWouldShowRelativePath } from "./new-file/queryWouldShow.ts"
import { resolveMarkdownBasename, type ResolveNameMode } from "./new-file/resolveName.ts"
import {
	type ActionTarget,
	type PromptPurpose,
	captureActionTarget,
	destinationRelativePath,
	promptLiveStatus,
	retargetPreviewIfNeeded,
	siblingExistsExact,
} from "./prompts/helpers.ts"
import { browserBindings, type BrowserCtx } from "./keymap/browser.ts"
import { dispatch } from "./keymap/keymap.ts"
import { canFitInline, defaultPreferredWidth, resolveSidebarWidth } from "./layout/resolve.ts"
import { Sidebar } from "./Sidebar.tsx"
import { StatusPopoverPanel } from "./StatusPopover.tsx"
import { buildReaderEmptyStateTips, pickTipByRotation } from "./tips.ts"
import { openInBrowser } from "./serve/openBrowser.ts"
import type { ServerHandle, startServer } from "./serve/server.ts"
import { colors, setActiveTheme, syntaxStyles } from "./theme/colors.ts"
import { themeAtom } from "./theme/atom.ts"
import {
	FILE_NAVIGATOR_ORDERS,
	houseOptions,
	READER_ALIGNS,
	type FileNavigatorOrder,
	type ReaderAlign,
} from "./config/options.ts"
import { persistHouseOption } from "./config/persist.ts"

const asFileNavigatorOrder = (value: BrowseOrder | string): FileNavigatorOrder =>
	typeof value === "string" && (FILE_NAVIGATOR_ORDERS as readonly string[]).includes(value)
		? (value as FileNavigatorOrder)
		: "recent"

const asReaderAlign = (value: string): ReaderAlign =>
	READER_ALIGNS.find((align) => align === value) ?? "left"

export type StartupFocus = "sidebar" | "reader" | "filter"

export interface BrowserProps {
	readonly root: string
	readonly policy?: DiscoveryPolicy
	readonly watch?: boolean
	readonly initialIndex?: number
	/** Initial applied filter query seeded from `--filter`. */
	readonly initialQuery?: string
	/** Absolute path of the file to select at launch, from `house open <file> --sidebar`. It is selected
	 *  once the scan lists it, even when other files rank ahead of it, and only if the query
	 *  matches it: the sidebar still shows the discovery root and the query (DESIGN.md §7.4). */
	readonly initialSelectedPath?: string | null
	/** Absolute path of the file single-file mode shows, from `house open <file>`: only the reader,
	 *  with no sidebar, no scan of `root` and no actions on other files (DESIGN.md §7.4). Null is
	 *  folder mode. `root` is then the file's folder. */
	readonly singleFile?: string | null
	/** A dialog shown once at the start, over the open file; it closes with Enter or Escape. Null
	 *  shows none. */
	readonly launchWarning?: LaunchWarning | null
	/** Test seam: replaces the watch on single-file mode's file. */
	readonly watchFile?: WatchFile
	/** Reader wrap width used when wrapping is enabled. */
	readonly wrapWidth?: number
	/** Initial reader wrap mode. Runtime toggles are session-only. */
	readonly initialWrap?: boolean
	/** Where the reader column starts out in its pane. Runtime changes are session-only. */
	readonly initialAlign?: ReaderAlign
	/** Hide the sidebar after an explicit Open file action. Startup-only. */
	readonly initialAutoHideSidebar?: boolean
	/** Canonical discovery root label used anywhere the UI names the scan scope. */
	readonly rootLabel?: string
	/** Persistent footer indicator (e.g. "indexing… 42"). Pass null/undefined
	 *  when discovery has finished; the indicator clears. */
	readonly discoveryStatus?: string | null
	/** Test seam: override the footer discovery spinner speed. */
	readonly discoverySpinnerIntervalMs?: number
	readonly discoverySpinnerInitialFrameIndex?: number
	/** Test seam: deterministic footer spinner driver. */
	readonly discoverySpinnerRegisterTick?: ((tick: () => void) => void) | null
	/** Test seam: override filter debounce timing. */
	readonly filterDebounceMs?: number
	/** Test seam: override rendered-path debounce timing. */
	readonly renderedPathDebounceMs?: number
	/** Test seam: disable reader-empty-state tip rotation effect. */
	readonly disableReaderEmptyStateRotation?: boolean
	readonly onQuit?: () => void
	/** Test seam: replaces the file reader. */
	readonly readFile?: (path: string) => Promise<string>
	/** Test seam: replaces the clipboard, so tests never touch a real one. */
	readonly copyText?: CopyText
	/** Optional one-shot Info Notice shown on first appearance (the "update
	 *  available" nudge). It stays up longer than other Notices so the user has
	 *  time to read it; any later Notice (theme cycle, etc.) replaces it in the
	 *  same single slot. Null disables. */
	readonly updateNotice?: string | null
	/** Display time (ms) for the update Info Notice. Exposed so tests can use a
	 *  small value instead of sleeping for the production 10s window. */
	readonly updateNoticeDisplayMs?: number
	/** Display time (ms) for the Notice about a change to the Reader File on disk. Exposed so
	 *  tests can use a short value. */
	readonly readerFileNoticeDisplayMs?: number
	/** Test seam: Notices stay up until replaced instead of clearing themselves. */
	readonly disableNoticeAutoClear?: boolean
	/** Test seam: fires once the File Navigator finishes its initial scan. */
	readonly onNavigatorIdle?: () => void
	/** Flip the parent's discovery vocabulary (#145). Browser doesn't need
	 *  to know which categories are currently on — the toggle is opaque
	 *  from this side; we just snapshot the selected path so it can be
	 *  restored across the re-walk the parent triggers. */
	readonly onToggleAll?: () => void
	/** Startup pane/input target. `filter` opens the sidebar filter prompt on
	 *  mount so the user can type immediately. */
	readonly startupFocus?: StartupFocus | null
	/** File Navigator browse order when the filter is empty. */
	readonly order?: BrowseOrder
	/** Test seam: replaces the `$EDITOR` spawn. */
	readonly launchEditor?: (options: OpenInEditorOptions) => Promise<EditorRunResult>
	readonly findExecutable?: FindExecutable
	/** Test seam: replaces exclusive empty-file create. */
	readonly createEmptyFile?: (path: string) => Promise<CreateEmptyFileResult>
	/** Test seam: replaces basename rename. */
	readonly renameFile?: (request: RenameFileRequest) => Promise<RenameFileResult>
	/** Test seam: replaces moving a file to the system trash. */
	readonly trashFile?: TrashFile
	/** Test seam: override the post-create/rename File Navigator membership wait. */
	readonly newFileMembershipTimeoutMs?: number
	/** Test seam: seed the HTML preview server handle (skips startServer / `O`). */
	readonly initialPreviewServer?: ServerHandle | null
	readonly loadPreviewServer?: () => Promise<typeof startServer>
}

const defaultReadFile = (path: string): Promise<string> => Effect.runPromise(readFileText(path))
const defaultTrashFile: TrashFile = (path) => moveToTrash(path)
const defaultLoadPreviewServer = async () => (await import("./serve/server.ts")).startServer

const defaultDiscoveryPolicy: DiscoveryPolicy = {
	revision: "house-markdown",
	respectGitignore: true,
	includeFile: (path) => /\.(md|markdown)$/i.test(path),
}

/** Single-file mode's stand-in for the File Navigator: its one file, listed and selected. Nothing
 *  reads the size or the time of a record here, since nothing is sorted. */
const singleFileSnapshot = (root: string, path: string): FileNavigatorSnapshot => {
	const file = {
		absolutePath: path,
		relativePath: relative(root, path),
		basename: basename(path),
		extension: extname(path),
		size: 0,
		mtimeMs: 0,
	}
	return {
		root,
		files: [file],
		filteredFiles: [file],
		appliedQuery: "",
		selectedFile: file,
		selectedIndex: 0,
		scanning: false,
		watching: true,
		error: null,
		diagnostics: [],
	}
}

let nextReaderEmptyStateTipRotation = 0

export const resetReaderEmptyStateTipRotationForTests = () => {
	nextReaderEmptyStateTipRotation = 0
}

export const setReaderEmptyStateTipRotationForTests = (next: number) => {
	nextReaderEmptyStateTipRotation = next
}

const FILTER_DEBOUNCE_MS = 50
const RENDERED_PATH_DEBOUNCE_MS = 80
const NEW_FILE_MEMBERSHIP_TIMEOUT_MS = 2000
const NEW_FILE_MEMBERSHIP_POLL_MS = 32

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Exit once OpenTUI has restored the terminal. The timer covers a teardown that never settles. */
const exitAfterTeardown = (renderer: CliRenderer, code: number) => {
	process.exitCode = code
	setTimeout(() => process.exit(code), 2000).unref()
	renderer.destroy()
	void renderer.closed.catch(() => {}).finally(() => process.exit(code))
}

const isSingleCodePoint = (value: string): boolean => Array.from(value).length === 1
const dropLastCodePoint = (value: string): string => Array.from(value).slice(0, -1).join("")

const printableFromKey = (key: {
	readonly name: string
	readonly shift?: boolean
}): string | null => {
	if (key.name === "space") return " "
	if (typeof key.name === "string" && isSingleCodePoint(key.name)) {
		return key.shift ? key.name.toUpperCase() : key.name
	}
	return null
}

const isPartialDiscoveryWarning = (status: string | null | undefined): boolean =>
	status?.trimStart().startsWith("scan incomplete:") ?? false

const isSkippedDirectory = (diagnostic: Diagnostic): boolean =>
	diagnostic.error.message.startsWith("skipped directory:")

/** The file the trash confirmation names. Captured when it opens, so that exactly this path is
 *  trashed whatever the list, the selection or the Reader do meanwhile. */
interface TrashTarget {
	readonly absolutePath: string
	readonly relativePath: string
}

type FloatingOverlay =
	| { readonly kind: "none" }
	| { readonly kind: "command-palette" }
	| { readonly kind: "prompt" }
	| { readonly kind: "confirm-trash"; readonly target: TrashTarget }
	| { readonly kind: "status-popover"; readonly content: string }
	| { readonly kind: "launch-warning"; readonly warning: LaunchWarning }

type FloatingOverlayAction =
	| { readonly type: "close" }
	| { readonly type: "open-command-palette" }
	| { readonly type: "open-prompt" }
	| { readonly type: "open-confirm-trash"; readonly target: TrashTarget }
	| { readonly type: "open-status-popover"; readonly content: string }
	| { readonly type: "update-status-popover"; readonly content: string }

const noFloatingOverlay: FloatingOverlay = { kind: "none" }

const floatingOverlayReducer = (
	state: FloatingOverlay,
	action: FloatingOverlayAction,
): FloatingOverlay => {
	switch (action.type) {
		case "close":
			return noFloatingOverlay
		case "open-command-palette":
			return { kind: "command-palette" }
		case "open-prompt":
			return { kind: "prompt" }
		case "open-confirm-trash":
			return { kind: "confirm-trash", target: action.target }
		case "open-status-popover":
			return { kind: "status-popover", content: action.content }
		case "update-status-popover":
			return state.kind === "status-popover"
				? { kind: "status-popover", content: action.content }
				: state
	}
}

export const Browser = ({
	root,
	policy = defaultDiscoveryPolicy,
	watch = true,
	initialIndex = 0,
	initialQuery = "",
	initialSelectedPath = null,
	singleFile = null,
	launchWarning = null,
	watchFile = defaultWatchFile,
	wrapWidth = 80,
	initialWrap = false,
	initialAlign = "left",
	initialAutoHideSidebar = true,
	rootLabel = "current root",
	discoveryStatus = null,
	discoverySpinnerIntervalMs,
	discoverySpinnerInitialFrameIndex,
	discoverySpinnerRegisterTick = null,
	filterDebounceMs = FILTER_DEBOUNCE_MS,
	renderedPathDebounceMs = RENDERED_PATH_DEBOUNCE_MS,
	disableReaderEmptyStateRotation = false,
	onQuit,
	readFile = defaultReadFile,
	copyText,
	updateNotice = null,
	updateNoticeDisplayMs = UPDATE_NOTICE_DISPLAY_MS,
	readerFileNoticeDisplayMs = READER_FILE_NOTICE_DISPLAY_MS,
	disableNoticeAutoClear = false,
	onNavigatorIdle,
	onToggleAll,
	startupFocus = null,
	order = "recent",
	launchEditor = openInEditor,
	findExecutable,
	createEmptyFile = createEmptyFileExclusive,
	renameFile = renameMarkdownFile,
	trashFile = defaultTrashFile,
	newFileMembershipTimeoutMs = NEW_FILE_MEMBERSHIP_TIMEOUT_MS,
	initialPreviewServer = null,
	loadPreviewServer = defaultLoadPreviewServer,
}: BrowserProps) => {
	const renderer = useRenderer()
	const { width, height } = useTerminalDimensions()
	const theme = useAtomValue(themeAtom)
	const setTheme = useAtomSet(themeAtom)
	const syntaxStyle = useMemo(
		() => SyntaxStyle.fromStyles(syntaxStyles(), renderer.nativeScene),
		[renderer, theme],
	)
	// Text selected with the mouse, in every component.
	useLayoutEffect(() => {
		renderer.setSelectionColors(colors.background.selection, colors.text.selection)
	}, [renderer, theme])

	const optionsSession = useRef<ReturnType<typeof houseOptions.createSession> | null>(null)
	if (optionsSession.current === null) {
		optionsSession.current = houseOptions.createSession(
			{
				...houseOptions.defaults,
				wrap: initialWrap,
				align: initialAlign,
				autoHideSidebar: initialAutoHideSidebar,
				width: wrapWidth,
				theme: theme.id,
				tone: theme.tone,
				order: asFileNavigatorOrder(order),
			},
			{ persist: persistHouseOption },
		)
	}
	const wrapEnabled = useSyncExternalStore(optionsSession.current.subscribe, () =>
		optionsSession.current!.get("wrap"),
	)
	const readerAlign = useSyncExternalStore(optionsSession.current.subscribe, () =>
		asReaderAlign(optionsSession.current!.get("align")),
	)
	const browseOrder = useSyncExternalStore(optionsSession.current.subscribe, () =>
		asFileNavigatorOrder(optionsSession.current!.get("order")),
	)
	const toggleWrap = () => {
		const session = optionsSession.current
		if (session === null) return
		void session.set("wrap", !session.get("wrap"))
	}
	const [loaded, setLoaded] = useState<{ path: string; content: string; epoch: number } | null>(
		null,
	)
	// Mirrors `loaded` for checks that resolve between renders.
	const loadedRef = useRef(loaded)
	loadedRef.current = loaded
	const [error, setError] = useState<string | null>(null)
	// How the reader's file on disk differs from the text the reader shows. The reader keeps its text
	// until the user asks for the new one (see `checkReaderFileOnDisk`); a Notice says what happened.
	const [readerFileChange, setReaderFileChangeState] = useState<ReaderFileChange | null>(null)
	const readerFileChangeRef = useRef(readerFileChange)
	// Counts the times the Notice should show: a new change, or the terminal regaining focus while
	// the text is still out of date. The same change seen again (rapid saves) shows nothing new.
	const [readerFileNoticeWanted, setReaderFileNoticeWanted] = useState(0)
	const showReaderFileNoticeAgainRef = useRef(false)
	const setReaderFileChange = (next: ReaderFileChange | null): void => {
		const previous = readerFileChangeRef.current
		const again = showReaderFileNoticeAgainRef.current
		showReaderFileNoticeAgainRef.current = false
		readerFileChangeRef.current = next
		setReaderFileChangeState(next)
		if (next !== null && (again || previous?.path !== next.path || previous.kind !== next.kind))
			setReaderFileNoticeWanted((count) => count + 1)
	}
	const readFileRef = useRef(readFile)
	readFileRef.current = readFile
	const readerScrollRef = useRef<ScrollBoxRenderable | null>(null)
	const readerMarkdownRef = useRef<MarkdownRenderable | null>(null)
	// The reader's place to keep through the next text shown for its file (`reloadReader`).
	const keepReaderPlaceRef = useRef<ReaderPlace | null>(null)
	// The new text is in the Markdown once React commits it; its blocks have their new rows after the
	// next layout, and a scroll made then shows in that same frame.
	useLayoutEffect(() => {
		const place = keepReaderPlaceRef.current
		keepReaderPlaceRef.current = null
		const scrollbox = readerScrollRef.current
		if (place === null || scrollbox === null) return
		scrollbox.afterLayout(() => {
			const markdown = readerMarkdownRef.current
			if (markdown !== null && !markdown.isDestroyed) restoreReaderPlace(scrollbox, markdown, place)
		})
	}, [loaded])
	// `shown` is the user's sticky interactive preference. The sidebar starts
	// visible; after launch, `s`/`tab`/`/` may hide or reveal it. Visibility is
	// derived: `visible = shown || focus === "sidebar"`. See DESIGN.md §7.1.
	const [shown, setShown] = useState<boolean>(singleFile === null)
	// Single-file mode has no sidebar, so the reader always has the keyboard.
	const startInFilter = singleFile === null && startupFocus === "filter"
	const initialFocus: "sidebar" | "reader" =
		singleFile !== null
			? "reader"
			: startupFocus === null
				? shown
					? "sidebar"
					: "reader"
				: startupFocus === "reader"
					? "reader"
					: "sidebar"
	// `filter` mirrors `openFilter`'s focus rule: the filter input lives in
	// the sidebar, so opening it on mount also forces sidebar focus regardless
	// of the current interactive visibility state (§7.1's visibility derivation
	// surfaces the sidebar via focus even when `shown` is false). Plain
	// `sidebar` startup shares the same pane focus without opening the prompt.
	// When omitted, preserve the legacy Browser behavior: initial focus follows
	// visibility.
	const [focus, setFocus] = useState<"sidebar" | "reader">(() => initialFocus)
	const [filterOpen, setFilterOpen] = useState<boolean>(startInFilter)
	const [filterInput, setFilterInput] = useState<string>(initialQuery)
	const navigatorRef = useRef<FileNavigatorHandle | null>(null)
	// Single-file mode mounts no File Navigator: its one file stands in for the navigator's list and
	// selection, so the reader and the file actions work on it as on a selected file.
	const [navigatorSnapshot, setNavigatorSnapshot] = useState<FileNavigatorSnapshot>(() =>
		singleFile === null
			? {
					root,
					files: [],
					filteredFiles: [],
					appliedQuery: initialQuery,
					selectedFile: null,
					selectedIndex: null,
					scanning: true,
					watching: false,
					error: null,
					diagnostics: [],
				}
			: singleFileSnapshot(root, singleFile),
	)
	const liveSnapshot = navigatorRef.current?.getSnapshot() ?? navigatorSnapshot
	const displayedFiles = liveSnapshot.filteredFiles
	const selected = liveSnapshot.selectedFile
	const initialIndexRef = useRef(initialIndex)
	const readerEpochRef = useRef(0)
	const [renderedPath, setRenderedPath] = useState<string | null>(selected?.absolutePath ?? null)
	const activeReaderPathRef = useRef<string | null>(renderedPath)
	const selectedReaderPathRef = useRef<string | null>(selected?.absolutePath ?? null)
	// The reader's file left the list (deleted, moved, or saved by renaming), so the navigator
	// selected another file. The reader keeps its file until the user moves the selection.
	const [heldReader, setHeldReader] = useState<string | null>(null)
	const heldReaderRef = useRef(heldReader)
	const holdReader = (next: string | null): void => {
		heldReaderRef.current = next
		setHeldReader(next)
	}
	// Each check of the reader's file on disk takes a number; only the newest may set the status.
	const diskCheckRef = useRef(0)
	const clearReaderFileChange = (): void => {
		diskCheckRef.current += 1
		setReaderFileChange(null)
	}
	const reselectingHeldReaderRef = useRef(false)
	// A file that `R` renames or `D` moves to the trash: it leaves the list on purpose, so the reader
	// doesn't keep it or say that it was deleted or moved.
	const ownMoveSourceRef = useRef<string | null>(null)
	const readerRootRef = useRef(root)
	// Single-file mode's file is selected from the first render, so it is read at once.
	const [readerRequest, setReaderRequest] = useState<{ path: string; epoch: number } | null>(() =>
		singleFile === null ? null : { path: singleFile, epoch: readerEpochRef.current },
	)
	const advanceReaderEpoch = (): number => {
		readerEpochRef.current += 1
		return readerEpochRef.current
	}
	const requestReaderRead = (path: string, epoch = advanceReaderEpoch()): void => {
		setReaderRequest({ path, epoch })
	}
	const syncSnapshot = (next: FileNavigatorSnapshot): FileNavigatorSnapshot => {
		setNavigatorSnapshot(next)
		return next
	}
	const navigatorAction = <T,>(action: (handle: FileNavigatorHandle) => T): T | null => {
		const handle = navigatorRef.current
		if (!handle) return null
		return action(handle)
	}
	const navigator = {
		getSnapshot: () => navigatorRef.current?.getSnapshot() ?? navigatorSnapshot,
		flushSearch: (query: string) =>
			syncSnapshot(navigatorAction((handle) => handle.flushQuery(query)) ?? navigatorSnapshot),
		selectIndex: (index: number) =>
			syncSnapshot(navigatorAction((handle) => handle.selectIndex(index)) ?? navigatorSnapshot),
		selectFirst: () =>
			syncSnapshot(navigatorAction((handle) => handle.selectFirst()) ?? navigatorSnapshot),
		selectLast: () =>
			syncSnapshot(navigatorAction((handle) => handle.selectLast()) ?? navigatorSnapshot),
		moveBy: (delta: number) =>
			syncSnapshot(navigatorAction((handle) => handle.moveBy(delta)) ?? navigatorSnapshot),
		selectPath: (path: string) =>
			syncSnapshot(navigatorAction((handle) => handle.selectPath(path)) ?? navigatorSnapshot),
		refresh: () => navigatorRef.current?.refresh() ?? Promise.resolve(),
	}
	const skippedDiagnostics = liveSnapshot.diagnostics.filter(isSkippedDirectory)
	// A watcher error while the navigator is watching came after the files were listed: the list
	// stays, only live updates stop, so it is a warning. Failing to start watching is still fatal.
	const isLiveUpdateFailure = (diagnostic: Diagnostic): boolean =>
		diagnostic.phase === "watch" && liveSnapshot.watching
	const liveUpdateDiagnostic = [...liveSnapshot.diagnostics].reverse().find(isLiveUpdateFailure)
	const liveUpdateStatus = liveUpdateDiagnostic
		? formatLiveUpdateStatus(liveUpdateDiagnostic)
		: null
	// An error without a diagnostic means the navigator never got an engine running, which only
	// happens when the file watcher cannot be loaded.
	const fatalDiagnostic =
		[...liveSnapshot.diagnostics]
			.reverse()
			.find((diagnostic) => !isSkippedDirectory(diagnostic) && !isLiveUpdateFailure(diagnostic)) ??
		(liveSnapshot.error && liveSnapshot.diagnostics.length === 0
			? { phase: "watch" as const, error: liveSnapshot.error }
			: null)
	// A failure ends discovery, so it outranks the skipped-directory warning. It is derived from
	// the navigator's diagnostics, which the engine clears once the failed phase succeeds.
	const fatalDiscoveryStatus =
		fatalDiagnostic === null ? null : formatFatalDiscoveryStatus(fatalDiagnostic)
	const diagnosticStatus =
		fatalDiscoveryStatus ??
		liveUpdateStatus ??
		(skippedDiagnostics.length > 0
			? `scan incomplete: skipped ${skippedDiagnostics.length} ${
					skippedDiagnostics.length === 1 ? "directory" : "directories"
				}${skippedDiagnostics.length === 1 ? `: ${skippedDiagnostics[0]!.error.message.slice(19)}` : ""}`
			: null)
	// Armed after New file creates a path; cleared by user nav so a late
	// membership wait cannot steal selection and launch `$EDITOR`.
	const newFileEditPathRef = useRef<string | null>(null)
	const handleSelectionChange = (file: FileNavigatorSnapshot["selectedFile"]) => {
		if (newFileEditPathRef.current !== null && file?.absolutePath !== newFileEditPathRef.current) {
			newFileEditPathRef.current = null
		}
		const previous = selectedReaderPathRef.current
		const readerPath = activeReaderPathRef.current
		selectedReaderPathRef.current = file?.absolutePath ?? null
		advanceReaderEpoch()
		const next = navigatorRef.current?.getSnapshot()
		const readerFileLeftList =
			readerPath !== null &&
			previous === readerPath &&
			loadedRef.current?.path === readerPath &&
			next !== undefined &&
			!next.files.some((entry) => entry.absolutePath === readerPath)
		if (readerFileLeftList && !followsOwnMove(readerPath)) {
			holdReader(readerPath)
			checkReaderFileOnDisk(readerPath)
		} else {
			if (heldReaderRef.current !== null) holdReader(null)
			// Selecting the reader's file again loads its new text.
			if (
				file?.absolutePath === readerPath &&
				previous !== readerPath &&
				!reselectingHeldReaderRef.current
			)
				reloadIfChangedOnDisk(readerPath)
		}
		if (next) {
			setNavigatorSnapshot(next)
			return
		}
		setNavigatorSnapshot((current) => ({
			...current,
			selectedFile: file,
			selectedIndex: file === null ? null : current.filteredFiles.indexOf(file),
		}))
	}
	/**
	 * Compare the reader's file on disk with the text the reader shows, and say whether it changed
	 * or is gone. Never replaces the text: changing it while someone reads loses their place. Until
	 * the reader shows any text there is nothing to keep, so it loads the file as usual.
	 */
	const checkReaderFileOnDisk = (path: string): void => {
		if (loadedRef.current?.path !== path) {
			requestReaderRead(path)
			return
		}
		const check = ++diskCheckRef.current
		const current = () =>
			check === diskCheckRef.current &&
			path === activeReaderPathRef.current &&
			loadedRef.current?.path === path
		readFileRef.current(path).then(
			(text) => {
				if (!current()) return
				// The file is back, as after a save that renames the old file away. Once the list has
				// it again, select it; until then, keep it (the effect on the files checks it again).
				if (
					heldReaderRef.current === path &&
					navigator.getSnapshot().files.some((entry) => entry.absolutePath === path)
				) {
					reselectingHeldReaderRef.current = true
					try {
						navigator.selectPath(path)
					} finally {
						reselectingHeldReaderRef.current = false
					}
				}
				setReaderFileChange(text === loadedRef.current!.content ? null : { path, kind: "changed" })
			},
			(err: unknown) => {
				if (!current()) return
				setReaderFileChange({ path, kind: isMissingFileError(err) ? "missing" : "unreadable" })
			},
		)
	}
	/** Load the reader's file again if its text on screen is out of date. */
	const reloadIfChangedOnDisk = (path: string): void => {
		const kind = readerFileChangeRef.current?.kind
		if (path === activeReaderPathRef.current && (kind === "changed" || kind === "unreadable"))
			requestReaderRead(path)
	}
	/**
	 * The reader's text is up to date as of a read that started at check `checkAtRead`. A check of
	 * the file that started while it was being read may have seen a newer save, so the file is
	 * checked again.
	 */
	const readerTextIsCurrent = (path: string, checkAtRead: number): void => {
		const checkedMeanwhile = diskCheckRef.current !== checkAtRead
		clearReaderFileChange()
		if (checkedMeanwhile) checkReaderFileOnDisk(path)
	}
	/** Show text just read for the reader's file. */
	const showLoadedText = (path: string, text: string, epoch: number, checkAtRead: number): void => {
		loadedRef.current = { path, content: text, epoch }
		setLoaded(loadedRef.current)
		setError(null)
		readerTextIsCurrent(path, checkAtRead)
	}
	/**
	 * Read the reader's file again and show its text now (`E` once the editor closes, and `r`).
	 * Text that has not changed is left alone, so nothing moves or flickers. New text keeps the
	 * reader's place in the document (`readerPlace.ts`, DESIGN.md §7.7). Checks of the file on disk
	 * that started before are out of date. Resolves to `null` when the reader moved to another
	 * file meanwhile.
	 */
	const reloadReader = async (
		path: string,
	): Promise<
		{ readonly outcome: "changed" | "same" } | { readonly outcome: "failed"; error: unknown } | null
	> => {
		const epoch = advanceReaderEpoch()
		diskCheckRef.current += 1
		const checkAtRead = diskCheckRef.current
		const stillShown = () =>
			mountedRef.current && epoch === readerEpochRef.current && path === activeReaderPathRef.current
		let text: string
		try {
			text = await readFileRef.current(path)
		} catch (error) {
			return stillShown() ? { outcome: "failed", error } : null
		}
		if (!stillShown()) return null
		const shown = loadedRef.current
		if (shown?.path === path && shown.content === text) {
			readerTextIsCurrent(path, checkAtRead)
			return { outcome: "same" }
		}
		const scrollbox = readerScrollRef.current
		const markdown = readerMarkdownRef.current
		if (shown?.path === path && scrollbox !== null && markdown !== null)
			keepReaderPlaceRef.current = readerPlace(scrollbox, markdown)
		showLoadedText(path, text, epoch, checkAtRead)
		return { outcome: "changed" }
	}
	/**
	 * `r`: load the Reader File's text from disk now. If it is gone or can't be read, the reader
	 * keeps its text and the Notice about the change says why, at once, even if it showed before.
	 */
	const reloadReaderFile = (): void => {
		const path = activeReaderPathRef.current
		if (path === null) return
		// No text yet, or the reader shows why the file couldn't be loaded: load it as usual.
		if (loadedRef.current?.path !== path) {
			requestReaderRead(path)
			return
		}
		const name = relative(root, path)
		void reloadReader(path).then((reload) => {
			if (reload === null) return
			if (reload.outcome !== "failed") {
				notify.success(reload.outcome === "changed" ? `${name} reloaded` : `${name} is up to date`)
				return
			}
			showReaderFileNoticeAgainRef.current = true
			// The user asked: the answer replaces whatever Notice is showing.
			if (noticeRef.current !== readerFileNoticeRef.current) setNotice(null)
			setReaderFileChange({
				path,
				kind: isMissingFileError(reload.error) ? "missing" : "unreadable",
			})
		})
	}
	/** `R` and `D` move the reader's file on purpose: the reader doesn't keep it, once. */
	const followsOwnMove = (path: string): boolean => {
		if (ownMoveSourceRef.current !== path) return false
		ownMoveSourceRef.current = null
		return true
	}
	const invalidateSelectedReader = (file: NonNullable<FileNavigatorSnapshot["selectedFile"]>) => {
		if (file.absolutePath === activeReaderPathRef.current) checkReaderFileOnDisk(file.absolutePath)
	}
	const initialFloatingOverlay: FloatingOverlay =
		launchWarning === null ? noFloatingOverlay : { kind: "launch-warning", warning: launchWarning }
	const [floatingOverlay, dispatchFloatingOverlayState] = useReducer(
		floatingOverlayReducer,
		initialFloatingOverlay,
	)
	const floatingOverlayRef = useRef<FloatingOverlay>(initialFloatingOverlay)
	const dispatchFloatingOverlay = (action: FloatingOverlayAction): void => {
		const next = floatingOverlayReducer(floatingOverlayRef.current, action)
		floatingOverlayRef.current = next
		dispatchFloatingOverlayState(action)
	}
	const closeFloatingOverlay = (): void => dispatchFloatingOverlay({ type: "close" })
	const paletteOpen = floatingOverlay.kind === "command-palette"
	const promptOpen = floatingOverlay.kind === "prompt"
	const trashConfirm = floatingOverlay.kind === "confirm-trash" ? floatingOverlay : null
	const launchWarningOpen = floatingOverlay.kind === "launch-warning" ? floatingOverlay : null
	const floatingModalOpen =
		paletteOpen || promptOpen || trashConfirm !== null || launchWarningOpen !== null
	const activeStatusPopover = floatingOverlay.kind === "status-popover" ? floatingOverlay : null
	const effectiveDiscoveryStatus = discoveryStatus ?? diagnosticStatus
	const discoveryFailed = discoveryStatus === null && fatalDiscoveryStatus !== null
	const discoveryWarningStatus =
		effectiveDiscoveryStatus !== null &&
		(effectiveDiscoveryStatus === liveUpdateStatus ||
			isPartialDiscoveryWarning(effectiveDiscoveryStatus))
			? effectiveDiscoveryStatus
			: null
	const [paletteQuery, setPaletteQuery] = useState<string>("")
	const [paletteIndex, setPaletteIndex] = useState<number>(0)
	// Synchronous mirrors for the keyboard handler — same reason filterOpenRef
	// exists. Modal input can arrive in one React batch (e.g. ctrl+p, Down,
	// Return), so every palette field read by later keys must update its ref
	// before React state commits.
	const paletteQueryRef = useRef("")
	const paletteIndexRef = useRef(0)
	const [promptInput, setPromptInput] = useState("")
	const [promptStatus, setPromptStatus] = useState<PromptStatus | null>(null)
	const [promptPurpose, setPromptPurpose] = useState<PromptPurpose>("new-file")
	const [promptContext, setPromptContext] = useState<string | undefined>(undefined)
	const promptInputRef = useRef("")
	const promptPurposeRef = useRef<PromptPurpose>("new-file")
	const promptFocusBeforeRef = useRef<"sidebar" | "reader">("sidebar")
	const promptSubmittingRef = useRef(false)
	const [promptSubmitting, setPromptSubmitting] = useState(false)
	const actionTargetRef = useRef<ActionTarget | null>(null)
	// The file whose trashing should move the selection on; user navigation clears it.
	const trashSelectionRef = useRef<string | null>(null)
	// Set by a `y` until the next turn of the event loop (see the confirmation's key branch).
	const trashConfirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	// True from the moment the confirmation opens until the event loop turns: a `y` in the same read
	// as the `D` was pasted, not typed in answer to the dialog.
	const trashConfirmFreshRef = useRef(false)
	const trashPendingRef = useRef(false)

	const promptTaskGenRef = useRef(0)
	const mountedRef = useRef(true)
	const [readerEmptyStateTipRotation, setReaderEmptyStateTipRotation] = useState(
		() => nextReaderEmptyStateTipRotation,
	)
	const readerEmptyStateVisibleRef = useRef(false)
	// Mirror filter state into refs so the keyboard handler sees synchronous
	// updates even when multiple keys arrive in a single React batch (the
	// first key opens the filter; subsequent keys in the same tick would
	// otherwise still observe filterOpen=false through closure).
	const filterOpenRef = useRef(startInFilter)
	const filterInputRef = useRef(initialQuery)
	const filterInputReadyRef = useRef(false)
	const paletteInputReadyRef = useRef(false)
	const promptInputReadyRef = useRef(false)
	const focusRef = useRef<"sidebar" | "reader">(focus)
	const autoHideSidebar = optionsSession.current.get("autoHideSidebar")
	const openSelectedFile = (): void => {
		const file = navigator.getSnapshot().selectedFile
		if (autoHideSidebar && file !== null) setShown(false)
		// The reader kept a file that left the list; opening the selected one shows it instead.
		if (file !== null && heldReaderRef.current !== null) holdReader(null)
		// Opening the reader's file again loads its new text.
		else if (file !== null) reloadIfChangedOnDisk(file.absolutePath)
		focusReader()
	}
	const restoreFilterOnSidebarFocusRef = useRef(startInFilter)
	/** Move to the Reader, setting an open filter aside until the Sidebar has focus again. */
	const focusReader = (): void => {
		if (filterOpenRef.current) restoreFilterOnSidebarFocusRef.current = true
		filterOpenRef.current = false
		setFilterOpen(false)
		focusRef.current = "reader"
		setFocus("reader")
	}
	const [notice, setNoticeState] = useState<Notice | null>(null)
	// The newest Notice, which effects and timers decide from: one set after the last render (an
	// editor closing, a copy finishing) may already have replaced the Notice that render showed.
	const noticeRef = useRef(notice)
	const setNotice = (next: Notice | null): void => {
		noticeRef.current = next
		setNoticeState(next)
	}
	const notify = createNotify(setNotice)
	const copy = useMemo(() => copyText ?? createCopyText(renderer), [copyText, renderer])
	// OSC 52 never says whether the terminal copied, so that Notice says only what house did.
	const copyAndNotify = async (text: string, what: string): Promise<void> => {
		const outcome: CopyOutcome = await copy(text)
		if (outcome === "copied") notify.success(`copied ${what}`)
		else if (outcome === "sent") notify.success(`asked the terminal to copy ${what}`)
		else notify.error("copy failed: no clipboard available")
	}
	// OpenTUI draws a mouse selection but never copies it: copy the text when the drag ends. Only
	// the reader's text is selectable, so a selection is always the reader's.
	useSelectionHandler((selection) => {
		const text = selection.getSelectedText()
		if (text.trim()) void copyAndNotify(text, "the selection")
	})
	const serverRef = useRef<ServerHandle | null>(initialPreviewServer)
	const previewRootRef = useRef<string | null>(null)
	const pendingPreviewPathRef = useRef<string | null>(null)
	// #145 selection preservation across an `all` re-walk. When the user
	// toggles, we snapshot the currently selected path; once the new file set
	// streams in, we restore selection by path. If the path isn't present in
	// the new set (e.g. it was a hidden file and `all` just went off), the
	// ref stays armed so toggling back later re-selects it. Any user-driven
	// selection move (j/k/g/G/click) clears it — user intent has moved on.
	const pendingSelectionPathRef = useRef<string | null>(null)
	const pendingSelectionMissingRef = useRef(false)
	const clearPendingSelection = (): void => {
		pendingSelectionPathRef.current = null
		pendingSelectionMissingRef.current = false
	}
	const takePendingRestoreTarget = (
		files: readonly { readonly absolutePath: string }[],
	): string | null => {
		const target = pendingSelectionPathRef.current
		if (target === null) return null
		const inList = files.some((file) => file.absolutePath === target)
		if (!inList) {
			// Hidden (or otherwise filtered) files must drop out before we
			// restore. Restoring against the arming snapshot disarms too
			// early and the path never comes back.
			pendingSelectionMissingRef.current = true
			return null
		}
		if (!pendingSelectionMissingRef.current) return null
		return target
	}

	useLayoutEffect(() => {
		if (readerRootRef.current === root) return
		readerRootRef.current = root
		advanceReaderEpoch()
		selectedReaderPathRef.current = null
		activeReaderPathRef.current = null
		ownMoveSourceRef.current = null
		holdReader(null)
		clearReaderFileChange()
		setRenderedPath(null)
		setReaderRequest(null)
		setLoaded(null)
		setError(null)
	}, [root])

	useLayoutEffect(
		() => () => {
			advanceReaderEpoch()
		},
		[],
	)

	// The watcher can miss a change (a network drive, a hard link edited elsewhere), so look at the
	// reader's file again whenever the terminal window regains focus.
	useEffect(() => {
		const onTerminalFocus = () => {
			const path = activeReaderPathRef.current
			if (path === null) return
			// Someone coming back may have missed the Notice: if the text is still out of date, show it
			// again.
			showReaderFileNoticeAgainRef.current = true
			checkReaderFileOnDisk(path)
		}
		renderer.on("focus", onTerminalFocus)
		return () => {
			renderer.off("focus", onTerminalFocus)
		}
	}, [renderer])

	// Single-file mode has no File Navigator to watch its file, so it watches the file itself. An event
	// is a reason to look, as one from the navigator is; a watch that stops is the `!` warning that
	// live updates stopped, and the terminal regaining focus still checks the file.
	const checkSingleFileRef = useRef<() => void>(() => {})
	checkSingleFileRef.current = () => {
		if (singleFile !== null && singleFile === activeReaderPathRef.current)
			checkReaderFileOnDisk(singleFile)
	}
	useEffect(() => {
		if (singleFile === null || !watch) return
		return watchFile(
			singleFile,
			() => checkSingleFileRef.current(),
			(error) =>
				setNavigatorSnapshot((current) => ({
					...current,
					diagnostics: [
						...current.diagnostics,
						{ phase: "watch", sequence: current.diagnostics.length, error },
					],
				})),
		)
	}, [singleFile, watch, watchFile])

	// Stop the preview server on unmount so re-mounts (tests) and clean
	// shutdowns don't leak a listening socket.
	useEffect(() => {
		mountedRef.current = true
		return () => {
			mountedRef.current = false
			promptTaskGenRef.current += 1
			newFileEditPathRef.current = null
			if (trashConfirmTimerRef.current !== null) clearTimeout(trashConfirmTimerRef.current)
			void serverRef.current?.stop()
			serverRef.current = null
		}
	}, [])

	// Single-slot Notice. A new Notice cancels the pending timer so the latest
	// one gets its own full display time. The display time travels with the
	// Notice so the longer update Info Notice and a later theme Info Notice
	// can share one slot without one cutting the other short.
	useEffect(() => {
		if (notice === null) return
		closeFloatingOverlay()
		if (disableNoticeAutoClear) return
		const timer = setTimeout(() => {
			if (noticeRef.current === notice) setNotice(null)
		}, notice.displayMs)
		return () => clearTimeout(timer)
	}, [disableNoticeAutoClear, notice])

	useEffect(() => {
		if (discoveryWarningStatus === null) {
			if (floatingOverlay.kind === "status-popover") closeFloatingOverlay()
			return
		}
		if (
			floatingOverlay.kind === "status-popover" &&
			floatingOverlay.content !== discoveryWarningStatus
		) {
			dispatchFloatingOverlay({ type: "update-status-popover", content: discoveryWarningStatus })
		}
	}, [discoveryWarningStatus, floatingOverlay])

	// Push the update-available nudge once, when it arrives from the parent
	// (the registry probe resolves asynchronously after boot). 10s gives the
	// user time to read it before it auto-clears; the quit-time stderr print
	// is the durable record they can copy from scrollback.
	const updateNoticeSeenRef = useRef<string | null>(null)
	useEffect(() => {
		focusRef.current = focus
	}, [focus])

	const onNavigatorIdleRef = useRef(onNavigatorIdle)
	onNavigatorIdleRef.current = onNavigatorIdle
	const navigatorIdleNotifiedRef = useRef(false)
	useEffect(() => {
		if (navigatorIdleNotifiedRef.current || liveSnapshot.scanning) return
		navigatorIdleNotifiedRef.current = true
		onNavigatorIdleRef.current?.()
	}, [liveSnapshot.scanning])

	// The update probe resolves whenever the network answers, so the nudge waits until no Notice is
	// showing and never replaces feedback for a key the user just pressed; it also prints on quit.
	// `noticeShowing` only runs the effect again; the effect decides from `noticeRef`.
	const noticeShowing = notice !== null
	// A Notice closes overlays, so it also waits until the warning at the start is read.
	const launchWarningShowing = floatingOverlay.kind === "launch-warning"
	useEffect(() => {
		if (!updateNotice) return
		if (updateNoticeSeenRef.current === updateNotice) return
		if (noticeRef.current !== null) return
		if (floatingOverlayRef.current.kind === "launch-warning") return
		updateNoticeSeenRef.current = updateNotice
		notify.info(updateNotice, { displayMs: updateNoticeDisplayMs })
	}, [noticeShowing, launchWarningShowing, updateNotice, updateNoticeDisplayMs])

	// The Notice about a change to the reader's file on disk (DESIGN.md §7.7). The change can come at
	// any moment and a Notice closes overlays, so it waits while an overlay or the filter is open, and
	// while another Notice shows. Then it shows only if the text on screen is still out of date. Once
	// the text is up to date, or the reader shows another file, the Notice goes.
	const readerFileNoticeRef = useRef<Notice | null>(null)
	const readerFileNoticeShownRef = useRef(0)
	const overlayOrFilterOpen = floatingOverlay.kind !== "none" || (filterOpen && focus === "sidebar")
	useEffect(() => {
		const change = readerFileChange?.path === renderedPath ? readerFileChange : null
		const current = noticeRef.current
		const ours = current !== null && current === readerFileNoticeRef.current
		if (change === null) {
			readerFileNoticeShownRef.current = readerFileNoticeWanted
			if (ours) setNotice(null)
			return
		}
		if (readerFileNoticeShownRef.current === readerFileNoticeWanted) return
		if (overlayOrFilterOpen || (current !== null && !ours)) return
		readerFileNoticeShownRef.current = readerFileNoticeWanted
		const show = createNotify((next) => {
			readerFileNoticeRef.current = next
			setNotice(next)
		})
		notifyReaderFileChange(
			show,
			relative(root, change.path),
			change.kind,
			readerFileNoticeDisplayMs,
		)
	}, [readerFileChange, readerFileNoticeWanted, renderedPath, notice, overlayOrFilterOpen])

	const rememberAppearance = (op: Promise<void>) => {
		void op.catch((err) => {
			notify.error("theme not saved")
			process.stderr.write(
				`house: failed to save theme preference: ${err instanceof Error ? err.message : String(err)}\n`,
			)
		})
	}

	const cycleTheme = (delta: 1 | -1) => {
		const session = optionsSession.current
		if (session === null) return
		const currentId = session.get("theme")
		const idx = themeDefinitions.findIndex((d) => d.id === currentId)
		const next = themeDefinitions[(idx + delta + themeDefinitions.length) % themeDefinitions.length]
		if (!next) return
		const tone = session.get("tone")
		if (tone !== "dark" && tone !== "light") return
		setActiveTheme(next, tone)
		setTheme({ id: next.id, tone })
		rememberAppearance(session.set("theme", next.id))
		notify.info(`theme: ${next.name}`)
	}

	const cycleOrder = () => {
		const session = optionsSession.current
		if (session === null) return
		const current = asFileNavigatorOrder(session.get("order"))
		const next =
			FILE_NAVIGATOR_ORDERS[
				(FILE_NAVIGATOR_ORDERS.indexOf(current) + 1) % FILE_NAVIGATOR_ORDERS.length
			]!
		void session.set("order", next)
		notify.info(`order: ${next}`)
	}

	const cycleAlign = () => {
		const session = optionsSession.current
		if (session === null) return
		const current = asReaderAlign(session.get("align"))
		const next = READER_ALIGNS[(READER_ALIGNS.indexOf(current) + 1) % READER_ALIGNS.length]!
		void session.set("align", next)
		if (next === "center" && !session.get("wrap")) {
			notify.info("centering shows when wrap is on")
		}
	}

	const toggleTone = () => {
		const session = optionsSession.current
		if (session === null) return
		const nextTone = session.get("tone") === "dark" ? "light" : "dark"
		const def = getThemeDefinition(session.get("theme"))
		if (def) setActiveTheme(def, nextTone)
		setTheme({ id: session.get("theme"), tone: nextTone })
		rememberAppearance(session.set("tone", nextTone))
		notify.info(`tone: ${nextTone}`)
	}

	const filterHasNoMatches = filterInput.length > 0 && displayedFiles.length === 0

	// #145 selection restoration. Runs whenever the displayed file list
	// changes (re-walk batches, filter changes). If the user has a path
	// armed (set by toggleAll) and it now appears in the displayed subset,
	// restore selection to that index and disarm. If the path is not
	// present, keep the ref armed — toggling back later (or future stream
	// batches in the same toggle) will find it.
	useEffect(() => {
		const target = takePendingRestoreTarget(displayedFiles)
		if (target === null) return
		const snapshot = navigator.selectPath(target)
		if (snapshot.selectedFile?.absolutePath !== target) return
		clearPendingSelection()
	}, [displayedFiles, liveSnapshot.files])

	// A rename made with `R`, or a move to the trash with `D`, is done once the list no longer has its
	// old path; from then on, a change at that path is an outside one.
	useEffect(() => {
		const source = ownMoveSourceRef.current
		if (source !== null && !liveSnapshot.files.some((file) => file.absolutePath === source))
			ownMoveSourceRef.current = null
	}, [liveSnapshot.files])

	// A file the reader kept after it left the list is back (a save that renamed the old file away,
	// or a file put back): look at it again.
	useEffect(() => {
		const held = heldReaderRef.current
		if (held !== null && liveSnapshot.files.some((file) => file.absolutePath === held))
			checkReaderFileOnDisk(held)
	}, [liveSnapshot.files])

	useEffect(() => {
		if (liveSnapshot.scanning || initialIndexRef.current === 0) return
		navigator.selectIndex(initialIndexRef.current)
		initialIndexRef.current = 0
	}, [liveSnapshot.scanning])

	// Track the path whose content is currently rendered. Updated lazily via
	// a debounce: rapid j/k presses don't trigger a load+<markdown>-reflow
	// per keystroke. The reflow is the synchronous, main-thread-blocking
	// step inside opentui's host commit — useDeferredValue can't yield once
	// the host begins it. A real debounce gates the load itself.
	useEffect(() => {
		const target = heldReader ?? selected?.absolutePath ?? null
		if (target === renderedPath) return
		const timer = setTimeout(() => {
			const epoch = advanceReaderEpoch()
			clearReaderFileChange()
			activeReaderPathRef.current = target
			setRenderedPath(target)
			if (target) requestReaderRead(target, epoch)
			else {
				setReaderRequest(null)
				setLoaded(null)
			}
		}, renderedPathDebounceMs)
		return () => clearTimeout(timer)
	}, [heldReader, selected?.absolutePath, renderedPath, renderedPathDebounceMs])

	useEffect(() => {
		if (!readerRequest) return
		let cancelled = false
		const { path, epoch } = readerRequest
		const checkAtRead = diskCheckRef.current
		readFileRef.current(path).then(
			(text) => {
				if (
					!cancelled &&
					epoch === readerEpochRef.current &&
					path === activeReaderPathRef.current
				) {
					showLoadedText(path, text, epoch, checkAtRead)
				}
			},
			(err: unknown) => {
				if (
					!cancelled &&
					epoch === readerEpochRef.current &&
					path === activeReaderPathRef.current
				) {
					setLoaded(null)
					setError(
						isMissingFileError(err)
							? `${relative(root, path)} was deleted or moved`
							: `Cannot read ${path}: ${String(err)}`,
					)
				}
			},
		)
		return () => {
			cancelled = true
		}
	}, [readerRequest])

	const applyPromptInput = (next: string): void => {
		promptInputRef.current = next
		setPromptInput(next)
		const mode: ResolveNameMode = promptPurposeRef.current
		const resolved = resolveMarkdownBasename(next, mode)
		const target = actionTargetRef.current
		let destExists = false
		let matchRelative = resolved.ok ? resolved.basename : ""
		if (resolved.ok && mode === "new-file") {
			destExists = siblingExistsExact(root, resolved.basename)
		} else if (resolved.ok && mode === "rename" && target !== null) {
			matchRelative = destinationRelativePath(target.parentRelative, resolved.basename)
			destExists = siblingExistsExact(target.parentDir, resolved.basename, target.basename)
		}
		setPromptStatus(promptLiveStatus(next, mode, filterInputRef.current, matchRelative, destExists))
	}

	const closePrompt = (restoreFocus: boolean): void => {
		promptSubmittingRef.current = false
		setPromptSubmitting(false)
		promptInputRef.current = ""
		setPromptInput("")
		setPromptStatus(null)
		setPromptContext(undefined)
		actionTargetRef.current = null
		promptPurposeRef.current = "new-file"
		setPromptPurpose("new-file")
		closeFloatingOverlay()
		if (restoreFocus) {
			promptTaskGenRef.current += 1
			const prev = promptFocusBeforeRef.current
			focusRef.current = prev
			setFocus(prev)
		}
	}

	const editCurrent = (): void => {
		const file = navigator.getSnapshot().selectedFile
		if (!file) return
		const resolution = resolveEditor(process.env, findExecutable)
		if (!resolution.ok) {
			notify.error(unresolvedEditorNotice(resolution))
			return
		}
		// `E` edits the selected file, so a reader that kept a file which left the list follows it.
		if (heldReaderRef.current !== null) holdReader(null)
		const { editor } = resolution
		// Fire-and-forget: useKeyboard's run() is synchronous, but the
		// editor session is naturally async. We always re-enter the
		// renderer in the finally block so a thrown error never leaves
		// the user staring at a dead terminal.
		void (async () => {
			if (!mountedRef.current) return
			// A suspended renderer that can't resume leaves no usable UI, so exit instead.
			const resumeOrExit = async () => {
				try {
					await renderer.resume()
				} catch (err) {
					process.stderr.write(`house: could not restore the terminal: ${String(err)}\n`)
					exitAfterTeardown(renderer, 1)
				}
			}
			// suspend() throws before touching the terminal while another transition is
			// pending. Its promise rejects only once the session has failed, after it has
			// halted the renderer, so resuming then usually fails too and House exits.
			let suspended: Promise<void>
			try {
				suspended = renderer.suspend()
			} catch {
				notify.error("editor unavailable right now, try again")
				return
			}
			try {
				await suspended
			} catch (err) {
				await resumeOrExit()
				notify.error(`could not open the editor: ${String(err)}`)
				return
			}
			let result
			try {
				result = await launchEditor({ editor, filePath: file.absolutePath })
			} finally {
				if (mountedRef.current) await resumeOrExit()
			}
			if (mountedRef.current && result.ok) notify.success(editorClosedNotice(editor))
			// Only reload the in-memory cache when the edited file is the
			// one currently displayed. Editing a sidebar-selected file that
			// the reader hasn't caught up to (debounce in flight) is fine —
			// the regular load path picks up the new mtime when renderedPath
			// advances.
			if (!mountedRef.current) return
			if (file.absolutePath === activeReaderPathRef.current) {
				// The user asked for this edit, so the reader shows the result straight away.
				const reload = await reloadReader(file.absolutePath)
				if (reload !== null && reload.outcome === "failed") {
					if (isMissingFileError(reload.error))
						setReaderFileChange({ path: file.absolutePath, kind: "missing" })
					else notify.error(`reload failed: ${String(reload.error)}`)
				}
			}
			if (!result.ok) notify.error(editorFailedNotice(editor, result))
		})()
	}

	const beginPrompt = (
		purpose: PromptPurpose,
		initialValue: string,
		context: string | undefined,
	): void => {
		promptTaskGenRef.current += 1
		promptSubmittingRef.current = false
		setPromptSubmitting(false)
		promptPurposeRef.current = purpose
		setPromptPurpose(purpose)
		setPromptContext(context)
		promptInputRef.current = initialValue
		setPromptInput(initialValue)
		promptFocusBeforeRef.current = focusRef.current
		if (filterOpenRef.current) {
			filterOpenRef.current = false
			setFilterOpen(false)
		}
		dispatchFloatingOverlay({ type: "open-prompt" })
		applyPromptInput(initialValue)
	}

	const openNewFilePrompt = (): void => {
		const resolution = resolveEditor(process.env, findExecutable)
		if (!resolution.ok) {
			notify.error(unresolvedEditorNotice(resolution))
			return
		}
		actionTargetRef.current = null
		beginPrompt("new-file", "", undefined)
	}

	const openRenamePrompt = (): void => {
		const file = navigator.getSnapshot().selectedFile
		if (!file) return
		actionTargetRef.current = captureActionTarget(file)
		beginPrompt("rename", file.basename, file.relativePath)
	}

	const waitForMembership = async (opts: {
		readonly dest: string
		readonly task: number
		readonly isArmed: () => boolean
		readonly disarm: () => void
		readonly onReady: (() => void) | null
		readonly timeoutNotice: string
	}): Promise<void> => {
		const stillWaiting = (): boolean =>
			opts.task === promptTaskGenRef.current && mountedRef.current && opts.isArmed()
		await navigator.refresh()
		const deadline = Date.now() + newFileMembershipTimeoutMs
		while (Date.now() < deadline) {
			if (!stillWaiting()) return
			const snap = navigator.getSnapshot()
			if (snap.files.some((file) => file.absolutePath === opts.dest)) {
				const selectedSnapshot = navigator.selectPath(opts.dest)
				if (!stillWaiting()) return
				if (selectedSnapshot.selectedFile?.absolutePath === opts.dest) {
					pendingSelectionPathRef.current = null
					opts.disarm()
					opts.onReady?.()
					return
				}
			}
			await sleep(NEW_FILE_MEMBERSHIP_POLL_MS)
		}
		if (!stillWaiting()) return
		pendingSelectionPathRef.current = null
		opts.disarm()
		notify.error(opts.timeoutNotice)
	}

	const submitNewFile = (): void => {
		if (promptSubmittingRef.current) return
		const raw = promptInputRef.current
		const resolved = resolveMarkdownBasename(raw, "new-file")
		if (!resolved.ok) {
			setPromptStatus({ kind: "error", lines: [resolved.error] })
			return
		}
		promptSubmittingRef.current = true
		setPromptSubmitting(true)
		const dest = join(root, resolved.basename)
		const task = promptTaskGenRef.current
		void (async () => {
			const created = await createEmptyFile(dest)
			if (!mountedRef.current) return
			const promptClosedWhileCreating = task !== promptTaskGenRef.current
			if (promptClosedWhileCreating) {
				if (created.ok) notify.success(`created ${resolved.basename}`)
				else if (created.reason === "already-exists")
					notify.error(`${resolved.basename} already exists`)
				else notify.error(`create failed: ${created.message}`)
				return
			}
			if (!created.ok) {
				promptSubmittingRef.current = false
				setPromptSubmitting(false)
				setPromptStatus({
					kind: "error",
					lines: [
						created.reason === "already-exists"
							? "already exists"
							: `create failed: ${created.message}`,
					],
				})
				return
			}
			closePrompt(false)
			notify.success(`created ${resolved.basename}`)
			const query = filterInputRef.current
			if (query.length > 0 && !queryWouldShowRelativePath(query, resolved.basename)) {
				filterInputRef.current = resolved.basename
				setFilterInput(resolved.basename)
				navigator.flushSearch(resolved.basename)
			}
			pendingSelectionPathRef.current = dest
			newFileEditPathRef.current = dest
			await waitForMembership({
				dest,
				task,
				isArmed: () => newFileEditPathRef.current === dest,
				disarm: () => {
					if (newFileEditPathRef.current === dest) newFileEditPathRef.current = null
				},
				onReady: () => editCurrent(),
				timeoutNotice: `created ${resolved.basename}, but it isn't in the file list`,
			})
		})()
	}

	const submitRename = (): void => {
		if (promptSubmittingRef.current) return
		const target = actionTargetRef.current
		if (!target) return
		const raw = promptInputRef.current
		const resolved = resolveMarkdownBasename(raw, "rename")
		if (!resolved.ok) {
			setPromptStatus({ kind: "error", lines: [resolved.error] })
			return
		}
		if (resolved.basename === target.basename) {
			closePrompt(true)
			return
		}
		promptSubmittingRef.current = true
		setPromptSubmitting(true)
		const dest = join(target.parentDir, resolved.basename)
		const destRelative = destinationRelativePath(target.parentRelative, resolved.basename)
		const task = promptTaskGenRef.current
		const sourcePath = target.absolutePath
		void (async () => {
			ownMoveSourceRef.current = sourcePath
			let moved = false
			try {
				const renamed = await renameFile({
					discoveryRoot: root,
					sourcePath,
					parentDir: target.parentDir,
					newBasename: resolved.basename,
				})
				moved = renamed.ok && !renamed.noop
				if (!mountedRef.current) return
				if (renamed.ok && !renamed.noop) {
					retargetPreviewIfNeeded(serverRef.current, sourcePath, dest)
					if (pendingPreviewPathRef.current === sourcePath) pendingPreviewPathRef.current = dest
				}
				const promptClosedWhileRenaming = task !== promptTaskGenRef.current
				if (promptClosedWhileRenaming) {
					if (renamed.ok) {
						if (!renamed.noop) notify.success(`renamed to ${resolved.basename}`)
					} else if (renamed.reason === "already-exists") {
						notify.error(`${resolved.basename} already exists`)
					} else notify.error(renamed.message)
					return
				}
				if (!renamed.ok) {
					promptSubmittingRef.current = false
					setPromptSubmitting(false)
					setPromptStatus({
						kind: "error",
						lines: [renamed.reason === "already-exists" ? "already exists" : renamed.message],
					})
					return
				}
				closePrompt(false)
				notify.success(`renamed to ${resolved.basename}`)
				const query = filterInputRef.current
				if (query.length > 0 && !queryWouldShowRelativePath(query, destRelative)) {
					filterInputRef.current = resolved.basename
					setFilterInput(resolved.basename)
					navigator.flushSearch(resolved.basename)
				}
				pendingSelectionPathRef.current = dest
				await waitForMembership({
					dest,
					task,
					isArmed: () => pendingSelectionPathRef.current === dest,
					disarm: () => {
						if (pendingSelectionPathRef.current === dest) pendingSelectionPathRef.current = null
					},
					onReady: null,
					timeoutNotice: `renamed to ${resolved.basename}, but it isn't in the file list`,
				})
			} finally {
				// Nothing moved, so the old path will not leave the list: drop the mark now. A moved
				// file's mark goes once the list drops the old path (see the effect on the files).
				if (!moved && ownMoveSourceRef.current === sourcePath) ownMoveSourceRef.current = null
			}
		})()
	}

	const submitPrompt = (): void => {
		if (promptPurposeRef.current === "rename") submitRename()
		else submitNewFile()
	}

	/** `D`: ask before moving a file to the trash. The Sidebar's selection, or the Reader File. */
	const openTrashConfirm = (): void => {
		const path =
			focusRef.current === "reader"
				? activeReaderPathRef.current
				: (navigator.getSnapshot().selectedFile?.absolutePath ?? null)
		if (path === null || trashPendingRef.current) return
		dispatchFloatingOverlay({
			type: "open-confirm-trash",
			target: { absolutePath: path, relativePath: relative(root, path) },
		})
		trashConfirmFreshRef.current = true
		setTimeout(() => {
			trashConfirmFreshRef.current = false
		}, 0)
	}

	const cancelTrashConfirm = (): void => {
		if (trashConfirmTimerRef.current !== null) clearTimeout(trashConfirmTimerRef.current)
		trashConfirmTimerRef.current = null
		closeFloatingOverlay()
	}

	const trashConfirmed = async (target: TrashTarget): Promise<void> => {
		const path = target.absolutePath
		const before = navigator.getSnapshot()
		const listedBefore = before.filteredFiles.map((file) => file.absolutePath)
		trashSelectionRef.current = before.selectedFile?.absolutePath === path ? path : null
		ownMoveSourceRef.current = path
		trashPendingRef.current = true
		let result
		try {
			result = await trashFile(path)
		} finally {
			trashPendingRef.current = false
		}
		if (!mountedRef.current) return
		if (!result.ok) {
			trashSelectionRef.current = null
			if (ownMoveSourceRef.current === path) ownMoveSourceRef.current = null
			notify.error(trashFailedNotice(target.relativePath, result))
			return
		}
		// Select the next file, or the previous one if it was last, before the list drops this one.
		// If the list already dropped it, the navigator selected its first file instead.
		const now = navigator.getSnapshot()
		const listed = now.filteredFiles.map((file) => file.absolutePath)
		const stillListed = listed.includes(path)
		const order = stillListed ? listed : listedBefore
		const index = order.indexOf(path)
		const neighbour =
			index === -1
				? undefined
				: [...order.slice(index + 1), ...order.slice(0, index).reverse()].find((other) =>
						listed.includes(other),
					)
		if (
			trashSelectionRef.current === path &&
			neighbour !== undefined &&
			(!stillListed || now.selectedFile?.absolutePath === path)
		)
			navigator.selectPath(neighbour)
		trashSelectionRef.current = null
		if (heldReaderRef.current === path) holdReader(null)
		if (activeReaderPathRef.current === path) clearReaderFileChange()
		notify.success(`moved ${target.relativePath} to the trash`)
		await navigator.refresh()
		// A Reader File that had already left the list never leaves it again to clear the mark.
		if (
			ownMoveSourceRef.current === path &&
			!navigator.getSnapshot().files.some((file) => file.absolutePath === path)
		)
			ownMoveSourceRef.current = null
	}

	// One BrowserCtx per render, reused by the keyboard handler and the
	// footer's `when`-evaluation. Keeping a single object eliminates the
	// drift risk between the two consumers as BrowserCtx grows.
	//
	// `files` in ctx refers to the *displayed* list (post-filter) so that
	// keymap when-clauses like `haveFiles` and selection-index actions
	// operate on what the user actually sees.
	const ctx: BrowserCtx = {
		singleFile: singleFile !== null,
		files: displayedFiles,
		hasSelected: selected != null,
		hasReaderFile: renderedPath !== null,
		focus,
		sidebarShown: shown,
		filterOpen,
		restoreFilterOnSidebarFocus: restoreFilterOnSidebarFocusRef.current,
		filterQuery: filterInput,
		paletteOpen,
		wrapEnabled,
		setFocus,
		openSelectedFile,
		// Wrapped so any keymap-driven selection move (j/k/g/G/[/], reader
		// prev/next) clears the pending-restore ref from #145. Internal
		// callers that should NOT clear pending (filter-modal movement and
		// restoration) deliberately call the controller directly.
		moveSelectionBy: (delta) => {
			clearPendingSelection()
			trashSelectionRef.current = null
			newFileEditPathRef.current = null
			navigator.moveBy(delta)
		},
		selectFirst: () => {
			clearPendingSelection()
			trashSelectionRef.current = null
			newFileEditPathRef.current = null
			navigator.selectFirst()
		},
		selectLast: () => {
			clearPendingSelection()
			trashSelectionRef.current = null
			newFileEditPathRef.current = null
			navigator.selectLast()
		},
		toggleShown: () => {
			// Two layout shapes, two behaviors:
			//   wide  → flip the sticky `shown` preference. Per DESIGN.md §7.1
			//           s-behavior table: also nudge focus so the visibility
			//           rule (`visible = shown || focus==="sidebar"`) reflects
			//           the user's intent instead of forcing the sidebar back
			//           on via focus.
			//   narrow → swap which screen is up (focus is the source of truth
			//           for render). Sync `shown` to the new screen so a later
			//           resize to wide opens with the right pane visible.
			if (!canFitInline(width)) {
				const next = focus === "sidebar" ? "reader" : "sidebar"
				setFocus(next)
				setShown(next === "sidebar")
				return
			}
			if (shown) {
				setShown(false)
				if (focus === "sidebar") setFocus("reader")
			} else {
				setShown(true)
				if (focus === "reader") setFocus("sidebar")
			}
		},
		openFilter: () => {
			closeFloatingOverlay()
			// Focus the sidebar so the filter input has a home. In wide,
			// §7.1's visibility rule (`shown || focus === "sidebar"`) brings
			// the inline sidebar back on screen if it was hidden. In narrow,
			// focusing the sidebar swaps to the sidebar screen. Either way
			// no need to mutate `shown`.
			focusRef.current = "sidebar"
			if (focus !== "sidebar") setFocus("sidebar")
			restoreFilterOnSidebarFocusRef.current = true
			filterOpenRef.current = true
			setFilterOpen(true)
		},
		clearAndOpenFilter: () => {
			closeFloatingOverlay()
			// Reset both the ref and the state so the freshly-opened modal
			// shows an empty input and selection lands on the first file in
			// the (now unfiltered) list.
			filterInputRef.current = ""
			setFilterInput("")
			navigator.flushSearch("")
			navigator.selectFirst()
			focusRef.current = "sidebar"
			if (focus !== "sidebar") setFocus("sidebar")
			restoreFilterOnSidebarFocusRef.current = true
			filterOpenRef.current = true
			setFilterOpen(true)
		},
		openPalette: () => {
			// Reset query/index so each open starts fresh (no stale state from
			// the previous session).
			paletteQueryRef.current = ""
			setPaletteQuery("")
			paletteIndexRef.current = 0
			setPaletteIndex(0)
			dispatchFloatingOverlay({ type: "open-command-palette" })
		},
		toggleWrap,
		cycleAlign,
		cycleTheme,
		toggleTone,
		cycleOrder,
		hasScanWarning: discoveryWarningStatus !== null,
		showScanWarning: () => {
			if (discoveryWarningStatus === null) return
			dispatchFloatingOverlay({ type: "open-status-popover", content: discoveryWarningStatus })
		},
		toggleAll: () => {
			// Snapshot the currently displayed selection unless a snapshot is
			// already armed (a prior toggle's selection survived the re-walk
			// and is still waiting to come back). The armed path is the one
			// the user originally chose; preserving it across a toggle-off /
			// toggle-on round-trip is the headline ergonomic of #145.
			// User-driven nav (j/k/g/G via the wrapped actions above)
			// clears pending, so a follow-up toggle starts a fresh snapshot.
			const current = navigator.getSnapshot().selectedFile
			if (pendingSelectionPathRef.current === null && current) {
				pendingSelectionPathRef.current = current.absolutePath
				pendingSelectionMissingRef.current = false
			}
			onToggleAll?.()
		},
		serveCurrent: () => {
			const file = navigator.getSnapshot().selectedFile
			if (!file) return
			const handle = serverRef.current
			if (!handle) {
				const serverAlreadyLoading = pendingPreviewPathRef.current !== null
				pendingPreviewPathRef.current = file.absolutePath
				previewRootRef.current = root
				if (serverAlreadyLoading) return
				void loadPreviewServer()
					.then((startServer) => {
						const path = pendingPreviewPathRef.current
						if (!mountedRef.current || path === null) return
						const started = startServer({ path, root: previewRootRef.current ?? root })
						serverRef.current = started
						openInBrowser(started.url)
						notify.success(`serving at ${started.url}`)
					})
					.catch((err: unknown) => {
						if (mountedRef.current) notify.error(`serve failed: ${String(err)}`)
					})
					.finally(() => {
						pendingPreviewPathRef.current = null
					})
				return
			}
			if (handle.currentTarget() !== file.absolutePath || previewRootRef.current !== root) {
				handle.setTarget(file.absolutePath, root)
				previewRootRef.current = root
			}
			// Always re-open: if the user closed the tab, retargeting alone
			// would leave them with nothing visible. An open tab follows the
			// retarget over live reload; re-opening may add a second tab.
			openInBrowser(handle.url)
			notify.success(`serving ${file.relativePath} at ${handle.url}`)
		},
		quit: () => {
			if (onQuit) {
				onQuit()
				return
			}
			exitAfterTeardown(renderer, 0)
		},
		editCurrent,
		reloadReaderFile,
		openNewFilePrompt,
		openRenamePrompt,
		openTrashConfirm,
		copyCurrentContents: () => {
			const file = navigator.getSnapshot().selectedFile
			if (!file) return
			void (async () => {
				let text: string
				try {
					text = await readFile(file.absolutePath)
				} catch {
					notify.error(`copy failed: cannot read ${file.relativePath}`)
					return
				}
				await copyAndNotify(text, file.relativePath)
			})()
		},
	}

	const closePalette = (): void => {
		paletteQueryRef.current = ""
		paletteIndexRef.current = 0
		closeFloatingOverlay()
		setPaletteQuery("")
		setPaletteIndex(0)
	}

	/**
	 * Every key for the command palette, from its dialog or, before the dialog listens, from
	 * `useKeyboard`. `preventDefault` keeps a key from the query input; until the input has focus,
	 * typing and Backspace edit the query here.
	 */
	const handlePaletteKey = (key: KeyEvent): void => {
		const setPaletteIndexSync = (next: number) => {
			paletteIndexRef.current = next
			setPaletteIndex(next)
		}
		const filtered = orderCommandsForPalette(
			filterCommands(buildCommands(ctx), paletteQueryRef.current),
		)
		if (key.name === "escape") {
			key.preventDefault()
			closePalette()
			return
		}
		if (key.name === "return") {
			key.preventDefault()
			const picked = filtered[clampSelectedIndex(paletteIndexRef.current, filtered)]
			closePalette()
			picked?.run()
			return
		}
		if (key.name === "up") {
			key.preventDefault()
			setPaletteIndexSync(Math.max(0, paletteIndexRef.current - 1))
			return
		}
		if (key.name === "down") {
			key.preventDefault()
			setPaletteIndexSync(Math.min(Math.max(0, filtered.length - 1), paletteIndexRef.current + 1))
			return
		}
		// ctrl+p again closes.
		if (key.ctrl && !key.meta && key.name === "p") {
			key.preventDefault()
			closePalette()
			return
		}
		if (!paletteInputReadyRef.current) {
			key.preventDefault()
			if (key.name === "backspace" || key.name === "delete") {
				if (paletteQueryRef.current.length === 0) return
				paletteQueryRef.current = paletteQueryRef.current.slice(0, -1)
				setPaletteQuery(paletteQueryRef.current)
				setPaletteIndexSync(0)
				return
			}
			if (key.ctrl || key.meta) return
			const char = printableFromKey(key)
			if (char !== null) {
				paletteQueryRef.current = paletteQueryRef.current + char
				setPaletteQuery(paletteQueryRef.current)
				setPaletteIndexSync(0)
			}
		}
	}

	/**
	 * Every key for the name prompt (New file / Rename — dual purpose on one overlay kind; purpose
	 * lives in promptPurposeRef; pure helpers in prompts/helpers.ts. See ADR 0003), from its dialog
	 * or, before the dialog listens, from `useKeyboard`. Typing and caret motion live on the focused
	 * <input>; this keeps the prompt's own keys and holds back the rest.
	 */
	const handlePromptKey = (key: KeyEvent): void => {
		// Esc still closes while a create or rename runs; its result then comes as a Notice.
		if (key.name === "escape") {
			key.preventDefault()
			closePrompt(true)
			return
		}
		if (promptSubmittingRef.current) {
			key.preventDefault()
			return
		}
		if (key.name === "return") {
			key.preventDefault()
			submitPrompt()
			return
		}
		if (key.name === "up" || key.name === "down") {
			key.preventDefault()
			return
		}
		if (key.ctrl && !key.meta && key.name === "p") {
			key.preventDefault()
			return
		}
		if (!promptInputReadyRef.current) {
			key.preventDefault()
			if (key.name === "backspace" || key.name === "delete") {
				if (promptInputRef.current.length === 0) return
				applyPromptInput(dropLastCodePoint(promptInputRef.current))
				return
			}
			if (key.ctrl || key.meta) return
			const char = printableFromKey(key)
			if (char !== null) applyPromptInput(promptInputRef.current + char)
		}
	}

	// Pasted text never confirms: with bracketed paste it arrives here, not as keys.
	usePaste(() => {
		if (floatingOverlayRef.current.kind === "confirm-trash") cancelTrashConfirm()
	})

	/** Every key, as `useKeyboard` gets it: the key table, and the branches for the open overlay. */
	const handleKey = (key: KeyEvent): void => {
		// Trash confirmation: only y or Y confirms; every other key cancels and changes nothing.
		// A terminal without bracketed paste sends pasted text as keys, all in one read, so a `y`
		// confirms only if it came in a later read than the `D` and no key follows it in its own.
		const overlay = floatingOverlayRef.current
		// The warning at the start closes with Enter or Escape; every other key waits for it.
		if (overlay.kind === "launch-warning") {
			key.preventDefault()
			if (key.name === "return" || key.name === "escape") closeFloatingOverlay()
			return
		}
		if (overlay.kind === "confirm-trash") {
			key.preventDefault()
			if (
				trashConfirmFreshRef.current ||
				trashConfirmTimerRef.current !== null ||
				key.name !== "y" ||
				key.ctrl ||
				key.meta
			) {
				cancelTrashConfirm()
				return
			}
			trashConfirmTimerRef.current = setTimeout(() => {
				trashConfirmTimerRef.current = null
				if (floatingOverlayRef.current !== overlay) return
				closeFloatingOverlay()
				void trashConfirmed(overlay.target)
			}, 0)
			return
		}

		// The palette and the name prompt are tui-kit dialogs, which take every key but ctrl+c once
		// they are on screen. A key typed in the same read as the one that opened them can come here
		// first; it goes to the dialog's own handler, and never to a shortcut or the pane behind.
		// OpenTUI commits the opening key before it delivers the next one, so the dialog's input can
		// already have focus: that key is then the input's to type. ctrl+c lands here too, and does
		// nothing: it doesn't quit while one is open.
		if (floatingOverlayRef.current.kind === "command-palette") {
			handlePaletteKey(key)
			if (!paletteInputReadyRef.current || (key.ctrl && key.name === "c")) key.preventDefault()
			return
		}
		if (floatingOverlayRef.current.kind === "prompt") {
			handlePromptKey(key)
			if (!promptInputReadyRef.current || (key.ctrl && key.name === "c")) key.preventDefault()
			return
		}

		// The scan warning's details take only Esc; every other key keeps its usual
		// meaning, so reading them never blocks navigation.
		if (floatingOverlayRef.current.kind === "status-popover" && key.name === "escape") {
			key.preventDefault()
			closeFloatingOverlay()
			return
		}

		// Filter modal: overlay chords stay here (Esc / Return / Tab / ctrl+p /
		// ctrl+\ / empty-backspace / Up/Down). Typing and caret motion go to
		// the focused OpenTUI <input> in PromptRow. Ctrl+U/D are still not
		// overloaded (reserved for sidebar/reader page). This sits outside
		// the data-driven keymap — see DESIGN.md §12.
		if (filterOpenRef.current && focusRef.current === "sidebar") {
			// One close path used by both Esc and Return. `commit=true` is
			// the Return semantic (open the match in the reader); false is
			// Esc (stop typing, keep the applied filter, stay in sidebar).
			const closeFilter = (commit: boolean) => {
				const snapshot = navigator.flushSearch(filterInputRef.current)
				const picked = snapshot.selectedFile
				const effectiveCommit = commit && picked !== null
				restoreFilterOnSidebarFocusRef.current = false
				filterOpenRef.current = false
				setFilterOpen(false)
				// Where focus lands after the filter closes:
				//   commit (Return on a real pick) → reader. The user asked
				//     to open the match; show them what they picked.
				//   otherwise → sidebar if it's up so j/k keeps walking the
				//     filtered list; reader if the sidebar was hidden.
				if (effectiveCommit) {
					openSelectedFile()
				} else {
					const nextFocus = shown ? "sidebar" : "reader"
					focusRef.current = nextFocus
					setFocus(nextFocus)
				}
			}
			if (key.name === "escape") {
				key.preventDefault()
				closeFilter(false)
				return
			}
			if (key.name === "return") {
				key.preventDefault()
				closeFilter(true)
				return
			}
			if (key.name === "tab" || (key.ctrl && key.name === "i" && !key.shift && !key.meta)) {
				key.preventDefault()
				focusReader()
				return
			}
			if (key.ctrl && !key.meta && key.name === "p") {
				key.preventDefault()
				ctx.openPalette()
				return
			}
			if (key.ctrl && key.name === "\\") {
				key.preventDefault()
				// Same action as the `filter.clearOrOpen` binding fires from
				// outside the modal: clear the query, reset selection. The
				// keymap doesn't see keys in filter mode, so this branch is
				// the in-modal half of that single chord.
				filterInputRef.current = ""
				setFilterInput("")
				navigator.flushSearch("")
				navigator.selectFirst()
				return
			}
			if (
				(key.name === "backspace" || key.name === "delete") &&
				filterInputRef.current.length === 0
			) {
				key.preventDefault()
				// Backspace on empty input closes the modal — the leading `/`
				// chevron is the last thing left to "delete."
				closeFilter(false)
				return
			}
			if (key.name === "up") {
				key.preventDefault()
				navigator.moveBy(-1)
				return
			}
			if (key.name === "down") {
				key.preventDefault()
				navigator.moveBy(1)
				return
			}
			if (key.ctrl && (key.name === "u" || key.name === "d")) {
				key.preventDefault()
				return
			}
			if (!filterInputReadyRef.current) {
				if (key.name === "backspace" || key.name === "delete") {
					if (filterInputRef.current.length === 0) {
						key.preventDefault()
						closeFilter(false)
						return
					}
					filterInputRef.current = filterInputRef.current.slice(0, -1)
					setFilterInput(filterInputRef.current)
					navigator.selectIndex(0)
					return
				}
				if (key.ctrl || key.meta) return
				const char = printableFromKey(key)
				if (char !== null) {
					filterInputRef.current = filterInputRef.current + char
					setFilterInput(filterInputRef.current)
					navigator.selectIndex(0)
				}
			}
			return
		}
		dispatch(browserBindings, ctx, key)
	}
	useKeyboard((key) => handleKey(key))

	/**
	 * A dialog's `onKey`. The dialog keeps its keys until React takes it off screen, so a key in the
	 * same read after Enter ran a command (one that may open the name prompt or the trash
	 * confirmation) still comes here: it goes to `handleKey`, where `useKeyboard` would have sent it
	 * without the dialog, and never to the input of the dialog that is closing.
	 */
	const dialogKey =
		(kind: FloatingOverlay["kind"], handle: (key: KeyEvent) => void) =>
		(key: KeyEvent): void => {
			if (floatingOverlayRef.current.kind === kind) return handle(key)
			handleKey(key)
			key.preventDefault()
		}

	// Sidebar width is a pure function of viewport (DESIGN.md §7.1). Until
	// persistent config (#13) lands, `preferred` is derived from viewport,
	// matching the pre-#22 inline math.
	const sidebarWidth = resolveSidebarWidth(width, defaultPreferredWidth(width))
	const sidebarActive = focus === "sidebar"
	const readerActive = focus === "reader"
	// Wide vs narrow drives the entire layout shape.
	//   wide   → inline two-pane (today). visible = shown || focus==="sidebar".
	//   narrow → single-pane stack: whichever pane has focus fills the area.
	//            `shown` is silently ignored for render in narrow; `focus`
	//            is the single source of truth.
	// See DESIGN.md §7.1.
	const isNarrow = !canFitInline(width)
	const sidebarInline = isNarrow ? sidebarActive : shown || sidebarActive
	const readerVisible = singleFile !== null || !isNarrow || readerActive
	// Front matter and the markdown body both take this style, so they form one column.
	const readerColumnStyle = {
		width: "100%",
		maxWidth: wrapEnabled ? wrapWidth : "100%",
		alignSelf: readerAlign === "center" ? "center" : "flex-start",
	} as const
	// Currently-selected file shown in the Header (which replaced the
	// per-pane border title that used to carry this information).
	const currentFile =
		heldReader !== null ? relative(root, heldReader) : (selected?.relativePath ?? null)
	const content = loaded?.path === renderedPath ? loaded.content : ""
	const parsedContent = useMemo(() => parseFrontmatter(content), [content])
	const readerEmptyStateTitle = filterHasNoMatches
		? `No files match: ${filterInput}`
		: `${BRAND} ${BRAND_NAME}`
	const readerEmptyStateVisible =
		error == null &&
		renderedPath == null &&
		!liveSnapshot.scanning &&
		(selected === null || liveSnapshot.files.length === 0)

	useEffect(() => {
		if (disableReaderEmptyStateRotation) return
		if (readerEmptyStateVisible) {
			if (!readerEmptyStateVisibleRef.current) {
				readerEmptyStateVisibleRef.current = true
				setReaderEmptyStateTipRotation(nextReaderEmptyStateTipRotation++)
			}
			return
		}
		readerEmptyStateVisibleRef.current = false
	}, [disableReaderEmptyStateRotation, readerEmptyStateVisible])

	// Discovery is active while it scans or while a caller reports progress. A failure has ended
	// it, and a skipped-directory warning outlives the scan, so neither keeps it active.
	const discoveryActive =
		!discoveryFailed &&
		(liveSnapshot.scanning ||
			(discoveryStatus !== null &&
				discoveryStatus.length > 0 &&
				!isPartialDiscoveryWarning(discoveryStatus)))

	const footerProps = {
		bindings: browserBindings,
		ctx,
		width,
		// `?` and `q` are typed characters wherever text is entered.
		showHints: !floatingModalOpen && !(filterOpen && focus === "sidebar"),
		notice,
		discoveryStatus: effectiveDiscoveryStatus,
		discoveryFailed,
		discoveryWarning: discoveryWarningStatus !== null,
		...(discoverySpinnerIntervalMs === undefined ? {} : { discoverySpinnerIntervalMs }),
		...(discoverySpinnerInitialFrameIndex === undefined
			? {}
			: { discoverySpinnerInitialFrameIndex }),
		...(discoverySpinnerRegisterTick === undefined ? {} : { discoverySpinnerRegisterTick }),
	} satisfies FooterProps<BrowserCtx>
	const readerEmptyStateTips = useMemo(() => buildReaderEmptyStateTips(browserBindings, ctx), [ctx])
	const readerEmptyStateTip = useMemo(
		() => pickTipByRotation(readerEmptyStateTips, readerEmptyStateTipRotation),
		[readerEmptyStateTipRotation, readerEmptyStateTips],
	)

	// Pane borders draw a connected frame: the sidebar's right edge is the divider, and its ends join
	// these lines (see DIVIDER_BORDER_CHARS in Sidebar.tsx).
	const readerBorderSides: BorderSides[] = ["top", "bottom"]
	const INACTIVE_PANE_OPACITY = 0.62
	const readerBackground = readerActive ? colors.background.base : colors.background.raised.base

	return (
		<box
			style={{
				width,
				height,
				flexDirection: "column",
				backgroundColor: colors.background.raised.base,
			}}
		>
			<Header width={width} currentFile={currentFile} rootLabel={rootLabel} />
			<box
				style={{
					flexDirection: "row",
					flexGrow: 1,
					flexShrink: 1,
					backgroundColor: colors.background.raised.base,
				}}
			>
				{singleFile === null && (
					<Sidebar
						root={root}
						initialSelectedPath={initialSelectedPath}
						policy={policy}
						watch={watch}
						order={browseOrder}
						debounceMs={filterDebounceMs}
						navigatorRef={navigatorRef}
						snapshot={liveSnapshot}
						filterInput={filterInput}
						filterOpen={filterOpen}
						onFilterInput={(next) => {
							filterInputRef.current = next
							setFilterInput(next)
							navigator.selectIndex(0)
						}}
						onFilterEditingReady={(ready) => {
							filterInputReadyRef.current = ready
						}}
						discoveryActive={discoveryActive}
						rootLabel={rootLabel}
						viewportHeight={height}
						paneWidth={isNarrow ? width : sidebarWidth}
						narrow={isNarrow}
						active={sidebarActive}
						visible={sidebarInline}
						onSelectionChange={handleSelectionChange}
						onSnapshot={(files) => {
							setNavigatorSnapshot((current) => ({ ...current, files, scanning: true }))
							setTimeout(() => {
								const handle = navigatorRef.current
								if (!handle) return
								const next = handle.getSnapshot()
								const target = takePendingRestoreTarget(next.filteredFiles)
								if (target !== null) {
									clearPendingSelection()
									setNavigatorSnapshot(handle.selectPath(target))
									return
								}
								setNavigatorSnapshot(next.error ? { ...next, scanning: false } : next)
							}, 0)
						}}
						onSelectedFileInvalidated={(file) => invalidateSelectedReader(file)}
						onDiagnostic={(diagnostic: Diagnostic) => {
							const skipped = isSkippedDirectory(diagnostic)
							setNavigatorSnapshot((current) => ({
								...current,
								scanning: skipped ? current.scanning : false,
								diagnostics: [...current.diagnostics, diagnostic],
								error: skipped ? current.error : diagnostic.error,
							}))
							setTimeout(() => {
								const next = navigatorRef.current?.getSnapshot()
								if (next) setNavigatorSnapshot(next)
							}, 0)
						}}
					/>
				)}
				{readerVisible && (
					<box
						style={{
							border: readerBorderSides,
							borderColor: colors.border.base,
							flexGrow: 1,
							flexShrink: 1,
							flexDirection: "column",
							// Dim by default (see sidebar note); inner body overrides when active.
							backgroundColor: colors.background.raised.base,
						}}
					>
						<box
							style={{
								flexGrow: 1,
								flexShrink: 1,
								flexDirection: "column",
								padding: 1,
								backgroundColor: readerBackground,
								opacity: readerActive ? 1 : INACTIVE_PANE_OPACITY,
							}}
						>
							{error ? (
								<text content={error} style={{ fg: colors.text.feedback.error.base }} />
							) : !renderedPath ? (
								// Reader empty state — no file selected. Brand mark centered as a
								// welcome anchor; reusable tips live here too.
								<box
									style={{
										flexGrow: 1,
										flexShrink: 1,
										alignItems: "center",
										justifyContent: "center",
										backgroundColor: readerBackground,
									}}
								>
									<box style={{ flexDirection: "column", gap: 1, alignItems: "center" }}>
										<text
											content={readerEmptyStateTitle}
											wrapMode="none"
											style={{ fg: colors.text.muted }}
										/>
										{readerEmptyStateTip && (
											<text
												key={readerEmptyStateTip.id}
												content={readerEmptyStateTip.text}
												wrapMode="none"
												style={{ fg: colors.text.muted }}
											/>
										)}
									</box>
								</box>
							) : (
								// The scrollbox doesn't scroll sideways, so text under the scrollbar is lost. Keep
								// the last column free for the scrollbar even while it is hidden: if the text
								// got narrower when the scrollbar appears, that alone could make it overflow.
								<scrollbox
									ref={readerScrollRef}
									verticalScrollbarOptions={{
										position: "absolute",
										trackOptions: {
											foregroundColor: colors.scrollbar.base,
											backgroundColor: readerBackground,
										},
									}}
									contentOptions={{ paddingRight: 1 }}
									style={{
										scrollY: true,
										scrollX: false,
										flexGrow: 1,
										flexShrink: 1,
										backgroundColor: readerBackground,
									}}
									// opentui's scrollbox consumes arrow keys at the focused-element
									// level *before* useKeyboard fires, so a modal that handles
									// arrow keys itself (palette nav) would still
									// see the reader scroll alongside its own action. Unfocus the
									// scrollbox while any blocking modal is up — useKeyboard's
									// modal branches own the keys in that state. Filter is not
									// listed because it force-focuses the sidebar (readerActive
									// is already false).
									focused={readerActive && !floatingModalOpen}
									// A click gives the scrollbox opentui's keyboard focus, so `focus` must follow,
									// or one `j` would scroll here and also select the next file in the sidebar.
									onMouseDown={focusReader}
								>
									{parsedContent.fields.length > 0 && (
										<box style={{ ...readerColumnStyle, flexDirection: "column", marginBottom: 1 }}>
											{parsedContent.fields.map((field) => (
												<box
													key={field.key}
													style={{ flexDirection: "row", gap: 1, flexWrap: "wrap" }}
												>
													<text
														content={`${field.key}:`}
														wrapMode="word"
														style={{ fg: colors.text.base }}
													/>
													<text
														content={field.value}
														wrapMode="word"
														style={{ fg: colors.text.muted }}
													/>
												</box>
											))}
										</box>
									)}
									<markdown
										ref={readerMarkdownRef}
										key={renderedPath ?? "empty"}
										content={parsedContent.body}
										syntaxStyle={syntaxStyle}
										fg={colors.markdown.text}
										bg={readerBackground}
										conceal
										style={readerColumnStyle}
									/>
								</scrollbox>
							)}
						</box>
					</box>
				)}
			</box>
			<Footer {...footerProps} />
			{paletteOpen && (
				<CommandPalette
					commands={orderCommandsForPalette(filterCommands(buildCommands(ctx), paletteQuery))}
					query={paletteQuery}
					selectedIndex={paletteIndex}
					viewportWidth={width}
					viewportHeight={height}
					onQueryChange={(next) => {
						paletteQueryRef.current = next
						setPaletteQuery(next)
						paletteIndexRef.current = 0
						setPaletteIndex(0)
					}}
					onInputReady={(ready) => {
						paletteInputReadyRef.current = ready
					}}
					onClose={closePalette}
					onKey={dialogKey("command-palette", handlePaletteKey)}
				/>
			)}
			{promptOpen && (
				<PromptModal
					title={promptPurpose === "rename" ? "Rename" : "New file"}
					query={promptInput}
					placeholder="File name"
					hints={
						promptPurpose === "rename" ? "enter rename  esc cancel" : "enter create  esc cancel"
					}
					status={promptStatus}
					{...(promptContext !== undefined ? { context: promptContext } : {})}
					viewportWidth={width}
					viewportHeight={height}
					onQueryChange={applyPromptInput}
					onInputReady={(ready) => {
						promptInputReadyRef.current = ready
					}}
					inputEnabled={!promptSubmitting}
					onClose={() => closePrompt(true)}
					onKey={dialogKey("prompt", handlePromptKey)}
				/>
			)}
			{trashConfirm && (
				<ConfirmModal
					title="Move to trash"
					context={trashConfirm.target.relativePath}
					message="This file will go to the trash."
					hints="y move to trash  any other key cancels"
					viewportWidth={width}
					viewportHeight={height}
				/>
			)}
			{launchWarningOpen && (
				<ConfirmModal
					title={launchWarningOpen.warning.title}
					context={launchWarningOpen.warning.context}
					message={launchWarningOpen.warning.message}
					hints="enter or esc close"
					viewportWidth={width}
					viewportHeight={height}
				/>
			)}
			{activeStatusPopover && <StatusPopoverPanel content={activeStatusPopover.content} />}
		</box>
	)
}
