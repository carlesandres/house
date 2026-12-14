---
"@carlesandres/house": patch
---

Command line mistakes now get a fitting hint: `house --filter -draft` says how to filter by text that starts with a dash, `house README.md --serve` says where the file goes, and the word after a removed option such as `--sort` is reported instead of ignored.
