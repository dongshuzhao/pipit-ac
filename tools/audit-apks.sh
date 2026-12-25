#!/bin/sh
# Inspect the files in the locally built APKs, including the actual shipped ELF.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
kind=openwrt
if [ "${PIPIT_VARIANT:-standard}" = bundled ]; then kind=bundled; fi
for archive do
  "${APK:-apk}" adbdump "$archive" > "$tmp/metadata"
  if grep -Eq '^    - (curl|ca-bundle)([<>=~]|$)' "$tmp/metadata"; then
    echo 'Unexpected online firmware dependency' >&2
    exit 1
  fi
  if [ "$kind" = bundled ]; then
    if grep -Eq '^    - (libstdcpp|liblzma)' "$tmp/metadata"; then
      echo 'Unexpected bundled package dependency' >&2
      exit 1
    fi
  fi
  "${APK:-apk}" extract --no-chown --allow-untrusted --destination "$tmp" "$archive"
done
for asset in view/pipit.js pipit/policy.js pipit/dashboard.css pipit/logo.svg; do
  test -s "$tmp/www/luci-static/resources/$asset"
done
licenses=$tmp/usr/share/licenses
cmp "$root/LICENSE" "$licenses/luci-app-pipit/GPL-3.0.txt"
cmp "$root/LICENSE" "$licenses/pipit-ac/GPL-3.0.txt"
cmp "$root/pipit-ac/src/vendor/LICENSE" "$licenses/pipit-ac/JSON-LICENSE.txt"
for file in Apache-2.0.txt NOTICE.txt; do
  cmp "$root/pipit-ac/licenses/$file" "$licenses/pipit-ac/$file"
done
test "$(stat -c %a "$tmp/etc/config/pipit")" = 600
cmp "$root/pipit-ac/files/iface" "$tmp/etc/hotplug.d/iface/90-pipit"
if [ "$kind" = bundled ]; then
  for file in GCC-exception-3.1.txt liblzma-0BSD.txt; do
    cmp "$root/pipit-ac/runtime-licenses/$file" "$licenses/pipit-ac/$file"
  done
fi
"$root/tools/audit-binary.sh" "$kind" "$tmp/usr/sbin/pipit-ac"
