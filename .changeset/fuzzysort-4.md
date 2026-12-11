---
"@carlesandres/house": patch
---

The file filter (`/`) now uses fuzzysort 4. It matches the same files as before, but ranks matches in the file name slightly higher than matches in a folder name. For example, filtering for `plan` can now list `docs/footer-plan.md` above `plans/006-core.md`. The letters `ø` and `ı` now also match plain `o` and `i`.
