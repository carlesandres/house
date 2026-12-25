---
"@carlesandres/house": minor
---

Press `D` to move a file to the trash without leaving house: the selected file from the sidebar, or the file you are reading from the reader. A window names the file and asks first; only `y` moves it, and any other key, including Return and Escape, leaves it where it is. The next file in the list is selected, or the previous one if it was last. On macOS house uses the system's `trash` command, which needs macOS 15 or later, and shows an error on older versions; on Linux it uses your home trash, as file managers do. House only ever moves files to the trash: if no trash can take one, for example on another drive on Linux, the footer says so and the file stays. Folders and symbolic links are never moved. It is also in the command palette as Move to trash….
