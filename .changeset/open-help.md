---
"@carlesandres/house": minor
---

Every command now has a short help of its own: `house open --help`, `house serve --help` and `house upgrade --help` each say what the command does, how to run it, the options it takes and an example, and `house open --help` also shows how to open a file in a new Rex or tmux pane. Only `house --help` still prints everything, and it now says that each command has its own help. Started without a terminal, for example from a script or with its output redirected, house no longer keeps running and writes control codes: it says on stderr that it needs a terminal, shows how to open the file in a new pane, and exits with code 1. A bad option still gets its own error first.
