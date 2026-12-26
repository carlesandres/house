---
"@carlesandres/house": minor
---

Select text in the reader with the mouse to copy it. When you let go of the button, house copies the highlighted text and the footer says so; a plain click copies nothing. Only the reader's text can be selected, so a drag over the sidebar, the header, the footer or a window no longer highlights anything. Over ssh, house asks your terminal to copy the text (OSC 52), so it lands on the computer you sit at, and the footer says it asked rather than claiming it copied; inside tmux this needs `set -g allow-passthrough on`. **Copy file contents** in the command palette now copies the same way, and on Linux no longer needs `wl-copy` or `xclip`. If nothing can take the text, the footer says `copy failed: no clipboard available`.
