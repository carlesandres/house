---
"@carlesandres/house": patch
---

When the file watcher cannot start, house no longer keeps showing that it is scanning: the spinner stops, the sidebar stops saying "Scanning", and the footer names the step that failed (scan, watch or file list) and its error instead of always saying "unable to read discovery root".
