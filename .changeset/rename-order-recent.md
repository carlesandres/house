---
"@carlesandres/house": minor
---

Breaking: the `recently-modified` file order is now called `recent`. It still lists the most recently modified files first, and it is still the default. If you set it yourself, replace `recently-modified` with `recent` in your config file (`order = "recent"`), in `HOUSE_ORDER` and in `--order`; the old name is now rejected as an invalid value.
