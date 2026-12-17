#!/bin/sh
# Build OpenTUI's native library without FFmpeg for house's release targets (ADR 0005).
#
# usage: dev/build-opentui-native.sh <opentui-checkout> <out-dir> [target-id...]
#
# <opentui-checkout> is a clone of anomalyco/opentui at the commit in dev/opentui-native.env. `zig`
# on PATH must be that file's ZIG_VERSION. Writes <out-dir>/<target-id>/libopentui.{so,dylib},
# stripped, and <out-dir>/<target-id>/licenses/, the notices of the code the library still holds.
# That is the layout build-standalone.ts reads from HOUSE_OPENTUI_LIB_DIR. Omit target-id to build
# all four targets.
#
# macOS targets need a macOS SDK (build.zig links AppKit, CoreAudio and other frameworks), so build
# them on a Mac. A Mac can also build the Linux targets, as OpenTUI's own release does.
set -eu

[ $# -ge 2 ] || { sed -n '4,13p' "$0"; exit 2; }
checkout=$(CDPATH= cd -- "$1" && pwd)
src="$checkout/packages/native"
mkdir -p "$2"
out=$(CDPATH= cd -- "$2" && pwd)
shift 2
[ $# -gt 0 ] || set -- darwin-arm64 darwin-x64 linux-arm64 linux-x64

# THIRD_PARTY_NOTICES ships uucode's licences from the commits in opentui-native.env, so refuse an
# OpenTUI that vendors other uucode commits until dev/update-third-party-licenses.ts has run.
pins="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/opentui-native.env"
for name in UUCODE_OPENTUI_COMMIT UUCODE_GHOSTTY_COMMIT; do
	want=$(sed -n "s/^$name=//p" "$pins")
	have=$(sed -n "s/^$name=//p" "$src/src/vendor/update-zig-deps.sh")
	if [ -z "$want" ] || [ "$have" != "$want" ]; then
		echo "OpenTUI vendors $name=${have:-?}, but opentui-native.env pins ${want:-nothing}" >&2
		exit 1
	fi
done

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
	rm -rf "${out:?}/$id"
	mkdir -p "$out/$id/licenses"
	cp "$src/lib/$dir/$lib" "$out/$id/$lib"
	# Same stripping as OpenTUI's release (packages/core/scripts/native-symbols.ts).
	case "$lib" in
	*.dylib) xcrun strip -S -x "$out/$id/$lib" ;;
	*) "${OBJCOPY:-llvm-objcopy}" --strip-unneeded "$out/$id/$lib" ;;
	esac

	# The notices OpenTUI's own native packages ship (packages/core/scripts/build.ts), minus FFmpeg,
	# its zlib, and the Windows-only MinGW-w64 runtime and gdtoa, which this build leaves out.
	# miniaudio is public domain or MIT-0, so it needs no notice. uucode's LICENSE.md comes from the
	# unpacked zig-deps; the Unicode and UTF-8 decoder licences it points to are not in OpenTUI's copy,
	# so build-standalone.ts adds them from dev/third-party-licenses.
	while read -r from to; do
		cp "$checkout/$from" "$out/$id/licenses/$to"
	done <<-EOF
		LICENSE LICENSE-OPENTUI
		packages/core/THIRD_PARTY_LICENSES/GHOSTTY LICENSE-GHOSTTY
		packages/native/zig-deps/uucode-opentui/LICENSE.md LICENSE-UUCODE
		packages/native/THIRD_PARTY_LICENSES/YOGA LICENSE-YOGA
		packages/native/THIRD_PARTY_LICENSES/ZIG LICENSE-ZIG
		packages/native/THIRD_PARTY_LICENSES/LLVM LICENSE-LLVM
		packages/native/src/vendor/libwebp/COPYING LICENSE-LIBWEBP
		packages/native/src/vendor/libwebp/PATENTS PATENTS-LIBWEBP
		packages/native/src/vendor/libwebp/AUTHORS AUTHORS-LIBWEBP
		packages/native/src/vendor/lcms2/LICENSE LICENSE-LCMS2
		packages/native/src/vendor/wuffs/LICENSE LICENSE-WUFFS
		packages/native/src/vendor/stb/LICENSE LICENSE-STB
	EOF
	echo "$id: $(wc -c <"$out/$id/$lib" | tr -d ' ') bytes in $(($(date +%s) - start))s"
done
