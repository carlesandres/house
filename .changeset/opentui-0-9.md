---
"@carlesandres/house": minor
---

The reader now uses OpenTUI 0.9, whose Markdown renderer follows CommonMark and GitHub Flavored Markdown more closely: headings never show their leading `#` (before, some terminals showed it), task lists show ☐ and ☑, table columns keep their left, centre or right alignment, a trailing backslash makes a line break instead of showing, and reference-link definitions no longer show as text. house's binaries embed an OpenTUI native library built without FFmpeg, so they carry no LGPL video code, and the release archives and npm platform packages now include the licence notices of the libraries built into them.
