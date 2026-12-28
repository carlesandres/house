/**
 * Decides whether a release starts too slowly: the one place that sets how much slower than the last
 * release house's first screen may be. startup-timing.yml applies it through bench-startup.ts.
 */

/**
 * The slowdown allowed, as a share of the last release's median. CI runners timing the same code
 * twice gave intervals that started at most 1% above zero and ended at most 5% above it, so 10% is
 * well clear of noise. CONTRIBUTING.md ("Startup limit") says how to accept a larger slowdown.
 */
export const SLOWDOWN_LIMIT = 0.1

/** With fewer rounds, even the full range of the differences covers the true median less than 95%. */
export const MIN_LIMIT_RUNS = 6

export const ascending = (samples: readonly number[]): readonly number[] =>
	[...samples].sort((left, right) => left - right)

export const median = (sorted: readonly number[]): number => {
	const middle = sorted.length / 2
	return sorted.length % 2 === 1
		? sorted[Math.floor(middle)]!
		: (sorted[middle - 1]! + sorted[middle]!) / 2
}

/**
 * How many samples to leave out at each end so that the range of the rest holds the true median at
 * least 95% of the time, and that range's exact coverage (binomial). Under 6 samples, even the full
 * range covers less than 95%.
 */
export const medianInterval = (
	count: number,
): { readonly trim: number; readonly coverage: number } => {
	let trim = 0
	let term = 0.5 ** count
	let tail = term
	for (;;) {
		term *= (count - trim) / (trim + 1)
		if (1 - 2 * (tail + term) < 0.95) return { trim, coverage: 1 - 2 * tail }
		tail += term
		trim++
	}
}

export interface StartupComparison {
	/** Median of the differences within a round, and the ends of its interval, in ms. */
	readonly median: number
	readonly low: number
	readonly high: number
	/** The largest slowdown allowed, in ms. */
	readonly allowed: number
	readonly tooSlow: boolean
}

/**
 * Compares the first-screen times of two versions, paired by round. Only a slowdown that is over the
 * limit at the low end of its interval is too slow, so noise alone doesn't fail a release. Throws on
 * missing or impossible times, which must never count as a pass.
 */
export const compareStartup = (
	older: readonly number[],
	newer: readonly number[],
): StartupComparison => {
	if (older.length !== newer.length || older.length < MIN_LIMIT_RUNS)
		throw new Error(
			`need the same number of times for both versions, at least ${MIN_LIMIT_RUNS}; ` +
				`got ${older.length} and ${newer.length}`,
		)
	for (const time of [...older, ...newer])
		if (!Number.isFinite(time) || time <= 0) throw new Error(`not a startup time: ${time}`)
	const differences = ascending(newer.map((time, round) => time - older[round]!))
	const { trim } = medianInterval(differences.length)
	const low = differences[trim]!
	const allowed = SLOWDOWN_LIMIT * median(ascending(older))
	return {
		median: median(differences),
		low,
		high: differences[differences.length - 1 - trim]!,
		allowed,
		tooSlow: low > allowed,
	}
}
