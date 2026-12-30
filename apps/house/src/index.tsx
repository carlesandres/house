#!/usr/bin/env bun
/** house — entry point. Runs a command, such as `house serve`, or boots the browser TUI. */

import { constants } from "node:fs"
import { access, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, isAbsolute, relative, resolve } from "node:path"
import { getThemeDefinition } from "@carlesandres/tui-kit"
import { createCliRenderer } from "@opentui/core"
import { createRoot } from "@opentui/react"
import { RegistryProvider } from "@effect/atom-react"
import { Effect } from "effect"
import { useState } from "react"
import pkg from "../package.json" with { type: "json" }
import { Browser, type StartupFocus } from "./Browser.tsx"
import type { FileNavigatorOrder, ReaderAlign } from "./config/options.ts"
import { parseAndHandleFastExit } from "./cli/fast-exit.ts"
import { isProgramCommand, runCommand } from "./cli/run-command.ts"
import { missingTerminal, noTerminalMessage } from "./cli/terminal.ts"
import { formatConfigError, loadConfig } from "./config/load.ts"
import {
	type LaunchWarning,
	resolveOpenTarget,
	resolveSingleFile,
	unlistedFileWarning,
} from "./discovery/openTarget.ts"
import { buildDiscoveryPolicy } from "./discovery/policy.ts"
import { parseShowList, SHOW_CATEGORIES, type ShowCategory } from "./discovery/show.ts"
import { formatDiscoveryRootLabel } from "./discovery/rootLabel.ts"
import { setActiveTheme } from "./theme/colors.ts"
import { themeAtom, type ThemeState } from "./theme/atom.ts"
import { formatQuitNotice } from "./update/notice.ts"
import { currentUpdateInfo, startUpdateProbe } from "./update/runtime.ts"
import { useUpdateNotice } from "./update/useUpdateNotice.ts"

/**
 * DiscoverShell — owns the streaming walk for the Browser. Mounts Browser
 * immediately with `files=[]` and pushes entries as the stream emits.
 *
 * Batching: `Stream.groupedWithin(64, 60ms)` coalesces bursts so we don't
 * trigger one React render per file. Tuned by feel — small enough that
 * results still feel live on tiny trees, large enough to keep render
 * frequency sane on big ones. Revisit if profiling says otherwise.
 *
 * Cancellation: the walk runs on a forked fiber; unmount interrupts it.
 * `Quit` in Browser tears down the renderer and exits, which propagates
 * naturally — the cleanup effect still fires before process.exit completes.
 */
const pathIsDirectory = async (path: string): Promise<boolean> => {
	try {
		return (await stat(path)).isDirectory()
	} catch {
		return false
	}
}

const findGitRoot = async (cwd: string): Promise<string> => {
	const start = resolve(cwd)
	let current = start
	for (;;) {
		if (await pathIsDirectory(resolve(current, ".git"))) return current
		const parent = dirname(current)
		if (parent === current) return start
		current = parent
	}
}

export const resolveDiscoveryRoot = async ({
	folder,
	defaultRoot,
	cwd,
}: {
	/** The folder `house open <folder>` names, as typed, or null. */
	readonly folder: string | null
	readonly defaultRoot: "cwd" | "git"
	readonly cwd: string
}): Promise<string> => {
	if (folder !== null) return resolve(cwd, folder)
	if (defaultRoot === "git") return findGitRoot(cwd)
	return cwd
}

export const validateDiscoveryRoot = async (root: string): Promise<void> => {
	let stats: Awaited<ReturnType<typeof stat>>
	try {
		stats = await stat(root)
	} catch (err) {
		throw new Error(`cannot access discovery root ${root}: ${String(err)}`)
	}
	if (!stats.isDirectory()) {
		throw new Error(`discovery root must be a directory, got file ${root}`)
	}
	try {
		await access(root, constants.R_OK | constants.X_OK)
	} catch (err) {
		throw new Error(`cannot read discovery root ${root}: ${String(err)}`)
	}
}

const validateRootOrExit = async (root: string): Promise<void> => {
	try {
		await validateDiscoveryRoot(root)
	} catch (err) {
		console.error(`house: ${err instanceof Error ? err.message : String(err)}`)
		process.exit(1)
	}
}

export const formatPartialDiscoveryStatus = ({
	skippedCount,
	lastSkippedPath,
}: {
	readonly skippedCount: number
	readonly lastSkippedPath: string | null
}): string | null => {
	if (skippedCount <= 0) return null
	const noun = skippedCount === 1 ? "directory" : "directories"
	const suffix = lastSkippedPath && skippedCount === 1 ? `: ${lastSkippedPath}` : ""
	return `scan incomplete: skipped ${skippedCount} ${noun}${suffix}`
}

interface DiscoverShellProps {
	readonly target: string
	readonly initialQuery: string
	/** The file `house open` names, as an absolute path, or null. */
	readonly initialSelectedPath?: string | null
	/** The file single-file mode shows, as an absolute path, or null for folder mode. */
	readonly singleFile?: string | null
	/** The warning shown once over the open file at the start, or null. */
	readonly launchWarning?: LaunchWarning | null
	/** Resolved discovery vocabulary from the config layer. The shift+a
	 *  toggle (#145) is session-only sugar that flips between this set
	 *  and the full vocabulary; the underlying categories remain
	 *  independent everywhere else. */
	readonly initialShow: readonly ShowCategory[]
	readonly rootLabel?: string
	readonly extensions: readonly string[]
	readonly wrapWidth: number
	readonly initialWrap: boolean
	readonly initialAlign: ReaderAlign
	readonly initialAutoHideSidebar: boolean
	readonly startupFocus: StartupFocus
	readonly order?: FileNavigatorOrder
}

export const DiscoverShell = ({
	target,
	initialQuery,
	initialSelectedPath = null,
	singleFile = null,
	launchWarning = null,
	initialShow,
	rootLabel = target,
	extensions,
	wrapWidth,
	initialWrap,
	initialAlign,
	initialAutoHideSidebar,
	startupFocus,
	order = "recently-modified",
}: DiscoverShellProps) => {
	const updateNotice = useUpdateNotice()
	const [show, setShow] = useState<readonly ShowCategory[]>(initialShow)
	const policy = buildDiscoveryPolicy(show, extensions)
	return (
		<Browser
			root={target}
			policy={policy}
			initialQuery={initialQuery}
			initialSelectedPath={initialSelectedPath}
			singleFile={singleFile}
			launchWarning={launchWarning}
			wrapWidth={wrapWidth}
			initialWrap={initialWrap}
			initialAlign={initialAlign}
			initialAutoHideSidebar={initialAutoHideSidebar}
			rootLabel={rootLabel}
			startupFocus={startupFocus}
			order={order}
			updateNotice={updateNotice}
			onToggleAll={() => {
				// shift+a is the only place the categories are treated as a
				// single thing. If every category is already on, fall back
				// to "show none"; otherwise opt into the full vocabulary.
				// Each press is a stable round-trip between [] and full.
				const next: readonly ShowCategory[] =
					show.length === SHOW_CATEGORIES.length ? [] : [...SHOW_CATEGORIES]
				setShow(next)
			}}
		/>
	)
}

export const resolveInitialQuery = ({
	filter,
	discoveryRoot,
	cwd,
}: {
	readonly filter: string | null
	readonly discoveryRoot: string
	readonly cwd: string
}): string => {
	if (filter === null || filter === "") return ""
	const resolvedPath = resolve(cwd, filter)
	const rel = relative(discoveryRoot, resolvedPath)
	if (rel.length === 0) return ""
	if (!rel.startsWith("..") && !isAbsolute(rel)) return rel
	if (filter.startsWith("./")) return filter.slice(2)
	return filter
}

let updateExitHookRegistered = false

export async function main(argv: readonly string[] = Bun.argv.slice(2)): Promise<void> {
	const { args, command } = parseAndHandleFastExit(argv)
	if (command !== null && isProgramCommand(command)) await runCommand(command, args)

	// Parse --show eagerly so an invalid token fails fast with the CLI-style
	// "house: ..." message, before any I/O work in loadConfig kicks off.
	let cliShow: readonly ShowCategory[] | null = null
	if (args.show !== null) {
		const parsed = parseShowList(args.show)
		if (!parsed.ok) {
			console.error(
				`house: --show: unknown category "${parsed.invalid.join('", "')}" (valid: ${SHOW_CATEGORIES.join(", ")})`,
			)
			process.exit(2)
		}
		cliShow = parsed.value
	}

	const config = await Effect.runPromise(
		loadConfig({
			cli: {
				theme: args.theme,
				tone: args.tone,
				extensions:
					args.extensions === null
						? null
						: args.extensions
								.split(",")
								.map((s) => s.trim())
								.filter(Boolean),
				// `--show` replaces env/file when present (set semantics —
				// no per-category merge across sources). `null` falls through.
				show: cliShow,
				focus: args.focus,
				order: args.order,
				width:
					args.width === null
						? null
						: (() => {
								const n = Number.parseInt(args.width, 10)
								if (!/^\d+$/.test(args.width) || !Number.isSafeInteger(n) || n <= 0) {
									console.error(`house: --width must be a positive integer, got "${args.width}"`)
									process.exit(2)
								}
								return n
							})(),
				wrap: args.wrap,
				align: args.align,
				autoHideSidebar: args.autoHideSidebar,
			},
		}),
	).catch((err: unknown) => {
		console.error(`house: ${formatConfigError(err)}`)
		process.exit(2)
	})
	const {
		theme: themeId,
		tone,
		extensions,
		show,
		focus: startupFocus,
		defaultRoot,
		width: wrapWidth,
		wrap: initialWrap,
		align: initialAlign,
		autoHideSidebar: initialAutoHideSidebar,
		order,
	} = config
	const themeDef = getThemeDefinition(themeId)
	if (themeDef === undefined) {
		// Unreachable: Config.schema validated themeId against themeDefinitions.
		console.error(`house: unknown theme "${themeId}"`)
		process.exit(2)
	}
	setActiveTheme(themeDef, tone)

	const cwd = process.cwd()
	// Every other command has run and exited by now.
	const open = command !== null && !isProgramCommand(command) ? command : null
	const tui = {
		argv,
		themeId,
		tone,
		wrapWidth,
		initialWrap,
		initialAlign,
		initialAutoHideSidebar,
		extensions,
		order,
		updateCheck: !args.noUpdateCheck,
	}

	// Single-file mode: only the file, with nothing around it scanned, so the options about the
	// sidebar and discovery have nothing to act on (DESIGN.md §7.4).
	if (open !== null && "file" in open && !open.sidebar) {
		const single = await resolveSingleFile({ file: open.file, cwd, extensions })
		if ("error" in single) {
			console.error(`house: ${single.error}`)
			process.exit(2)
		}
		await runTui({
			...tui,
			discoveryRoot: single.root,
			singleFile: single.path,
			initialQuery: "",
			initialSelectedPath: null,
			show,
			startupFocus: "reader",
			launchWarning: null,
		})
		return
	}

	const folder = open !== null && "folder" in open ? open.folder : null
	let discoveryRoot = await resolveDiscoveryRoot({ folder, defaultRoot, cwd })
	const initialQuery = resolveInitialQuery({ filter: args.filter, discoveryRoot, cwd })
	let initialSelectedPath: string | null = null
	let sessionShow = show
	let launchWarning: LaunchWarning | null = null
	if (open !== null && "file" in open) {
		const target = await resolveOpenTarget({ file: open.file, cwd, discoveryRoot, extensions })
		if ("error" in target) {
			console.error(`house: ${target.error}`)
			process.exit(2)
		}
		discoveryRoot = target.root
		initialSelectedPath = target.path
		// The user named this file, so for the session the sidebar lists files of its kind too.
		sessionShow = [...show, ...target.unlisted.filter((kind) => !show.includes(kind))]
		const warning = unlistedFileWarning({
			unlisted: target.unlisted,
			cliShow: cliShow ?? [],
			// `--show` replaces what the config file and the environment say.
			settingsShow: cliShow === null ? show : [],
		})
		launchWarning =
			warning === null ? null : { ...warning, context: relative(discoveryRoot, target.path) }
	}

	await runTui({
		...tui,
		discoveryRoot,
		singleFile: null,
		initialQuery,
		initialSelectedPath,
		show: sessionShow,
		startupFocus,
		launchWarning,
	})
}

if (import.meta.main) await main()

interface TuiBootOptions {
	/** The command line, to show in the message when there is no terminal. */
	readonly argv: readonly string[]
	readonly discoveryRoot: string
	readonly initialQuery: string
	readonly initialSelectedPath: string | null
	/** The file single-file mode shows, or null for folder mode. */
	readonly singleFile: string | null
	/** The warning shown once over the open file at the start, or null. */
	readonly launchWarning: LaunchWarning | null
	readonly themeId: string
	readonly tone: "dark" | "light"
	readonly wrapWidth: number
	readonly initialWrap: boolean
	readonly initialAlign: ReaderAlign
	readonly initialAutoHideSidebar: boolean
	readonly show: readonly ShowCategory[]
	readonly extensions: readonly string[]
	readonly startupFocus: StartupFocus
	readonly order: FileNavigatorOrder
	/** Run the npm-registry probe and surface the "update available" notice.
	 *  False suppresses both the Info Notice and the quit-time print. */
	readonly updateCheck: boolean
}

async function runTui({
	argv,
	discoveryRoot,
	initialQuery,
	initialSelectedPath,
	singleFile,
	launchWarning,
	themeId,
	tone,
	wrapWidth,
	initialWrap,
	initialAlign,
	initialAutoHideSidebar,
	show,
	extensions,
	startupFocus,
	order,
	updateCheck,
}: TuiBootOptions): Promise<void> {
	// Single-file mode lists nothing, so its folder only needs to hold the file.
	if (singleFile === null) await validateRootOrExit(discoveryRoot)

	// Last, so a bad command line or a path house can't open keeps its own error without a terminal.
	const missing = missingTerminal()
	if (missing !== null) {
		console.error(noTerminalMessage(argv, missing))
		process.exit(1)
	}

	if (updateCheck) {
		// Fire the npm-registry probe in the background. Result lands in a
		// module singleton; the React tree picks it up via `useUpdateNotice`
		// for the footer Info Notice, and the 'exit' hook below reads it
		// synchronously for the scrollback print. Failures are silent — this
		// whole feature is opportunistic.
		startUpdateProbe(pkg.name, pkg.version)
		// Register once per process. Multiple 'exit' listeners would print
		// the notice multiple times if runTui were ever re-entered.
		if (!updateExitHookRegistered) {
			updateExitHookRegistered = true
			process.on("exit", () => {
				const info = currentUpdateInfo()
				if (info) process.stderr.write(formatQuitNotice(info))
			})
		}
	}

	const renderer = await createCliRenderer({
		exitOnCtrlC: false,
		useMouse: true,
		enableMouseMovement: true,
		screenMode: "alternate-screen",
	})
	renderer.useMouse = true
	const initialTheme: ThemeState = { id: themeId, tone }
	createRoot(renderer).render(
		<RegistryProvider initialValues={[[themeAtom, initialTheme]]}>
			<DiscoverShell
				target={discoveryRoot}
				initialQuery={initialQuery}
				initialSelectedPath={initialSelectedPath}
				singleFile={singleFile}
				launchWarning={launchWarning}
				initialShow={show}
				rootLabel={formatDiscoveryRootLabel({ discoveryRoot, home: homedir() })}
				extensions={extensions}
				wrapWidth={wrapWidth}
				initialWrap={initialWrap}
				initialAlign={initialAlign}
				initialAutoHideSidebar={initialAutoHideSidebar}
				startupFocus={startupFocus}
				order={order}
			/>
		</RegistryProvider>,
	)
}
