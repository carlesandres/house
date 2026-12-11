---
"@carlesandres/house": patch
---

The browser preview (`shift+o`) now shows clean heading text in its contents sidebar for headings with nested formatting, such as `***both***`, instead of leftover Markdown symbols. Its HTML cleaner also now treats a stray `<![CDATA[` the way a browser does, so text after it is no longer hidden.
