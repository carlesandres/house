---
"@carlesandres/house": minor
---

Previewing a file in the browser is now a command, `house serve <file>`, and the `--serve` flag is gone: replace `house --serve README.md --port 3000` with `house serve README.md --port 3000`. The old flag now stops with an error that shows the new command. `house serve` takes only `--port`, `--root` and `--no-update-check`, stops with exit code 2 on any other option or on a file that doesn't exist (a missing file used to exit with code 1), and no longer reads the config file.
