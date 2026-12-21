# opencode's themes, unchanged

These are the theme files of opencode (MIT, `apps/house/dev/third-party-licenses/LICENSE-OPENCODE`), byte for byte as in its release `v2.5.1`, from `packages/tui/src/theme/assets/` in `anomalyco/opencode`:

- every theme house bundles, in opencode's old format (V1), from that folder;
- `opencode.json`, which opencode writes in V2 itself, from its `v2/` subfolder.

`dev/convert-themes.ts` makes `src/theme/themes-v2/` from them. Never edit them: `SHA256SUMS` lists their hashes, and `test/convert-themes.test.ts` fails when one differs. To update a theme, replace its file with opencode's, update `SHA256SUMS` (`sha256sum *.json > SHA256SUMS`; on macOS `shasum -a 256`), and run the script. See "Themes" in `CONTRIBUTING.md`.
