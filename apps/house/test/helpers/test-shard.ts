import { test as bunTest } from "bun:test"

/**
 * `test` from `bun:test`, split across processes by `HOUSE_TEST_SHARD=<k>/<n>`.
 *
 * Bun runs a test file in one process, so a long file sets the floor of a parallel run.
 * `dev/test.ts` starts such a file `n` times at once, each with its own `k`. Each run registers
 * every `n`-th test in file order, starting at the `k`-th, so together the `n` runs register
 * each test exactly once. A `test.each` table counts as one test. Without the variable every
 * test registers, so running the file directly is unchanged.
 *
 * Only the plain call and `test.each` are offered. Add another variant here before a split file
 * uses it, so that it registers in one shard and not in all of them.
 */
type ShardedTest = {
	(label: string, fn: () => void | Promise<unknown>, timeout?: number): void
	each: typeof bunTest.each
}

const parseShard = (value: string | undefined): { index: number; count: number } | null => {
	if (value === undefined || value === "") return null
	const match = /^(\d+)\/(\d+)$/.exec(value)
	const index = Number(match?.[1])
	const count = Number(match?.[2])
	if (!match || count < 1 || index < 1 || index > count) {
		throw new Error(`HOUSE_TEST_SHARD must look like 2/6, got "${value}"`)
	}
	return { index, count }
}

const shard = parseShard(process.env["HOUSE_TEST_SHARD"])
if (shard) {
	process.stderr.write(
		`HOUSE_TEST_SHARD=${shard.index}/${shard.count}: running a share of this file\n`,
	)
}
let position = 0
const isMine = (): boolean => !shard || position++ % shard.count === shard.index - 1

const skipTable = (() => () => {}) as unknown as typeof bunTest.each

export const test: ShardedTest = Object.assign(
	(label: string, fn: () => void | Promise<unknown>, timeout?: number): void => {
		if (isMine()) bunTest(label, fn, timeout)
	},
	{
		each: ((table: readonly unknown[]) =>
			isMine() ? bunTest.each(table) : skipTable(table)) as typeof bunTest.each,
	},
)
