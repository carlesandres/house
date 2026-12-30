---
"@carlesandres/house": minor
---

`house open <file>` now opens the file on its own, in single-file mode: only the document, with no sidebar and no scan of the folder around it, so it fits a narrow pane beside other work. Any Markdown file opens this way, even a hidden one, one git ignores, or one in `node_modules`. `house open <file> --sidebar` keeps what `house open <file>` did before: the sidebar, with the file selected; for a hidden or git-ignored file it now opens too, listing files of that kind until you quit, and says so in a window at the start. With a file and no `--sidebar`, `--order`, `--focus`, `--show` and `--auto-hide-sidebar` / `--no-auto-hide-sidebar` are errors that suggest `--sidebar`.
