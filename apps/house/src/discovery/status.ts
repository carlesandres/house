import type { Diagnostic } from "@house/ui/file-navigator"

const PHASE_LABELS: Record<Diagnostic["phase"], string> = {
	scan: "scan",
	watch: "watch",
	projection: "file list",
}

/** Footer status for a discovery failure: the phase that failed and its error, on one line. */
export const formatFatalDiscoveryStatus = (
	diagnostic: Pick<Diagnostic, "phase" | "error">,
): string =>
	`${PHASE_LABELS[diagnostic.phase]} failed: ${diagnostic.error.message}`
		.replace(/\s+/g, " ")
		.trim()

/** Warning for a watcher that broke after the files were listed: the list stays, updates stop. */
export const formatLiveUpdateStatus = (diagnostic: Pick<Diagnostic, "error">): string =>
	`live updates stopped: ${diagnostic.error.message}`.replace(/\s+/g, " ").trim()
