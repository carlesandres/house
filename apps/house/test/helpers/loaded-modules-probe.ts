for (const entry of process.argv.slice(2)) await import(entry)
console.log(Object.keys(require.cache).join("\n"))
