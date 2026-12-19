#!/bin/sh
# Install the last release of house from npm, as a user gets it, so startup-timing.yml can compare a
# new version with it. Prints the version, and fails if there is none or it isn't complete.
#
# usage: dev/ci-install-release.sh <target-id> <out-dir>
#
# npm's latest version is the one users have: a tag can exist for a version that never got published.
# npm checks each package against the registry's checksum, which catches a damaged download but doesn't
# prove who published it. The platform package holds the same binary as the GitHub Release archive.
# Leaves it in <out-dir>/house and the installed command in <out-dir>/npm/bin/house, as
# ci-install-house.sh does for a checkout.
set -eu

[ $# -eq 2 ] || { sed -n '5p' "$0" >&2; exit 2; }
target=$1
out=$2

fail() { echo "ci-install-release: $1" >&2; exit 1; }

version=$(npm view @carlesandres/house version) || fail "npm lists no published version"
# The whole text, where grep would accept one good line of several.
case "$version" in
*[!0-9.]* | *.*.*.* | .* | *. | *..*) fail "not a stable version: $version" ;;
*.*.*) ;;
*) fail "not a stable version: $version" ;;
esac

npm install -g --ignore-scripts "@carlesandres/house@$version" --prefix "$out/npm" >&2
# npm reports success when it skips an optional platform package.
native="$out/npm/lib/node_modules/@carlesandres/house/node_modules/@carlesandres/house-$target/bin/house"
[ -f "$native" ] || fail "npm installed $version without its $target package"
cp "$native" "$out/house"
for command in "$out/house" "$out/npm/bin/house"; do
	installed=$("$command" --version) || fail "$command does not start"
	[ "$installed" = "$version" ] || fail "$command is $installed, not $version"
done
echo "$version"
