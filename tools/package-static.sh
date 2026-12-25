#!/bin/sh
# Package only the reviewed Alpine musl build. Run from the repository root.
set -eu
export LC_ALL=C
bin=build/pipit-ac-static
version=$(sed -n 's/^PKG_VERSION:=//p' pipit-ac/Makefile)
arch=$(uname -m)
case "$arch" in x86_64|aarch64) ;; *) exit 1;; esac
test "$(c++ -dumpmachine)" = "$arch-alpine-linux-musl"
test -s "$bin.map"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tools/audit-binary.sh static "$bin"
# Read archive members selected by the linker, excluding unused LOAD lines.
awk '/^[^ ]+\.a\(/ {sub(/\.a\(.*/, ".a"); sub(/^.*\//, ""); print}' "$bin.map" > "$tmp/libs"
sort -u "$tmp/libs" > "$tmp/linked"
while read -r lib; do
  case "$lib" in
    libc.a|libgcc.a|libgcc_eh.a|libstdc++.a|libcrypto.a|libssl.a|liblzma.a) ;;
    *) echo "Unreviewed static library: $lib" >&2; exit 1;;
  esac
done < "$tmp/linked"
for lib in libc.a libssl.a libcrypto.a liblzma.a libstdc++.a; do
  grep -Fxq "$lib" "$tmp/linked"
done
dest=$tmp/package
mkdir -p "$dest/licenses" dist
cp "$bin" LICENSE NOTICE.md "$dest/"
cp pipit-ac/licenses/*.txt tools/static-licenses/*.txt pipit-ac/runtime-licenses/*.txt "$dest/licenses/"
cp pipit-ac/src/vendor/LICENSE "$dest/licenses/JSON-LICENSE.txt"
{
  echo "Pipit $version Linux $arch"
  echo "Matching source: pipit-ac-$version-source.tar.gz"
  cat /etc/alpine-release
  c++ -dumpmachine
  cat "$tmp/linked"
  apk list --installed musl musl-dev libstdc++-dev gcc g++ openssl-libs-static xz-static
} > "$dest/BUILD.txt"
cat "$dest/BUILD.txt"
out=dist/pipit-ac-$version-linux-$arch-musl-static.tar.gz
tar -czf "$out" -C "$dest" pipit-ac-static BUILD.txt LICENSE NOTICE.md licenses
