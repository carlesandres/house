# ADR 0006: Meet the Bun runtime's LGPL duties with notices and upstream source pointers, without forks

- Status: Accepted
- Date: 2026-12-17

House stays MIT. Its binaries ship a `THIRD_PARTY_NOTICES` that names the LGPL code in the Bun runtime, includes the licence texts, and points to the exact upstream source and to how to rebuild house's binary. House does not fork or mirror Bun, WebKit or TinyCC. This is not legal advice: the file holds licence text and facts.

## Context

- `bun build --compile` puts the Bun runtime into every house binary. Bun is MIT, but it statically links JavaScriptCore and other WebKit code, and TinyCC ([Bun's LICENSE.md](https://github.com/oven-sh/bun/blob/main/LICENSE.md)). JavaScriptCore's `COPYING.LIB` is the GNU Library General Public License version 2; TinyCC's `COPYING` is the LGPL 2.1. Bun enables TinyCC on every house target (it leaves it out only on windows-arm64).
- For a program that statically links an LGPL library, LGPL 2.1 §6 asks for a notice that the library is used and is under the LGPL, a copy of the licence, and one way to get the library's source and relink the program: ship it along (6a), a written offer valid for three years (6c), or equal access from the place the program is downloaded from (6d). The LGPL covers the library, not house's own code.
- Bun gives `--compile` users no guidance ([bun#25931](https://github.com/oven-sh/bun/issues/25931), open with no replies). Other Bun-compiled tools ship no notice.
- Each Bun release builds from pinned commits: `scripts/build/deps/webkit.ts` (`WEBKIT_VERSION`, a commit of [oven-sh/WebKit](https://github.com/oven-sh/WebKit)) and `scripts/build/deps/tinycc.ts` (`TINYCC_COMMIT`, a commit of [oven-sh/tinycc](https://github.com/oven-sh/tinycc)). The running Bun reports them as `process.versions.webkit` and `process.versions.tinycc`, and its own commit as `Bun.revision`. For Bun 1.3.14 they match the tag's files.
- OpenTUI's native library compiles in [uucode](https://github.com/jacobsandlund/uucode). Its `LICENSE.md` points to the Unicode data licence and to Bjoern Hoehrmann's UTF-8 decoder licence, which OpenTUI's vendored copy and its own packages leave out.

## Decision

- **No forks.** House keeps its MIT licence and relies on the upstream repositories to host the source: Bun's release tag, the oven-sh/WebKit commit and the oven-sh/tinycc commit that tag builds from.
- **Generated facts.** `dev/build-standalone.ts` writes Part 1 of `THIRD_PARTY_NOTICES` from the Bun running the build, which is the Bun `--compile` embeds: version, tag, commit, WebKit and TinyCC commits. CI and `publish.yml` install the Bun in `.bun-version`, so the notice can't name another version.
- **Vendored texts, pinned.** The licence texts no build input carries live in `apps/house/dev/third-party-licenses/`: Bun's `LICENSE.md`, TinyCC's `COPYING` (LGPL 2.1), JavaScriptCore's `COPYING.LIB` (LGPL 2), and uucode's two extra licences. `dev/update-third-party-licenses.ts` downloads them from those exact commits and records each URL and SHA-256 in `sources.json`. The build refuses a file that is missing, unknown or edited by hand, and refuses to run on a Bun whose version differs from the one `sources.json` names. It checks only the version, not the WebKit and TinyCC commits, so a user's own Bun built from that tag with a changed WebKit or TinyCC still builds house; the notice then names the commits that Bun reports. A test keeps `sources.json` on the Bun in `.bun-version` and on the uucode commits pinned in `opentui-native.env`; `build-opentui-native.sh` refuses an OpenTUI that vendors other uucode commits.
- **Rebuilding.** The notice says how to rebuild house's binary: check out house's tag and run `build:standalone` with a self-built Bun first on `PATH`. For the host target, `--compile` embeds the running Bun executable (checked with Bun 1.3.14 with downloads blocked), so that rebuild picks up a changed JavaScriptCore or TinyCC.
- **One file.** Part 1 (Bun) and Part 2 (OpenTUI's library, ADR 0005, now with uucode) form one `THIRD_PARTY_NOTICES` in every release archive and npm platform package. Part 3, added later, is opencode's MIT licence, for the themes and `@opencode/theme`; it is vendored and checked the same way.

## Alternatives

- **Fork Bun, WebKit and TinyCC**, so house controls a copy of the source. Rejected: it is a lot of upkeep for a small CLI, and Carles chose to rely on upstream hosting.
- **Download the licence texts during the release build.** Rejected: it adds a network dependency to every release, and the text would not be reviewed in a PR.
- **Ship no Bun notice**, as other Bun-compiled tools do. Rejected: it skips the notice and licence copy that §6 asks for.

## Consequences

- **Upstream source could disappear.** The pointers work only while GitHub serves those commits. oven-sh/WebKit and oven-sh/tinycc are Oven's forks: a deleted repository, or a force-push that leaves a pinned commit unreachable, would break them, and house could not restore them. Nothing checks this automatically. Attaching the matching source archives to each GitHub Release would remove the risk without forking (§6a or 6d), at the cost of large release assets; revisit if a pointer breaks or if Carles wants that certainty.
- **A Bun upgrade** changes `.bun-version` and must rerun `dev/update-third-party-licenses.ts` with the new Bun in the same PR; until then the test fails and `build:standalone` refuses to build.
- **An OpenTUI upgrade** that moves uucode changes `UUCODE_*_COMMIT` in `opentui-native.env` and reruns the same script.
- The notice reproduces Bun's `LICENSE.md`, which lists Bun's other statically linked libraries and their licences, but not the full licence texts of those libraries (BoringSSL, simdutf, ICU and others). Completing them is separate work.
