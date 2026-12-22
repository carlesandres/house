---
"@carlesandres/house": minor
---

`house open <folder>` now browses that folder, and the `--root` flag is gone from the terminal interface, so there is one way to say what to open. Replace `house --root docs` with `house open docs`, and `house --root docs --filter guide` with `house open docs --filter guide`. The old flag stops with exit code 2 and an error that shows the new command, and `house docs` now suggests `house open docs`. A file opens as before: house browses the usual folder when the file is inside it, and the file's own folder otherwise; opening a file while browsing a different, wider folder is no longer possible. `house serve <file> --root <folder>` is unchanged: there `--root` sets the folder the preview may load images and videos from.
