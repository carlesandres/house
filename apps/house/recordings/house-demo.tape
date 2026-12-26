# The house demo. Run it with `bun run record-demo`, not with `vhs` directly: dev/record-demo.ts
# checks the VHS version and puts a `house` that runs this checkout first on PATH.
# Paths are relative to the runner's temporary folder, where notes/ holds a copy of samples/.

# The runner turns recorded.mp4 into house-demo.mp4 and house-demo.webp.
Output recorded.mp4

Set Shell "bash"
Set Columns 112
Set Rows 36
Set FontSize 26
Set Padding 24
Set Framerate 25
Set TypingSpeed 110ms
Set CursorBlink false
Set WaitTimeout 20s
Set Theme { "name": "house-demo", "black": "#080808", "red": "#e06c75", "green": "#7fd88f", "yellow": "#e5c07b", "blue": "#5c9cf5", "magenta": "#9d7cd8", "cyan": "#56b6c2", "white": "#ffffff", "brightBlack": "#808080", "brightRed": "#e06c75", "brightGreen": "#7fd88f", "brightYellow": "#e5c07b", "brightBlue": "#5c9cf5", "brightMagenta": "#9d7cd8", "brightCyan": "#56b6c2", "brightWhite": "#ffffff", "background": "#080808", "foreground": "#ffffff", "selection": "#323232", "cursor": "#ffffff" }

# Without this, house rounds its theme colours to the 256-colour palette.
Env COLORTERM "truecolor"

Hide
Wait />\s*$/
Type@10ms "cd notes && clear"
Enter
Wait />\s*$/
Show

# Start house
# caption: Start house in a folder of Markdown notes
Sleep 600ms
Type "house"
Sleep 300ms
Enter
Wait+Screen /Coffee notes/
# The file list groups files under date headings; water.md is its last file.
Wait+Screen /water\.md/
Sleep 1500ms

# Filter and open a file
# caption: Press / and type to filter the files
Type "/"
Sleep 500ms
Type "pour"
Wait+Screen /three minutes/
Sleep 1s
# caption: Press Enter to open the file
Enter
# The line only fits once the sidebar has gone.
Wait+Screen /once the water is hot/
Sleep 1200ms

# Scroll
# caption: Scroll with the arrow keys
Down@280ms 10
Wait+Screen /waterFor/
Sleep 1s

# Switch themes
# caption: Press t to switch themes
Type "t"
Wait+Screen /theme: Orng/
Sleep 1200ms
Type "t"
Wait+Screen /theme: Osaka Jade/
Sleep 1200ms

# Command palette
# caption: Ctrl+P opens the command palette
Ctrl+P
Wait+Screen /esc close/
Sleep 800ms
Down@250ms 3
Sleep 500ms
Up@250ms 2
Sleep 800ms
Escape
Sleep 1s

# Show the sidebar, focus the reader, hide the sidebar
# caption: Press s to show or hide the sidebar
Type "s"
Wait+Screen /first-pour-over/
Sleep 1s
Tab
Sleep 1200ms
Screenshot house-demo.png
Type "s"
Sleep 1500ms

Hide
Type "q"
Wait />\s*$/
