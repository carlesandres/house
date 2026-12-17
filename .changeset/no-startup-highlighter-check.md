---
"@carlesandres/house": patch
---

house no longer checks the code-block highlighter before drawing its first screen, so it appears about 0.09s sooner. If the highlighter can't start, house still runs and code blocks show without colours, where before house refused to start.
