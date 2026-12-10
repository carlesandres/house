---
"@carlesandres/house": patch
---

A nested `.gitignore` can now re-include files that a parent `.gitignore` ignores (for example `!keep.md` under a root `*.md`), and its anchored and directory patterns apply relative to its own directory, so the file list matches what git shows.
