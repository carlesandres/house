---
"@carlesandres/house": minor
---

Filter text and file paths now always need a flag, because words without one are reserved for future commands: use `house --filter README.md` instead of `house README.md`, and put the file directly after `--serve`, as in `house --serve README.md --port 3000`.
