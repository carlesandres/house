---
"@carlesandres/house": patch
---

`house serve <file> --root <dir>` now refuses a folder that doesn't contain the file, instead of quietly loading images and videos from the file's own folder. It says which, on stderr, and exits with code 2 before the server starts. The same goes for a `--root` folder that doesn't exist or isn't a folder, and for `--root` with no folder, which used to be ignored, or with an empty one, which used to serve the working directory. A file inside the folder once symbolic links are followed, such as through `/tmp` on macOS or a linked file that points into the folder, is now served with that folder, and its images load.
