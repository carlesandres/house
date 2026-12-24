---
"@carlesandres/house": patch
---

The file list no longer reshuffles while house scans a folder for the first time. The sidebar shows Scanning until the scan finishes, then the whole list appears at once, in order, with the right file selected. `house open <file>` now goes straight to that file instead of briefly showing another one. In a very large folder or on a slow disk, the list appears when the whole scan is done.
