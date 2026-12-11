---
"@carlesandres/house": patch
---

The file filter (`/`) now uses fuzzysort 4, which ranks a query that matches a whole word in the path, such as a folder or a hyphen-separated part of a file name, slightly higher than before. For example, filtering for `plan` now lists `docs/footer-plan.md` above `plans/006-core.md`, and filtering for `design` lists `design/overview.md` above `docs/designs.md`. The filter also treats a few look-alike characters as the same: `ø`, `ı`, `ł`, `đ`, `ð`, `ħ` and `ŧ` match their plain letters, dashes and the minus sign match `-`, curly quotes, `"`, `` ` `` and angle quotes match `'`, `…` matches `.`, and `\` and other slash variants match `/`.
