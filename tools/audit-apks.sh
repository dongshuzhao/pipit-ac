#!/bin/sh
# Inspect the files in the locally built APKs, including the actual shipped ELF.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for archive do
  "${APK:-apk}" extract --no-chown --allow-untrusted --destination "$tmp" "$archive"
done
licenses=$tmp/usr/share/licenses
cmp "$root/LICENSE" "$licenses/luci-app-pipit/GPL-3.0.txt"
cmp "$root/LICENSE" "$licenses/pipit-ac/GPL-3.0.txt"
cmp "$root/pipit-ac/src/vendor/LICENSE" "$licenses/pipit-ac/JSON-LICENSE.txt"
for file in Apache-2.0.txt NOTICE.txt; do
  cmp "$root/pipit-ac/licenses/$file" "$licenses/pipit-ac/$file"
done
test "$(stat -c %a "$tmp/etc/config/pipit")" = 600
"$root/tools/audit-binary.sh" openwrt "$tmp/usr/sbin/pipit-ac"
