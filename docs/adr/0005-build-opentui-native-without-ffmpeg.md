# ADR 0005: Build OpenTUI's native library without FFmpeg

- Status: Accepted
- Date: 2026-12-16

House's standalone binaries embed an OpenTUI native library that house builds itself with `zig build -Dvideo=false`, so no FFmpeg code ships in them. CI and `publish.yml` build it from pinned, verified sources on each target's own runner, in a job of its own.

## Context

- OpenTUI's compiled core, its native library, ships in npm packages named `@opentui/core-<platform>`. `bun build --compile` packs it into each house binary.
- Since OpenTUI 0.8.1, that library statically links FFmpeg for video, under the LGPL-2.1. Shipping it would put LGPL duties on every house release: the notice, FFmpeg's source, and a way for users to relink it. House uses no video. So house stayed on OpenTUI 0.6.6 (HOU-315).
- OpenTUI's maintainer has no plan to publish packages without FFmpeg (opentui#2088). Since 0.9.0, OpenTUI supports building the library without it (`-Dvideo=false`).
- The HOU-333 spike (draft PR #432) built that library on all four targets and passed house's startup smokes with it. macOS libraries need Apple's SDK, so they build only on macOS runners. A build takes 4–11 minutes per target.

## Decision

- **What gets built.** `apps/house/dev/opentui-native.env` pins the OpenTUI version, the commit its tag must point to, the Zig version, and each Zig download's SHA-256. A test keeps the OpenTUI version equal to the `@opentui/*` versions in `package.json`. `dev/ci-build-opentui-native.sh` checks every pin before it builds: the Zig checksum, the tag's commit, and that OpenTUI asks for that Zig version.
- **Where it gets built.** An `opentui-native` job per target, on that target's runner, in both `ci.yml` and `publish.yml`. OpenTUI's build code runs there, not in the jobs with house's other build steps. The job outputs the SHA-256 of a tar holding the library and its notices. Every job that embeds the library downloads that tar and checks it against the job output (`dev/ci-unpack-opentui-native.sh`) before building house.
- **Caching.** CI caches the tar under a key of OpenTUI version, Zig version and target, plus a hash of the build scripts and pins, so a PR rebuilds only when one of them changes. `publish.yml` never uses the cache: every release builds the library fresh.
- **Embedding.** A Bun plugin in `dev/build-standalone.ts` sends the target's `@opentui/core-<platform>` import to the self-built library and every other platform's import to a stub that throws. So each binary holds exactly one library and none of the stock ones. The plugin fails the build if the target's package never went through it, and the build fails if the library or the binary contains FFmpeg's function names.
- **Notices.** The library still holds code under other licences: OpenTUI, Ghostty, uucode, Yoga, Zig's runtime, LLVM's libc++ (Linux), libwebp, lcms2, Wuffs and stb. The build copies their notices from the OpenTUI checkout, and uucode's Unicode data and UTF-8 decoder licences, which that checkout lacks, from `dev/third-party-licenses` (ADR 0006). The release archives and npm platform packages ship them in `THIRD_PARTY_NOTICES`, beside house's own `LICENSE`. None of the library's notices is LGPL; the Bun runtime's LGPL notices are in the same file (ADR 0006).
- **No shortcuts.** No third-party Docker image: Linux strips with the runner's `llvm-objcopy` (or binutils' `objcopy`), macOS with `xcrun strip`. No exception to pnpm's one-week minimum release age: house picks the newest OpenTUI that is at least a week old.

## Consequences

- An OpenTUI upgrade changes `opentui-native.env` too: the version, the tag's commit, when OpenTUI asks for a new Zig, the Zig version and its four checksums, and when OpenTUI vendors other uucode commits, the `UUCODE_*_COMMIT` pins (then run `dev/update-third-party-licenses.ts`). A Dependabot PR that bumps only `package.json` fails the pin test until someone does that.
- A cache miss adds 4–11 minutes to CI, and every release spends that time building fresh.
- Building a standalone binary locally needs Zig and, for macOS targets, a Mac (see `CONTRIBUTING.md`). `bun run dev` and the tests still use the stock library from npm.
- If OpenTUI renames its build options or its `@opentui/core-*` packages, the build stops: the swap plugin fails the build when the target's package never reached it (`test/opentui-native.test.ts` proves it), and the FFmpeg check catches a stock library that gets in some other way.
- Revisit when OpenTUI publishes packages without FFmpeg (opentui#2088): house could then drop the build and use them.
