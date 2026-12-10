---
"@carlesandres/house": minor
---

`E` (open in editor) and `N` (new file) now work when neither `$VISUAL` nor `$EDITOR` is set (or both are empty): house opens the first of `vim`, `nano` or `vi` that is installed, and when the editor closes the footer says `opened in vim · set $EDITOR to choose your editor`. If none is installed, the footer says `no editor found · set $EDITOR or install vim or nano`.

The footer now reports how every file action ended. After the editor closes it says `opened in <editor>`; a new file shows `created <name>` and a rename shows `renamed to <name>`, even if you closed the prompt before it finished, and a failure says what went wrong. Failures show in the theme's error colour. Editor failures now name the program and where it came from, for example `$EDITOR "vimm" not found`, `vim (from $EDITOR) exited 1` or `$EDITOR has no command in it` (instead of `editor not found: vimm`, `editor exited 1` or `no editor found`).
