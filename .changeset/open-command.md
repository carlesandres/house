---
"@carlesandres/house": minor
---

`house open <file>` starts house with exactly that file shown in the reader, even when other files match its name, so you no longer have to work out a folder and a `--filter` yourself. A file outside the folder house would browse opens with its own folder as the root. `--filter` stays a search, and `house README.md` still fails, now suggesting `house open README.md`.
