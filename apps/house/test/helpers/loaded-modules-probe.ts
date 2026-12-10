/**
 * Prints the modules a process has loaded after importing the given entry
 * points, one path per line. Bun lists every evaluated module (ESM included)
 * in `require.cache`. Run by `preview-server-lazy.test.ts` in its own process
 * so the test runner's own imports don't count.
 */

for (const entry of process.argv.slice(2)) await import(entry)
console.log(Object.keys(require.cache).join("\n"))
