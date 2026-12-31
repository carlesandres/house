---
"@carlesandres/house": patch
---

house now runs on OpenTUI 0.9.19, the library that draws its screens:

- In Konsole, Zellij and mosh, coming back to the terminal window now makes house look at the open file again, so it can say that the file changed on disk.
- Wrapped text no longer puts a full stop or comma that follows a closing bracket on a line of its own.
- Double-clicking a word in a table selects and copies that word.
- Copying over ssh no longer freezes the output of older versions of Konsole, and of Yakuake and Deepin Terminal.
- When another program stops house (`kill -TSTP`), your shell gets a normal terminal back, and house works again after `fg`.
