---
"@carlesandres/house": minor
---

`E` (open in editor) and `N` (new file) now work when neither `$VISUAL` nor `$EDITOR` is set (or both are empty): house opens the first of `vim`, `nano` or `vi` that is installed, and the footer says which one it used and that you can set `$EDITOR` to choose another. If none is installed, the footer says `no editor found · set $EDITOR or install vim or nano`.
