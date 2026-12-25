#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# GNU tar and gzip. Only reviewed paths may enter a release.
set -eu
cd "$(dirname "$0")/.."
manifest=tools/source-files
version=$(sed -n 's/^PKG_VERSION:=//p' pipit-ac/Makefile)
case "$version" in ''|*[!0-9.]*) exit 1;; esac
while IFS= read -r path; do
 case "$path" in
  ''|/*|*..*|*[!a-zA-Z0-9_./-]*) echo "Invalid source path" >&2; exit 1;;
 esac
 if [ ! -f "$path" ] || [ "$(realpath "$path")" != "$(pwd -P)/$path" ]; then
  echo "Missing or linked source file: $path" >&2
  exit 1
 fi
done < "$manifest"
mkdir -p dist
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
name=pipit-ac-$version
tar --format=gnu --no-recursion --numeric-owner --owner=0 --group=0 \
 --mtime="@${SOURCE_DATE_EPOCH:-0}" --mode='u+rwX,go+rX,go-w' \
 --transform="s,^,$name/," -cf "$tmp/source.tar" --verbatim-files-from -T "$manifest"
gzip -n -9 < "$tmp/source.tar" > "$tmp/source.tar.gz"
mv "$tmp/source.tar.gz" "dist/$name-source.tar.gz"
