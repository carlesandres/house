#!/bin/sh
# Build one checkout of house for this runner and install its npm packages, as a user gets them, so
# startup-timing.yml can time two versions on the same machine.
#
# usage: dev/ci-install-house.sh <checkout> <target-id> <opentui-native-tar> <out-dir>
#
# Builds the OpenTUI library with the checkout's own pins when <opentui-native-tar> is missing.
# Leaves the standalone binary in <out-dir>/house and the installed command in <out-dir>/npm/bin/house,
# as ci-install-release.sh does for a published version.
set -eu

[ $# -eq 4 ] || { sed -n '5p' "$0"; exit 2; }
checkout=$1
target=$2
native_tar=$3
out=$4

[ -f "$native_tar" ] ||
	sh "$checkout/apps/house/dev/ci-build-opentui-native.sh" "$target" "$native_tar"
mkdir -p "$out/native" "$out/tarballs"
tar -xf "$native_tar" -C "$out/native"
# The next version's library is restored to the same place.
rm "$native_tar"
HOUSE_OPENTUI_LIB_DIR="$out/native"
export HOUSE_OPENTUI_LIB_DIR
# Worktrees share Turbo's cache, and build:npm-packages' key covers neither the binary it packs nor
# the Bun version, so a cached result could be the other version's package.
export TURBO_FORCE=true

cd "$checkout"
pnpm install --frozen-lockfile
bun run build:standalone "$target"
bun run build:npm-packages "$target"
bun run build:npm-main
npm pack "./apps/house/dist/npm/binaries/$target" --pack-destination "$out/tarballs"
npm pack ./apps/house/dist/npm/main --pack-destination "$out/tarballs"
npm install -g "$out"/tarballs/*.tgz --omit=optional --prefix "$out/npm"
cp "apps/house/dist/release/$target/house" "$out/house"
