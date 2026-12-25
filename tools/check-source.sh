#!/bin/bash
# Print only the checked version on stdout for GitHub Actions.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(sed -n 's/^PKG_VERSION:=//p' pipit-ac/Makefile)
if [[ ! $version =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] ||
   [[ $version != "$(sed -n 's/^PKG_VERSION:=//p' luci-app-pipit/Makefile)" ]]; then
  echo 'Expected matching X.Y.Z package versions' >&2
  exit 1
fi
git ls-files | LC_ALL=C sort | diff -u tools/source-files - >&2
tools/source.sh
tar tzf "dist/pipit-ac-$version-source.tar.gz" |
  cut -d/ -f2- | diff -u tools/source-files - >&2
echo "$version"
