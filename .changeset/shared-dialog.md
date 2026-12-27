---
"@carlesandres/house": patch
---

The command palette and the New file and Rename prompts now use tui-kit's shared dialog. They keep their title in the top border, stay two rows clear of the top and bottom edges of the terminal, and show their keys under a line at the bottom. Command names, key hints and messages are shortened by the room they take on screen, so wide characters such as emoji or CJK text no longer push past the edge. On a short terminal the palette's list still scrolls and the selected command stays in view. Known gap: dragging the mouse over a window's title copies the title; a tui-kit update will fix it.
