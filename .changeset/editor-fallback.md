---
"@carlesandres/house": minor
---

`E` (open in editor) and `N` (new file) now work when neither `$VISUAL` nor `$EDITOR` is set (or both are empty): house opens the first of `vim`, `nano` or `vi` that is installed, and when the editor closes the footer says `opened in vim · set $EDITOR to choose your editor`. If none is installed, the footer says `no editor found · set $EDITOR or install vim or nano`.

Footer messages now say more clearly what happened. Opening a file in an editor, creating, renaming, copying and serving a file always end with a message that says it worked or what failed, and failures show in the theme's error colour. Editor failures name the program and where it came from, for example `$EDITOR "vimm" not found`, `vim (from $EDITOR) exited 1` or `$EDITOR has no command in it`.
