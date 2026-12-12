#!/bin/sh
# HOU-333 spike: CI wrapper around build-opentui-native.sh for one target, on that target's own
# GitHub runner. Fetches and verifies the inputs, builds the FFmpeg-free library, and points
# HOUSE_OPENTUI_LIB_DIR at it for later steps.
#
# usage: dev/ci-build-opentui-native.sh <target-id>
#
# The workflow pins the inputs in its env: OPENTUI_TAG, OPENTUI_COMMIT (the tag must resolve to
# it), ZIG_VERSION, and ZIG_SHA256_<ARCH>_<OS> for each Zig tarball a runner can download.
set -eu

[ $# -eq 1 ] || { sed -n '6p' "$0"; exit 2; }
target=$1
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
work="${RUNNER_TEMP:?}/opentui-native"
rm -rf "$work"
mkdir -p "$work/zig-download" "$work/zig"

# Zig, by SHA-256 hard-coded in the workflow.
case "$(uname -s)-$(uname -m)" in
Linux-x86_64) zig_host=x86_64-linux zig_sha256=${ZIG_SHA256_X86_64_LINUX:?} ;;
Linux-aarch64) zig_host=aarch64-linux zig_sha256=${ZIG_SHA256_AARCH64_LINUX:?} ;;
Darwin-x86_64) zig_host=x86_64-macos zig_sha256=${ZIG_SHA256_X86_64_MACOS:?} ;;
Darwin-arm64) zig_host=aarch64-macos zig_sha256=${ZIG_SHA256_AARCH64_MACOS:?} ;;
*) echo "unsupported runner $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac
zig_name="zig-${zig_host}-${ZIG_VERSION:?}"
curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$work/zig-download/$zig_name.tar.xz" \
	"https://ziglang.org/download/${ZIG_VERSION}/${zig_name}.tar.xz"
echo "${zig_sha256}  $work/zig-download/$zig_name.tar.xz" | shasum -a 256 -c -
tar -xJf "$work/zig-download/$zig_name.tar.xz" -C "$work/zig"
PATH="$work/zig/$zig_name:$PATH"
export PATH
zig version

# OpenTUI at the pinned tag, which must resolve to the pinned commit.
git -c advice.detachedHead=false clone --quiet --depth 1 --branch "${OPENTUI_TAG:?}" \
	https://github.com/anomalyco/opentui.git "$work/opentui"
head=$(git -C "$work/opentui" rev-parse HEAD)
if [ "$head" != "${OPENTUI_COMMIT:?}" ]; then
	echo "OpenTUI ${OPENTUI_TAG} is ${head}, expected ${OPENTUI_COMMIT}" >&2
	exit 1
fi
echo "OpenTUI ${OPENTUI_TAG} at ${head}"

# Linux strips with llvm-objcopy: the runner image's, else the distro's llvm package unpacked
# without installing it (no root needed).
if [ "$(uname -s)" = Linux ] && [ -z "${LLVM_OBJCOPY:-}" ]; then
	LLVM_OBJCOPY=$(command -v llvm-objcopy ||
		ls -1 /usr/lib/llvm-*/bin/llvm-objcopy 2>/dev/null | sort -V | tail -n 1 || true)
	if [ -z "$LLVM_OBJCOPY" ]; then
		mkdir -p "$work/llvm-deb" "$work/llvm"
		(cd "$work/llvm-deb" && apt-get download llvm-18 libllvm18)
		for deb in "$work"/llvm-deb/*.deb; do dpkg-deb -x "$deb" "$work/llvm"; done
		LD_LIBRARY_PATH="$work/llvm/usr/lib/$(uname -m)-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
		export LD_LIBRARY_PATH
		LLVM_OBJCOPY="$work/llvm/usr/lib/llvm-18/bin/llvm-objcopy"
	fi
	export LLVM_OBJCOPY
	"$LLVM_OBJCOPY" --version | head -n 2
fi

sh "$here/build-opentui-native.sh" "$work/opentui" "$work/lib" "$target"
echo "HOUSE_OPENTUI_LIB_DIR=$work/lib" >>"${GITHUB_ENV:?}"
