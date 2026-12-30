---
"@carlesandres/house": minor
---

`house open --help` now prints a short help of its own: how to open a file, a folder or a file with `--sidebar`, the options `open` takes, and how to open a file in a new Rex or tmux pane. `house --help` still prints everything and points to it. Started without a terminal, for example from a script or with its output redirected, house no longer keeps running and writes control codes: it says on stderr that it needs a terminal, shows how to open the file in a new pane, and exits with code 1. A bad option still gets its own error first.
