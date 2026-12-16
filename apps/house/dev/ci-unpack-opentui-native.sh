#!/bin/sh
# Check the OpenTUI native library that the opentui-native job built, then unpack it and point
# build:standalone at it (ADR 0005).
#
# usage: OPENTUI_NATIVE_SHA256=<sha256> dev/ci-unpack-opentui-native.sh <target-id> <tar>
#
# OPENTUI_NATIVE_SHA256 comes from the opentui-native job's outputs, not from the artifact, so a
# tar that changed after that job hashed it fails here, before house embeds anything from it.
set -eu

[ $# -eq 2 ] || { sed -n '5p' "$0"; exit 2; }
target=$1
tar_file=$2
expected=${OPENTUI_NATIVE_SHA256:-}
case "$expected" in
*[!0-9a-f]* | "")
	echo "OPENTUI_NATIVE_SHA256 is not a SHA-256: '${expected}'" >&2
	exit 1
	;;
esac
[ ${#expected} -eq 64 ] || { echo "OPENTUI_NATIVE_SHA256 is not a SHA-256: '${expected}'" >&2; exit 1; }
echo "${expected}  ${tar_file}" | shasum -a 256 -c -

lib_dir="${RUNNER_TEMP:?}/opentui-native-lib"
rm -rf "$lib_dir"
mkdir -p "$lib_dir"
tar -xf "$tar_file" -C "$lib_dir"
entries=$(ls -A "$lib_dir")
if [ "$entries" != "$target" ]; then
	echo "expected only ${target}/ in ${tar_file}, found: ${entries}" >&2
	exit 1
fi
echo "HOUSE_OPENTUI_LIB_DIR=${lib_dir}" >>"${GITHUB_ENV:?}"
echo "OpenTUI native library for ${target} checked and unpacked into ${lib_dir}"
