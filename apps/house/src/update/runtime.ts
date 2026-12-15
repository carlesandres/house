/**
 * Process-singleton wiring for the update probe.
 *
 * The probe runs at most once per process. The result lands in a module
 * variable so:
 *  - any UI surface can subscribe and re-render when
 *    it resolves, without each one issuing its own request;
 *  - the `process.on("exit")` hook can synchronously read the result and
 *    print the quit-time notice (async work can't run during 'exit').
 *
 * Failures resolve to `null` — silent by design. See `check.ts`.
 */

import { checkForUpdate } from "./check.ts"
import { detectInstall } from "./install.ts"
import type { UpdateNotice } from "./notice.ts"

let current: UpdateNotice | null = null
let started = false
let pending: Promise<void> | null = null
const listeners = new Set<(info: UpdateNotice) => void>()

export const startUpdateProbe = (pkgName: string, currentVersion: string): Promise<void> => {
	if (pending) return pending
	started = true
	pending = checkForUpdate({ pkgName, currentVersion })
		.then(async (info) => {
			if (!info) return
			const notice = { ...info, installKind: (await detectInstall()).kind }
			current = notice
			for (const cb of listeners) cb(notice)
		})
		.catch(() => {
			// silent — the feature is opportunistic
		})
	return pending
}

export const currentUpdateInfo = (): UpdateNotice | null => current

export const subscribeUpdateInfo = (cb: (info: UpdateNotice) => void): (() => void) => {
	if (current) cb(current)
	listeners.add(cb)
	return () => {
		listeners.delete(cb)
	}
}

export const isProbeStarted = (): boolean => started
