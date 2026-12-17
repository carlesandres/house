---
"@carlesandres/house": patch
---

house no longer waits for the code-block highlighter to start before drawing its first screen, so it appears about 0.1s sooner. If the highlighter can't start, house still runs: code blocks show without colours and a notice says why, where before house refused to start.
