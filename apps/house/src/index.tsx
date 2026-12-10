#!/usr/bin/env bun
/** house — entry point. Boots the browser TUI or `--serve` preview. */

import { constants } from "node:fs"
import { access, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, relative, resolve } from "node:path"
import { createCliRenderer } from "@opentui/core"
import { createRoot } from "@opentui/react"
import { RegistryProvider } from "@effect/atom-react"
import { Effect } from "effect"
import { useState } from "react"
import pkg from "../package.json" with { type: "json" }
import { Browser, type StartupFocus } from "./Browser.tsx"
import type { FileNavigatorOrder } from "./config/options.ts"
import { parseAndHandleFastExit } from "./cli/fast-exit.ts"
import { formatConfigError, loadConfig } from "./config/load.ts"
import { parseShowList, SHOW_CATEGORIES, type ShowCategory } from "./discovery/show.ts"
import { formatDiscoveryRootLabel } from "./discovery/rootLabel.ts"
import type { DiscoveryPolicy } from "@house/ui/file-navigator"
import { ensureMarkdownHighlighter } from "./markdown/highlighter.ts"
import { openInBrowser } from "./serve/openBrowser.ts"
import { startServer } from "./serve/server.ts"
import { setActiveTheme } from "./theme/colors.ts"
import { themeAtom, type ThemeState } from "./theme/atom.ts"
import { getThemeDefinition } from "./theme/registry.ts"
import { formatQuitNotice } from "./update/notice.ts"
import { currentUpdateInfo, startUpdateProbe, subscribeUpdateInfo } from "./update/runtime.ts"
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
	cliRoot,
	defaultRoot,
	cwd,
}: {
	readonly cliRoot: string | null
	readonly defaultRoot: "cwd" | "git"
	readonly cwd: string
}): Promise<string> => {
	if (cliRoot !== null) return resolve(cwd, cliRoot)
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

const buildDiscoveryPolicy = (
	show: readonly ShowCategory[],
	extensions: readonly string[],
): DiscoveryPolicy => {
	const showHidden = show.includes("hidden")
	const allowed = new Set([
		".md",
		".markdown",
		...extensions.map((ext) => (ext.startsWith(".") ? ext : `.${ext}`).toLowerCase()),
	])
	const hardSkips = new Set(["node_modules", ".git", ".venv"])
	const visiblePath = (path: string): boolean =>
		showHidden || !path.split(/[\\/]/).some((part) => part.startsWith("."))
	return {
		revision: `${show.join(",")}|${[...allowed].sort().join(",")}`,
		recursive: true,
		followSymlinks: false,
		ignoreFiles: show.includes("gitignored") ? [] : [".gitignore"],
		includeFile: (path) => {
			const name = basename(path)
			return (
				allowed.has(name.slice(name.lastIndexOf(".")).toLowerCase()) &&
				visiblePath(path) &&
				!path.split(/[\\/]/).some((part) => hardSkips.has(part))
			)
		},
		includeDirectory: (path) => !hardSkips.has(basename(path)) && visiblePath(path),
	}
}

interface DiscoverShellProps {
	readonly target: string
	readonly initialQuery: string
	/** Resolved discovery vocabulary from the config layer. The shift+a
	 *  toggle (#145) is session-only sugar that flips between this set
	 *  and the full vocabulary; the underlying categories remain
	 *  independent everywhere else. */
	readonly initialShow: readonly ShowCategory[]
	readonly rootLabel?: string
	readonly extensions: readonly string[]
	readonly wrapWidth: number
	readonly initialWrap: boolean
	readonly initialAutoHideSidebar: boolean
	readonly startupFocus: StartupFocus
	readonly order?: FileNavigatorOrder
}

export const DiscoverShell = ({
	target,
	initialQuery,
	initialShow,
	rootLabel = target,
	extensions,
	wrapWidth,
	initialWrap,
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
			wrapWidth={wrapWidth}
			initialWrap={initialWrap}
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
	pathArg,
	discoveryRoot,
	cwd,
}: {
	readonly pathArg: string | null
	readonly discoveryRoot: string
	readonly cwd: string
}): string => {
	if (pathArg === null) return ""
	const resolvedPath = resolve(cwd, pathArg)
	const rel = relative(discoveryRoot, resolvedPath)
	if (rel.length === 0) return ""
	if (!rel.startsWith("..") && !isAbsolute(rel)) return rel
	if (pathArg.startsWith("./")) return pathArg.slice(2)
	return pathArg
}

let updateExitHookRegistered = false

/** `--serve` counterpart of the TUI's update notice. There is no footer to
 *  toast into and the terminal isn't in alternate-screen mode, so print the
 *  quit-time block to stderr as soon as the probe resolves; it stays in
 *  scrollback and stdout stays reserved for the URL lines. Fire and forget:
 *  shutdown calls `process.exit` without waiting on the probe. The
 *  `NO_UPDATE_NOTIFIER` and `CI` opt-outs apply inside `checkForUpdate`;
 *  the caller gates on `--no-update-check`. */
const startServeUpdateNotice = (): void => {
	subscribeUpdateInfo((info) => process.stderr.write(formatQuitNotice(info)))
	void startUpdateProbe(pkg.name, pkg.version)
}

export async function main(argv: readonly string[] = Bun.argv.slice(2)): Promise<void> {
	const args = parseAndHandleFastExit(argv)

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
	const discoveryRoot = await resolveDiscoveryRoot({ cliRoot: args.root, defaultRoot, cwd })
	const initialQuery = resolveInitialQuery({ pathArg: args.path, discoveryRoot, cwd })

	if (args.serve) {
		const target = args.path
		if (target === null) {
			console.error("house: --serve requires a file path")
			process.exit(2)
		}
		let stats: Awaited<ReturnType<typeof stat>>
		try {
			stats = await stat(target)
		} catch (err) {
			console.error(`house: cannot access ${target}: ${String(err)}`)
			process.exit(1)
		}
		if (stats.isDirectory()) {
			console.error(`house: --serve requires a file, got directory ${target}`)
			process.exit(2)
		}
		let port = 0
		if (args.port !== null) {
			const n = Number.parseInt(args.port, 10)
			if (!Number.isFinite(n) || n < 0 || n > 65535) {
				console.error(`house: --port must be 0-65535, got "${args.port}"`)
				process.exit(2)
			}
			port = n
		}
		// Relative images may reach up to an explicit --root; otherwise they
		// stay within the file's own directory.
		const handle = startServer({
			path: target,
			port,
			...(args.root === null ? {} : { root: discoveryRoot }),
		})
		console.log(`house serving ${target} at ${handle.url}`)
		console.log("press ctrl+c to stop")
		openInBrowser(handle.url)
		if (!args.noUpdateCheck) startServeUpdateNotice()
		const shutdown = async () => {
			await handle.stop()
			process.exit(0)
		}
		process.on("SIGINT", shutdown)
		process.on("SIGTERM", shutdown)
		// Bun.serve keeps the event loop alive until stop().
	} else {
		await runTui({
			discoveryRoot,
			initialQuery,
			themeId,
			tone,
			wrapWidth,
			initialWrap,
			initialAutoHideSidebar,
			show,
			extensions,
			startupFocus,
			order,
			updateCheck: !args.noUpdateCheck,
		})
	}
}

if (import.meta.main) await main()

interface TuiBootOptions {
	readonly discoveryRoot: string
	readonly initialQuery: string
	readonly themeId: string
	readonly tone: "dark" | "light"
	readonly wrapWidth: number
	readonly initialWrap: boolean
	readonly initialAutoHideSidebar: boolean
	readonly show: readonly ShowCategory[]
	readonly extensions: readonly string[]
	readonly startupFocus: StartupFocus
	readonly order: FileNavigatorOrder
	/** Run the npm-registry probe and surface the "update available" notice.
	 *  False suppresses both the toast and the quit-time print. */
	readonly updateCheck: boolean
}

async function runTui({
	discoveryRoot,
	initialQuery,
	themeId,
	tone,
	wrapWidth,
	initialWrap,
	initialAutoHideSidebar,
	show,
	extensions,
	startupFocus,
	order,
	updateCheck,
}: TuiBootOptions): Promise<void> {
	try {
		await validateDiscoveryRoot(discoveryRoot)
	} catch (err) {
		console.error(`house: ${err instanceof Error ? err.message : String(err)}`)
		process.exit(1)
	}

	if (updateCheck) {
		// Fire the npm-registry probe in the background. Result lands in a
		// module singleton; the React tree picks it up via `useUpdateNotice`
		// for the footer toast, and the 'exit' hook below reads it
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

	try {
		await ensureMarkdownHighlighter()
	} catch (err) {
		console.error(`house: ${err instanceof Error ? err.message : String(err)}`)
		process.exit(1)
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
				initialShow={show}
				rootLabel={formatDiscoveryRootLabel({ discoveryRoot, home: homedir() })}
				extensions={extensions}
				wrapWidth={wrapWidth}
				initialWrap={initialWrap}
				initialAutoHideSidebar={initialAutoHideSidebar}
				startupFocus={startupFocus}
				order={order}
			/>
		</RegistryProvider>,
	)
}
