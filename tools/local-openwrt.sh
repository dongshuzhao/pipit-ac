#!/bin/bash
# Build Pipit OpenWrt packages from a cached SDK.
# Usage: tools/local-openwrt.sh [standard|bundled] [qualcommax/ipq60xx|ath79/nand]
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
cache=${PIPIT_SDK_CACHE:-/opt/pipit-openwrt}
variant=${1:-standard}
case "$variant" in
  standard) suffix= ;;
  bundled) suffix=-bundled ;;
  *) echo "Expected standard or bundled" >&2; exit 2 ;;
esac
target=${2:-qualcommax/ipq60xx}
case "$target" in
  qualcommax/ipq60xx) release=25.12.2; arch=aarch64_cortex-a53 ;;
  ath79/nand) release=25.12.7; arch=mips_24kc ;;
  *) echo "Expected qualcommax/ipq60xx or ath79/nand" >&2; exit 2 ;;
esac
target_name=${target//\//-}
bash "$root/tools/prepare-openwrt-sdk.sh" "$target"
sdk=$(mktemp -d)
trap 'rm -rf "$sdk"' EXIT
rsync -a "$cache/sdk/$target_name/" "$sdk/"
cd "$sdk"
cp -R "$root/pipit-ac" "$root/luci-app-pipit" package/
if [[ $variant == bundled ]]; then
  sed -i "s/^PIPIT_BUNDLE_RUNTIME?=0/PIPIT_BUNDLE_RUNTIME?=1/" package/pipit-ac/Makefile
fi
packages=(pipit-ac luci-app-pipit luci-i18n-pipit-zh-cn luci-i18n-pipit-zh-tw)
cat > .config <<'CONFIG'
# CONFIG_ALL is not set
# CONFIG_ALL_KMODS is not set
# CONFIG_ALL_NONSHARED is not set
# CONFIG_SIGNED_PACKAGES is not set
CONFIG_PACKAGE_pipit-ac=m
CONFIG_PACKAGE_luci-app-pipit=m
CONFIG_LUCI_LANG_zh_Hans=y
CONFIG_LUCI_LANG_zh_Hant=y
CONFIG_OPENSSL_WITH_DTLS=y
CONFIG_PACKAGE_libopenssl=m
CONFIG_PACKAGE_liblzma=m
CONFIG
make defconfig
for package in "${packages[@]}"; do
  grep -Eq "^CONFIG_PACKAGE_${package}=(m|y)$" .config || {
    echo "SDK did not select $package" >&2
    exit 1
  }
done
grep -qx 'CONFIG_OPENSSL_WITH_DTLS=y' .config
for package in pipit-ac luci-app-pipit; do
  make -j2 "package/$package/compile" PIPIT_BUNDLE_DTLS=1 V=s
done
archives=()
mkdir -p "$root/dist"
for package in "${packages[@]}"; do
  mapfile -t files < <(find bin/packages -name "$package-*.apk" -type f)
  if (( ${#files[@]} != 1 )); then
    printf 'Expected exactly one APK for %s, found %d\n' "$package" "${#files[@]}" >&2
    exit 1
  fi
  archives+=("${files[0]}")
  cp "${files[0]}" "$root/dist/openwrt-$release-$target_name$suffix-${files[0]##*/}"
done
if [[ ${PIPIT_TEST_APK_DTLS:-0} == 1 ]]; then export PIPIT_TEST_SDK=$sdk; fi
PIPIT_ARCH=$arch PIPIT_VARIANT=$variant APK=$sdk/staging_dir/host/bin/apk "$root/tools/audit-apks.sh" "${archives[@]}"
