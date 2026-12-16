#!/bin/sh
# Fetch and verify the inputs in dev/opentui-native.env, build OpenTUI's native library without
# FFmpeg for one target, and pack it with its notices into one tar file (ADR 0005).
#
# usage: dev/ci-build-opentui-native.sh <target-id> <out-tar>
#
# Runs in CI's and publish.yml's own opentui-native job, on the target's runner, because OpenTUI's
# build code runs here. ci-unpack-opentui-native.sh checks the tar's hash in the job that embeds it.
# Works outside CI too: set RUNNER_TEMP to a scratch directory.
set -eu

[ $# -eq 2 ] || { sed -n '5p' "$0"; exit 2; }
target=$1
out_tar=$2
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
pins="$here/opentui-native.env"
pin() {
	value=$(sed -n "s/^$1=//p" "$pins")
	[ -n "$value" ] || { echo "$1 is missing from $pins" >&2; exit 1; }
	printf '%s\n' "$value"
}
opentui_version=$(pin OPENTUI_VERSION)
opentui_commit=$(pin OPENTUI_COMMIT)
zig_version=$(pin ZIG_VERSION)

work="${RUNNER_TEMP:?}/opentui-native-build"
rm -rf "$work"
mkdir -p "$work/zig-download" "$work/zig"

# Zig, by the SHA-256 pinned for this runner.
case "$(uname -s)-$(uname -m)" in
Linux-x86_64) zig_host=x86_64-linux zig_sha256=$(pin ZIG_SHA256_X86_64_LINUX) ;;
Linux-aarch64) zig_host=aarch64-linux zig_sha256=$(pin ZIG_SHA256_AARCH64_LINUX) ;;
Darwin-x86_64) zig_host=x86_64-macos zig_sha256=$(pin ZIG_SHA256_X86_64_MACOS) ;;
Darwin-arm64) zig_host=aarch64-macos zig_sha256=$(pin ZIG_SHA256_AARCH64_MACOS) ;;
*) echo "unsupported runner $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac
zig_name="zig-${zig_host}-${zig_version}"
curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$work/zig-download/$zig_name.tar.xz" \
	"https://ziglang.org/download/${zig_version}/${zig_name}.tar.xz"
echo "${zig_sha256}  $work/zig-download/$zig_name.tar.xz" | shasum -a 256 -c -
tar -xJf "$work/zig-download/$zig_name.tar.xz" -C "$work/zig"
PATH="$work/zig/$zig_name:$PATH"
export PATH
zig version

# OpenTUI at the release tag, which must point to the pinned commit.
git -c advice.detachedHead=false clone --quiet --depth 1 --branch "v${opentui_version}" \
	https://github.com/anomalyco/opentui.git "$work/opentui"
head=$(git -C "$work/opentui" rev-parse HEAD)
if [ "$head" != "$opentui_commit" ]; then
	echo "OpenTUI v${opentui_version} is ${head}, expected ${opentui_commit}" >&2
	exit 1
fi
echo "OpenTUI v${opentui_version} at ${head}"
wanted_zig=$(sed -n 's/^ *\.minimum_zig_version = "\(.*\)",$/\1/p' \
	"$work/opentui/packages/native/build.zig.zon")
if [ "$wanted_zig" != "$zig_version" ]; then
	echo "OpenTUI v${opentui_version} needs Zig ${wanted_zig}, but ZIG_VERSION is ${zig_version}" >&2
	exit 1
fi

# Linux strips with the runner's llvm-objcopy, else binutils' objcopy.
if [ "$(uname -s)" = Linux ] && [ -z "${OBJCOPY:-}" ]; then
	OBJCOPY=$(command -v llvm-objcopy ||
		ls -1 /usr/lib/llvm-*/bin/llvm-objcopy 2>/dev/null | sort -V | tail -n 1 ||
		true)
	[ -n "$OBJCOPY" ] || OBJCOPY=$(command -v objcopy) ||
		{ echo "no llvm-objcopy or objcopy to strip the library with" >&2; exit 1; }
	export OBJCOPY
	"$OBJCOPY" --version | head -n 1
fi

sh "$here/build-opentui-native.sh" "$work/opentui" "$work/lib" "$target"
mkdir -p "$(dirname -- "$out_tar")"
tar -cf "$out_tar" -C "$work/lib" "$target"
echo "packed $out_tar"
