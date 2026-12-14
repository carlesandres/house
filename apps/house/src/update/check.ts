/**
 * Update probe. Resolves to an upgrade record iff a strictly-newer version
 * is published on npm AND its tarball is actually downloadable.
 *
 * The HEAD on `dist.tarball` is the load-bearing step: the npm registry can
 * publish version metadata moments before the CDN serves the tarball, and
 * we promised not to nag the user toward a version they cannot install
 * yet. A non-200 HEAD invalidates the cache entry (tarballOk=false) so the
 * next launch retries instead of waiting out the TTL.
 *
 * All failures are silent. The notice surface is opportunistic — the user
 * should never see an error from a feature whose job is to whisper.
 */

import { isNewer, isReleaseVersion } from "./compare.ts"
import { readCache, writeCache, type UpdateCacheRecord } from "./cache.ts"

export const TTL_MS = 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 3000
/** The npm `/latest` document is single-digit KB in practice. Anything far
 *  past that is a misbehaving or hostile registry/proxy, and we'd rather
 *  drop it than buffer and parse it. */
export const MAX_REGISTRY_BODY_BYTES = 64 * 1024
const REGISTRY_URL = (pkgName: string) => `https://registry.npmjs.org/${pkgName}/latest`

export interface UpdateInfo {
	readonly pkgName: string
	readonly currentVersion: string
	readonly latestVersion: string
}

export interface CheckOptions {
	readonly pkgName: string
	readonly currentVersion: string
	/** Override for tests. Defaults to the npm registry + global fetch. */
	readonly now?: () => number
	readonly env?: Record<string, string | undefined>
	readonly fetchImpl?: typeof fetch
	readonly cacheRead?: () => Promise<UpdateCacheRecord | null>
	readonly cacheWrite?: (r: UpdateCacheRecord) => Promise<void>
}

/** Treat any non-empty, non-`0`, non-`false` value as opt-out. Mirrors the
 *  permissiveness of the de-facto npm-ecosystem convention; a user copy-
 *  pasting `NO_UPDATE_NOTIFIER=true` from another tool's docs should work. */
const isTruthyEnv = (value: string | undefined): boolean => {
	if (!value) return false
	const v = value.toLowerCase()
	return v !== "0" && v !== "false" && v !== "no"
}

/** Most major CIs (GitHub Actions, GitLab, Travis, CircleCI, Jenkins) set
 *  `CI=true`. A few set it to other truthy values; treat any non-empty
 *  value as "we're in CI, skip the nag." */
const isCi = (env: Record<string, string | undefined>): boolean =>
	typeof env.CI === "string" &&
	env.CI.length > 0 &&
	env.CI !== "0" &&
	env.CI.toLowerCase() !== "false"

/** Run a fetch with a single timeout that covers BOTH the response headers
 *  and the caller's body read. Returning the bare Response and then reading
 *  `res.json()` outside the timer leaves the body stream unbounded — a
 *  stalled connection after headers would hang forever. The consumer
 *  callback runs while the AbortController is still live, so an abort
 *  cancels an in-flight body read too. */
const fetchWithTimeout = async <T>(
	url: string,
	init: RequestInit,
	consume: (res: Response) => Promise<T>,
	{
		fetchImpl = fetch,
		timeoutMs = FETCH_TIMEOUT_MS,
	}: { readonly fetchImpl?: typeof fetch; readonly timeoutMs?: number },
): Promise<T> => {
	const ctrl = new AbortController()
	const timer = setTimeout(() => ctrl.abort(), timeoutMs)
	try {
		const res = await fetchImpl(url, { ...init, signal: ctrl.signal })
		return await consume(res)
	} finally {
		clearTimeout(timer)
	}
}

/** Read a response body as text, giving up (null) once it passes
 *  `maxBytes`. An honest `Content-Length` over the cap exits before reading
 *  anything; otherwise the body is streamed and cancelled as soon as the
 *  running total passes the cap, so an oversized body is never fully
 *  buffered. The count is of decoded bytes, so a small compressed body that
 *  inflates past the cap is rejected too. */
export const readCappedText = async (res: Response, maxBytes: number): Promise<string | null> => {
	const declared = Number(res.headers.get("content-length") ?? Number.NaN)
	if (Number.isFinite(declared) && declared > maxBytes) {
		await res.body?.cancel().catch(() => {})
		return null
	}
	if (!res.body) return ""
	const reader = res.body.getReader()
	const decoder = new TextDecoder()
	let total = 0
	let text = ""
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		total += value.byteLength
		if (total > maxBytes) {
			await reader.cancel().catch(() => {})
			return null
		}
		text += decoder.decode(value, { stream: true })
	}
	return text + decoder.decode()
}

export type LatestRelease =
	| { readonly version: string; readonly tarballOk: boolean }
	| { readonly problem: string }

const readRelease = async (
	res: Response,
): Promise<
	{ readonly version: string; readonly tarball: string } | { readonly problem: string }
> => {
	if (!res.ok) return { problem: `npm answered with status ${res.status}` }
	const unexpected = { problem: "npm sent an unexpected answer" }
	const text = await readCappedText(res, MAX_REGISTRY_BODY_BYTES)
	if (text === null) return unexpected
	let body: unknown
	try {
		body = JSON.parse(text)
	} catch {
		// The parser's message quotes the answer, which must not reach the terminal.
		return unexpected
	}
	if (typeof body !== "object" || body === null) return unexpected
	const obj = body as Record<string, unknown>
	const dist = obj.dist as Record<string, unknown> | undefined
	const tarball = dist?.tarball
	// The version is printed and becomes part of an install command, so accept numbers only.
	if (!isReleaseVersion(obj.version) || typeof tarball !== "string") return unexpected
	// The registry returns a CDN URL we're about to HEAD without further validation. Pin to https
	// so a compromised or proxied registry can't redirect us to file://, http://, or another
	// scheme we'd issue a request against.
	if (!URL.canParse(tarball) || new URL(tarball).protocol !== "https:") return unexpected
	return { version: obj.version, tarball }
}

/** Asks npm for the latest version, and whether its package can be downloaded yet. */
export const fetchLatestRelease = async (
	pkgName: string,
	options: { readonly fetchImpl?: typeof fetch; readonly timeoutMs?: number } = {},
): Promise<LatestRelease> => {
	let release: Awaited<ReturnType<typeof readRelease>>
	try {
		release = await fetchWithTimeout(
			REGISTRY_URL(pkgName),
			{ headers: { accept: "application/json" } },
			readRelease,
			options,
		)
	} catch (error) {
		if (!(error instanceof Error)) return { problem: String(error) }
		return { problem: error.name === "AbortError" ? "npm took too long to answer" : error.message }
	}
	if ("problem" in release) return release

	// Verify the artifact is actually downloadable. This is the step that
	// makes "only announced when the artifact is available" hold.
	const tarballOk = await fetchWithTimeout(
		release.tarball,
		{ method: "HEAD" },
		async (res) => res.ok,
		options,
	).catch(() => false)
	return { version: release.version, tarballOk }
}

/**
 * Run the probe and return upgrade info if one applies. `null` covers
 * every "no nag" case: opt-out, recent cache hit on the same version, no
 * newer version, registry/CDN failure, malformed response.
 */
export const checkForUpdate = async (opts: CheckOptions): Promise<UpdateInfo | null> => {
	const env = opts.env ?? process.env
	if (isTruthyEnv(env.NO_UPDATE_NOTIFIER) || isCi(env)) {
		return null
	}

	const now = opts.now ?? Date.now
	const cacheRead = opts.cacheRead ?? (() => readCache())
	const cacheWrite = opts.cacheWrite ?? ((r: UpdateCacheRecord) => writeCache(r))

	const cached = await cacheRead()
	const fresh =
		cached !== null &&
		isReleaseVersion(cached.latestVersion) &&
		cached.tarballOk &&
		now() - cached.checkedAt < TTL_MS
	if (fresh) {
		return isNewer(cached.latestVersion, opts.currentVersion)
			? {
					pkgName: opts.pkgName,
					currentVersion: opts.currentVersion,
					latestVersion: cached.latestVersion,
				}
			: null
	}

	const latest = await fetchLatestRelease(opts.pkgName, opts)
	if ("problem" in latest) return null
	const { version: latestVersion, tarballOk } = latest

	await cacheWrite({ checkedAt: now(), latestVersion, tarballOk })

	if (!tarballOk) return null
	if (!isNewer(latestVersion, opts.currentVersion)) return null
	return {
		pkgName: opts.pkgName,
		currentVersion: opts.currentVersion,
		latestVersion,
	}
}
