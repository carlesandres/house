/**
 * React hook for the update-available Info Notice.
 *
 * Returns the formatted one-liner once the singleton probe resolves with a
 * strictly-newer-and-downloadable version, and `null` otherwise. Mounting
 * multiple consumers is safe — they all share the same probe via
 * `runtime.ts`.
 */

import { useEffect, useState } from "react"
import { currentUpdateInfo, subscribeUpdateInfo } from "./runtime.ts"
import { formatInfoNotice } from "./notice.ts"

export const useUpdateNotice = (): string | null => {
	const [text, setText] = useState<string | null>(() => {
		const cur = currentUpdateInfo()
		return cur ? formatInfoNotice(cur) : null
	})
	useEffect(() => {
		const unsub = subscribeUpdateInfo((info) => setText(formatInfoNotice(info)))
		return unsub
	}, [])
	return text
}
