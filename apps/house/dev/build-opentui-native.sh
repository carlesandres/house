#!/bin/sh
# HOU-333 spike: build OpenTUI's native library without FFmpeg for house's release targets.
#
# usage: dev/build-opentui-native.sh <opentui-checkout> <out-dir> [target-id...]
#
# <opentui-checkout> is a clone of anomalyco/opentui at the tag matching @opentui/core in
# package.json. `zig` on PATH must be the version in its packages/native/build.zig.zon
# (minimum_zig_version); build.zig refuses any other. Writes <out-dir>/<target-id>/libopentui.*,
# stripped, which is the layout build-standalone.ts reads from HOUSE_OPENTUI_LIB_DIR.
#
# macOS targets need a macOS SDK (build.zig links AppKit, CoreAudio and other frameworks), so
# build them on a Mac. A Mac can also cross-compile the Linux targets, as OpenTUI's own release does.
set -eu

[ $# -ge 2 ] || { sed -n '4,13p' "$0"; exit 2; }
src=$(CDPATH= cd -- "$1/packages/native" && pwd)
mkdir -p "$2"
out=$(CDPATH= cd -- "$2" && pwd)
shift 2
[ $# -gt 0 ] || set -- darwin-arm64 darwin-x64 linux-arm64 linux-x64

(cd "$src" && sh scripts/prepare-zig-deps.sh)

for id in "$@"; do
	case "$id" in
	darwin-arm64) zt=aarch64-macos.13.0 dir=aarch64-macos lib=libopentui.dylib ;;
	darwin-x64) zt=x86_64-macos.13.0 dir=x86_64-macos lib=libopentui.dylib ;;
	linux-arm64) zt=aarch64-linux-gnu.2.17 dir=aarch64-linux lib=libopentui.so ;;
	linux-x64) zt=x86_64-linux-gnu.2.17 dir=x86_64-linux lib=libopentui.so ;;
	*) echo "unknown target $id" >&2; exit 2 ;;
	esac
	start=$(date +%s)
	(cd "$src" && zig build -Doptimize=ReleaseFast -Dvideo=false "-Dlibrary-target=$zt")
	mkdir -p "$out/$id"
	cp "$src/lib/$dir/$lib" "$out/$id/$lib"
	# Same stripping as OpenTUI's release (packages/core/scripts/native-symbols.ts).
	case "$lib" in
	*.dylib) xcrun strip -S -x "$out/$id/$lib" ;;
	*) "${LLVM_OBJCOPY:-llvm-objcopy}" --strip-unneeded "$out/$id/$lib" ;;
	esac
	echo "$id: $(wc -c <"$out/$id/$lib") bytes in $(($(date +%s) - start))s"
done
