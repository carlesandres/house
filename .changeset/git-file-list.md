---
"@carlesandres/house": patch
---

Inside a git repo, the file list now comes from git itself, so it matches what git shows: a nested `.gitignore` can bring back a file a parent one excludes, the `.gitignore` files above the opened folder apply, as do `.git/info/exclude`, your global ignore file and `core.ignorecase`, and tracked files show even when an ignore rule matches them. Outside a repo, or when git isn't installed, house applies no `.gitignore` rules, as git wouldn't; repos inside the opened folder are still listed by git.
