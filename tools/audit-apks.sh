#!/bin/sh
# Inspect the files in the locally built APKs, including the actual shipped ELF.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
arch=${PIPIT_ARCH:-aarch64_cortex-a53}
kind=openwrt
if [ "${PIPIT_VARIANT:-standard}" = bundled ]; then kind=bundled; fi
for archive do
  "${APK:-apk}" adbdump "$archive" > "$tmp/metadata"
  if grep -Fqx '  name: pipit-ac' "$tmp/metadata" &&
     ! grep -Fqx "  arch: $arch" "$tmp/metadata"; then
    echo "Controller APK architecture does not match $arch" >&2
    exit 1
  fi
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
  for locale in zh-cn zh-tw; do
    if grep -Fqx "  name: luci-i18n-pipit-$locale" "$tmp/metadata" &&
       ! test -s "$tmp/usr/lib/lua/luci/i18n/pipit.$locale.lmo"; then
      echo "Missing compiled Pipit translation for $locale" >&2
      exit 1
    fi
  done
done
for asset in view/pipit.js pipit/policy.js pipit/catalog.js pipit/roaming.js pipit/journal.js pipit/activity.js pipit/batch.js pipit/dashboard.css pipit/ap-generic.svg pipit/fit-switch.svg pipit/logo.svg; do
  test -s "$tmp/www/luci-static/resources/$asset"
done
selector=luci-static/resources/pipit/fit-switch.svg
cmp "$root/luci-app-pipit/htdocs/$selector" "$tmp/www/$selector"
catalog=luci-static/resources/pipit/ap-catalog
profiles=luci-static/resources/pipit/roaming-profiles.json
cmp "$root/luci-app-pipit/htdocs/$profiles" "$tmp/www/$profiles"
for file in "$root/luci-app-pipit/htdocs/$catalog/catalog.json" "$root/luci-app-pipit/htdocs/$catalog/icons/"*.svg; do
  path=${file#"$root/luci-app-pipit/htdocs/"}
  cmp "$file" "$tmp/www/$path"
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

# Test the exact extracted executable against the matching SDK libraries.
if [ -n "${PIPIT_TEST_SDK:-}" ]; then
  case "$arch" in
    aarch64_cortex-a53) emulator=qemu-aarch64 ;;
    mips_24kc) emulator=qemu-mips ;;
    *) echo 'No DTLS test emulator for this target' >&2; exit 1 ;;
  esac
  set -- "$PIPIT_TEST_SDK"/staging_dir/toolchain-*/lib/libc.so
  test "$#" = 1 && test -f "$1" || exit 1
  toolchain=${1%/lib/libc.so}
  set -- "$PIPIT_TEST_SDK"/staging_dir/target-*/usr/lib/libcrypto.so.3
  test "$#" = 1 && test -f "$1" || exit 1
  libs=${1%/libcrypto.so.3}
  "$emulator" -L "$toolchain" -E "LD_LIBRARY_PATH=$libs:$toolchain/lib" \
    "$tmp/usr/sbin/pipit-ac" --check-dtls
fi
