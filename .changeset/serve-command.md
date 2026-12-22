---
"@carlesandres/house": minor
---

Previewing a file in the browser is now a command, `house serve <file>`, and the `--serve` flag is gone: replace `house --serve README.md --port 3000` with `house serve README.md --port 3000`. The old flag now stops with an error that shows the new command.
