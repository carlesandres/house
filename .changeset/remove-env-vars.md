---
"@carlesandres/house": minor
---

Breaking: house no longer reads its settings from environment variables. `HOUSE_THEME`, `HOUSE_TONE`, `HOUSE_WIDTH`, `HOUSE_WRAP`, `HOUSE_ALIGN`, `HOUSE_AUTO_HIDE_SIDEBAR`, `HOUSE_EXTENSIONS`, `HOUSE_SHOW`, `HOUSE_FOCUS`, `HOUSE_DEFAULT_ROOT` and `HOUSE_ORDER` are now ignored. Set these options in the config file instead (`house --config-path` prints where it is), or with the matching flags (`--theme`, `--tone`, `--width`, `--wrap` / `--no-wrap`, `--align`, `--auto-hide-sidebar` / `--no-auto-hide-sidebar`, `--ext`, `--show`, `--focus`, `--order`); `defaultRoot` is set only in the config file. Flags win over the config file.
